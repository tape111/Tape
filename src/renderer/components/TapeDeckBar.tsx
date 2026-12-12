import { displayedWorker } from '../../shared/provider-notice';
import { AGENT_LABELS as AGENT_DISPLAY } from '../../shared/agents';
import { useUiCopy } from "../utils/locale";
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { markdownUrlTransform } from '../utils/markdown';
import { runtimeTitle } from '../utils/runtime-label';
import { ThinkingDisclosure } from './ThinkingDisclosure';
import { buildMarkdownComponents } from './ChatTimeline';
import { setTracksLayout, type TracksLayout } from './WorkbenchPane';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Disc3,
  Grid2X2,
  Loader2,
  RotateCcw,
  Rows2,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import type {
  AgentId,
  ChatMessage,
  ChatSession,
  CouncilEntry,
  FailureKind,
  LeadSubtask,
  ModelEffortMetadata,
  QueuedPromptItem,
  TokenUsage,
  ToolEventItem,
} from '../../shared/types';
import { computeCacheHitStats } from '../../shared/model-windows';
import { AGENT_META, AgentIcon } from './AgentIcon';
import { TaskSignal, trackSignal, resultLabel, queueLabel, trackCounts } from './TaskSignal';
import type { ApprovalRequest } from '../../shared/types';

export interface TapeDeckBarProps {
  session: ChatSession | null;
  approvals?: readonly ApprovalRequest[];
  open: boolean;
  focusedTrackId?: string | null;
  queuedPrompts: QueuedPromptItem[];
  detailContainer?: HTMLElement | null;
  onOpenFile: (path: string) => void;
  onSendQueuedPrompt: (id: string) => Promise<void> | void;
  onSteerQueuedPrompt?: (id: string) => Promise<void> | void;
  onOpenTracks?: (target: { kind: 'tracks'; sessionId: string; messageId?: string; activeSubTrackId?: string }) => void;
  onToggleOpen: () => void;
  onFocusTrack: (trackId: string | null) => void;
  onRemoveQueuedPrompt: (id: string) => void;
  onEditQueuedPrompt?: (id: string, text: string) => Promise<void>;
  onMoveQueuedPrompt?: (id: string, delta: number) => Promise<void>;
  onCancelJob: (jobId: string) => void;
  onCancelLeadRun: (messageId: string) => void;
  onCancelCouncilRun: (messageId: string) => void;
  onRetryLeadSubtask: (messageId: string, subtaskId: string) => void;
  onRetryCouncilEntry: (messageId: string, entryId: string, mode: 'original' | 'current') => void;
  onPromoteToLead: (text: string) => void;
  onStopAll: () => void;
}

type TrackStatus = LeadSubtask['status'];
type TakeMode = 'lead' | 'council' | 'direct';
type CacheTier = 'high' | 'mid' | 'low' | 'none';

interface TapeLane extends ModelEffortMetadata {
  id: string;
  takeId: string;
  messageId: string;
  agent: AgentId;
  mode: TakeMode;
  isMain: boolean;
  roleLabel: string;
  title: string;
  badge?: string;
  badgeTone?: string;
  access?: 'read' | 'write';
  status: TrackStatus;
  text: string;
  thinking?: string;
  attempts?: LeadSubtask['attempts'];
  toolEvents: ToolEventItem[];
  usage?: TokenUsage;
  error?: string;
  failureKind?: FailureKind;
  artifactPath?: string;
  writeScopes?: string[];
  dependsOn?: string[];
  queueReason?: string;
  outcome?: LeadSubtask['outcome'];
  jobId?: string;
  createdAt: string;
  startedAt?: string;
  durationMs?: number;
  finishedAt?: string;
  round: number;
  maxRounds?: number;
  retryable: boolean;
}

interface TapeTake {
  id: string;
  message: ChatMessage;
  mode: TakeMode;
  status: TrackStatus;
  createdAt: string;
  round: number;
  maxRounds?: number;
  mainLane: TapeLane;
  lanes: TapeLane[];
  live: boolean;
}

interface LaneRoundGroup {
  round: number;
  maxRounds?: number;
  lanes: TapeLane[];
}

interface CacheBadgeInfo {
  label: string;
  tier: CacheTier;
  title: string;
}

const EMPTY_MESSAGES: ChatMessage[] = [];
const CLOCK_INTERVAL_MS = 1000;

/** User-facing engine labels: `anti` must always read Antigravity, never "Anti". */

const MODE_LABEL: Record<TakeMode, string> = {
  lead: '统筹 · 多轨',
  council: '议会 · 合议',
  direct: '直聊 · 单轨',
};

const STATUS_LABEL: Record<TrackStatus, string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  canceled: '已中止',
  rate_limited: '限流中',
};

const TOOL_STATUS_LABEL: Record<'running' | 'done' | 'error', string> = {
  running: '执行中',
  done: '完成',
  error: '异常',
};

const COUNCIL_STANCE_LABEL: Record<CouncilEntry['stance'], string> = {
  propose: '提案',
  approve: '赞同',
  amend: '修订',
  object: '反对',
};

const FAILURE_LABEL: Record<FailureKind, string> = {
  spawn_error: '启动失败',
  approval_blocked: '审批被拦截',
  rate_limited: '触发限流',
  empty_output_exit_0: '退出码 0 但无输出',
  lock_conflict: '写锁冲突',
  canceled: '已取消',
  unknown: '未知原因',
};

/** Human labels for the reasoning-effort values the engines actually emit. */
const EFFORT_LABEL: Record<string, string> = {
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
};

function parseTime(iso: string): number {
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? 0 : ts;
}

function formatElapsed(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (safe < 60_000) return `${(safe / 1000).toFixed(1)}s`;
  const minutes = Math.floor(safe / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return formatElapsed(ms);
}


function formatEffort(effort?: string): string {
  const raw = effort?.trim();
  if (!raw) return '';
  return EFFORT_LABEL[raw.toLowerCase()] ?? raw;
}

function trackLabel(lane: TapeLane, trackNo: number): string {
  if (lane.isMain) return `MST · ${AGENT_DISPLAY[lane.agent]}`;
  const no = trackNo > 0 ? String(trackNo).padStart(2, '0') : '--';
  return `TRK ${no} · ${AGENT_DISPLAY[lane.agent]}`;
}

function formatStamp(iso: string): string {
  const ts = parseTime(iso);
  if (ts <= 0) return '';
  const date = new Date(ts);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hour}:${minute}`;
}

function previewText(text: string, max = 96): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function isRetryableStatus(status: TrackStatus): boolean {
  return status === 'failed' || status === 'canceled' || status === 'rate_limited';
}

function latestToolEvent(tools: ToolEventItem[]): ToolEventItem | undefined {
  for (let index = tools.length - 1; index >= 0; index -= 1) {
    if ((tools[index].status ?? 'done') === 'running') return tools[index];
  }
  return tools[tools.length - 1];
}

function laneActionText(lane: TapeLane, ui: ReturnType<typeof useUiCopy>): string {
  if (lane.status === 'queued') {
    return queueLabel(lane.queueReason, ui);
  }
  const tool = latestToolEvent(lane.toolEvents);
  if (tool) {
    const detail = tool.detail?.trim() ?? '';
    return detail ? `${tool.label} · ${previewText(detail, 42)}` : tool.label;
  }
  if (lane.status === 'running') return ui('执行中…');
  if (lane.error) return previewText(lane.error, 48);
  return resultLabel(lane.outcome, STATUS_LABEL[lane.status]);
}

function laneElapsedMs(lane: TapeLane, now: number): number {
  const started = parseTime(lane.status === 'queued' ? lane.createdAt : lane.startedAt ?? lane.createdAt);
  if (lane.status === 'running' || lane.status === 'queued') {
    return started > 0 ? Math.max(0, now - started) : 0;
  }
  if (typeof lane.durationMs === 'number' && lane.durationMs > 0) return lane.durationMs;
  const finished = lane.finishedAt ? parseTime(lane.finishedAt) : 0;
  if (started > 0 && finished > started) return finished - started;
  return 0;
}

function cacheBadge(usage?: TokenUsage): CacheBadgeInfo | null {
  if (!usage) return null;
  const stats = computeCacheHitStats(usage);
  if (stats.hitRatePct === null) return null;
  return {
    label: `缓存 ${stats.hitRatePct}%`,
    tier: stats.tier,
    title: `缓存命中 ${stats.hitRatePct}%（缓存 ${stats.cachedTokens.toLocaleString()} / 输入 ${stats.inputTokens.toLocaleString()}）`,
  };
}

function tokenUsageParts(usage?: TokenUsage): string[] {
  if (!usage) return [];
  const parts: string[] = [];
  if (typeof usage.inputTokens === 'number') {
    parts.push(`输入 ${usage.inputTokens.toLocaleString()}`);
  }
  if (typeof usage.cachedInputTokens === 'number') {
    parts.push(`缓存 ${usage.cachedInputTokens.toLocaleString()}`);
  }
  if (typeof usage.outputTokens === 'number') {
    parts.push(`输出 ${usage.outputTokens.toLocaleString()}`);
  }
  if (typeof usage.totalTokens === 'number') {
    parts.push(`总计 ${usage.totalTokens.toLocaleString()}`);
  }
  return parts;
}

function councilEntryTitle(entry: CouncilEntry): string {
  const flat = entry.text.replace(/\s+/g, ' ').trim();
  if (flat) return flat.length > 64 ? `${flat.slice(0, 64)}…` : flat;
  return `第 ${entry.round} 轮${entry.phase === 'propose' ? '提案' : '质询'} · 待输出`;
}

function groupLanesByRound(lanes: TapeLane[]): LaneRoundGroup[] {
  const map = new Map<number, TapeLane[]>();
  for (const lane of lanes) {
    const round = lane.round > 0 ? lane.round : 1;
    const bucket = map.get(round);
    if (bucket) bucket.push(lane);
    else map.set(round, [lane]);
  }
  return [...map.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([round, group]) => {
      const withMax = group.find((lane) => typeof lane.maxRounds === 'number');
      return {
        round,
        maxRounds: withMax?.maxRounds,
        lanes: group,
      };
    });
}

function takeOptionLabel(take: TapeTake, ui: ReturnType<typeof useUiCopy>): string {
  const stamp = formatStamp(take.createdAt);
  const suffix = stamp ? ` · ${stamp}` : '';
  return `${ui(MODE_LABEL[take.mode])} · ${ui(STATUS_LABEL[take.status])}${suffix}`;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active]);

  return now;
}

const LaneStatusGlyph: React.FC<{ status: TrackStatus; size?: number }> = ({
  status,
  size = 12,
}) => {
  if (status === 'running') {
    return <Loader2 size={size} className="tape-deck-spin" aria-hidden="true" />;
  }
  if (status === 'completed') return <CheckCircle2 size={size} aria-hidden="true" />;
  if (status === 'failed' || status === 'rate_limited') {
    return <AlertTriangle size={size} aria-hidden="true" />;
  }
  if (status === 'queued') return <Clock size={size} aria-hidden="true" />;
  return <X size={size} aria-hidden="true" />;
};

/**
 * Compact cassette-deck face: two toothed reels behind a tape window, plus a
 * REC / READY lamp. The whole viz is decorative; status text elsewhere carries
 * the accessible meaning.
 */
const TapeCassetteViz: React.FC<{
  spinning: boolean;
  live: boolean;
  compact?: boolean;
}> = ({ spinning, live, compact = false }) => (
  <span
    className={`tape-cassette-viz${spinning ? ' is-spinning' : ''}${
      live ? ' is-live' : ' is-idle'
    }${compact ? ' is-compact' : ''}`}
    title={live ? '磁带录制中' : '磁带待命'}
    aria-hidden="true"
  >
    <svg
      viewBox="0 0 76 46"
      width={compact ? 58 : 64}
      height={compact ? 35 : 39}
      role="presentation"
      focusable="false"
    >
      <rect className="tape-cassette-shell" x="2" y="3" width="72" height="40" rx="6" />
      <rect className="tape-cassette-label" x="10" y="8" width="56" height="11" rx="2" />
      <path className="tape-cassette-label-line" d="M14 13.5h18M38 13.5h14" />

      <g className={`tape-reel tape-reel-left${spinning ? ' is-spinning' : ''}`}>
        <circle className="tape-reel-disc" cx="23" cy="27" r="10" />
        <circle className="tape-reel-tooth" cx="29.5" cy="27" r="1.7" />
        <circle className="tape-reel-tooth" cx="19.75" cy="32.63" r="1.7" />
        <circle className="tape-reel-tooth" cx="19.75" cy="21.37" r="1.7" />
        <circle className="tape-reel-hub" cx="23" cy="27" r="2.3" />
      </g>

      <g className={`tape-reel tape-reel-right${spinning ? ' is-spinning' : ''}`}>
        <circle className="tape-reel-disc" cx="53" cy="27" r="10" />
        <circle className="tape-reel-tooth" cx="59.5" cy="27" r="1.7" />
        <circle className="tape-reel-tooth" cx="49.75" cy="32.63" r="1.7" />
        <circle className="tape-reel-tooth" cx="49.75" cy="21.37" r="1.7" />
        <circle className="tape-reel-hub" cx="53" cy="27" r="2.3" />
      </g>

      <rect className="tape-cassette-window" x="33" y="20" width="10" height="9" rx="1.5" />
      <path className="tape-cassette-head" d="M26 38h24l-3 5H29z" />
    </svg>

  </span>
);

const TapeModelPill: React.FC<ModelEffortMetadata & { compact?: boolean }> = ({ compact = false, ...value }) => {
  const ui = useUiCopy();
  const { model, effort } = value;
  const modelLabel = model?.trim() ?? '';
  const effortLabel = formatEffort(effort);
  if (!modelLabel && !effortLabel) return null;
  const title = runtimeTitle(value);
  return (
    <span className={`tape-model-pill${compact ? ' is-compact' : ''}`} title={title}>
      <span className="tape-model-pill-model">{modelLabel || ui("默认模型")}</span>
      {effortLabel && (
        <>
          <span className="tape-model-pill-sep" aria-hidden="true">
            ·
          </span>
          <span className="tape-model-pill-effort">{effortLabel}</span>
        </>
      )}
    </span>
  );
};

/** Markdown is the expensive node; memoize it so the 1s transport clock cannot re-parse output. */
const TapeMarkdown = React.memo(({ text, onOpenFile }: { text: string; onOpenFile: (path: string) => void }) => {
  const ui = useUiCopy();
  const components = useMemo(() => buildMarkdownComponents(onOpenFile, undefined, undefined, undefined, ui), [onOpenFile, ui]);
  return <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={markdownUrlTransform} components={components}>{text}</ReactMarkdown>;
});
TapeMarkdown.displayName = 'TapeMarkdown';

const TapeLaneRow: React.FC<{
  lane: TapeLane;
  trackNo: number;
  now: number;
  onOpenLane: (lane: TapeLane) => void;
  onStopLane: (lane: TapeLane) => void;
  onRetryLane: (lane: TapeLane) => void;
}> = ({ lane, trackNo, now, onOpenLane, onStopLane, onRetryLane }) => {
  const ui = useUiCopy();
  const action = ui(laneActionText(lane, ui));
  const duration = formatDuration(laneElapsedMs(lane, now));
  const cache = cacheBadge(lane.usage);
  const canStop =
    lane.status === 'running' && (Boolean(lane.jobId) || lane.isMain);
  const canRetry = !lane.isMain && lane.retryable;
  const statusLabel = ui(resultLabel(lane.outcome, STATUS_LABEL[lane.status]));
  const trackId = trackLabel(lane, trackNo);
  const dependencyLabel = lane.dependsOn?.length ? (lane.status === 'queued' ? '等待前置' : '承接前置') : '';

  return (
    <div
      className={`tape-deck-lane tape-track-chip agent-${lane.agent} status-${lane.status}${
        lane.isMain ? ' is-main' : ' is-sub'
      }`}
      data-agent={lane.agent}
      data-track-no={trackNo > 0 ? trackNo : undefined}
      style={{ '--track-accent': AGENT_META[lane.agent].colorVar } as React.CSSProperties}
    >
      <span className="tape-track-topline" aria-hidden="true" />

      <span
        className="tape-deck-stripe"
        style={{ background: AGENT_META[lane.agent].colorVar }}
        aria-hidden="true"
      />

      {lane.status === 'running' && <span className="tape-track-flow" aria-hidden="true" />}

      <button
        type="button"
        className="tape-deck-lane-main"
        onClick={() => onOpenLane(lane)}
        title={`${lane.title} · ${statusLabel} · ${action}`}
        aria-label={ui("查看 {0} {1}：{2}（{3}）", AGENT_DISPLAY[lane.agent], ui(lane.roleLabel), lane.title, statusLabel)}
      >
        <span className={`tape-deck-lane-status is-${lane.status}`} aria-hidden="true">
          <LaneStatusGlyph status={lane.status} size={12} />
        </span>

        <span
          className="tape-deck-lane-icon"
          style={{ color: AGENT_META[lane.agent].colorVar }}
          aria-hidden="true"
        >
          <AgentIcon agent={lane.agent} size={12} />
        </span>

        <span className="tape-track-id" title={trackId}>
          {trackId}
        </span>

        {dependencyLabel && (
          <span
            className={`tape-deck-dep${lane.status === 'queued' ? ' is-waiting' : ''}`}
            title={ui("依赖 {0}", lane.dependsOn?.join(', '))}
            style={{ flexShrink: 0, padding: '0 4px', border: '1px solid var(--border-hairline)', borderRadius: 4,
              color: lane.status === 'queued' ? 'var(--warn)' : 'var(--text-muted)', fontSize: 9.5, lineHeight: '16px' }}
          >
            {ui(dependencyLabel)}
          </span>
        )}

        <span className={`tape-deck-lane-role${lane.isMain ? ' is-main' : ''}`}>
          {ui(lane.roleLabel)}
        </span>

        <span className="tape-deck-lane-title" title={lane.title}>
          {lane.title}
        </span>

        {lane.badge && (
          <span className={`tape-deck-badge is-${lane.badgeTone ?? 'default'}`}>
            {lane.badge}
          </span>
        )}

        <TapeModelPill {...lane} compact />

        <span className="tape-deck-lane-action" title={action}>
          <Terminal size={11} aria-hidden="true" />
          <span>{action}</span>
        </span>

        {duration && (
          <span className="tape-deck-lane-duration" title={ui("耗时 {0}", duration)}>
            {duration}
          </span>
        )}

        {cache && (
          <span className={`tape-deck-cache is-${cache.tier}`} title={cache.title}>
            {cache.label}
          </span>
        )}
      </button>

      {(canRetry || canStop) && (
        <div className="tape-deck-lane-actions">
          {canRetry && (
            <button
              type="button"
              className="tape-deck-retry"
              onClick={() => onRetryLane(lane)}
              title={ui("仅重试这条轨道")}
              aria-label={ui("重试 {0}", lane.title)}
            >
              <RotateCcw size={11} aria-hidden="true" />
            </button>
          )}
          {canStop && (
            <button
              type="button"
              className="tape-deck-lane-stop"
              onClick={() => onStopLane(lane)}
              title={ui("停止这条轨道")}
              aria-label={ui("停止 {0}", lane.title)}
            >
              <Square size={9} fill="currentColor" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};

const TapeTrackDetail: React.FC<{
  take: TapeTake;
  lane: TapeLane;
  now: number;
  onOpenFile: (path: string) => void;
  onStopLane: (lane: TapeLane) => void;
  onRetryLane: (lane: TapeLane, mode?: 'original' | 'current') => void;
  onPromote: (text: string) => void;
}> = ({ take, lane, now, onOpenFile, onStopLane, onRetryLane, onPromote }) => {
  const ui = useUiCopy();
  const running = lane.status === 'running';
  const duration = formatDuration(laneElapsedMs(lane, now));
  const usageParts = tokenUsageParts(lane.usage);
  const cache = cacheBadge(lane.usage);
  const canStop = running && (Boolean(lane.jobId) || lane.isMain);
  const canRetry = !lane.isMain && lane.retryable;
  const outputText = lane.text.trim();
  const dependsOn = lane.dependsOn ?? [];
  return (
      <section
        className={`tape-deck-modal tape-track-detail agent-${lane.agent} status-${lane.status}`}
        aria-label={ui("{0} {1}轨道详情：{2}", AGENT_DISPLAY[lane.agent], ui(lane.roleLabel), lane.title)}
      >
        <header className="tape-deck-modal-head">
          <span className="tape-deck-modal-reel" aria-hidden="true">
            <Disc3
              size={16}
              className={`tape-deck-reel${running ? ' is-spinning' : ''}`}
            />
          </span>

          <span
            className="tape-deck-modal-agent"
            style={{ color: AGENT_META[lane.agent].colorVar }}
          >
            <AgentIcon agent={lane.agent} size={13} />
            <span>{AGENT_DISPLAY[lane.agent]}</span>
          </span>

          <TapeModelPill {...lane} />

          <span className={`tape-deck-modal-status is-${lane.status}`}>
            <LaneStatusGlyph status={lane.status} size={12} />
            <span>{ui(resultLabel(lane.outcome, STATUS_LABEL[lane.status]))}</span>
          </span>

          <span className="tape-deck-modal-role">{ui(lane.roleLabel)}</span>

          <span className="tape-deck-modal-title" title={lane.title}>
            {lane.title}
          </span>

        </header>

        <div className="tape-deck-modal-meta">
          <span className="tape-deck-modal-mode">{ui(MODE_LABEL[take.mode])}</span>
          <span className="tape-deck-modal-meta-item">
            {ui("第")}{' '}{lane.round}
            {lane.maxRounds ? `/${lane.maxRounds}` : ''} {ui("轮")}{' '}</span>
          {lane.access && (
            <span className={`tape-deck-modal-access is-${lane.access}`}>
              {lane.access === 'read' ? ui("只读") : ui("可写")}
            </span>
          )}
          {dependsOn.length > 0 && (
            <span className={`tape-deck-modal-dep${lane.status === 'queued' ? ' is-waiting' : ''}`}
              title={ui("依赖 {0}", dependsOn.join(', '))}
              style={{ padding: '1px 6px', borderRadius: 999, border: '1px solid var(--border-hairline)',
                color: lane.status === 'queued' ? 'var(--warn)' : 'var(--text-secondary)', background: 'var(--bg-surface)' }}>
              {lane.status === 'queued' ? ui("等待前置") : ui("承接前置")} · {dependsOn.length}
            </span>
          )}
          {duration && (
            <span className="tape-deck-modal-meta-item">
              <Clock size={11} aria-hidden="true" />
              <span>{duration}</span>
            </span>
          )}
          {cache && (
            <span className={`tape-deck-cache is-${cache.tier}`} title={cache.title}>
              {cache.label}
            </span>
          )}
        </div>

        {(lane.error || lane.failureKind) && (
          <div
            className={`tape-deck-modal-error${
              lane.status === 'canceled' ? ' is-canceled' : ''
            }`}
          >
            <AlertTriangle size={13} aria-hidden="true" />
            <span className="tape-deck-modal-error-text">
              {lane.error ?? ui(resultLabel(lane.outcome, STATUS_LABEL[lane.status]))}
            </span>
            {lane.failureKind && (
              <code className="tape-deck-modal-failure">
                {ui(FAILURE_LABEL[lane.failureKind] ?? "未知原因")}
              </code>
            )}
          </div>
        )}

        {lane.artifactPath && (
          <div className="tape-deck-modal-artifact">
            <span className="tape-deck-modal-meta-label">{ui("产物")}</span>
            <button type="button" className="workbench-path-link" title={lane.artifactPath} onClick={() => onOpenFile(lane.artifactPath!)}>{lane.artifactPath}</button>
          </div>
        )}

        {lane.writeScopes && lane.writeScopes.length > 0 && (
          <div className="tape-deck-modal-scopes">
            <span className="tape-deck-modal-meta-label">{ui("可写范围")}</span>
            {lane.writeScopes.map((scope, index) => (
              <code key={`${scope}-${index}`}>{scope}</code>
            ))}
          </div>
        )}

        {usageParts.length > 0 && (
          <div className="tape-deck-modal-usage">
            {usageParts.map((part) => (
              <span className="tape-deck-modal-meta-item" key={part}>
                {part}
              </span>
            ))}
          </div>
        )}

        <div className="tape-deck-modal-body">
          <section className="tape-deck-modal-section">
            <div className="tape-deck-modal-section-head">
              <span className="tape-deck-modal-section-title">
                <Terminal size={12} aria-hidden="true" />
                <span>{running ? ui("实时输出") : ui("轨道输出")}</span>
              </span>
            </div>
            <div className="tape-deck-modal-output markdown-body">
              {outputText ? (
                <TapeMarkdown text={lane.text} onOpenFile={onOpenFile} />
              ) : (
                <span className="tape-deck-modal-empty">
                  {running ? ui("等待输出…") : ui("暂无输出")}
                </span>
              )}
            </div>
          </section>

          <ThinkingDisclosure thinking={lane.thinking} thinkingTokens={lane.usage?.thinkingTokens} running={running} />
          {!!lane.attempts?.length && <details className="tape-deck-modal-tools">
            <summary>{ui("历史尝试 ·")}{' '}{lane.attempts.length}</summary>
            {lane.attempts.map((attempt) => <div key={attempt.attemptNo} className="tape-track-attempt">
              <span>{ui("第")}{' '}{attempt.attemptNo} {ui("次 ·")}{' '}{ui(resultLabel(attempt.outcome, STATUS_LABEL[attempt.status]))}</span>
              <TapeModelPill {...attempt} compact />
              {attempt.error && <p>{attempt.error}</p>}
              <ThinkingDisclosure thinking={attempt.thinking} thinkingTokens={attempt.usage?.thinkingTokens} running={false} />
            </div>)}
          </details>}

          {lane.toolEvents.length > 0 && (
            <details className="tape-deck-modal-tools">
              <summary className="tape-deck-modal-tools-head">
                <Terminal size={12} aria-hidden="true" />
                <span>{ui("工具时间线 ·")}{' '}{lane.toolEvents.length}</span>
                <ChevronDown size={12} aria-hidden="true" />
              </summary>
              <ol className="tape-deck-modal-tool-list">
                {lane.toolEvents.map((tool) => {
                  const toolStatus = tool.status ?? 'done';
                  return (
                    <li
                      className={`tape-deck-modal-tool is-${toolStatus}`}
                      key={tool.id}
                    >
                      <span className="tape-deck-modal-tool-dot" aria-hidden="true" />
                      <div className="tape-deck-modal-tool-body">
                        <div className="tape-deck-modal-tool-head">
                          <span className="tape-deck-modal-tool-label">
                            {tool.label}
                          </span>
                          <span className={`tape-deck-modal-tool-state is-${toolStatus}`}>
                            {ui(TOOL_STATUS_LABEL[toolStatus])}
                          </span>
                        </div>
                        {tool.detail && (
                          <div className="tape-deck-modal-tool-detail">
                            {tool.detail}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </details>
          )}
        </div>

        <footer className="tape-deck-modal-actions">
          {canRetry && (
            <button
              type="button"
              className="tape-deck-modal-retry"
              onClick={() => onRetryLane(lane)}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>{lane.mode === 'council' ? ui("按原上下文重试") : ui("重试此轨")}</span>
            </button>
          )}
          {canRetry && lane.mode === 'council' && <button type="button" className="tape-deck-modal-retry" onClick={() => onRetryLane(lane, 'current')}>{ui("按当前上下文重试")}</button>}

          {canStop && (
            <button
              type="button"
              className="tape-deck-modal-stop"
              onClick={() => onStopLane(lane)}
            >
              <Square size={10} fill="currentColor" aria-hidden="true" />
              <span>{ui("停止")}</span>
            </button>
          )}

          <button
            type="button"
            className="tape-deck-modal-promote"
            onClick={() => onPromote(lane.text)}
            disabled={!outputText}
            title={ui("把该轨输出交给统筹主轨拆解落地")}
          >
            <ArrowUpRight size={12} aria-hidden="true" />
            <span>{ui("转交统筹")}</span>
          </button>

        </footer>
      </section>
  );
};

export const TapeDeckBar: React.FC<TapeDeckBarProps> = ({
  session,
  approvals,
  open,
  focusedTrackId,
  queuedPrompts,
  detailContainer,
  onOpenFile,
  onSendQueuedPrompt,
  onSteerQueuedPrompt,
  onOpenTracks,
  onToggleOpen,
  onFocusTrack,
  onRemoveQueuedPrompt,
  onEditQueuedPrompt,
  onMoveQueuedPrompt,
  onCancelJob,
  onCancelLeadRun,
  onCancelCouncilRun,
  onRetryLeadSubtask,
  onRetryCouncilEntry,
  onPromoteToLead,
  onStopAll,
}) => {
  const ui = useUiCopy();
  const messages = session?.messages ?? EMPTY_MESSAGES;
  const fallbackAgent: AgentId = session?.activeAgent ?? 'anti';
  const [selectedTakeId, setSelectedTakeId] = useState<string | null>(null);
  const [pendingQueueAction, setPendingQueueAction] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<{ sessionId?: string; message: string } | null>(null);
  const sessionId = session?.id;
  const [queueEdit, setQueueEdit] = useState<{ sessionId?: string; id: string; text: string } | null>(null);
  const cachedTakes = useMemo(() => new WeakMap<ChatMessage, TapeTake>(), [fallbackAgent, sessionId]);

  const takes = useMemo<TapeTake[]>(() => {
    const result: TapeTake[] = [];

    for (const message of messages) {
      if (message.role !== 'assistant') continue;

      const mode: TakeMode =
        message.mode === 'lead'
          ? 'lead'
          : message.mode === 'council'
            ? 'council'
            : 'direct';
      const status: TrackStatus = message.status ?? 'completed';
      const isMulti = mode !== 'direct';

      // Direct takes matter only while live; completed direct turns stay in the timeline.
      if (!isMulti && status !== 'running' && message.id !== focusedTrackId) continue;
      const cached = cachedTakes.get(message);
      if (cached) {
        result.push(cached);
        continue;
      }

      const lanes: TapeLane[] = [];

      if (mode === 'lead') {
        const subtasks = (message.subtasks ?? []).map(displayedWorker).sort(
          (left, right) => parseTime(left.createdAt) - parseTime(right.createdAt),
        );
        for (const subtask of subtasks) {
          const isWrite = subtask.access === 'write';
          lanes.push({
            id: subtask.id,
            takeId: message.id,
            messageId: message.id,
            agent: subtask.agent,
            mode,
            isMain: false,
            roleLabel: subtask.kind === 'review' ? '只读评审' : '子任务',
            title: subtask.title.trim() || '未命名子任务',
            badge: isWrite ? '写' : '读',
            badgeTone: isWrite ? 'write' : 'read',
            access: subtask.access,
            status: subtask.status,
            text: subtask.text,
            thinking: subtask.thinking,
            model: subtask.model,
            effort: subtask.effort,
            modelSource: subtask.modelSource,
            effortSource: subtask.effortSource,
            requestedModel: subtask.requestedModel ?? message.models?.[subtask.agent],
            requestedEffort: subtask.requestedEffort,
            attempts: subtask.attempts,
            toolEvents: subtask.toolEvents ?? [],
            usage: subtask.usage,
            error: subtask.error,
            failureKind: subtask.failureKind,
            artifactPath: subtask.artifactPath,
            writeScopes: subtask.writeScopes,
            dependsOn: subtask.dependsOn,
            queueReason: subtask.queueReason,
            outcome: subtask.outcome,
            jobId: subtask.jobId,
            createdAt: subtask.createdAt,
            startedAt: subtask.startedAt,
            durationMs: subtask.durationMs,
            finishedAt: subtask.finishedAt,
            round: subtask.round,
            maxRounds: message.leadMaxRounds,
            retryable: isRetryableStatus(subtask.status),
          });
        }
      } else if (mode === 'council') {
        const entries = [...(message.councilEntries ?? [])].sort(
          (left, right) => parseTime(left.createdAt) - parseTime(right.createdAt),
        );
        for (const entry of entries) {
          lanes.push({
            id: entry.id,
            takeId: message.id,
            messageId: message.id,
            agent: entry.agent,
            mode,
            isMain: false,
            roleLabel: entry.phase === 'propose' ? '提案' : '质询',
            title: councilEntryTitle(entry),
            badge: COUNCIL_STANCE_LABEL[entry.stance],
            badgeTone: entry.stance,
            access: 'read',
            status: entry.status,
            text: entry.text,
            thinking: entry.thinking,
            model: entry.model,
            effort: entry.effort,
            modelSource: entry.modelSource,
            effortSource: entry.effortSource,
            requestedModel: entry.requestedModel,
            requestedEffort: entry.requestedEffort,
            attempts: entry.attempts,
            toolEvents: entry.toolEvents ?? [],
            usage: entry.usage,
            error: entry.error,
            failureKind: entry.failureKind,
            artifactPath: entry.artifactPath,
            queueReason: undefined,
            jobId: entry.jobId,
            createdAt: entry.createdAt,
            startedAt: entry.startedAt,
            durationMs: entry.durationMs,
            finishedAt: entry.finishedAt,
            round: entry.round,
            maxRounds: message.councilMaxRounds,
            retryable: isRetryableStatus(entry.status),
          });
        }
      }

      const fallbackRound = lanes.reduce(
        (max, lane) => Math.max(max, lane.round),
        1,
      );
      const round =
        mode === 'lead'
          ? lanes.length ? fallbackRound : message.leadRound ?? fallbackRound
          : mode === 'council'
            ? message.councilRound ?? fallbackRound
            : 1;
      const maxRounds =
        mode === 'lead' ? message.leadMaxRounds : message.councilMaxRounds;
      const mainAgent = message.councilChair ?? message.agent ?? fallbackAgent;

      const mainLane: TapeLane = {
        id: message.id,
        takeId: message.id,
        messageId: message.id,
        agent: mainAgent,
        mode,
        isMain: true,
        roleLabel: mode === 'lead' ? '统筹主轨' : mode === 'council' ? '议会主席' : '主轨',
        title:
          mode === 'lead'
            ? '统筹主轨'
            : mode === 'council'
              ? '议会主席'
              : `${AGENT_DISPLAY[mainAgent]} 直聊`,
        status,
        text: message.text,
        thinking: message.thinking,
        model: message.model,
        effort: message.effort,
        modelSource: message.modelSource,
        effortSource: message.effortSource,
        requestedModel: message.requestedModel,
        requestedEffort: message.requestedEffort,
        toolEvents: message.toolEvents ?? [],
        usage: message.usage,
        error: message.error,
        failureKind: message.failureKind,
        artifactPath: message.artifactPath,
        queueReason: undefined,
        jobId: message.jobId,
        createdAt: message.createdAt,
        durationMs: message.durationMs,
        finishedAt: message.finishedAt,
        round,
        maxRounds,
        retryable: false,
      };

      const live =
        status === 'running' || status === 'queued' ||
        lanes.some(
          (lane) => lane.status === 'running' || lane.status === 'queued',
        );

      const take: TapeTake = {
        id: message.id,
        message,
        mode,
        status,
        createdAt: message.createdAt,
        round,
        maxRounds,
        mainLane,
        lanes,
        live,
      };
      cachedTakes.set(message, take);
      result.push(take);
    }

    return result;
  }, [messages, fallbackAgent, focusedTrackId, cachedTakes]);

  const latestTake = takes.length > 0 ? takes[takes.length - 1] : undefined;
  const activeTake = useMemo(() => {
    for (let index = takes.length - 1; index >= 0; index -= 1) {
      if (takes[index].live) return takes[index];
    }
    return undefined;
  }, [takes]);

  const selectedTake = selectedTakeId
    ? takes.find((take) => take.id === selectedTakeId) ?? activeTake ?? latestTake
    : activeTake ?? latestTake;

  const defaultTakeId = (activeTake ?? latestTake)?.id;
  const hasLive = Boolean(activeTake);
  const roundGroups = useMemo(
    () => groupLanesByRound(selectedTake?.lanes ?? []),
    [selectedTake],
  );

  /** Stable 1-based track numbers in the selected take's dispatch order. */
  const trackNumbers = useMemo(() => {
    const map = new Map<string, number>();
    selectedTake?.lanes.forEach((lane, index) => map.set(lane.id, index + 1));
    return map;
  }, [selectedTake]);

  const laneIndex = useMemo(() => {
    const map = new Map<string, { take: TapeTake; lane: TapeLane }>();
    for (const take of takes) {
      map.set(take.mainLane.id, { take, lane: take.mainLane });
      for (const lane of take.lanes) map.set(lane.id, { take, lane });
    }
    return map;
  }, [takes]);

  const detailEntry = focusedTrackId ? laneIndex.get(focusedTrackId) : undefined;
  const detailTakeId = detailEntry?.take.id;
  const now = useNow(hasLive);

  useEffect(() => {
    if (detailTakeId) setSelectedTakeId(detailTakeId);
  }, [detailTakeId]);

  const handleOpenLane = useCallback((lane: TapeLane) => {
    setSelectedTakeId(lane.takeId);
    if (onOpenTracks && sessionId && lane.mode !== 'direct') {
      onOpenTracks({ kind: 'tracks', sessionId, messageId: lane.messageId, activeSubTrackId: lane.id });
    } else {
      onFocusTrack(lane.id);
    }
  }, [onFocusTrack, onOpenTracks, sessionId]);

  const handleStopLane = useCallback(
    (lane: TapeLane) => {
      if (lane.isMain && lane.mode === 'lead') onCancelLeadRun(lane.messageId);
      else if (lane.isMain && lane.mode === 'council') onCancelCouncilRun(lane.messageId);
      else if (lane.jobId) onCancelJob(lane.jobId);
    },
    [onCancelJob, onCancelCouncilRun, onCancelLeadRun],
  );

  const handleRetryLane = useCallback(
    (lane: TapeLane, mode: 'original' | 'current' = 'original') => {
      if (lane.isMain) return;
      if (lane.mode === 'lead') onRetryLeadSubtask(lane.messageId, lane.id);
      else if (lane.mode === 'council') onRetryCouncilEntry(lane.messageId, lane.id, mode);
    },
    [onRetryCouncilEntry, onRetryLeadSubtask],
  );

  const stripTake = activeTake;
  const showLegacyDeck = open && !onOpenTracks;
  const multiTake = stripTake && stripTake.mode !== 'direct' ? stripTake
    : selectedTake && selectedTake.mode !== 'direct' ? selectedTake
    : [...takes].reverse().find((take) => take.mode !== 'direct');
  const showStrip = !showLegacyDeck && Boolean(stripTake || (multiTake && onOpenTracks));
  const matchesChild = (lane: TapeLane, request: ApprovalRequest) =>
    request.taskId === lane.id || Boolean(lane.jobId && request.jobId === lane.jobId);
  const laneSignal = (lane: TapeLane) => trackSignal(lane.status, approvals?.some((request) =>
    request.sessionId === sessionId && (lane.isMain ? request.messageId === lane.messageId
      && !takes.find((take) => take.id === lane.takeId)?.lanes.some((child) => !child.isMain && matchesChild(child, request))
      : matchesChild(lane, request))) || lane.queueReason?.startsWith('等待审批：'), lane.outcome);
  const moving = Boolean(stripTake && [stripTake.mainLane, ...stripTake.lanes].some((lane) => laneSignal(lane) === 'running'));
  const multiRound = multiTake?.round;
  const roundLanes = multiTake && multiRound !== undefined ? multiTake.lanes.filter((lane) => lane.round === multiRound) : [];
  const roundCompleted = roundLanes.filter((lane) => lane.status === 'completed').length;
  const roundRunning = roundLanes.filter((lane) => lane.status === 'running').length;
  const roundProgressPct = roundLanes.length ? Math.round((roundCompleted / roundLanes.length) * 100) : 0;
  const masterLabel = multiTake?.mode === 'council' ? '议会主席' : '统筹主轨';
  const masterRole = multiTake?.mode === 'council' ? '议会' : '主轨';
  const emptyRoundLabel = multiTake?.status === 'running' ? ui('等待派发')
    : ui(STATUS_LABEL[multiTake?.status ?? 'completed']);
  const selectedRound = selectedTake?.round;
  const selectedRoundLanes = selectedTake && selectedRound !== undefined
    ? selectedTake.lanes.filter((lane) => lane.round === selectedRound)
    : [];
  const selectedRoundCompleted = selectedRoundLanes.filter((lane) => lane.status === 'completed').length;
  const openMultiTrack = (layout?: TracksLayout) => {
    if (!onOpenTracks) { onToggleOpen(); return; }
    if (!sessionId) return;
    if (layout) setTracksLayout(layout);
    onOpenTracks({ kind: 'tracks', sessionId, messageId: multiTake?.id });
  };
  const sendQueueItem = async (id: string) => {
    const action = hasLive ? onSteerQueuedPrompt : onSendQueuedPrompt;
    if (!action || pendingQueueAction) return;
    setPendingQueueAction(id);
    setQueueError(null);
    try {
      await action(id);
    } catch (error) {
      setQueueError({ sessionId, message: `${hasLive ? '引导' : '发送'}失败${error instanceof Error ? `：${error.message}` : '。'}` });
    } finally {
      setPendingQueueAction(null);
    }
  };

  const updateQueueItem = async (id: string, update: () => Promise<void>) => {
    if (pendingQueueAction) return;
    setQueueError(null);
    setPendingQueueAction(id);
    try {
      await update();
      setQueueEdit(null);
    } catch (error) {
      setQueueError({ sessionId, message: (error as Error).message });
    } finally {
      setPendingQueueAction(null);
    }
  };

  if (!showStrip && !showLegacyDeck && !queuedPrompts.length && !(detailContainer && detailEntry && !onOpenTracks)) return null;


  return (
    <>
      {showStrip && (
        <div
          className={`tape-deck-strip tape-deck-compact${
            stripTake ? ` status-${stripTake.status}` : ' status-idle'
          }${hasLive ? ' is-live' : ''}`}
          role="group"
          aria-label={ui("磁带轨活动条")}
        >
          <span className="tape-deck-strip-reel" aria-hidden="true">
            <TapeCassetteViz
              spinning={moving}
              live={moving}
              compact
            />
          </span>

          {(!onOpenTracks || multiTake) && <button type="button" className="tape-deck-expand tape-deck-open-tracks"
            onClick={() => openMultiTrack()} aria-expanded={open}>
            <span>{ui("多轨运行")}</span>
          </button>}
          {multiTake && multiTake.mode !== 'direct' && (
            <span className="tape-deck-master-chip"
              title={`${masterLabel} · 第 ${multiTake.round} 轮${roundLanes.length ? ` · 并行子轨 ${roundCompleted}/${roundLanes.length} 完成` : ` · ${emptyRoundLabel}`}`}>
              <span className="tape-deck-master-role">{ui(masterRole)}</span>
              <span className="tape-deck-master-round">R{multiTake.round}</span>
              <span className="tape-deck-master-progress" role="progressbar" aria-label={ui("并行子轨完成进度")}
                aria-valuemin={0} aria-valuemax={Math.max(1, roundLanes.length)} aria-valuenow={roundCompleted}>
                <span className="tape-deck-master-progress-fill" style={{ width: `${roundProgressPct}%` }} />
              </span>
              <span className="tape-deck-master-count">
                {multiTake.mode === 'lead' && roundLanes.length > 0 ? (() => {
                  const approval = roundLanes.filter((lane) => lane.status === 'running' && laneSignal(lane) === 'waiting').length;
                  const reasons = roundLanes.flatMap((lane) => {
                    const reason = lane.error ? ui(lane.error) : lane.queueReason && queueLabel(lane.queueReason, ui);
                    return reason ? [`${lane.title}：${reason}`] : [];
                  });
                  const counts = [
                    [roundRunning - approval, ui('运行中')], [approval, ui('待审批')], [roundLanes.filter(item => item.status === 'queued').length, ui('排队中')],
                    ...trackCounts(roundLanes, ui),
                  ] as const;
                  return <span role="status" title={reasons.join('\n')}>
                    {counts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`).join(' · ') || ui(STATUS_LABEL[multiTake.status])}
                  </span>;
                })() : <>
                  {roundLanes.length ? `${roundCompleted}/${roundLanes.length}` : emptyRoundLabel}{roundRunning ? ui(" · {0} 运行", roundRunning) : ''}
                </>}
              </span>
            </span>
          )}
          {stripTake?.mode === 'direct' && onOpenTracks && <button type="button" className="tape-deck-expand tape-deck-track-link"
            title={ui("打开主轨")} aria-label={ui("打开主轨 · {0}", AGENT_DISPLAY[stripTake.mainLane.agent])}
            onClick={() => handleOpenLane(stripTake.mainLane)}>
            <AgentIcon agent={stripTake.mainLane.agent} size={12} />
            <TaskSignal agent={stripTake.mainLane.agent} state={laneSignal(stripTake.mainLane)} />
          </button>}
          {onOpenTracks && roundLanes.length > 0 && (
            <div className="tape-deck-strip-tracks" aria-label={ui("子轨快捷入口")}>
              {roundLanes.map((lane) => (
                <button key={lane.id} type="button" className={`tape-deck-expand tape-deck-track-link status-${lane.status}`}
                  title={`${lane.title} · ${ui(resultLabel(lane.outcome, STATUS_LABEL[lane.status]))}`}
                  aria-label={`打开${lane.title} · ${AGENT_DISPLAY[lane.agent]}`} onClick={() => handleOpenLane(lane)}>
                  <AgentIcon agent={lane.agent} size={12} />
                  <TaskSignal agent={lane.agent} state={laneSignal(lane)} />
                </button>
              ))}
            </div>
          )}

          <span className="tape-deck-strip-spacer" />

          {onOpenTracks && multiTake && <div className="tape-deck-layout-shortcuts" role="group" aria-label={ui("磁带轨快捷排布")}>
            <button type="button" className="tape-deck-expand tape-deck-layout-link" title={ui("上下排开")} aria-label={ui("上下排开")}
              onClick={() => openMultiTrack('stack')}><Rows2 size={13} aria-hidden="true" /></button>
            <button type="button" className="tape-deck-expand tape-deck-layout-link" title={ui("多格轨道")} aria-label={ui("多格轨道")}
              onClick={() => openMultiTrack('grid-2x2')}><Grid2X2 size={13} aria-hidden="true" /></button>
          </div>}

          {hasLive && <button
            type="button"
            className="tape-deck-stop"
            onClick={onStopAll}
            title={ui("停止全部运行轨道")}
            aria-label={ui("停止全部运行轨道")}
          >
            <Square size={9} fill="currentColor" aria-hidden="true" />
          </button>}
        </div>
      )}

      {queuedPrompts.length > 0 && (
        <div className="tape-deck-queue tape-deck-queue-inline" role="group" aria-label={ui("待发送消息")}>
          <span className="tape-deck-queue-head"
            title={hasLive ? ui("当前任务成功完成后发送") : ui("可发送、编辑或撤回待发消息")}>
            {ui("待发")}{' '}{queuedPrompts.length}
          </span>
          <div className="tape-deck-queue-list">
            {queuedPrompts.map((prompt, index) => (
              <span className="tape-deck-queue-chip" key={prompt.id} title={prompt.text}>
                {queueEdit?.sessionId === sessionId && queueEdit?.id === prompt.id ? (
                  <form className="tape-deck-queue-edit" onSubmit={(event) => {
                    event.preventDefault();
                    const text = queueEdit.text.trim();
                    if (text && onEditQueuedPrompt) void updateQueueItem(prompt.id, () => onEditQueuedPrompt(prompt.id, text));
                  }}>
                    <textarea autoFocus aria-label={ui("编辑待发送消息")} value={queueEdit.text}
                      onChange={(event) => setQueueEdit({ ...queueEdit, text: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && !event.nativeEvent.isComposing) setQueueEdit(null);
                      }} />
                    <button type="submit" disabled={!queueEdit.text.trim() || Boolean(pendingQueueAction)}>{ui("保存")}</button>
                    <button type="button" onClick={() => setQueueEdit(null)}>{ui("取消")}</button>
                  </form>
                ) : (
                  <span className="tape-deck-queue-text">
                    {prompt.text}
                    {prompt.agent && <small> · {AGENT_META[prompt.agent].short}</small>}
                    {prompt.routing?.models[prompt.agent ?? fallbackAgent] && <small> · {prompt.routing.models[prompt.agent ?? fallbackAgent]}</small>}
                  </span>
                )}
                {onEditQueuedPrompt && <button type="button" className="tape-deck-queue-send" disabled={Boolean(pendingQueueAction)}
                  onClick={() => setQueueEdit({ id: prompt.id, text: prompt.text, sessionId })}>{ui("编辑")}</button>}
                {onMoveQueuedPrompt && queuedPrompts.length > 1 && [-1, 1].map((delta) => (
                  <button key={delta} type="button" className="tape-deck-queue-send"
                    aria-label={delta === -1 ? ui("向上移动") : ui("向下移动")}
                    disabled={Boolean(pendingQueueAction) || index + delta < 0 || index + delta >= queuedPrompts.length}
                    onClick={() => void updateQueueItem(prompt.id, () => onMoveQueuedPrompt(prompt.id, delta))}>
                    {delta === -1 ? '↑' : '↓'}
                  </button>
                ))}
                <button type="button" className={`tape-deck-queue-send${hasLive ? ' tape-deck-queue-steer' : ''}`}
                  disabled={Boolean(pendingQueueAction) || (hasLive && !onSteerQueuedPrompt)}
                  onClick={() => void sendQueueItem(prompt.id)}
                  title={hasLive ? ui("停止当前运行并按这条消息继续") : ui("发送这条待发消息")}>
                  {hasLive ? ui("停止并发送") : ui("发送")}
                </button>
                <button type="button" className="tape-deck-queue-remove" disabled={pendingQueueAction === prompt.id}
                  onClick={() => onRemoveQueuedPrompt(prompt.id)} title={ui("移除这条待发消息")}
                  aria-label={ui("移除第 {0} 条待发送消息", index + 1)}>
                  <X size={10} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
          {queueError && queueError.sessionId === sessionId && <span className="tape-deck-queue-error" role="alert">{queueError.message}</span>}
        </div>
      )}

      {showLegacyDeck && (
        <section className="tape-deck-panel" aria-label={ui("磁带多轨调度")}>
          <header className="tape-deck-head">
            <span className="tape-deck-head-reel" aria-hidden="true">
              <TapeCassetteViz
                spinning={Boolean(selectedTake?.live)}
                live={Boolean(selectedTake?.live)}
              />
            </span>

            <span
              className={`tape-deck-mode-badge is-${selectedTake?.mode ?? 'idle'}`}
            >
              {selectedTake ? ui(MODE_LABEL[selectedTake.mode]) : ui("磁带待命")}
            </span>

            {selectedTake && (
              <span className={`tape-deck-head-status is-${selectedTake.status}`}>
                {ui(STATUS_LABEL[selectedTake.status])}
              </span>
            )}

            {selectedTake && selectedTake.mode !== 'direct' && selectedRoundLanes.length > 0 && (
              <span className="tape-deck-head-progress"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
                title={ui("并行子轨 {0}/{1} 完成", selectedRoundCompleted, selectedRoundLanes.length)}>
                <span className="tape-deck-head-progress-track"
                  style={{ display: 'block', width: 46, height: 3, overflow: 'hidden', borderRadius: 999, background: 'var(--border-hairline)' }}>
                  <span className="tape-deck-head-progress-fill"
                    style={{ display: 'block', height: '100%', borderRadius: 'inherit', background: 'var(--accent-primary)',
                      width: `${selectedRoundLanes.length ? Math.round((selectedRoundCompleted / selectedRoundLanes.length) * 100) : 0}%` }} />
                </span>
                <span className="tape-deck-head-progress-count" style={{ color: 'var(--text-muted)', fontSize: 9.5 }}>
                  {selectedRoundCompleted}/{selectedRoundLanes.length}
                </span>
              </span>
            )}

            {takes.length > 1 && selectedTake && (
              <label className="tape-deck-take-switch">
                <span className="tape-deck-take-label">Take</span>
                <select
                  className="tape-deck-take-select"
                  value={selectedTake.id}
                  onChange={(event) => setSelectedTakeId(event.target.value)}
                  aria-label={ui("切换磁带 Take")}
                >
                  {takes.map((take) => (
                    <option value={take.id} key={take.id}>
                      {take.id === defaultTakeId ? '当前 · ' : ''}
                      {takeOptionLabel(take, ui)}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={11}
                  className="tape-deck-take-chevron"
                  aria-hidden="true"
                />
              </label>
            )}

            <span className="tape-deck-head-spacer" />

            {hasLive && (
              <button
                type="button"
                className="tape-deck-stop-all"
                onClick={onStopAll}
                title={ui("停止全部运行轨道")}
              >
                <Square size={9} fill="currentColor" aria-hidden="true" />
                <span>{ui("停止")}</span>
              </button>
            )}

            <button
              type="button"
              className="tape-deck-collapse"
              onClick={onToggleOpen}
              title={ui("收起磁带轨")}
              aria-label={ui("收起磁带轨")}
            >
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          </header>

          <div className="tape-deck-lanes" style={{ maxHeight: 260 }}>
            {selectedTake ? (
              <>
                <div className="tape-deck-master-row">
                  <TapeLaneRow
                    lane={selectedTake.mainLane}
                    trackNo={0}
                    now={now}
                    onOpenLane={handleOpenLane}
                    onStopLane={handleStopLane}
                    onRetryLane={handleRetryLane}
                  />
                </div>

                {roundGroups.map((group) => (
                  <section className="tape-deck-wave" key={group.round}>
                    <div className="tape-deck-wave-head">
                      <span className="tape-deck-wave-label">Wave {group.round}</span>
                      <span className="tape-deck-wave-meta">
                        {ui("第")}{' '}{group.round}
                        {group.maxRounds ? `/${group.maxRounds}` : ''} {ui("轮 ·")}{' '}
                        {group.lanes.length} {ui("轨")}{' '}</span>
                    </div>
                    {group.lanes.map((lane) => (
                      <TapeLaneRow
                        key={lane.id}
                        lane={lane}
                        trackNo={trackNumbers.get(lane.id) ?? 0}
                        now={now}
                        onOpenLane={handleOpenLane}
                        onStopLane={handleStopLane}
                        onRetryLane={handleRetryLane}
                      />
                    ))}
                  </section>
                ))}

                {selectedTake.lanes.length === 0 && (
                  <div className="tape-deck-empty">
                    {selectedTake.status === 'running'
                      ? ui("统筹主轨运行中 · 尚未派发分轨")
                      : ui("这一 Take 没有分轨记录")}
                  </div>
                )}
              </>
            ) : (
              <div className="tape-deck-empty">
                <Disc3 size={15} aria-hidden="true" />
                <span>{ui("暂无运行轨 · 发送任务后磁带走带")}</span>
              </div>
            )}
          </div>
        </section>
      )}

      {!onOpenTracks && detailContainer && detailEntry &&
        createPortal(
          <TapeTrackDetail
            key={detailEntry.lane.id}
            take={detailEntry.take}
            lane={detailEntry.lane}
            now={now}
            onOpenFile={onOpenFile}
            onStopLane={handleStopLane}
            onRetryLane={handleRetryLane}
            onPromote={onPromoteToLead}
          />,
          detailContainer,
        )}
    </>
  );
};
