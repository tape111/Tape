import { useUiCopy } from "../utils/locale";
import React, { useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  FileText,
  Globe,
  ListChecks,
  Pencil,
  Search,
  ShieldAlert,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { AgentId, MessageBlock, ToolActionCategory, ToolEventItem } from '../../shared/types';
import { AgentIcon } from './AgentIcon';

const COMMAND_RE =
  /\b(?:npm|npx|pnpm|yarn|bun|node|deno|git|tsc|vite|eslint|prettier|pytest|cargo|go|python|pip)\b|终端|命令|shell|bash|powershell|cmd|terminal/i;
const SEARCH_RE = /搜索|检索|查找|grep|ripgrep|search|find|glob/i;
const READ_RE = /读取|阅读|查看|打开|read|view|open|cat|list|浏览文件/i;
const WRITE_RE =
  /写入|编辑|修改|创建|删除|重命名|apply_patch|edit|write|patch|replace|insert|delete|create/i;
const WEB_RE = /网页|浏览器|http|fetch|web|curl|download/i;
const SUBTASK_RE = /委派|子任务|子代理|delegate|subtask|dispatch/i;
const APPROVAL_RE = /审批|批准|权限|approval|permission/i;

export function formatTraceDuration(ms?: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function traceFileName(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  return normalized.split('/').filter(Boolean).at(-1) || path;
}

function compactText(value: string | undefined, max = 90): string {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function stripPrefix(label: string, prefixes: readonly string[]): string {
  const trimmed = label.trim();
  const lower = trimmed.toLowerCase();
  for (const prefix of prefixes) {
    const normalized = prefix.toLowerCase();
    if (lower === normalized) return '';
    if (lower.startsWith(normalized)) {
      const rest = trimmed.slice(prefix.length).replace(/^[\s_:\uFF1A·-]+/, '').trim();
      if (rest) return rest;
    }
  }
  return trimmed;
}

export function inferToolCategory(
  tool: Pick<ToolEventItem, 'label' | 'detail' | 'isCommand'>,
): ToolActionCategory {
  if (tool.isCommand) return 'command';
  const haystack = `${tool.label ?? ''} ${tool.detail ?? ''}`;
  if (APPROVAL_RE.test(haystack)) return 'approval';
  if (SUBTASK_RE.test(haystack)) return 'subtask';
  if (COMMAND_RE.test(haystack)) return 'command';
  if (WEB_RE.test(haystack)) return 'web';
  if (SEARCH_RE.test(haystack)) return 'search';
  if (WRITE_RE.test(haystack)) return 'edit';
  if (READ_RE.test(haystack)) return 'read';
  return 'other';
}

export interface ToolActionView {
  category: ToolActionCategory;
  /** Natural verb rendered before the target, e.g. 读取 / 搜索 / 运行. */
  verb: string;
  /** Compact target rendered after the verb, e.g. App.tsx / npm test. */
  target?: string;
  status: 'running' | 'done' | 'error';
}

/**
 * Turns a raw engine tool event into the compact, human-readable action line
 * Codex shows in its own history. The engine label remains the fallback so a
 * provider with unusual tool names never loses information.
 */
export function describeToolAction(
  tool: ToolEventItem & { category?: ToolActionCategory },
): ToolActionView {
  const label = (tool.label ?? '').trim();
  const detail = (tool.detail ?? '').trim();
  const category = tool.category ?? inferToolCategory(tool);
  const files = Array.isArray(tool.filePaths) ? tool.filePaths.filter(Boolean) : [];
  const file = files[0] ? traceFileName(files[0]) : '';
  const status = tool.status ?? (tool.exitCode !== undefined && tool.exitCode !== 0 ? 'error' : 'done');
  let verb = '';
  let target = '';

  switch (category) {
    case 'read':
      verb = '读取';
      target =
        file ||
        stripPrefix(label, [
          '读取文件',
          '读取',
          '阅读文件',
          '阅读',
          '查看文件',
          '查看',
          '打开文件',
          '打开',
          'read',
          'view',
          'open',
        ]) ||
        compactText(detail);
      if (files.length > 1) target = `${files.length} 个文件`;
      break;
    case 'search':
      verb = '搜索';
      target =
        stripPrefix(label, ['搜索代码', '搜索文件', '搜索', '检索', '查找', 'grep', 'search', 'find']) ||
        compactText(detail) ||
        '代码';
      break;
    case 'edit': {
      verb = /创建|新增|create/i.test(label)
        ? '创建'
        : /删除|delete/i.test(label)
          ? '删除'
          : /重命名|rename/i.test(label)
            ? '重命名'
            : '编辑';
      target =
        files.length > 1
          ? `${files.length} 个文件`
          : file ||
            stripPrefix(label, [
              '写入文件',
              '编辑文件',
              '修改文件',
              '创建文件',
              '删除文件',
              '重命名文件',
              '编辑',
              '写入',
              '修改',
              '创建',
              '删除',
              '重命名',
              'apply_patch',
              'str_replace',
              'edit',
              'write',
              'patch',
              'replace',
              'create',
              'delete',
            ]) ||
            compactText(detail);
      break;
    }
    case 'command':
      verb = '运行';
      target =
        compactText(detail) ||
        stripPrefix(label, ['运行命令', '执行命令', '运行', '执行', 'command', 'terminal', 'shell']) ||
        label;
      break;
    case 'web':
      verb = '浏览';
      target =
        compactText(detail) ||
        stripPrefix(label, ['打开网页', '浏览网页', '浏览', '访问', 'web', 'fetch']) ||
        '网页';
      break;
    case 'subtask':
      verb = '委派';
      target =
        stripPrefix(label, [
          '委派子任务',
          '派发子任务',
          '委派',
          '派发',
          'delegate',
          'subtask',
          'dispatch',
        ]) ||
        compactText(detail) ||
        '子任务';
      break;
    case 'approval':
      if (status === 'running') {
        verb = '等待';
        target = '审批';
      } else {
        verb = '审批';
        target = stripPrefix(label, ['等待审批', '审批', '批准', 'approval', 'permission']);
      }
      break;
    default:
      verb = label || compactText(detail) || '工具动作';
      break;
  }

  return {
    category,
    verb: verb || label || '工具动作',
    target: target || undefined,
    status,
  };
}

/** Calm three-dot pulse used when no engine id is available for a running step. */
const SoftRunningDots: React.FC = () => (
  <span className="soft-running-dots" aria-hidden="true">
    <span />
    <span />
    <span />
  </span>
);

/** Running trace mark: engine glyph when known, otherwise a soft dot pulse. */
const RunningIndicator: React.FC<{ agent?: AgentId }> = ({ agent }) =>
  agent ? <AgentIcon agent={agent} size={12} animated /> : <SoftRunningDots />;

function iconForCategory(
  category: ToolActionCategory,
  status: 'running' | 'done' | 'error',
  agent?: AgentId,
): React.ReactNode {
  if (status === 'running') return <RunningIndicator agent={agent} />;
  if (status === 'error') return <AlertTriangle size={12} aria-hidden="true" />;
  switch (category) {
    case 'read':
      return <FileText size={12} aria-hidden="true" />;
    case 'search':
      return <Search size={12} aria-hidden="true" />;
    case 'edit':
      return <Pencil size={12} aria-hidden="true" />;
    case 'command':
      return <Terminal size={12} aria-hidden="true" />;
    case 'web':
      return <Globe size={12} aria-hidden="true" />;
    case 'subtask':
      return <ListChecks size={12} aria-hidden="true" />;
    case 'approval':
      return <ShieldAlert size={12} aria-hidden="true" />;
    default:
      return <FileText size={12} aria-hidden="true" />;
  }
}

/**
 * One compact row in an ordered action group. Clicking the row expands a
 * lightweight detail inline; there is no heavy grey panel or global modal.
 */
export const TraceStep: React.FC<{
  block: MessageBlock;
  running?: boolean;
  isLast?: boolean;
  forceOpen?: boolean;
  onOpenFile?: (target: string) => void;
  /** Optional engine id so the running row can show that engine's animated glyph. */
  agent?: AgentId;
}> = ({ block, running, isLast, onOpenFile, agent, forceOpen }) => {
  const ui = useUiCopy();
  const [manualExpanded, setExpanded] = useState(false);
  const expanded = manualExpanded || forceOpen === true;
  const thinking = block.type === 'thinking';
  const tool = thinking ? undefined : block.tool;
  const action = tool ? describeToolAction(tool) : undefined;
  const thinkingRunning = Boolean(
    running && isLast && !block.finishedAt && block.durationMs === undefined,
  );
  const status: 'running' | 'done' | 'error' = thinking
    ? thinkingRunning
      ? 'running'
      : 'done'
    : (tool?.status ?? (tool?.exitCode !== undefined && tool.exitCode !== 0 ? 'error' : 'done'));

  const startedAt = Date.parse(block.ts);
  const finishedAt = block.finishedAt ? Date.parse(block.finishedAt) : Number.NaN;
  const durationMs =
    block.durationMs ??
    (Number.isFinite(startedAt) && Number.isFinite(finishedAt)
      ? Math.max(0, finishedAt - startedAt)
      : undefined);

  const verb = thinking
    ? status === 'running'
      ? '思考中…'
      : durationMs
        ? `思考了 ${formatTraceDuration(durationMs)}`
        : '已思考'
    : action?.verb ?? '工具动作';
  const target = thinking ? undefined : action?.target;
  const filePaths = tool?.filePaths?.filter(Boolean) ?? [];
  const toolDetail = tool?.detail?.trim();
  const detailText = thinking
    ? block.text?.trim()
    : toolDetail && toolDetail !== action?.target
      ? toolDetail
      : undefined;
  const hasDetail =
    Boolean(detailText) ||
    filePaths.length > 0 ||
    (tool?.exitCode !== undefined && tool.exitCode !== 0);

  const metaParts: string[] = [];
  if (status === 'error') metaParts.push('失败');
  if (!thinking && durationMs) metaParts.push(formatTraceDuration(durationMs));
  if (tool?.exitCode !== undefined && tool.exitCode !== 0) {
    metaParts.push(`退出码 ${tool.exitCode}`);
  }
  const meta = metaParts.join(' · ');

  const leading = thinking ? (
    status === 'running' ? (
      <RunningIndicator agent={agent} />
    ) : (
      <Sparkles size={12} aria-hidden="true" />
    )
  ) : (
    iconForCategory(action?.category ?? 'other', status, agent)
  );

  const rowContent = (
    <>
      <span className="gpt-step-icon">{leading}</span>
      <span className="gpt-step-label">
        <span className="gpt-step-verb">{verb}</span>
        {target && <span className="gpt-step-target">{target}</span>}
      </span>
      {meta && <span className="gpt-step-meta">{meta}</span>}
      {hasDetail && (
        <ChevronRight
          size={12}
          className="gpt-step-chevron"
          aria-hidden="true"
        />
      )}
    </>
  );

  return (
    <div
      className={`gpt-step-row is-${status}${expanded ? ' is-expanded' : ''}${thinking ? ' is-thinking' : ' is-tool'}`}
      data-category={thinking ? 'thinking' : action?.category}
      data-status={status}
    >
      {hasDetail ? (
        <button
          type="button"
          className="gpt-step-trigger"
          aria-expanded={expanded}
          title={thinking ? '展开思考内容' : detailText || toolDetail || undefined}
          onClick={() => setExpanded((value) => !value)}
        >
          {rowContent}
        </button>
      ) : (
        <div className="gpt-step-trigger is-static">{rowContent}</div>
      )}

      {expanded && hasDetail && (
        <div className="gpt-step-detail">
          {detailText && <div className="gpt-step-detail-text">{detailText}</div>}
          {filePaths.length > 0 && (
            <div className="gpt-step-detail-files">
              {filePaths.map((path) => (
                <React.Fragment key={path}>
                  {onOpenFile ? (
                    <button
                      type="button"
                      className="gpt-step-detail-file"
                      title={path}
                      onClick={() => onOpenFile?.(path)}
                    >
                      {forceOpen ? path : traceFileName(path)}
                    </button>
                  ) : (
                    <code className="gpt-step-detail-file">{traceFileName(path)}</code>
                  )}
                </React.Fragment>
              ))}
            </div>
          )}
          {tool?.exitCode !== undefined && tool.exitCode !== 0 && (
            <div className="gpt-step-detail-meta">{ui("退出码")}{' '}{tool.exitCode}</div>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * Backwards-compatible disclosure for legacy messages (no ordered `blocks`)
 * and for secondary tracks whose tools are not part of the main event stream.
 */
export function ThinkingDisclosure({ thinking, thinkingTokens, running, activity, durationMs, agent, children, forceOpen }: {
  thinking?: string;
  thinkingTokens?: number;
  running: boolean;
  activity?: string;
  durationMs?: number;
  /** Optional engine id used to render its animated glyph while running. */
  agent?: AgentId;
  children?: React.ReactNode;
  forceOpen?: boolean;
}) {
  const ui = useUiCopy();
  const [expanded, setExpanded] = useState(false);
  const summary = thinking?.trim();
  const tokens = typeof thinkingTokens === 'number' && Number.isFinite(thinkingTokens) && thinkingTokens > 0
    ? `${thinkingTokens.toLocaleString()} tokens` : undefined;
  const status = running
    ? '思考中…'
    : summary
      ? durationMs
        ? `思考了 ${formatTraceDuration(durationMs)}`
        : '已思考'
      : tokens
        ? `已深度思考 · ${tokens}`
        : '';
  const label = [status, activity].filter(Boolean).join(' · ');
  const className = `gpt-trace-inline${running ? ' is-running' : ''}`;
  const runningMark = running ? (
    <span className="gpt-trace-running-mark" aria-hidden="true">
      <RunningIndicator agent={agent} />
    </span>
  ) : null;
  if (!label) return null;
  if (!summary && !tokens && !children) {
    return <div className={className}>{runningMark}<span className="gpt-trace-summary">{label}</span></div>;
  }

  return <details className={className} open={forceOpen || undefined} onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary className="gpt-trace-summary" title={label}>
      {runningMark}
      <span>{label}</span>
      <ChevronRight size={13} className="gpt-trace-chevron" aria-hidden="true" />
    </summary>
    {(expanded || forceOpen) && <div className="gpt-trace-detail">
      {summary && <div className="gpt-trace-thinking">{summary}</div>}
      {!summary && tokens && <div className="gpt-trace-thinking">{ui("引擎仅上报了思考用量：")}{tokens}</div>}
      {children}
    </div>}
  </details>;
}
