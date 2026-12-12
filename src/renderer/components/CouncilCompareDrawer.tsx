import { AGENT_IDS as AGENTS, AGENT_LABELS as AGENT_LABEL } from '../../shared/agents';
import { useUiCopy } from "../utils/locale";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { markdownUrlTransform } from '../utils/markdown';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Coins,
  Gavel,
  Scale,
  Sparkles,
  Timer,
  Users,
  Waypoints,
  X,
} from 'lucide-react';
import type { AgentId, ChatMessage, CouncilEntry } from '../../shared/types';
import { AgentIcon } from './AgentIcon';

export interface CouncilCompareDrawerProps {
  embedded?: boolean;
  open: boolean;
  message: ChatMessage | null;
  defaultLeadAgent?: AgentId;
  onClose: () => void;
  onHandoffToLead: (opts: { targetAgent: AgentId; prompt: string; parentRunId?: string }) => void;
}



/** User-facing engine names: `anti` always renders as Antigravity. */


const STANCE_META: Record<CouncilEntry['stance'], { label: string; tone: string }> = {
  propose: { label: '提案', tone: 'propose' },
  approve: { label: '赞成', tone: 'approve' },
  amend: { label: '修订', tone: 'amend' },
  object: { label: '反对', tone: 'object' },
};

const STATUS_LABEL: Record<CouncilEntry['status'], string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  canceled: '已中止',
  rate_limited: '限流中',
};

const PHASE_LABEL: Record<CouncilEntry['phase'], string> = {
  propose: '独立提案',
  critique: '交叉质询',
};

type CouncilConvergence = 'unanimous' | 'partial' | 'none';

const CONVERGENCE_META: Record<
  CouncilConvergence,
  { label: string; hint: string }
> = {
  unanimous: { label: '一致收敛', hint: '全部参与方与主席结论一致' },
  partial: { label: '部分收敛', hint: '部分参与方已收敛，仍有保留意见' },
  none: { label: '存在分歧', hint: '参与方立场存在明显分歧' },
};

type RoundFilter = 'all' | 'round1' | 'round2plus' | 'verdict';

const ROUND_FILTERS: Array<{ id: RoundFilter; label: string }> = [
  { id: 'all', label: '全部轮次' },
  { id: 'round1', label: 'Round 1 独立提案' },
  { id: 'round2plus', label: 'Round 2+ 交叉质询' },
  { id: 'verdict', label: '主席裁决' },
];

const DRAWER_TITLE_ID = 'council-compare-drawer-title';

/**
 * Newer runs persist `councilConvergenceKind`; older runs only have the boolean
 * `councilConverged`. Explicit kinds win so a partial vote is never mislabelled.
 */
function resolveConvergence(message: ChatMessage): CouncilConvergence {
  if (message.councilConvergenceKind === 'partial') return 'partial';
  if (message.councilConvergenceKind === 'unanimous') return 'unanimous';
  if (message.councilConvergenceKind === 'none') return 'none';
  return message.councilConverged === true ? 'unanimous' : 'none';
}

function resolveParticipants(message: ChatMessage): AgentId[] {
  const seen = new Set<AgentId>();
  (message.councilParticipants ?? []).forEach((agent) => seen.add(agent));
  (message.councilEntries ?? []).forEach((entry) => seen.add(entry.agent));
  if (message.councilChair) seen.add(message.councilChair);
  return AGENTS.filter((agent) => seen.has(agent));
}

function resolveRoundRange(message: ChatMessage): { current: number; total: number } {
  const rounds = (message.councilEntries ?? []).map((entry) => entry.round);
  const maxEntryRound = rounds.length > 0 ? Math.max(...rounds) : 1;
  const current = Math.max(message.councilRound ?? 1, maxEntryRound);
  const total = Math.max(message.councilMaxRounds ?? 1, current);
  return { current, total };
}

function formatDuration(ms?: number): string {
  if (ms === undefined || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTokens(entry: CouncilEntry): string {
  const usage = entry.usage;
  if (!usage) return '—';
  const total = usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  if (total <= 0) return '—';
  return `${total.toLocaleString()} tokens`;
}

/** Chair verdict plus approved/completed entries start adopted; every entry stays togglable. */
function defaultEntryAccepted(entry: CouncilEntry): boolean {
  return entry.stance === 'approve' || entry.status === 'completed';
}

function entryPlaceholder(entry: CouncilEntry): string {
  if (entry.status === 'queued') return '排队等待输出…';
  if (entry.status === 'running') return '正在生成发言…';
  if (entry.status === 'failed' || entry.status === 'rate_limited') return '本条目未能产出内容。';
  return '本条目暂无文本内容。';
}

function filterEmptyText(filter: RoundFilter): string {
  if (filter === 'round1') return 'Round 1 暂无独立提案记录。';
  if (filter === 'round2plus') return 'Round 2+ 暂无交叉质询记录。';
  return 'Council 尚未产生参与方发言。';
}

function clipPromptText(text: string, max = 6000): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}\n…（内容过长，已截断）` : trimmed;
}

function describeEntry(entry: CouncilEntry): string {
  return `第 ${entry.round} 轮 · ${PHASE_LABEL[entry.phase]} · ${AGENT_LABEL[entry.agent]} · ${
    STANCE_META[entry.stance].label
  }`;
}

function buildHandoffPrompt(input: {
  message: ChatMessage;
  targetAgent: AgentId;
  convergence: CouncilConvergence;
  chairAccepted: boolean;
  acceptedEntries: CouncilEntry[];
  excludedEntries: CouncilEntry[];
  extraInstruction: string;
}): string {
  const {
    message,
    targetAgent,
    convergence,
    chairAccepted,
    acceptedEntries,
    excludedEntries,
    extraInstruction,
  } = input;
  const chairText = message.text.trim();
  const { current, total } = resolveRoundRange(message);
  const participants = resolveParticipants(message);
  const lines: string[] = [];

  lines.push('# Council 结论结构化移交');
  lines.push('');
  lines.push('## 一、移交元信息');
  lines.push(`- 目标主控：${AGENT_LABEL[targetAgent]}`);
  lines.push(
    `- 来源消息：${message.id}${message.runId ? `（Run: ${message.runId}）` : ''}`,
  );
  lines.push(`- 收敛状态：${CONVERGENCE_META[convergence].label}`);
  lines.push(`- 讨论轮次：第 ${current} / ${total} 轮`);
  lines.push(
    `- 参与方：${participants.length > 0 ? participants.map((agent) => AGENT_LABEL[agent]).join('、') : '未记录'}`,
  );
  lines.push(`- 主席：${message.councilChair ? AGENT_LABEL[message.councilChair] : '未记录'}`);
  lines.push('');
  lines.push('## 二、采纳的主席定稿');
  if (chairAccepted && chairText) {
    lines.push(clipPromptText(chairText));
  } else {
    lines.push('（本次移交未采纳主席定稿。）');
  }
  lines.push('');
  lines.push(`## 三、采纳的参与方结论（${acceptedEntries.length} 条）`);
  if (acceptedEntries.length > 0) {
    acceptedEntries.forEach((entry, index) => {
      lines.push('');
      lines.push(`### ${index + 1}. ${describeEntry(entry)}`);
      lines.push(clipPromptText(entry.text));
    });
  } else {
    lines.push('（无采纳的参与方结论。）');
  }
  lines.push('');
  lines.push(`## 四、明确排除 / 保留为约束的立场（${excludedEntries.length} 条）`);
  if (excludedEntries.length > 0) {
    excludedEntries.forEach((entry, index) => {
      lines.push('');
      lines.push(`### ${index + 1}. ${describeEntry(entry)}`);
      lines.push(clipPromptText(entry.text));
    });
    lines.push('');
    lines.push('> 以上立场不作为执行依据，仅作为边界约束与风险提示保留。');
  } else {
    lines.push('（无排除项。）');
  }
  lines.push('');
  lines.push('## 五、补充执行约束 / 人工拍板说明');
  lines.push(extraInstruction.trim() || '（无补充说明。）');
  lines.push('');
  lines.push('## 六、执行要求');
  lines.push(
    '1. 以「采纳的主席定稿」为最高优先级的事实基线；若参与方结论与主席定稿冲突，以主席定稿和人工拍板说明为准。',
  );
  lines.push('2. 仅执行「采纳的参与方结论」，不得把「明确排除 / 保留为约束」的立场当作决策依据。');
  lines.push(
    '3. 排除项涉及边界条件、风险或验收标准时，在落地过程中显式说明取舍，并补充对应验证。',
  );
  lines.push('4. 完成后回报：变更点、验证结果、仍存在的风险。');

  return lines.join('\n');
}

const CouncilCompareEntry: React.FC<{
  entry: CouncilEntry;
  accepted: boolean;
  onToggle: (entry: CouncilEntry) => void;
}> = ({ entry, accepted, onToggle }) => {
  const ui = useUiCopy();
  const stance = STANCE_META[entry.stance];
  const hasText = entry.text.trim().length > 0;

  return (
    <article
      className={`council-compare-entry council-compare-entry--${entry.phase}`}
      data-entry-id={entry.id}
      data-agent={entry.agent}
    >
      <div className="council-compare-entry-head">
        <div className="council-compare-entry-head-main">
          <span className={`council-compare-stance council-compare-stance--${stance.tone}`}>
            {stance.label}
          </span>
          <span className="council-compare-entry-round">
            {ui("第")}{' '}{entry.round} {ui("轮 ·")}{' '}{PHASE_LABEL[entry.phase]}
          </span>
        </div>
        <label
          className={`council-compare-toggle${accepted ? ' council-compare-toggle--checked' : ''}`}
          title={accepted ? '采纳该条目并写入移交结论' : '不采纳，仅作为约束与风险提示保留'}
        >
          <input
            type="checkbox"
            className="council-compare-checkbox"
            checked={accepted}
            onChange={() => onToggle(entry)}
            aria-label={`${accepted ? ui("采纳") : '保留约束'}：${AGENT_LABEL[entry.agent]} 第 ${entry.round} 轮${PHASE_LABEL[entry.phase]}`}
          />
          <span className="council-compare-toggle-text">{accepted ? ui("采纳") : '保留约束'}</span>
        </label>
      </div>

      <div className="council-compare-entry-meta">
        <span className={`council-compare-status council-compare-status--${entry.status}`}>
          {STATUS_LABEL[entry.status]}
        </span>
        <span className="council-compare-entry-meta-item">
          <Timer size={11} />
          <span>{formatDuration(entry.durationMs)}</span>
        </span>
        <span className="council-compare-entry-meta-item">
          <Coins size={11} />
          <span>{formatTokens(entry)}</span>
        </span>
      </div>

      <div className="council-compare-markdown markdown-body">
        {hasText ? (
          <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={markdownUrlTransform}>{entry.text}</ReactMarkdown>
        ) : (
          <p className="council-compare-placeholder">{entryPlaceholder(entry)}</p>
        )}
      </div>

      {entry.error && (
        <div className="council-compare-entry-error">
          <AlertTriangle size={12} />
          <span>{entry.error}</span>
        </div>
      )}
    </article>
  );
};

export const CouncilCompareDrawer: React.FC<CouncilCompareDrawerProps> = ({
  embedded = false,
  open,
  message,
  defaultLeadAgent,
  onClose,
  onHandoffToLead,
}) => {
  const ui = useUiCopy();
  const [roundFilter, setRoundFilter] = useState<RoundFilter>('all');
  const [targetAgent, setTargetAgent] = useState<AgentId>(
    () => defaultLeadAgent ?? message?.councilChair ?? 'anti',
  );
  const [extraInstruction, setExtraInstruction] = useState('');
  const [selection, setSelection] = useState<{
    chair?: boolean;
    entries: Record<string, boolean>;
  }>({ entries: {} });
  const drawerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setRoundFilter('all');
    setTargetAgent(defaultLeadAgent ?? message?.councilChair ?? 'anti');
    setExtraInstruction('');
    setSelection({ entries: {} });
  }, [open, message?.id, message?.councilChair, defaultLeadAgent]);

  useEffect(() => {
    if (!open || embedded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, embedded]);

  useEffect(() => {
    if (!open || embedded) return;
    drawerRef.current?.focus({ preventScroll: true });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open, embedded]);

  const convergence = message ? resolveConvergence(message) : 'none';
  const participants = message ? resolveParticipants(message) : [];
  const { current: currentRound, total: totalRounds } = message
    ? resolveRoundRange(message)
    : { current: 1, total: 1 };
  const hasVerdict = Boolean(message?.text.trim());
  const chairAccepted = hasVerdict ? selection.chair ?? true : false;

  const filteredEntries = useMemo(() => {
    const entries = message?.councilEntries ?? [];
    if (roundFilter === 'round1') return entries.filter((entry) => entry.round === 1);
    if (roundFilter === 'round2plus') return entries.filter((entry) => entry.round >= 2);
    return entries;
  }, [message, roundFilter]);

  const cards = useMemo(
    () =>
      AGENTS.map((agent) => ({
        agent,
        entries: filteredEntries.filter((entry) => entry.agent === agent),
      })).filter((card) => card.entries.length > 0),
    [filteredEntries],
  );

  const acceptedEntries = useMemo(() => {
    if (!message) return [];
    return (message.councilEntries ?? []).filter(
      (entry) =>
        entry.text.trim().length > 0 &&
        (selection.entries[entry.id] ?? defaultEntryAccepted(entry)),
    );
  }, [message, selection]);

  const excludedEntries = useMemo(() => {
    if (!message) return [];
    return (message.councilEntries ?? []).filter(
      (entry) =>
        entry.text.trim().length > 0 &&
        !(selection.entries[entry.id] ?? defaultEntryAccepted(entry)),
    );
  }, [message, selection]);

  if (!open || !message) return null;

  const convergenceMeta = CONVERGENCE_META[convergence];

  const entryAccepted = (entry: CouncilEntry): boolean =>
    selection.entries[entry.id] ?? defaultEntryAccepted(entry);

  const toggleEntry = (entry: CouncilEntry) => {
    setSelection((previous) => {
      const current = previous.entries[entry.id] ?? defaultEntryAccepted(entry);
      return {
        ...previous,
        entries: { ...previous.entries, [entry.id]: !current },
      };
    });
  };

  const toggleChair = () => {
    setSelection((previous) => ({ ...previous, chair: !(previous.chair ?? true) }));
  };

  const handleHandoff = () => {
    if (!message) return;
    const prompt = buildHandoffPrompt({
      message,
      targetAgent,
      convergence,
      chairAccepted,
      acceptedEntries,
      excludedEntries,
      extraInstruction,
    });
    onHandoffToLead({ targetAgent, prompt, parentRunId: message.runId });
    onClose();
  };

  return (
    <div
      className={embedded ? 'workbench-council' : 'council-compare-backdrop'}
      onClick={(event) => {
        if (!embedded && event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="council-compare-drawer"
        role={embedded ? 'region' : 'dialog'}
        aria-modal={embedded ? undefined : true}
        aria-labelledby={DRAWER_TITLE_ID}
        tabIndex={-1}
        ref={drawerRef}
      >
        <header className="council-compare-header">
          <div className="council-compare-head-top">
            <div className="council-compare-heading">
              <span className="council-compare-kicker">
                <Scale size={12} />
                <span>{ui("Council 结果对照")}</span>
              </span>
              <h2 className="council-compare-title" id={DRAWER_TITLE_ID}>
                {ui("多方方案对比与移交")}{' '}</h2>
              <p className="council-compare-subtitle">
                {ui("按轮次对照各引擎立场，勾选采纳内容后结构化移交主控执行。")}{' '}</p>
            </div>
            {!embedded && <button
              type="button"
              className="council-compare-close"
              onClick={onClose}
              aria-label={ui("关闭 Council 对比抽屉")}
              title={ui("关闭（Esc）")}
            >
              <X size={16} />
            </button>}
          </div>

          <div className="council-compare-meta">
            <span
              className={`council-compare-convergence council-compare-convergence--${convergence}`}
              title={convergenceMeta.hint}
            >
              {convergence === 'unanimous' ? (
                <Check size={12} />
              ) : convergence === 'partial' ? (
                <Scale size={12} />
              ) : (
                <Waypoints size={12} />
              )}
              <span>{convergenceMeta.label}</span>
            </span>
            <span className="council-compare-meta-item">
              <Timer size={11} />
              <span>
                {ui("第")}{' '}{currentRound} / {totalRounds} {ui("轮")}{' '}</span>
            </span>
            <span className="council-compare-meta-item">
              <Users size={11} />
              <span>{participants.length} {ui("方参与")}</span>
            </span>
            {message.councilChair && (
              <span className="council-compare-meta-item">
                <Gavel size={11} />
                <span>{ui("主席")}{' '}{AGENT_LABEL[message.councilChair]}</span>
              </span>
            )}
          </div>

          <div className="council-compare-participants" aria-label={ui("Council 参与方")}>
            {participants.map((agent) => (
              <span
                key={agent}
                className={`council-compare-participant council-compare-participant--${agent}${
                  message.councilChair === agent ? ' council-compare-participant--chair' : ''
                }`}
              >
                <AgentIcon agent={agent} size={12} />
                <span className="council-compare-participant-name">{AGENT_LABEL[agent]}</span>
                {message.councilChair === agent && (
                  <span className="council-compare-participant-role">{ui("主席")}</span>
                )}
              </span>
            ))}
            {participants.length === 0 && (
              <span className="council-compare-participants-empty">{ui("参与方未记录")}</span>
            )}
          </div>

          <div
            className="council-compare-filters"
            role="group"
            aria-label={ui("按轮次筛选 Council 内容")}
          >
            {ROUND_FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                className={`council-compare-filter${
                  roundFilter === filter.id ? ' council-compare-filter--active' : ''
                }`}
                aria-pressed={roundFilter === filter.id}
                onClick={() => setRoundFilter(filter.id)}
              >
                {filter.label}
              </button>
            ))}
          </div>
        </header>

        <div className="council-compare-body">
          {roundFilter !== 'verdict' &&
            (cards.length > 0 ? (
              <div className="council-compare-grid">
                {cards.map((card) => (
                  <section
                    key={card.agent}
                    className={`council-compare-card council-compare-card--${card.agent}`}
                    data-agent={card.agent}
                    aria-label={`${AGENT_LABEL[card.agent]} 的 Council 条目`}
                  >
                    <div className="council-compare-card-head">
                      <div
                        className={`council-compare-agent council-compare-agent--${card.agent}`}
                      >
                        <span className="council-compare-agent-icon">
                          <AgentIcon agent={card.agent} size={16} />
                        </span>
                        <span className="council-compare-agent-info">
                          <span className="council-compare-agent-name">
                            {AGENT_LABEL[card.agent]}
                          </span>
                          <span className="council-compare-agent-count">
                            {card.entries.length} {ui("条发言")}{' '}</span>
                        </span>
                      </div>
                      {message.councilChair === card.agent && (
                        <span className="council-compare-chair-badge">
                          <Gavel size={10} />
                          <span>{ui("主席")}</span>
                        </span>
                      )}
                    </div>

                    <div className="council-compare-card-body">
                      {card.entries.map((entry) => (
                        <CouncilCompareEntry
                          key={entry.id}
                          entry={entry}
                          accepted={entryAccepted(entry)}
                          onToggle={toggleEntry}
                        />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : (
              <div className="council-compare-empty" role="status">
                <Waypoints size={18} />
                <span>{filterEmptyText(roundFilter)}</span>
              </div>
            ))}

          {roundFilter === 'verdict' && !hasVerdict && (
            <div className="council-compare-empty" role="status">
              <Gavel size={18} />
              <span>{ui("主席尚未产出定稿。")}</span>
            </div>
          )}

          {hasVerdict && (
            <section
              className={`council-compare-verdict${
                roundFilter === 'verdict' ? ' council-compare-verdict--focused' : ''
              }`}
              aria-label={ui("主席定稿")}
            >
              <div className="council-compare-verdict-head">
                <div className="council-compare-verdict-title">
                  <span className="council-compare-verdict-icon">
                    <Gavel size={15} />
                  </span>
                  <span className="council-compare-verdict-heading">
                    <span className="council-compare-verdict-name">{ui("主席定稿")}</span>
                    <span className="council-compare-verdict-sub">
                      {message.councilChair
                        ? `由 ${AGENT_LABEL[message.councilChair]} 裁决`
                        : 'Council 主席裁决'}
                      {message.status ? ` · ${STATUS_LABEL[message.status]}` : ''}
                    </span>
                  </span>
                </div>
                <label
                  className={`council-compare-toggle${
                    chairAccepted ? ' council-compare-toggle--checked' : ''
                  }`}
                  title={ui("勾选后主席定稿将作为移交的最高优先级基线")}
                >
                  <input
                    type="checkbox"
                    className="council-compare-checkbox"
                    checked={chairAccepted}
                    onChange={toggleChair}
                    aria-label={ui("采纳主席定稿")}
                  />
                  <span className="council-compare-toggle-text">{ui("采纳主席定稿")}</span>
                </label>
              </div>
              <div className="council-compare-markdown council-compare-verdict-markdown markdown-body">
                <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={markdownUrlTransform}>{message.text}</ReactMarkdown>
              </div>
            </section>
          )}
        </div>

        <footer className="council-compare-footer">
          <div className="council-compare-footer-summary">
            <span className="council-compare-footer-title">
              <Sparkles size={12} />
              <span>{ui("结构化移交")}</span>
            </span>
            <span className="council-compare-footer-note">
              {ui("采纳")}{' '}{chairAccepted ? ui("主席定稿") : '0 项定稿'} · {acceptedEntries.length} {ui("条参与方结论 · 保留约束")}{' '}{excludedEntries.length} {ui("条")}{' '}</span>
          </div>

          <div className="council-compare-footer-controls">
            <div className="council-compare-target">
              <span className="council-compare-footer-label">{ui("目标主控")}</span>
              <div
                className="council-compare-target-options"
                role="group"
                aria-label={ui("选择移交主控引擎")}
              >
                {AGENTS.map((agent) => (
                  <button
                    key={agent}
                    type="button"
                    className={`council-compare-target-btn council-compare-target-btn--${agent}${
                      targetAgent === agent ? ' council-compare-target-btn--active' : ''
                    }`}
                    aria-pressed={targetAgent === agent}
                    onClick={() => setTargetAgent(agent)}
                    title={`移交至 ${AGENT_LABEL[agent]}`}
                  >
                    <AgentIcon agent={agent} size={12} />
                    <span>{AGENT_LABEL[agent]}</span>
                  </button>
                ))}
              </div>
            </div>

            <input
              type="text"
              className="council-compare-instruction"
              value={extraInstruction}
              onChange={(event) => setExtraInstruction(event.target.value)}
              placeholder={ui("补充执行约束或人工拍板说明…")}
              aria-label={ui("补充执行约束或人工拍板说明")}
            />

            <button type="button" className="council-compare-handoff" onClick={handleHandoff}>
              <ArrowRight size={13} />
              <span>{ui("结构化移交至主控执行")}</span>
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
};
