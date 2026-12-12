import { useUiCopy } from "../utils/locale";
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, FileCode2, Folder, Minus, Shield, ShieldAlert, Sparkles, Terminal } from 'lucide-react';
import type {
  ApprovalDecision,
  ApprovalKind,
  ApprovalRequest,
  ApprovalResolveOptions,
  ApprovalRisk,
} from '../../shared/types';
import { formatAccessLabel } from '../../shared/approval-access';
import { conversationReuseBlock, fileApprovalBatch } from '../../shared/approval-reuse';
import { AGENT_META, AgentIcon } from './AgentIcon';
import './ApprovalModal.css';

export interface ApprovalModalProps {
  requests: ApprovalRequest[];
  minimized: boolean;
  onMinimize: () => void;
  onResolve: (
    requestId: string,
    decision: ApprovalDecision,
    note?: string,
    options?: ApprovalResolveOptions,
  ) => Promise<void>;
}

export const APPROVAL_KIND_LABELS: Record<ApprovalKind, string> = {
  lead_write_dispatch: '文件写入',
  workspace_write: '文件写入',
  command_exec: '命令执行',
  permission_escalation: '权限升级',
  native_tool: '原生工具',
};

const RISK_LABELS: Record<ApprovalRisk, string> = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
};

const WORKSPACE_RULE_HINT =
  '将此操作的匹配规则保存到本工作区，可在设置 → 权限与审批中随时撤销。';

function ScopeChips({ scopes }: { scopes?: string[] }) {
  const ui = useUiCopy();
  if (!scopes?.length) return <small>{ui("未声明路径")}</small>;
  return (
    <span className="approval-scope-list">
      {scopes.map((scope, index) => (
        <code className="approval-scope-chip" key={`${scope}:${index}`}>
          {scope}
        </code>
      ))}
    </span>
  );
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  if (typeof cause === 'string' && cause.trim()) return cause;
  return fallback;
}

/**
 * Inline approval dock.
 *
 * This intentionally renders in normal document flow instead of a portal with a
 * full-screen backdrop: the user keeps full access to the timeline, file viewer
 * and diff while a tool request is waiting. App.tsx mounts it directly above the
 * composer.
 */
export function ApprovalModal({
  requests,
  minimized,
  onMinimize,
  onResolve,
}: ApprovalModalProps) {
  const ui = useUiCopy();
  const [selectedId, setSelectedId] = useState<string>();
  const [guidance, setGuidance] = useState<Record<string, string>>({});
  const [denyOpenFor, setDenyOpenFor] = useState<string>();
  const [taskSelection, setTaskSelection] = useState<Record<string, string[]>>({});
  const [networkSelection, setNetworkSelection] = useState<Record<string, boolean>>({});
  const [skipCommands, setSkipCommands] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState(false);
  const [batchFailure, setBatchFailure] = useState('');
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const resolving = useRef(false);
  const denyInputRef = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const summaryId = useId();

  const index = Math.max(
    0,
    requests.findIndex((item) => item.id === selectedId),
  );
  const request = requests[index];
  const requestId = request?.id;
  const tasks = request?.details.tasks ?? [];
  const files = request?.details.fileChanges;
  const taskKeys = files?.map(({ path }) => path) ?? tasks.map((task, taskIndex) => task.id ?? String(taskIndex));
  const selectedKeys = requestId ? taskSelection[requestId] ?? taskKeys : taskKeys;
  const selectedKeySet = new Set(selectedKeys.filter((key) => taskKeys.includes(key)));
  const selectedCount = taskKeys.filter((key) => selectedKeySet.has(key)).length;
  const allowDisabled = taskKeys.length > 0 && selectedCount === 0;
  const unrestricted = request?.details.requestedAccess === 'danger-full-access';
  const isFileEdit = Boolean(request?.details.fileChanges);
  const followUp = request?.details.followUpCommand;
  const command = request?.details.command ?? followUp?.command;
  const includeFollowUp = Boolean(followUp && requestId && selectedCount === taskKeys.length && !skipCommands[requestId]);
  const modernRequest = isFileEdit || Boolean(command) || request?.kind === 'native_tool';
  const legacyGrantDisabled = unrestricted || request?.risk === 'high' || selectedCount < taskKeys.length;
  const networkRelevant = Boolean(
    request &&
      request.agent === 'codex' &&
      request.kind === 'permission_escalation' &&
      request.details.requestedAccess === 'workspace-write',
  );
  const networkChecked = requestId
    ? networkSelection[requestId] ?? false
    : false;
  const guidanceText = requestId ? guidance[requestId] ?? '' : '';

  function toggleTask(taskKey: string) {
    if (!requestId || pending) return;
    setTaskSelection((current) => {
      const base = current[requestId] ?? taskKeys;
      const next = base.includes(taskKey)
        ? base.filter((item) => item !== taskKey)
        : [...base, taskKey];
      return { ...current, [requestId]: next };
    });
  }

  function selectAllTasks() {
    if (!requestId || pending) return;
    setTaskSelection((current) => ({ ...current, [requestId]: taskKeys }));
  }

  function clearAllTasks() {
    if (!requestId || pending) return;
    setTaskSelection((current) => ({ ...current, [requestId]: [] }));
  }

  function toggleDenyGuidance() {
    if (!requestId || pending) return;
    setDenyOpenFor((current) => (current === requestId ? undefined : requestId));
  }

  async function resolveBatch(items: ApprovalRequest[]) {
    if (resolving.current || pending || items.length < 2) return;
    // Snapshot only the displayed IDs and paths. New requests never join a click in flight.
    const snapshot = items.map(r => ({ id: r.id, approvedFilePaths: r.details.fileChanges!.map(f => f.path) }));
    resolving.current = true;
    setPending(true);
    setBatchFailure('');
    let completed = 0;
    try {
      for (const { id, approvedFilePaths } of snapshot) {
        await onResolve(id, 'allow_once', undefined, { approvedFilePaths });
        completed++;
      }
    } catch (cause) {
      setBatchFailure(ui('已提交 {0} 项，后续审批已停止。', completed) + ' ' + errorMessage(cause, ui('审批提交失败，请重试。')));
    } finally {
      resolving.current = false;
      setPending(false);
    }
  }

  async function resolve(decision: ApprovalDecision, reuseConversation = false) {
    const currentId = request?.id;
    if (!currentId || resolving.current || pending) return;
    setBatchFailure('');
    if (decision !== 'deny' && allowDisabled) {
      setFailure({ id: currentId, message: '请至少勾选一项，或直接拒绝。' });
      return;
    }
    if (legacyGrantDisabled && (decision === 'allow_session' || decision === 'allow_workspace')) return;

    const options: ApprovalResolveOptions = {};
    if (decision !== 'deny') {
      if (files) options.approvedFilePaths = selectedKeys;
      if (followUp) options.includeFollowUpCommand = includeFollowUp;
      if (reuseConversation) options.reuseConversation = true;
      if (tasks.some((task) => Boolean(task.id))) {
        const approvedTaskIds: string[] = [];
        for (const task of tasks) {
          const taskId = task.id;
          if (taskId && selectedKeySet.has(taskId)) approvedTaskIds.push(taskId);
        }
        options.approvedTaskIds = approvedTaskIds;
      }
      if (networkRelevant) options.allowNetworkAccess = networkChecked;
    }

    const hasOptions = Object.keys(options).length > 0;
    const note = decision === 'deny' ? guidanceText.trim() || undefined : undefined;

    resolving.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      await onResolve(currentId, decision, note, hasOptions ? options : undefined);
      setGuidance((current) => {
        const next = { ...current };
        delete next[currentId];
        return next;
      });
      setTaskSelection((current) => {
        const next = { ...current };
        delete next[currentId];
        return next;
      });
      setNetworkSelection((current) => {
        const next = { ...current };
        delete next[currentId];
        return next;
      });
      setSkipCommands((current) => {
        const next = { ...current };
        delete next[currentId];
        return next;
      });
      setDenyOpenFor((current) => (current === currentId ? undefined : current));
    } catch (cause) {
      setFailure({
        id: currentId,
        message: errorMessage(cause, '审批提交失败，请重试。'),
      });
    } finally {
      resolving.current = false;
      setPending(false);
    }
  }

  useEffect(() => {
    setFailure(undefined);
  }, [requestId]);

  useEffect(() => {
    if (!requestId || denyOpenFor !== requestId) return;
    denyInputRef.current?.focus({ preventScroll: true });
  }, [denyOpenFor, requestId]);


  if (!request || minimized) return null;

  const { details, agent, risk } = request;
  const reuseBlock = networkChecked ? '复用要求明确禁止联网。'
    : conversationReuseBlock(request, includeFollowUp);
  const displayedRisk = includeFollowUp && followUp?.risk === 'high' ? 'high'
    : risk === 'low' && includeFollowUp && followUp?.risk === 'medium' ? 'medium' : risk;
  const RiskIcon = displayedRisk === 'low' ? Shield : ShieldAlert;
  const guidanceOpen = denyOpenFor === request.id;
  const batch = guidanceOpen ? [] : fileApprovalBatch(requests, request, taskSelection)
    .filter(candidate => !guidance[candidate.id]?.trim());
  const canBatch = batch.length > 1 && batch[0].id === request.id;

  return (
    <section
      className="approval-dock tape-approval-card"
      data-agent={agent}
      role="region"
      aria-label={ui("待审批请求")}
      aria-describedby={summaryId}
      aria-busy={pending}
    >
      <header className="approval-dock-header">
        <div className="approval-dock-heading">
          <span className="approval-card-icon" aria-hidden="true"><RiskIcon size={17} /></span>
          <div>
            <h2 className="approval-dock-title">{ui(request.title)}</h2>
            <div className="approval-meta">
              <span className={`approval-badge is-${displayedRisk}`} data-risk={displayedRisk}>{ui(RISK_LABELS[displayedRisk])}</span>
              <span className="approval-agent approval-dock-engine">
                <AgentIcon agent={agent} size={11} />
                <span className="approval-dock-engine-name">{ui("{0} 发起", AGENT_META[agent].short)}</span>
              </span>
            </div>
          </div>
        </div>
        <div className="approval-dock-controls">
          {requests.length > 1 && (
            <div className="approval-dock-queue" role="group" aria-label={ui("待审批队列")}>
              <span role="status">
                {index + 1} / {requests.length}
              </span>
              <button
                className="settings-seg-btn"
                type="button"
                aria-label={ui("上一条审批")}
                title={ui("上一条审批")}
                disabled={pending || index === 0}
                onClick={() => setSelectedId(requests[index - 1]?.id)}
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <button
                className="settings-seg-btn"
                type="button"
                aria-label={ui("下一条审批")}
                title={ui("下一条审批")}
                disabled={pending || index === requests.length - 1}
                onClick={() => setSelectedId(requests[index + 1]?.id)}
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          <button
            className="approval-dock-minimize"
            type="button"
            aria-label={ui("稍后处理（最小化审批卡）")}
            title={ui("稍后处理")}
            onClick={onMinimize}
          >
            <Minus size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className={`approval-dock-body${isFileEdit ? ' is-file-review' : ''}`}>
        <p id={summaryId} className="approval-dock-summary">{canBatch
          ? ui('同一轮共 {0} 项文件审批，可分别检查或一次批准。', batch.length) : ui(request.summary)}</p>
        {files?.length ? (
          <section className="approval-card-section" aria-label={ui('文件修改')}>
            <div className="approval-card-section-head">
              <span><FileCode2 size={14} /> {canBatch ? AGENT_META[agent].short : ui('文件修改')}</span>
              <span className="approval-card-selection">{selectedCount} / {files.length}</span>
            </div>
            {files.map((change) => (
              <details className="approval-card-file" key={change.path}>
                <summary>
                  <input className="settings-checkbox" type="checkbox" checked={selectedKeySet.has(change.path)}
                    disabled={pending} aria-label={ui('批准文件 {0}', change.path)} onClick={(event) => event.stopPropagation()}
                    onChange={() => toggleTask(change.path)} />
                  <code title={change.path}>{change.path}</code>
                  <small>{change.before === null ? ui('新建') : ui('修改')}</small>
                  <ChevronRight size={14} className="approval-card-file-chevron" aria-hidden="true" />
                </summary>
                <div className="approval-card-diff">
                  {change.before !== null && <div><small>{ui('原内容')}</small><pre>{change.before}</pre></div>}
                  <div><small>{ui('新内容')}</small><pre>{change.after || ui('（移除此段内容）')}</pre></div>
                </div>
              </details>
            ))}
          </section>
        ) : null}

        {canBatch && batch.slice(1).map(other => (
          <section className="approval-card-section approval-batch-item" key={other.id}>
            <div className="approval-card-section-head">
              <span><AgentIcon agent={other.agent} size={14} /> {AGENT_META[other.agent].short}</span>
              <button type="button" className="settings-seg-btn" disabled={pending}
                onClick={() => setSelectedId(other.id)}>{ui('单独审核')}</button>
            </div>
            {other.details.fileChanges!.map(change => (
              <details className="approval-card-file" key={change.path}>
                <summary>
                  <FileCode2 size={13} />
                  <code title={change.path}>{change.path}</code>
                  <small>{change.before === null ? ui('新建') : ui('修改')}</small>
                  <ChevronRight size={14} className="approval-card-file-chevron" aria-hidden="true" />
                </summary>
                <div className="approval-card-diff">
                  {change.before !== null && <div><small>{ui('原内容')}</small><pre>{change.before}</pre></div>}
                  <div><small>{ui('新内容')}</small><pre>{change.after || ui('（移除此段内容）')}</pre></div>
                </div>
              </details>
            ))}
          </section>
        ))}
        {request.aiReviewPending && (
          <div className="approval-ai-callout" role="status">
            <Sparkles size={12} aria-hidden="true" />
            <span className="approval-ai-callout-text">
              <strong>{ui('AI 正在审核')}</strong>
              {ui('你可以直接批准或拒绝这项操作。')}
            </span>
          </div>
        )}
        {request.aiReview && (
          <div className="approval-ai-callout" role="note">
            <Sparkles size={12} aria-hidden="true" />
            <span className="approval-ai-callout-text">
              <strong>{ui("需要人工确认")}</strong>
              {request.aiReview.reason}
              <small className="approval-dock-reviewer">
                {AGENT_META[request.aiReview.agent].short}{request.aiReview.model ? ` · ${request.aiReview.model}` : ''}
              </small>
            </span>
            {request.aiReview.hardRule && (
              <span className="approval-ai-callout-tag" title={request.aiReview.hardRule}>
                {ui("硬红线")}{' '}</span>
            )}
          </div>
        )}

        {tasks.length > 0 && (
          <section className="approval-dock-tasks" aria-label={ui("计划写入的子任务")}>
            <div className="approval-dock-task-head">
              <span role="status">
                {ui("已选")}{' '}{selectedCount} / {tasks.length} {ui("项")}{' '}</span>
              <span className="approval-dock-task-actions">
                <button
                  className="approval-dock-link"
                  type="button"
                  disabled={pending || selectedCount === tasks.length}
                  onClick={selectAllTasks}
                >
                  {ui("全选")}{' '}</button>
                <button
                  className="approval-dock-link"
                  type="button"
                  disabled={pending || selectedCount === 0}
                  onClick={clearAllTasks}
                >
                  {ui("取消全选")}{' '}</button>
              </span>
            </div>
            <ul className="approval-task-list approval-dock-task-list">
              {tasks.map((task, taskIndex) => {
                const taskKey = task.id ?? String(taskIndex);
                const checked = selectedKeySet.has(taskKey);
                return (
                  <li
                    className={`approval-task-row approval-dock-task-row${
                      checked ? '' : ' is-unchecked'
                    }`}
                    key={task.id ?? String(taskIndex)}
                  >
                    <label className="approval-dock-task-label">
                      <input
                        className="settings-checkbox"
                        type="checkbox"
                        checked={checked}
                        disabled={pending}
                        aria-label={ui("放行子任务：{0}", task.title)}
                        onChange={() => toggleTask(taskKey)}
                      />
                      <span className="approval-dock-task-main">
                        <span className="approval-dock-task-title">
                          <span className="approval-agent">
                            <AgentIcon agent={task.agent} size={13} animated />{' '}
                            {AGENT_META[task.agent].short}
                          </span>
                          <span>{task.title}</span>
                          {task.kind === 'review' && (
                            <span className="approval-badge">{ui("评审")}</span>
                          )}
                          {task.risk && (
                            <span className={`approval-badge is-${task.risk}`}>
                              {ui(RISK_LABELS[task.risk])}
                            </span>
                          )}
                        </span>
                        <ScopeChips scopes={task.writeScopes} />
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {networkRelevant && details.requestedAccess === 'workspace-write' && (
          <div className="approval-dock-network">
            <label className="approval-dock-network-label">
              <input
                className="settings-checkbox"
                type="checkbox"
                checked={networkChecked}
                disabled={pending}
                onChange={(event) => {
                  const currentId = requestId;
                  if (!currentId) return;
                  const checked = event.target.checked;
                  setNetworkSelection((current) => ({ ...current, [currentId]: checked }));
                }}
              />
              <span>{ui("允许本轮出站网络（SSH / git / API）")}</span>
            </label>
            <small className="approval-dock-network-hint">
              {ui("选择记住规则时，仅对同一审批请求保留此选项。")}{' '}</small>
          </div>
        )}

        {(command || details.commandPreview) && (
          <section className="approval-card-section" aria-label={ui('终端命令')}>
            <div className="approval-card-section-head">
              {followUp ? <label>
                <input className="settings-checkbox" type="checkbox" checked={includeFollowUp}
                  disabled={pending || selectedCount !== taskKeys.length}
                  onChange={(event) => setSkipCommands((current) => ({ ...current, [request.id]: !event.target.checked }))} />
                {ui('文件应用后运行命令')}
              </label> : <span><Terminal size={14} /> {ui('终端命令')}</span>}
              {details.networkAccess === 'disabled' && <small>{ui('离线沙箱')}</small>}
            </div>
            <pre className="approval-code-block"><code>{command?.command ?? details.commandPreview}</code></pre>
            {command && <div className="approval-card-command-meta">
              <span title={command.cwd}><Folder size={13} /> <code>{command.cwd}</code></span>
              <small>{ui('写入范围')}{' '}{details.nativeTool?.action === 'command_execution' ? ui('按原生审批授权')
                : command.workspaceWritable ? ui('工作区（受保护路径除外）')
                  : command.writeScopes.length ? <ScopeChips scopes={command.writeScopes} /> : ui('仅临时目录')}</small>
              {followUp && selectedCount !== taskKeys.length && <small>{ui('全部文件获批后才能运行命令。')}</small>}
            </div>}
          </section>
        )}

        {details.deniedActions?.length ? (
          <div className="approval-dock-denied">
            <span className="approval-dock-label">{ui("被拦截的动作")}</span>
            <ul>
              {details.deniedActions.map((action, actionIndex) => (
                <li key={`${action}:${actionIndex}`}>
                  <code>{action}</code>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {details.currentAccess && details.requestedAccess ? (
          <div className="approval-dock-access">
            <span className="approval-dock-label">{ui("权限升级")}</span>
            <span className="approval-access-badge">
              <span>{formatAccessLabel(details.currentAccess)}</span>
              <ArrowRight size={11} aria-label={ui("升级至")} />
              <strong>{formatAccessLabel(details.requestedAccess)}</strong>
            </span>
          </div>
        ) : null}

        {details.nativeTool && details.nativeTool.action !== 'command_execution' && (
          <div className="approval-dock-workspace approval-dock-native-target">
            <span className="approval-dock-label">{ui({
              webfetch: '目标网址',
              external_directory: '读取路径',
              file_change: '目标文件',
              network_access: '网络目标',
              permissions: '请求的权限',
            }[details.nativeTool.action])}</span>
            <code title={details.nativeTool.target}>{details.nativeTool.target}</code>
          </div>
        )}

        {unrestricted && (
          <p className="approval-dock-network-hint">{ui("本次执行可访问工作区外的文件，并默认具备出站联网权限。请逐次确认。")}</p>
        )}
        {!unrestricted && selectedCount < taskKeys.length && selectedCount > 0 && (
          <p className="approval-dock-network-hint">{isFileEdit ? ui("只会写入已勾选的文件。") : ui("部分批准仅适用于这次派发。")}</p>
        )}

        {!isFileEdit && !command && !details.nativeTool && details.writeScopes?.length ? (
          <div className="approval-dock-scopes">
            <span className="approval-dock-label">{ui("写入范围")}</span>
            <ScopeChips scopes={details.writeScopes} />
          </div>
        ) : null}

        {command?.cwd.toLowerCase() !== request.workspacePath.toLowerCase() && (
          <div className="approval-dock-workspace">
            <span className="approval-dock-label">{ui("工作区")}</span>
            <code title={request.workspacePath}>{request.workspacePath}</code>
          </div>
        )}
      </div>

      {batchFailure && <p className="approval-dock-error" role="alert">{batchFailure}</p>}
      {failure?.id === request.id && (
        <p className="approval-dock-error" role="alert">
          {failure.message}
        </p>
      )}

      <footer className="approval-dock-actions">
        {modernRequest && <small className="approval-card-scope-note" aria-live="polite">{ui(reuseBlock ??
          (canBatch ? '批量批准仅限本次。记住仅适用于当前一项。' : '仅在本对话记住所选文件或相同命令范围，可随时撤销。'))}</small>}
        <div className="approval-card-buttons">
          <button className="approval-deny pill-btn" type="button" disabled={pending} onClick={toggleDenyGuidance}>
            {ui('拒绝')}
          </button>
          {modernRequest && !reuseBlock && <button className="pill-btn approval-card-remember" type="button"
            disabled={pending || allowDisabled} onClick={() => void resolve('allow_once', true)}>
            {ui('本对话记住此项')}
          </button>}
          {!modernRequest && !legacyGrantDisabled && <>
            <button className="pill-btn" type="button" disabled={pending || allowDisabled}
              onClick={() => void resolve('allow_session')}>{ui('本会话允许')}</button>
            <button className="pill-btn" type="button" title={ui(WORKSPACE_RULE_HINT)} disabled={pending || allowDisabled}
              onClick={() => void resolve('allow_workspace')}>{ui('本工作区始终允许')}</button>
          </>}
          <button className={canBatch ? 'pill-btn' : 'approval-primary pill-btn'} type="button" disabled={pending || allowDisabled}
            onClick={() => void resolve('allow_once')}>
            {ui(canBatch ? '仅批准此项' : includeFollowUp ? '应用并运行' : isFileEdit ? '应用所选文件' : '允许本次')}
          </button>
          {canBatch && <button className="approval-primary pill-btn" type="button" disabled={pending}
            key={JSON.stringify(batch.map(item => item.id))} onClick={() => void resolveBatch(batch)}>
            {ui('批准这 {0} 项', batch.length)}
          </button>}
        </div>
      </footer>

      {guidanceOpen && (
        <div className="approval-dock-guidance">
          <label className="approval-dock-guidance-label" htmlFor={`${headingId}-guidance`}>
            {ui("拒绝指引（可选）")}{' '}</label>
          <input
            id={`${headingId}-guidance`}
            ref={denyInputRef}
            className="approval-dock-guidance-input field-input"
            type="text"
            maxLength={1000}
            value={guidanceText}
            disabled={pending}
            placeholder={ui("告诉模型你希望怎么修改，按 Enter 提交拒绝指引，或留空直接拒绝…")}
            onChange={(event) => {
              const currentId = requestId;
              if (!currentId) return;
              const value = event.target.value;
              setGuidance((current) => ({ ...current, [currentId]: value }));
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                void resolve('deny');
              } else if (event.key === 'Escape') {
                event.preventDefault();
                setDenyOpenFor(undefined);
              }
            }}
          />
          <div className="approval-dock-guidance-actions">
            <button
              className="approval-deny pill-btn danger"
              type="button"
              disabled={pending}
              onClick={() => void resolve('deny')}
            >
              {pending ? ui("提交中…") : ui("提交拒绝")}
            </button>
            <button
              className="pill-btn"
              type="button"
              disabled={pending}
              onClick={() => setDenyOpenFor(undefined)}
            >
              {ui("取消")}{' '}</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Alias for the new inline placement; existing ApprovalModal imports keep working. */
export const InlineApprovalDock = ApprovalModal;
