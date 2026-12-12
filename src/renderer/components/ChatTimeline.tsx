import { displayedWorker } from '../../shared/provider-notice';
import { AGENT_IDS as AGENTS, AGENT_LABELS as AGENT_LABEL } from '../../shared/agents';
import { useUiCopy } from "../utils/locale";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowRightLeft,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Columns2,
  Copy,
  ExternalLink,
  Eye,
  FileDiff,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  ListChecks,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  PanelRightOpen,
  Pencil,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Waypoints,
  X,
} from 'lucide-react';
import type {
  AgentId,
  ApprovalDecision,
  ApprovalKind,
  ChatMessage,
  ComposerAttachment,
  FailureKind,
  LeadSubtask,
  MeetingQuotePreview,
  MessageBlock,
  ToolActionCategory,
  ToolEventItem,
} from '../../shared/types';
import { computeCacheHitStats } from '../../shared/model-windows';
import { projectGuidanceTimeline, type TimelineMessage } from '../../shared/guidance-timeline';
import {
  ThinkingDisclosure,
  TraceStep,
  describeToolAction,
  inferToolCategory,
} from './ThinkingDisclosure';
import { runtimeTitle } from '../utils/runtime-label';
import { markdownUrlTransform } from '../utils/markdown';
import { AGENT_META, AgentIcon } from './AgentIcon';
import { TaskSignal, trackCounts } from './TaskSignal';
import { ConversationRail } from './ConversationRail';
import { TurnFiles } from './TurnFiles';
import { TapeLogo } from './TapeLogo';
import {
  ContextMenu,
  type ContextMenuGroup,
  type ContextMenuItem,
} from './ContextMenu';
import type { LightboxImageItem } from './ImageLightbox';
import {
  buildMessageDeepLink,
  isImageFilePath,
  parseTapeDeepLink,
} from '../utils/deep-links';

const FAILURE_LABELS: Partial<Record<FailureKind, string>> = {
  approval_blocked: '权限审批被拦截',
  empty_output_exit_0: '无输出退出',
  spawn_error: '启动失败',
  lock_conflict: '写锁冲突',
  rate_limited: '触发限流',
};

const APPROVAL_RECEIPT_ACTIONS: Record<ApprovalKind, { allowed: string; denied: string }> = {
  lead_write_dispatch: { allowed: '派发写入子任务', denied: '写入子任务未获批准' },
  permission_escalation: { allowed: '升级权限', denied: '未升级权限' },
  workspace_write: { allowed: '文件写入', denied: '未批准文件写入' },
  command_exec: { allowed: '命令执行', denied: '未批准执行命令' },
  native_tool: { allowed: 'OpenCode 工具', denied: '未批准 OpenCode 工具' },
};

const APPROVAL_OUTCOME_LABELS = { applied: '已执行', failed: '执行失败', canceled: '已取消', partial: '部分执行' } as const;

const APPROVAL_RECEIPT_SCOPE: Record<Exclude<ApprovalDecision, 'deny'>, string> = {
  allow_once: '本次',
  allow_session: '本会话',
  allow_workspace: '本工作区规则',
};

export interface ChatTimelineProps {
  welcomeTitle?: string;
  sessionId?: string;
  messages: ChatMessage[];
  activeAgent: AgentId;
  onCancelJob: (jobId: string) => void;
  onCancelLeadRun: (messageId: string) => void;
  onCancelCouncilRun: (messageId: string) => void;
  onOpenTrackDeck: (trackId?: string) => void;
  onPromoteVerdictToLead: (verdictText: string) => void;
  pendingMessageId?: string;
  resendRouteLabel?: string;
  onRetryWithAgent?: (messageIndex: number, agent: AgentId) => void;
  onHandoffDraft: (targetAgent: AgentId, draftPrompt: string, label?: string) => void;
  /** Optional: edit a user message and send it again. `messageIndex` is its index in `messages`. */
  onEditResend?: (messageIndex: number, newText: string) => void;
  /** Optional: regenerate an assistant message. `messageIndex` is its index in `messages`. */
  onRegenerate?: (messageIndex: number) => void;
  /** Optional: open full-width Council divergence comparison drawer for a Council message. */
  onOpenCouncilCompare?: (message: ChatMessage) => void;
  /** Optional: accept or dismiss a post-task workspace memory suggestion. */
  onHandleMemorySuggestion?: (messageId: string, suggestionId: string, accept: boolean) => void;
  /** Optional: whether the in-session full-text search bar is open. */
  searchOpen?: boolean;
  /** Optional: close the in-session search bar (Escape or the close button). */
  onCloseSearch?: () => void;
  /**
   * Optional: ask the timeline to reveal a message by id even when it is far
   * outside the virtual window. `seq` lets the caller re-trigger the same id.
   */
  scrollToMessageId?: { id: string; seq: number } | null;
  approvalMessageIds?: ReadonlySet<string>;
  /**
   * Optional: collapse completed thinking/tool step groups into a single
   * one-line summary. Defaults to `true`; set `false` to keep every step open.
   */
  autoCollapseActions?: boolean;
  /** Optional: open the Git diff review drawer from a completed assistant turn. */
  onOpenDiffDrawer?: (path?: string) => void;
  /** Optional: open a local file link in the internal Tape file viewer (Codex-style). */
  onOpenFile?: (target: string) => void;
  /** Optional: open a local file or external URL directly in the OS default app / browser. */
  onOpenExternal?: (target: string, mode: 'open' | 'reveal' | 'browser') => void;
  /** Optional: quote a message into the meeting composer. */
  onQuoteReply?: (message: ChatMessage) => void;
  /** Optional: hand a meeting conclusion (or the whole meeting) to the Lead orchestrator. */
  onPromoteMeetingToLead?: (message?: ChatMessage) => void;
  /** Optional: persist a meeting conclusion as a blackboard decision. */
  onPinMeetingDecision?: (text: string) => void;
  /** Optional: current workspace root, shown in the empty-session welcome screen. */
  workspacePath?: string;
  /** Optional: open the workspace picker / creator from the welcome screen. */
  onOpenWorkspacePicker?: (anchorEl: HTMLElement) => void;
  /** Optional: open the full-screen image lightbox with the whole message image set. */
  onOpenLightbox?: (images: LightboxImageItem[], initialIndex?: number) => void;
  /** Optional: open a target in a large pop-out preview window. */
  onOpenFilePopout?: (target: string) => void;
  /** Optional: add a file path to the current conversation as an attachment. */
  onAddFileToChat?: (path: string) => void;
  /** Optional: insert quoted text into the active composer draft. */
  onInsertIntoDraft?: (text: string, append?: boolean) => void;
  /** Optional: open a Tape deep link inside the app. */
  onOpenDeepLink?: (url: string) => void;
  /** Optional: show a lightweight host notification / toast. */
  onNotify?: (message: string) => void;
}


const HANDOFF_INTENTS = {
  continue: { label: '继续', instruction: '请结合以下对话内容继续。' },
  review: { label: '评审', instruction: '请以只读方式评审以下内容，列出问题与改进建议。' },
  implement: { label: '实施', instruction: '请基于以下内容实施并验证。' },
};
const CODE_COLLAPSE_LINE_COUNT = 18;

/**
 * Long conversations are windowed only after this many messages. Small
 * conversations keep the original full-DOM render (zero virtualization cost).
 */
const VIRTUALIZE_THRESHOLD = 50;
/** Extra messages rendered above/below the viewport to absorb fast scrolling. */
const VIRTUAL_OVERSCAN = 8;
/** Ignore sub-pixel measurement noise; this also prevents ResizeObserver loops. */
const VIRTUAL_HEIGHT_EPSILON = 2;
const VIRTUAL_ITEM_GAP = 24;
const TAPE_SCROLL_TO_MESSAGE_EVENT = 'tape:scroll-to-message';
const TAPE_SCROLL_TO_MESSAGE_EVENT_ALT = 'agent-hub:scroll-to-message';

/**
 * Deep links can point at another session. App.tsx loads that session first and
 * then queries the DOM, which misses a target outside a virtual window. Stash
 * the intent here so the next mounted timeline can reveal it once loaded.
 */
let pendingDeepLinkReveal: { sessionId: string; id: string; seq: number } | null = null;

type VirtualRenderItem =
  | { kind: 'spacer'; key: string; height: number }
  | { kind: 'message'; key: string; index: number; msg: TimelineMessage };

type VirtualMetrics = {
  heights: number[];
  offsets: number[];
  totalHeight: number;
};
const EMPTY_VIRTUAL_METRICS: VirtualMetrics = { heights: [], offsets: [], totalHeight: 0 };
const searchTextCache = new WeakMap<ChatMessage, string[]>();

type ScrollToMessageOptions = {
  anchorOffset?: number;
  searchNeedle?: string;
  smooth?: boolean;
  highlight?: boolean;
};

/**
 * Cheap first-pass height used until a message has been measured. The estimate
 * only needs to be in the right ballpark; the overscan and anchor compensation
 * absorb the difference when the real DOM node mounts.
 */
function estimateMessageHeight(msg: ChatMessage): number {
  if (msg.role === 'system') return 40;
  if (msg.role === 'user') return 96;

  const textLength = (msg.text?.length ?? 0) + (msg.thinking?.length ?? 0);
  const blockCount = msg.blocks?.length ?? 0;
  const structuredCount =
    (msg.subtasks?.length ?? 0) + (msg.councilEntries?.length ?? 0);
  const attachmentCount =
    (msg.attachments?.length ?? 0) + (msg.fileAttachments?.length ?? 0);
  const toolCount = msg.toolEvents?.length ?? 0;

  let height = 160;
  height += Math.min(180, Math.ceil(textLength / 100) * 16);
  height += Math.min(120, blockCount * 24);
  height += Math.min(120, structuredCount * 42);
  height += Math.min(60, attachmentCount * 36);
  height += Math.min(40, toolCount * 8);
  return Math.max(160, Math.min(420, height));
}

/** Largest index whose start offset is <= `y` (binary search over prefix sums). */
function findVirtualIndexAtOffset(offsets: number[], y: number): number {
  if (offsets.length === 0) return 0;
  let low = 0;
  let high = offsets.length - 1;
  let result = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (offsets[mid] <= y) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

/** Display labels: `anti` always renders as Antigravity; `AgentId` stays internal. */


const TOOL_STATUS_LABEL: Record<'running' | 'done' | 'error', string> = {
  running: '执行中',
  done: '完成',
  error: '异常',
};

function formatDuration(ms?: number): string {
  if (!ms) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatElapsed(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 1000) return `${Math.round(safe)}ms`;
  if (safe < 60_000) return `${(safe / 1000).toFixed(1)}s`;
  return `${Math.floor(safe / 60_000)}m ${Math.round((safe % 60_000) / 1000)}s`;
}

function compactTokenCount(value?: number): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

const EFFORT_LABELS: Record<string, string> = {
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: 'Max',
};

/** Friendly Chinese label for a routed reasoning effort; unknown values pass through. */
function formatEffortLabel(effort?: string): string {
  if (!effort) return '';
  const raw = effort.trim();
  if (!raw) return '';
  return EFFORT_LABELS[raw.toLowerCase()] ?? raw;
}

const MODEL_NOISE_SUFFIX_RE =
  /(?:[-_](?:latest|preview|exp|experimental)|[-_](?:20\d{2}[-_.]?\d{2}[-_.]?\d{2}|\d{8})|:(?:free|beta|alpha))$/i;

/**
 * Compact model id for the message header: drops registry/provider prefixes and
 * deployment noise, then clamps very long ids so the header never wraps.
 */
function shortModelLabel(model?: string): string {
  if (!model) return '';
  let value = model.trim();
  const slash = value.lastIndexOf('/');
  if (slash >= 0) value = value.slice(slash + 1).trim();
  if (!value) return '';
  let previous = '';
  while (value !== previous) {
    previous = value;
    value = value.replace(MODEL_NOISE_SUFFIX_RE, '').trim();
  }
  if (!value) return '';
  return value.length > 30 ? `${value.slice(0, 29)}…` : value;
}

function modelRouteLabel(model?: string, effort?: string): string {
  return [shortModelLabel(model), formatEffortLabel(effort)].filter(Boolean).join(' · ');
}

/** Distinct model/effort pairs across subtasks or council seats, compactly summarised. */
function modelRouteSummary(
  items: ReadonlyArray<{ model?: string; effort?: string }>,
): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const label = modelRouteLabel(item.model, item.effort);
    if (!label) continue;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const routes = [...counts.entries()].sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  );
  const parts = routes.map(([label, count]) => (count > 1 ? `${label} ×${count}` : label));
  if (parts.length <= 2) return parts.join('、');
  return `${parts.slice(0, 2).join('、')} 等 ${parts.length} 种`;
}

interface ToolTraceGroup {
  key: string;
  label: string;
  agent?: AgentId;
  role: 'main' | 'subtask' | 'council';
  tools: ToolEventItem[];
}

function collectToolGroups(msg: ChatMessage): ToolTraceGroup[] {
  const groups: ToolTraceGroup[] = [];
  if (msg.toolEvents && msg.toolEvents.length > 0) {
    groups.push({
      key: 'main',
      label: msg.mode === 'lead' ? '统筹' : msg.mode === 'council' ? '主席' : '主轨',
      agent: msg.agent,
      role: 'main',
      tools: msg.toolEvents,
    });
  }
  for (const subtask of msg.subtasks ?? []) {
    if (!subtask.toolEvents || subtask.toolEvents.length === 0) continue;
    groups.push({
      key: subtask.id,
      label: subtask.title || '未命名子任务',
      agent: subtask.agent,
      role: 'subtask',
      tools: subtask.toolEvents,
    });
  }
  for (const entry of msg.councilEntries ?? []) {
    if (!entry.toolEvents || entry.toolEvents.length === 0) continue;
    groups.push({
      key: entry.id,
      label: `第 ${entry.round} 轮${entry.phase === 'propose' ? '提案' : '质询'}`,
      agent: entry.agent,
      role: 'council',
      tools: entry.toolEvents,
    });
  }
  return groups;
}

type OrderedSegment =
  | { kind: 'text'; key: string; block: MessageBlock }
  | { kind: 'actions'; key: string; blocks: MessageBlock[] };

/**
 * Splits the persisted event stream at every prose block. Consecutive thinking
 * and tool blocks stay in one compact action group, so the timeline mirrors the
 * real order: think → read → explain → edit → run → summarize.
 */
function buildOrderedSegments(blocks: MessageBlock[]): OrderedSegment[] {
  const segments: OrderedSegment[] = [];
  let actions: MessageBlock[] = [];
  const flush = () => {
    if (actions.length === 0) return;
    segments.push({
      kind: 'actions',
      key: `actions:${actions[0].id}`,
      blocks: actions,
    });
    actions = [];
  };

  for (const block of blocks) {
    if (block.type === 'text') {
      if (!block.text?.trim()) continue;
      flush();
      segments.push({ kind: 'text', key: `text:${block.id}`, block });
      continue;
    }
    if (block.type === 'tool' && !block.tool) continue;
    actions.push(block);
  }
  flush();
  return segments;
}

type StepSummaryBucket = 'read' | 'edit' | 'search' | 'command' | 'web' | 'other';

const STEP_SUMMARY_ORDER: readonly StepSummaryBucket[] = [
  'read',
  'edit',
  'search',
  'command',
  'web',
  'other',
];

const STEP_SUMMARY_PHRASES: Record<StepSummaryBucket, (count: number) => string> = {
  read: (count) => `读取 ${count} 个文件`,
  edit: (count) => `修改 ${count} 个文件`,
  search: (count) => `搜索 ${count} 次`,
  command: (count) => `运行 ${count} 条命令`,
  web: (count) => `检索 ${count} 次`,
  other: (count) => `执行 ${count} 项操作`,
};

function stepSummaryBucket(category: ToolActionCategory): StepSummaryBucket {
  return category === 'read' ||
    category === 'edit' ||
    category === 'search' ||
    category === 'command' ||
    category === 'web'
    ? category
    : 'other';
}

/**
 * Crisp Chinese one-liner for a whole action group, e.g.
 * `已执行 6 步（读取 4 个文件 · 修改 1 个文件 · 运行 1 条命令）` or
 * `思考 1 段 · 执行 3 步（读取 2 个文件 · 运行 1 条命令）`.
 */
function summarizeStepGroup(blocks: MessageBlock[]): { summary: string; total: number } {
  let thinking = 0;
  let toolCount = 0;
  const counts: Record<StepSummaryBucket, number> = {
    read: 0,
    edit: 0,
    search: 0,
    command: 0,
    web: 0,
    other: 0,
  };
  for (const block of blocks) {
    if (block.type === 'thinking') {
      thinking += 1;
      continue;
    }
    if (!block.tool) continue;
    const category = block.tool.category ?? inferToolCategory(block.tool);
    counts[stepSummaryBucket(category)] += 1;
    toolCount += 1;
  }
  const parts = STEP_SUMMARY_ORDER.filter((bucket) => counts[bucket] > 0).map((bucket) =>
    STEP_SUMMARY_PHRASES[bucket](counts[bucket]),
  );
  const toolPhrase =
    toolCount > 0
      ? `${thinking > 0 ? '执行' : '已执行'} ${toolCount} 步${
          parts.length > 0 ? `（${parts.join(' · ')}）` : ''
        }`
      : '';
  const summary = [thinking > 0 ? `思考 ${thinking} 段` : '', toolPhrase]
    .filter(Boolean)
    .join(' · ');
  return { summary: summary || '已执行 0 步', total: thinking + toolCount };
}

function compactStepPreview(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > 42 ? `${normalized.slice(0, 41)}…` : normalized;
}

function describeStepBlock(block: MessageBlock | undefined): string {
  if (!block) return '';
  if (block.type === 'thinking') {
    return block.text?.trim() ? compactStepPreview(block.text) : '正在思考…';
  }
  if (!block.tool) return '';
  const action = describeToolAction(block.tool);
  return [action.verb, action.target].filter(Boolean).join(' ');
}

function latestActiveStep(blocks: MessageBlock[]): MessageBlock | undefined {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block.type === 'thinking') {
      if (!block.finishedAt && block.durationMs === undefined) return block;
      continue;
    }
    if (block.tool?.status === 'running') return block;
  }
  return blocks.at(-1);
}

/**
 * Collapses a run of consecutive thinking/tool blocks into one crisp hairline
 * row. Completed groups default to collapsed (when auto-collapse is enabled);
 * the live trailing group stays open so its steps stream in real time.
 */
const StepGroupDisclosure: React.FC<{
  blocks: MessageBlock[];
  running: boolean;
  waitingForApproval?: boolean;
  /** True only for the action group that owns the turn's trailing block. */
  containsLastBlock: boolean;
  searchNeedle?: string;
  lastBlockId?: string;
  autoCollapseActions: boolean;
  agent: AgentId;
  onOpenFile?: (target: string) => void;
}> = ({
  blocks,
  running,
  waitingForApproval,
  containsLastBlock,
  searchNeedle,
  lastBlockId,
  autoCollapseActions,
  agent,
  onOpenFile,
}) => {
  const ui = useUiCopy();
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const activeLive = running && !waitingForApproval && containsLastBlock;
  const matchesSearch = Boolean(searchNeedle && blocks.some((block) => toolMatchesQuery(block.tool, searchNeedle)));
  const expanded = matchesSearch || (manualExpanded ?? autoCollapseActions === false);
  const { summary, total } = summarizeStepGroup(blocks);
  const hasError = blocks.some(
    (block) =>
      block.tool?.status === 'error' ||
      (block.tool?.exitCode !== undefined && block.tool.exitCode !== 0),
  );
  const preview = activeLive ? describeStepBlock(latestActiveStep(blocks)) : '';

  return (
    <div
      className={`gpt-step-group step-group-disclosure${expanded ? ' is-expanded' : ''}${
        activeLive ? ' is-live' : ''
      }`}
      aria-label={ui("有序操作步骤")}
    >
      <button
        type="button"
        className="step-group-toggle"
        aria-expanded={expanded}
        title={preview || summary}
        onClick={() => setManualExpanded(!expanded)}
      >
        {expanded ? (
          <ChevronDown size={12} className="step-group-chevron" aria-hidden="true" />
        ) : (
          <ChevronRight size={12} className="step-group-chevron" aria-hidden="true" />
        )}
        <span className="step-group-status">
          {activeLive ? (
            <AgentIcon agent={agent} size={12} animated />
          ) : hasError ? (
            <AlertTriangle size={12} aria-hidden="true" />
          ) : (
            <CheckCircle2 size={12} aria-hidden="true" />
          )}
        </span>
        <span className="step-group-summary">{activeLive ? preview || ui("正在处理…") : summary}</span>
        {activeLive && total > 1 && <span className="step-group-count" aria-hidden="true">{total}</span>}
      </button>
      {expanded && (
        <div className="step-group-body">
          {blocks.map((block) => (
            <TraceStep
              key={block.id}
              block={block}
              running={running && !waitingForApproval}
              isLast={block.id === lastBlockId}
              forceOpen={Boolean(searchNeedle && toolMatchesQuery(block.tool, searchNeedle))}
              onOpenFile={onOpenFile}
              agent={agent}
            />
          ))}
        </div>
      )}
    </div>
  );
};

function toolActionLabel(tool: ToolEventItem): string {
  return tool.detail ? `${tool.label} · ${tool.detail}` : tool.label;
}

function traceFileName(path: string): string {
  return path.split(/[\\/]/).at(-1) || path;
}

function summarizeToolTrace(tools: ToolEventItem[]): string {
  const readFiles = new Set<string>();
  const editedFiles = new Set<string>();
  let otherActions = 0;
  for (const tool of tools) {
    const paths = tool.filePaths;
    if (tool.status === 'done' && paths?.length && /读取|阅读/i.test(tool.label)) {
      paths.forEach((path) => readFiles.add(path));
    } else if (tool.status === 'done' && paths?.length && toolLooksLikeWrite(tool)) {
      paths.forEach((path) => editedFiles.add(path));
    } else {
      otherActions += 1;
    }
  }
  return [
    readFiles.size ? `阅读 ${readFiles.size} 个文件` : '',
    editedFiles.size === 1 ? `编辑 ${traceFileName([...editedFiles][0])}` : editedFiles.size > 1 ? `编辑 ${editedFiles.size} 个文件` : '',
    otherActions ? `${otherActions} 个工具动作` : '',
  ].filter(Boolean).join(' · ');
}

function latestMessageAction(msg: ChatMessage): string {
  const candidates: Array<{ ts: number; action: string }> = [];
  const push = (ts: string | undefined, action: string) => {
    const parsed = ts ? Date.parse(ts) : Number.NaN;
    candidates.push({ ts: Number.isNaN(parsed) ? 0 : parsed, action });
  };

  for (const tool of msg.toolEvents ?? []) push(tool.ts, toolActionLabel(tool));
  for (const subtask of msg.subtasks ?? []) {
    for (const tool of subtask.toolEvents ?? []) {
      push(tool.ts, `${AGENT_LABEL[subtask.agent]} · ${toolActionLabel(tool)}`);
    }
  }
  for (const entry of msg.councilEntries ?? []) {
    for (const tool of entry.toolEvents ?? []) {
      push(tool.ts, `${AGENT_LABEL[entry.agent]} · ${toolActionLabel(tool)}`);
    }
  }

  if (candidates.length === 0) return '';
  candidates.sort((left, right) => left.ts - right.ts);
  return candidates[candidates.length - 1].action;
}

function toolMatchesQuery(tool: ToolEventItem | undefined, needle: string): boolean {
  return Boolean(tool && [tool.label, tool.detail, ...(tool.filePaths ?? [])].some((field) =>
    field?.toLowerCase().includes(needle)));
}

function messageMatchesQuery(msg: ChatMessage, needle: string): boolean {
  let fields = searchTextCache.get(msg);
  if (!fields) {
    const haystacks: Array<string | undefined> = [msg.text, msg.error, msg.workspaceCommand?.command,
      msg.workspaceCommand?.output, ...(msg.fileAttachments?.map((file) => file.path) ?? [])];
    const tools = new Set([
      ...collectToolGroups(msg).flatMap((group) => group.tools),
      ...(msg.blocks ?? []).flatMap((block) => block.tool ? [block.tool] : []),
    ]);
    for (const tool of tools) haystacks.push(tool.label, tool.detail, ...(tool.filePaths ?? []));
    for (const subtask of msg.subtasks ?? []) haystacks.push(subtask.title, subtask.text);
    for (const entry of msg.councilEntries ?? []) haystacks.push(entry.text);
    fields = haystacks.flatMap((field) => field ? [field.toLowerCase()] : []);
    searchTextCache.set(msg, fields);
  }
  return fields.some((field) => field.includes(needle));
}

// Mirrors the structured write-tool labels used by the blackboard scanner. Paths
// are read from `filePaths`, never inferred from prose.
const WRITE_TOOL_LABEL_RE =
  /写入文件|编辑文件|修改文件|创建文件|删除文件|重命名文件|apply_patch|\bstr_replace(?:_based_edit_tool|_editor)?\b|\breplace_file_content\b|\b(?:write|edit|patch|create_file|delete_file|multi_edit|insert|replace)(?:[_-]?(?:file|content|text))?\b/i;

function toolLooksLikeWrite(tool: ToolEventItem): boolean {
  const label = typeof tool.label === 'string' ? tool.label : '';
  return label.length > 0 && WRITE_TOOL_LABEL_RE.test(label);
}

/** True when the turn (or any of its subtasks) recorded a write/edit action. */
function hasWriteActivity(msg: ChatMessage): boolean {
  if ((msg.toolEvents ?? []).some(toolLooksLikeWrite)) return true;
  return (msg.subtasks ?? []).some((subtask) => {
    if (subtask.access === 'write') return true;
    if ((subtask.writeScopes?.length ?? 0) > 0) return true;
    return (subtask.toolEvents ?? []).some(toolLooksLikeWrite);
  });
}

function leadSubtaskStatusSummary(subtasks: LeadSubtask[], running: boolean, ui: ReturnType<typeof useUiCopy>): string {
  const count = (status: LeadSubtask['status']) =>
    subtasks.filter((item) => item.status === status).length;
  const parts: string[] = [];
  const live = count('running') + count('queued');
  if (count('running') > 0) parts.push(ui('{0} 执行中', count('running')));
  if (count('queued') > 0) parts.push(ui('{0} 排队', count('queued')));
  for (const [amount, label] of trackCounts(subtasks.filter(item => item.status !== 'rate_limited'), ui)) {
    if (amount) parts.push(`${amount} ${label}`);
  }
  if (count('rate_limited') > 0) parts.push(ui('{0} 限流', count('rate_limited')));
  if (count('canceled') > 0) parts.push(ui('{0} 已中止', count('canceled')));
  const base = parts.join(' / ');
  if (running && live === 0) return [base, ui('统筹汇总中')].filter(Boolean).join(' · ');
  return base;
}

function leadFleetSummary(subtasks: LeadSubtask[]): string {
  return AGENTS.map((agent) => {
    const items = subtasks.filter((subtask) => subtask.agent === agent);
    if (items.length === 0) return '';
    const label = AGENT_LABEL[agent];
    if (items.some((item) => item.status === 'running')) return `${label} 运行中`;
    if (items.some((item) => item.status === 'queued')) return `${label} 排队中`;
    if (items.some((item) => item.status === 'failed' || item.status === 'rate_limited')) {
      return `${label} 失败`;
    }
    if (items.every((item) => item.status === 'completed')) return `${label} 已完成`;
    return `${label} 已中止`;
  })
    .filter((part) => part.length > 0)
    .join(' / ');
}

function councilPhaseText(phase: ChatMessage['councilPhase']): string {
  if (phase === 'proposing') return '提案中';
  if (phase === 'critiquing') return '交叉质询中';
  if (phase === 'verdict') return '主席定稿中';
  if (phase === 'done') return '已定稿';
  return '议会进行中';
}

function councilRunningAction(phase: ChatMessage['councilPhase']): string {
  if (phase === 'proposing') return '独立提案中…';
  if (phase === 'critiquing') return '交叉质询中…';
  if (phase === 'verdict') return '主席定稿中…';
  return '议会进行中…';
}

function runningFallbackAction(message: ChatMessage): string {
  if (message.mode === 'lead') return '统筹规划中…';
  if (message.mode === 'council') return councilRunningAction(message.councilPhase);
  if (message.mode === 'meeting') return '正在输入…';
  return '思考与回复中…';
}

/** Prefer the tool that is actually executing right now for the live activity bar. */
function activeRunningTool(message: ChatMessage): ToolEventItem | undefined {
  const candidates: ToolEventItem[] = [
    ...(message.toolEvents ?? []),
    ...(message.blocks ?? []).flatMap((block) =>
      block.type === 'tool' && block.tool ? [block.tool] : [],
    ),
    ...(message.subtasks ?? []).flatMap((subtask) => subtask.toolEvents ?? []),
    ...(message.councilEntries ?? []).flatMap((entry) => entry.toolEvents ?? []),
  ];
  const running = candidates.filter((tool) => (tool.status ?? 'done') === 'running');
  if (running.length === 0) return undefined;
  running.sort((left, right) => (left.ts ?? '').localeCompare(right.ts ?? ''));
  return running[running.length - 1];
}

function hasRunningThinkingBlock(message: ChatMessage): boolean {
  const block = message.blocks?.at(-1);
  return Boolean(
    block &&
      block.type === 'thinking' &&
      !block.finishedAt &&
      block.durationMs === undefined,
  );
}

/**
 * Semantic, engine-agnostic description of what the turn is doing right now.
 * Running tools win, then running thinking, then the caller's fallback action.
 */
function describeLiveActivity(message: ChatMessage, fallback: string, ui: ReturnType<typeof useUiCopy>): string {
  if (message.mode === 'lead') {
    const subtasks = message.subtasks ?? [];
    if (subtasks.length > 0) {
      const active = subtasks.filter((subtask) => subtask.status === 'running').length;
      const completed = subtasks.filter((subtask) => subtask.status === 'completed').length;
      if (active > 0) return ui('{0} 条子轨运行中 ({1}/{2})', active, completed, subtasks.length);
    }
  }

  const tool = activeRunningTool(message);
  if (tool) {
    const action = describeToolAction(tool);
    const target = action.target?.trim();
    switch (action.category) {
      case 'command':
        return target ? ui('正在执行 {0}', target) : ui('正在执行命令…');
      case 'read':
        return target ? ui('正在读取 {0}', target) : ui('正在读取文件…');
      case 'search':
        return target ? ui('正在搜索 {0}', target) : ui('正在搜索…');
      case 'edit':
        return target ? ui('正在编辑 {0}', target) : ui('正在编辑文件…');
      case 'web':
        return target ? ui('正在浏览 {0}', target) : ui('正在浏览网页…');
      case 'subtask':
        return target ? ui('正在委派 {0}', target) : ui('正在委派子任务…');
      case 'approval':
        return ui('正在等待审批…');
      default:
        return target ? ui('正在执行 {0}', target) : ui('正在处理…');
    }
  }

  if (hasRunningThinkingBlock(message)) return ui('正在思考…');
  return ui(fallback || '正在思考…');
}

type TurnContextMenuState =
  | { kind: 'text'; x: number; y: number; selection: string }
  | { kind: 'file'; x: number; y: number; target: string; label: string };

interface TurnContextMenuActions {
  msg: ChatMessage;
  sessionId?: string;
  onOpenFile?: (target: string) => void;
  onOpenFilePopout?: (target: string) => void;
  onOpenLightbox?: (images: LightboxImageItem[], initialIndex?: number) => void;
  onAddFileToChat?: (path: string) => void;
  onOpenExternal?: (target: string, mode: 'open' | 'reveal' | 'browser') => void;
  onInsertIntoDraft?: (text: string, append?: boolean) => void;
  onQuoteReply?: (message: ChatMessage) => void;
  onHandoffDraft?: (targetAgent: AgentId, draftPrompt: string, label?: string) => void;
  onPinMeetingDecision?: (text: string) => void;
  onNotify?: (message: string) => void;
}

/**
 * Any right-click target that represents a concrete file/link. The turn-level
 * contextmenu handler detects these first so the file menu wins over the text menu.
 */
const FILE_CONTEXT_SELECTOR = [
  '.md-inline-file-code',
  '.md-file-link',
  '.md-file-link-wrap',
  '.md-file-ext-btn',
  '.msg-attach-chip',
  '.gpt-step-detail-file',
  '.gpt-trace-file',
  '.msg-user-image-button',
].join(', ');

function cleanContextTarget(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(/\u0000/g, '')
    .trim()
    .replace(/^[<"'`]+/, '')
    .replace(/[>"'`]+$/, '')
    .trim();
}

/** Markdown chips put the real target after the final full-width colon. */
function contextTargetFromTitle(title: string | null | undefined): string {
  const value = (title ?? '').trim();
  if (!value) return '';
  const marker = value.lastIndexOf('：');
  return cleanContextTarget(marker >= 0 ? value.slice(marker + 1) : value);
}

function contextFileLabel(target: string): string {
  const withoutLocation = target.replace(/#.*$/, '').replace(/:\d+(?::\d+)?(?:-\d+)?$/, '');
  return withoutLocation.split(/[\\/]/).filter(Boolean).at(-1) ?? target;
}

function detectFileContext(node: Element): { target: string; label: string } | null {
  const chip = node.closest<HTMLElement>(FILE_CONTEXT_SELECTOR);
  if (!chip) return null;

  if (chip.classList.contains('msg-user-image-button')) {
    const title = chip.getAttribute('title') ?? '';
    const separator = title.lastIndexOf(' · ');
    const target = cleanContextTarget(separator >= 0 ? title.slice(separator + 3) : title);
    return target ? { target, label: contextFileLabel(target) } : null;
  }

  if (chip.classList.contains('msg-attach-chip')) {
    const target = cleanContextTarget(chip.getAttribute('title'));
    return target
      ? { target, label: chip.textContent?.trim() || contextFileLabel(target) }
      : null;
  }

  if (chip.classList.contains('md-file-link-wrap') || chip.classList.contains('md-file-ext-btn')) {
    const anchor = chip.classList.contains('md-file-ext-btn')
      ? chip.closest('.md-file-link-wrap')?.querySelector<HTMLAnchorElement>('a.md-file-link')
      : chip.querySelector<HTMLAnchorElement>('a.md-file-link');
    const target = cleanContextTarget(anchor?.getAttribute('href') ?? anchor?.textContent);
    return target
      ? { target, label: (anchor?.textContent ?? '').trim() || contextFileLabel(target) }
      : null;
  }

  if (chip.classList.contains('md-file-link')) {
    const target = cleanContextTarget(chip.getAttribute('href') ?? chip.textContent);
    return target
      ? { target, label: (chip.textContent ?? '').trim() || contextFileLabel(target) }
      : null;
  }

  const titleTarget = contextTargetFromTitle(chip.getAttribute('title'));
  if (titleTarget) {
    return { target: titleTarget, label: contextFileLabel(titleTarget) };
  }

  const codeTarget = cleanContextTarget(chip.querySelector('code')?.textContent);
  return codeTarget ? { target: codeTarget, label: contextFileLabel(codeTarget) } : null;
}

/** Only treat a selection as message-scoped when it actually lives inside this turn. */
function selectedTextWithin(element: Element): string {
  if (typeof window === 'undefined') return '';
  const selection = window.getSelection();
  const text = selection?.toString().trim() ?? '';
  if (!selection || !text) return '';
  const isInside = (node: Node | null): boolean => {
    if (!node) return false;
    const candidate = node.nodeType === Node.TEXT_NODE ? node.parentNode : node;
    return candidate instanceof Node && element.contains(candidate);
  };
  if (!selection.anchorNode && !selection.focusNode) return text;
  return isInside(selection.anchorNode) || isInside(selection.focusNode) ? text : '';
}

function useTurnContextMenu(): {
  contextMenu: TurnContextMenuState | null;
  openContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  closeContextMenu: () => void;
} {
  const [contextMenu, setContextMenu] = useState<TurnContextMenuState | null>(null);
  const openContextMenu = (event: React.MouseEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    // The menu is portaled to <body> but still bubbles through the React tree;
    // never let a right-click on the menu itself reopen the turn menu.
    if (target.closest('.context-menu')) return;
    const file = detectFileContext(target);
    event.preventDefault();
    event.stopPropagation();
    if (file) {
      setContextMenu({
        kind: 'file',
        x: event.clientX,
        y: event.clientY,
        target: file.target,
        label: file.label,
      });
      return;
    }
    setContextMenu({
      kind: 'text',
      x: event.clientX,
      y: event.clientY,
      selection: selectedTextWithin(event.currentTarget),
    });
  };
  return {
    contextMenu,
    openContextMenu,
    closeContextMenu: () => setContextMenu(null),
  };
}

function notifyClipboard(
  value: string,
  successMessage: string,
  onNotify?: (message: string) => void,
): void {
  if (!value.trim()) {
    onNotify?.('没有可复制的内容');
    return;
  }
  const clipboard = navigator.clipboard;
  if (!clipboard || typeof clipboard.writeText !== 'function') {
    onNotify?.('剪贴板不可用');
    return;
  }
  void clipboard
    .writeText(value)
    .then(() => onNotify?.(successMessage))
    .catch(() => onNotify?.('复制失败'));
}

/** Quote block for the composer, clipped so a huge turn cannot flood the draft. */
function quoteForDraft(text: string, max = 1600): string {
  const trimmed = text.replace(/\r\n/g, '\n').trim();
  if (!trimmed) return '';
  const clipped = trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
  return clipped
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

function fileLinkForTarget(raw: string): string {
  const target = cleanContextTarget(raw);
  if (!target) return '';
  if (/^(?:file|tape):\/\//i.test(target)) return target;
  if (/[#?]/.test(target) || /:\d+(?::\d+)?(?:-\d+)?$/.test(target)) return target;
  if (/^[a-zA-Z]:[\\/]/.test(target)) return `file:///${target.replace(/\\/g, '/')}`;
  if (target.startsWith('/')) return `file://${target}`;
  return target;
}

/** All images the persisted message already knows about, in display order. */
function collectMessageLightboxImages(msg: ChatMessage): LightboxImageItem[] {
  const items: LightboxImageItem[] = [];
  const seen = new Set<string>();
  const push = (src: string | undefined, path: string | undefined, name: string) => {
    const key = path || src || name;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ src, path, name });
  };
  for (const attachment of msg.attachments ?? []) {
    push(attachment.dataUrl, attachment.path, attachment.name);
  }
  for (const attachment of msg.fileAttachments ?? []) {
    if (attachment.kind !== 'image') continue;
    push(attachment.previewDataUrl, attachment.path, attachment.name);
  }
  return items;
}

function buildTurnContextGroups(
  state: TurnContextMenuState,
  actions: TurnContextMenuActions,
): ContextMenuGroup[] {
  if (state.kind === 'file') {
    const target = state.target;
    const label = state.label;
    const image = isImageFilePath(target);
    const previewItems: ContextMenuItem[] = [];

    if (actions.onOpenFile) {
      previewItems.push({
        id: 'preview',
        label: '侧边预览',
        icon: <Eye size={13} />,
        onSelect: () => actions.onOpenFile?.(target),
      });
    }
    if (image && actions.onOpenLightbox) {
      previewItems.push({
        id: 'lightbox',
        label: '全屏看图',
        icon: <Maximize2 size={13} />,
        onSelect: () => {
          const clicked: LightboxImageItem = {
            path: target,
            name: label || contextFileLabel(target),
          };
          const images = collectMessageLightboxImages(actions.msg);
          const clickedIndex = images.findIndex((item) => item.path === target);
          if (clickedIndex >= 0) {
            actions.onOpenLightbox?.(images, clickedIndex);
            return;
          }
          actions.onOpenLightbox?.([...images, clicked], images.length);
        },
      });
    } else if (actions.onOpenFilePopout) {
      previewItems.push({
        id: 'popout',
        label: '弹出大窗预览',
        icon: <PanelRightOpen size={13} />,
        onSelect: () => actions.onOpenFilePopout?.(target),
      });
    }

    const attachItems: ContextMenuItem[] = actions.onAddFileToChat
      ? [
          {
            id: 'add-chat',
            label: '作为附件加入当前对话',
            icon: <MessageSquarePlus size={13} />,
            onSelect: () => actions.onAddFileToChat?.(target),
          },
        ]
      : [];

    const copyItems: ContextMenuItem[] = [
      {
        id: 'copy-path',
        label: '复制路径',
        icon: <Copy size={13} />,
        onSelect: () => notifyClipboard(target, '已复制路径', actions.onNotify),
      },
      {
        id: 'copy-line-link',
        label: '复制带行号链接',
        icon: <Link2 size={13} />,
        onSelect: () =>
          notifyClipboard(fileLinkForTarget(target), '已复制带行号链接', actions.onNotify),
      },
    ];

    const openExternal = (mode: 'open' | 'reveal') => {
      if (actions.onOpenExternal) {
        actions.onOpenExternal(target, mode);
        return;
      }
      void window.agentHub
        .openExternalTarget(target, mode)
        .then((result) => {
          if (!result.ok) actions.onNotify?.(result.error || '无法打开目标');
        })
        .catch(() => actions.onNotify?.('无法打开目标'));
    };

    const externalItems: ContextMenuItem[] = [
      {
        id: 'reveal',
        label: '在资源管理器中显示',
        icon: <FolderOpen size={13} />,
        onSelect: () => openExternal('reveal'),
      },
      {
        id: 'open-external',
        label: '外部打开',
        icon: <ExternalLink size={13} />,
        onSelect: () => openExternal('open'),
      },
    ];

    return [
      { items: previewItems },
      { items: attachItems },
      { items: copyItems },
      { items: externalItems },
    ].filter((group) => group.items.length > 0);
  }

  const selection = state.selection.trim();
  const snippet = (selection || actions.msg.text).trim();
  const quoted = quoteForDraft(snippet);
  const groups: ContextMenuGroup[] = [];

  const copyItems: ContextMenuItem[] = [];
  if (selection) {
    copyItems.push({
      id: 'copy-selection',
      label: '复制选中文字',
      icon: <Copy size={13} />,
      onSelect: () => notifyClipboard(selection, '已复制选中文字', actions.onNotify),
    });
  }
  copyItems.push({
    id: 'copy-message',
    label: '复制整条消息',
    icon: <Copy size={13} />,
    onSelect: () => notifyClipboard(actions.msg.text, '已复制整条消息', actions.onNotify),
  });
  groups.push({ items: copyItems });

  if (actions.onInsertIntoDraft || actions.onQuoteReply) {
    groups.push({
      items: [
        {
          id: 'quote-draft',
          label: selection ? '引用选中文字到草稿' : '引用整条消息到草稿',
          icon: <MessageSquare size={13} />,
          disabled: !snippet,
          onSelect: () => {
            if (actions.onInsertIntoDraft) actions.onInsertIntoDraft(`${quoted}\n`, true);
            else actions.onQuoteReply?.(actions.msg);
          },
        },
      ],
    });
  }

    if (actions.onHandoffDraft && snippet) {
    for (const action of Object.values(HANDOFF_INTENTS)) {
      groups.push({ items: AGENTS.map((agent) => ({
        id: `handoff-${action.label}-${agent}`,
        label: `交 ${AGENT_LABEL[agent]} ${action.label}`,
        icon: <ArrowRightLeft size={13} />,
        onSelect: () => actions.onHandoffDraft?.(agent, `${action.instruction}\n\n${quoted}\n`, action.label),
      })) });
    }
  }

  if (actions.onPinMeetingDecision) {
    groups.push({
      items: [
        {
          id: 'pin-decision',
          label: '写入黑板决策',
          icon: <BookmarkPlus size={13} />,
          disabled: !snippet,
          onSelect: () => actions.onPinMeetingDecision?.(snippet),
        },
      ],
    });
  }

  const sessionId = actions.sessionId;
  if (sessionId && actions.msg.id) {
    groups.push({
      items: [
        {
          id: 'copy-deeplink',
          label: '复制消息深度链接',
          icon: <Link2 size={13} />,
          onSelect: () =>
            notifyClipboard(
              buildMessageDeepLink(sessionId, actions.msg.id),
              '已复制消息深度链接',
              actions.onNotify,
            ),
        },
      ],
    });
  }

  return groups;
}

const MarkdownCodeBlock: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const ui = useUiCopy();
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const lines = code.split('\n');
  const totalLines = code.length === 0 ? 0 : lines.length;
  const collapsible = totalLines > CODE_COLLAPSE_LINE_COUNT;
  const collapsed = collapsible && !expanded;
  const visibleCode = collapsed ? lines.slice(0, CODE_COLLAPSE_LINE_COUNT).join('\n') : code;

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className={`md-code-block${collapsed ? ' md-code-collapsed' : ''}`}>
      <div className="md-code-head">
        <span className="md-code-lang">{language || 'text'}</span>
        <div className="md-code-actions">
          {collapsible && (
            <button
              type="button"
              className="md-code-btn md-code-toggle"
              onClick={() => setExpanded((value) => !value)}
              aria-expanded={expanded}
              title={expanded ? ui("收起这段代码") : ui("展开完整代码")}
            >
              {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>{expanded ? ui("收起") : ui("展开全部 {0} 行", totalLines)}</span>
            </button>
          )}
          <button
            type="button"
            className="md-code-btn md-code-copy"
            onClick={() => {
              void handleCopy();
            }}
            title={ui("复制代码")}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? ui("已复制") : ui("复制")}</span>
          </button>
        </div>
      </div>
      <pre className="md-code-pre">
        <code className={language && language !== 'text' ? `language-${language}` : undefined}>
          {visibleCode}
        </code>
      </pre>
    </div>
  );
};

/** File types that can be opened in the Tape preview from an inline code span. */
const INLINE_FILE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'css', 'scss',
  'html', 'md', 'mdx', 'txt', 'log', 'py', 'rs', 'go', 'java', 'c', 'cpp',
  'h', 'cs', 'sh', 'ps1', 'cmd', 'bat', 'yml', 'yaml', 'toml', 'xml', 'sql',
  'svg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'ico', 'pdf', 'pptx', 'docx', 'csv',
]);

/** Optional trailing location hint: `:12`, `:12-20`, `#L12`, `#L12-L20`. */
const INLINE_FILE_LOCATION_RE = /(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i;

/** Pure versions such as `v1.2.3`, `0.1.0`, `2.0.0-beta.1` are not files. */
const VERSION_ONLY_RE = /^v?\d+(?:\.\d+){1,3}(?:[-+][0-9a-z.-]+)?$/i;

/** Code syntax that never appears in a real path we want to make clickable. */
const CODE_SYNTAX_RE = /[()[\]{};=<>"'`|&]/;

/** `console.log` would otherwise pass because `.log` is a previewable extension. */
const CODE_MEMBER_CHAIN_RE = /^console\.[a-z]+$/i;

/**
 * Decide whether an inline code span is really a file reference. Deliberately
 * conservative: a false positive turns ordinary code (`msg.usage.inputTokens`,
 * `v1.2.3`, `npm run dev`) into a misleading file chip.
 */
function looksLikeInlineFilePath(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  if (text.length < 3 || text.length > 240) return false;
  if (/\s/.test(text)) return false;
  if (text.startsWith('-')) return false; // CLI flags such as `--out`
  if (/^https?:\/\//i.test(text)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !/^file:\/\//i.test(text)) return false;
  if (VERSION_ONLY_RE.test(text)) return false;
  if (CODE_SYNTAX_RE.test(text)) return false;
  if (/^(?:npm|npx|pnpm|yarn|bun|node|deno|pip3?|cargo|rustc|go|git|tsc|vite|eslint|prettier)(?:\s|$)/i.test(text)) {
    return false;
  }

  const withoutLocation = text.replace(INLINE_FILE_LOCATION_RE, '');
  const fileUrl = /^file:\/\//i.test(withoutLocation);
  const windowsAbsolute = /^[a-zA-Z]:[\\/]/.test(withoutLocation);
  const pathPart = fileUrl ? withoutLocation.replace(/^file:\/\//i, '') : withoutLocation;
  if (!pathPart) return false;

  const basename = pathPart.split(/[\\/]/).pop() ?? '';
  if (!basename || basename === '.' || basename === '..') return false;

  const extension = /\.([a-z0-9]+)$/i.exec(basename)?.[1]?.toLowerCase();
  if (!extension || !INLINE_FILE_EXTENSIONS.has(extension)) return false;

  const hasSeparator = /[\\/]/.test(pathPart);
  // Absolute/file URLs and paths with separators are already strong signals.
  if (fileUrl || windowsAbsolute || hasSeparator) return true;

  // A bare filename must look like one word, not a dotted member-access chain.
  if (basename.split('.').length - 1 > 3) return false;
  if (CODE_MEMBER_CHAIN_RE.test(basename)) return false;
  return /^[a-z0-9._-]+$/i.test(basename);
}

type MarkdownCodeProps = React.ComponentProps<'code'> & {
  node?: unknown;
  onOpenFile?: (target: string) => void;
  onOpenExternal?: (target: string, mode: 'open' | 'reveal' | 'browser') => void;
};

/**
 * Inline code stays a plain `<code>`, except when it names a file: then it
 * becomes a quiet one-click chip. Fenced blocks render the toolbar container.
 * The `pre` renderer is neutralised so the generated wrapper never nests a `<pre>`.
 */
const MarkdownCode: React.FC<MarkdownCodeProps> = ({
  className,
  children,
  node: _node,
  onOpenFile,
  onOpenExternal,
  ...rest
}) => {
  const ui = useUiCopy();
  const raw = String(children ?? '');
  const code = raw.replace(/\n$/, '');
  const languageMatch = /language-([^\s]+)/.exec(className ?? '');
  // Tape presents workspace proposals through the approval UI.
  if (languageMatch?.[1] === 'tape-actions' || languageMatch?.[1] === 'tape-edits') return null;

  const isFenced = Boolean(languageMatch) || code.includes('\n');

  if (!isFenced) {
    if (looksLikeInlineFilePath(code)) {
      const target = code.trim();
      return (
        <button
          type="button"
          className="md-inline-file-code"
          title={ui("点击在侧边打开预览（Ctrl+点击外部打开）：{0}", target)}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (event.ctrlKey || event.metaKey || event.altKey) {
              if (onOpenExternal) onOpenExternal(target, 'open');
              else void window.agentHub.openExternalTarget(target, 'open');
              return;
            }
            if (onOpenFile) onOpenFile(target);
            else void window.agentHub.openExternalTarget(target, 'open');
          }}
        >
          <FileText size={11} className="md-link-icon" aria-hidden="true" />
          <code>{code}</code>
        </button>
      );
    }

    return (
      <code className={className} {...rest}>
        {children}
      </code>
    );
  }

  return <MarkdownCodeBlock language={languageMatch?.[1] ?? 'text'} code={code} />;
};

const MarkdownPre: React.FC<React.ComponentProps<'pre'> & { node?: unknown }> = ({ children }) => (
  <>{children}</>
);

function isHttpUrl(href: string): boolean {
  return /^https?:\/\//i.test(href.trim());
}

function isLocalFileHref(href: string): boolean {
  const s = href.trim();
  if (!s || s.startsWith('#') || /^mailto:/i.test(s) || isHttpUrl(s)) return false;
  return (
    /^file:\/\//i.test(s) ||
    /^\/?[a-zA-Z]:[\\/]/.test(s) ||
    /[\\/]/.test(s) ||
    /\.[a-zA-Z0-9]{1,8}(?:#L\d+(?:-L?\d+)?)?$/.test(s)
  );
}

export function buildMarkdownComponents(
  onOpenFile?: (target: string) => void,
  onOpenExternal?: (target: string, mode: 'open' | 'reveal' | 'browser') => void,
  onOpenLightbox?: (images: LightboxImageItem[], initialIndex?: number) => void,
  onOpenDeepLink?: (url: string) => void,
  ui: ReturnType<typeof useUiCopy> = (text, ...values) => text.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)] ?? '')),
): Components {
  return {
    code: (props) => (
      <MarkdownCode
        {...props}
        onOpenFile={onOpenFile}
        onOpenExternal={onOpenExternal}
      />
    ),
    pre: MarkdownPre,
    img: ({ src, alt, title, className, node: _node, ...rest }) => {
      const rawSrc = typeof src === 'string' ? src.trim() : '';
      const resolvedSrc = rawSrc ? markdownUrlTransform(rawSrc) : '';
      const fileName =
        resolvedSrc.split(/[?#]/)[0].split(/[\\/]/).filter(Boolean).at(-1) || '图片';
      const name = (alt ?? '').trim() || fileName;
      const mergedClassName = ['md-zoomable-image', className].filter(Boolean).join(' ');

      if (!onOpenLightbox || !resolvedSrc) {
        return (
          <img
            {...rest}
            src={resolvedSrc || undefined}
            alt={alt ?? ''}
            title={title}
            className={className}
          />
        );
      }

      const openLightbox = () => {
        onOpenLightbox?.([{ src: resolvedSrc, path: rawSrc, name }], 0);
      };

      return (
        <img
          {...rest}
          src={resolvedSrc}
          alt={alt ?? ''}
          className={mergedClassName}
          title={ui("点击全屏放大查看")}
          role="button"
          tabIndex={0}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            openLightbox();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            event.stopPropagation();
            openLightbox();
          }}
        />
      );
    },
    a: ({ href, children, node: _node, ...rest }) => {
      const target = typeof href === 'string' ? href.trim() : '';

      const deepLink = target ? parseTapeDeepLink(target) : null;
      if (deepLink) {
        if (!onOpenDeepLink) {
          return (
            <a {...rest} href={target} className="md-deep-link">
              {children}
            </a>
          );
        }
        return (
          <a
            {...rest}
            href={target}
            className="md-deep-link"
            title={ui("在 Tape 内打开：{0}", target)}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onOpenDeepLink?.(target);
            }}
          >
            {children}
            <Link2 size={11} className="md-link-icon" aria-hidden="true" />
          </a>
        );
      }

      if (target && isHttpUrl(target)) {
        return (
          <a
            {...rest}
            href={target}
            className="md-ext-link"
            title={ui("在外部浏览器中打开：{0}", target)}
            onClick={(event) => {
              event.preventDefault();
              if (onOpenExternal) onOpenExternal(target, 'browser');
              else void window.agentHub.openExternalTarget(target, 'browser');
            }}
          >
            {children}
            <ExternalLink size={11} className="md-link-icon" aria-hidden="true" />
          </a>
        );
      }

      if (target && isLocalFileHref(target)) {
        return (
          <span className="md-file-link-wrap">
            <a
              {...rest}
              href={target}
              className="md-file-link"
              title={ui("点击在 Tape 内预览（Ctrl+点击用系统默认应用打开）：{0}", target)}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (event.ctrlKey || event.metaKey || event.altKey) {
                  if (onOpenExternal) onOpenExternal(target, 'open');
                  else void window.agentHub.openExternalTarget(target, 'open');
                  return;
                }
                if (onOpenFile) onOpenFile(target);
                else void window.agentHub.openExternalTarget(target, 'open');
              }}
            >
              <FileText size={11} className="md-link-icon" aria-hidden="true" />
              <span>{children}</span>
            </a>
            <button
              type="button"
              className="md-file-ext-btn"
              title={ui("用外部默认应用打开：{0}", target)}
              aria-label={ui("外部打开 {0}", target)}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (onOpenExternal) onOpenExternal(target, 'open');
                else void window.agentHub.openExternalTarget(target, 'open');
              }}
            >
              <ExternalLink size={10} />
            </button>
          </span>
        );
      }

      return (
        <a
          {...rest}
          href={target || '#'}
          onClick={(event) => {
            if (!target || target === '#') {
              event.preventDefault();
              return;
            }
            if (target.startsWith('#')) {
              event.preventDefault();
              try {
                const id = decodeURIComponent(target.slice(1));
                const anchor = id ? document.getElementById(id) : null;
                anchor?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              } catch {
                // ignore malformed fragment
              }
            }
          }}
        >
          {children}
        </a>
      );
    },
  };
}

/** Ticks at 200ms only while `running`, so live clocks stay cheap when idle. */
function useElapsedMs(createdAt: string | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [createdAt, running]);
  if (!createdAt) return 0;
  const startedAt = Date.parse(createdAt);
  return Number.isNaN(startedAt) ? 0 : Math.max(0, now - startedAt);
}

const LiveElapsed: React.FC<{ createdAt: string; running: boolean; className?: string }> = ({
  createdAt,
  running,
  className,
}) => {
  const elapsed = useElapsedMs(createdAt, running);
  if (!running) return null;
  return <span className={className ?? 'subtask-duration live-clock'}>{formatElapsed(elapsed)}</span>;
};

const InlineTrackPill: React.FC<{
  message: ChatMessage;
  onOpenTrackDeck: (trackId?: string) => void;
}> = ({ message, onOpenTrackDeck }) => {
  const ui = useUiCopy();
  const subtasks = (message.subtasks ?? []).map(displayedWorker);
  if (message.mode === 'lead' && subtasks.length > 0) {
    const fleet = leadFleetSummary(subtasks);
    const statusSummary = leadSubtaskStatusSummary(
      subtasks,
      message.status === 'running',
      ui,
    );
    const label = ui('已委派 {0} 条分轨{1}', subtasks.length, statusSummary ? ` · ${statusSummary}` : '');
    const routes = modelRouteSummary(subtasks);
    return (
      <button
        type="button"
        className="inline-track-pill"
        onClick={() => onOpenTrackDeck(subtasks[0]?.id)}
        title={`${label}${fleet ? ` · ${fleet}` : ''}${routes ? ` · 路由 ${routes}` : ''} · 打开多轨运行工作台查看工具轨迹与完整输出`}
      >
        <span className="inline-track-pill-icon">
          <ListChecks size={12} />
        </span>
        <span className="inline-track-pill-text">{label}</span>
        {routes && (
          <span className="inline-track-pill-routes" title={ui("子任务模型 / 思考强度：{0}", routes)}>
            {routes}
          </span>
        )}
        <span className="inline-track-pill-cta">{ui("查看轨道 →")}</span>
      </button>
    );
  }

  const entries = message.councilEntries ?? [];
  if (message.mode === 'council' && entries.length > 0) {
    const participantCount =
      message.councilParticipants?.length ?? new Set(entries.map((entry) => entry.agent)).size;
    const phase = message.councilConverged ? '已达成共识' : councilPhaseText(message.councilPhase);
    const label = `议会 ${participantCount} 方 · ${phase} (${entries.length} 条发言)`;
    const routes = modelRouteSummary(entries);
    return (
      <button
        type="button"
        className="inline-track-pill"
        onClick={() => onOpenTrackDeck(entries[0]?.id)}
        title={`${label}${routes ? ` · 路由 ${routes}` : ''} · 打开多轨运行工作台查看各轮观点`}
      >
        <span className="inline-track-pill-icon">
          <Waypoints size={12} />
        </span>
        <span className="inline-track-pill-text">{label}</span>
        {routes && (
          <span className="inline-track-pill-routes" title={ui("席位模型 / 思考强度：{0}", routes)}>
            {routes}
          </span>
        )}
        <span className="inline-track-pill-cta">{ui("查看各轮观点 →")}</span>
      </button>
    );
  }

  return null;
};

interface UserImageItem {
  id: string;
  name: string;
  path: string;
  src?: string;
}

const MEETING_MENTION_HIGHLIGHT_RE =
  new RegExp('(@(?:Antigravity|所有人|全体成员|deepseek|all|user|我|' + AGENTS.join('|') + '))(?![A-Za-z0-9_])', 'gi');

/** Inline @Antigravity / @Codex / @DSH / @所有人 highlights for meeting chats. */
function renderMeetingMentions(text: string): React.ReactNode {
  const nodes: React.ReactNode[] = [];
  const regex = new RegExp(MEETING_MENTION_HIGHLIGHT_RE.source, 'gi');
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[1];
    const alias = token.slice(1).toLowerCase();
    const agent: AgentId | undefined =
      alias === 'anti' || alias === 'antigravity'
        ? 'anti'
        : alias === 'codex'
          ? 'codex'
          : alias === 'dsh' || alias === 'deepseek'
            ? 'dsh'
            : undefined;
    nodes.push(
      <span
        key={`mention-${key}`}
        className={`meeting-mention-tag${agent ? ` agent-${agent}` : ''}`}
      >
        {token}
      </span>,
    );
    key += 1;
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes.length > 0 ? nodes : text;
}

const MeetingQuoteBox: React.FC<{ preview?: MeetingQuotePreview }> = ({ preview }) => {
  if (!preview) return null;
  return (
    <div className="meeting-quote-box">
      <strong>{preview.author}</strong>
      {'：'}
      {preview.excerpt}
    </div>
  );
};

function meetingThinkingDuration(msg: ChatMessage): number {
  return (msg.blocks ?? []).reduce(
    (total, block) =>
      block.type === 'thinking' ? total + (block.durationMs ?? 0) : total,
    0,
  );
}

function meetingToolSummary(tools: ToolEventItem[]): string {
  const readFiles = new Set<string>();
  const editedFiles = new Set<string>();
  let otherActions = 0;
  for (const tool of tools) {
    const paths = tool.filePaths ?? [];
    if (tool.status !== 'running' && paths.length > 0 && /读取|阅读|查阅|查看|搜索/i.test(tool.label)) {
      paths.forEach((path) => readFiles.add(path));
    } else if (tool.status !== 'running' && paths.length > 0 && toolLooksLikeWrite(tool)) {
      paths.forEach((path) => editedFiles.add(path));
    } else {
      otherActions += 1;
    }
  }
  return [
    readFiles.size > 0 ? `查阅了 ${readFiles.size} 个文件` : '',
    editedFiles.size === 1
      ? `编辑 ${traceFileName([...editedFiles][0])}`
      : editedFiles.size > 1
        ? `编辑 ${editedFiles.size} 个文件`
        : '',
    otherActions > 0 ? `${otherActions} 个工具动作` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function collectMeetingTools(msg: ChatMessage): ToolEventItem[] {
  const tools: ToolEventItem[] = [];
  const seen = new Set<string>();
  for (const tool of msg.toolEvents ?? []) {
    if (seen.has(tool.id)) continue;
    seen.add(tool.id);
    tools.push(tool);
  }
  for (const block of msg.blocks ?? []) {
    if (block.type !== 'tool' || !block.tool || seen.has(block.tool.id)) continue;
    seen.add(block.tool.id);
    tools.push(block.tool);
  }
  return tools;
}

const UserTurn: React.FC<{
  msg: ChatMessage;
  messageIndex: number;
  onEditResend?: (messageIndex: number, newText: string) => void;
  pending?: boolean;
  resendRouteLabel?: string;
  onOpenFile?: (target: string) => void;
  isSearchMatch?: boolean;
  isSearchCurrent?: boolean;
  meeting?: boolean;
  onQuoteReply?: (message: ChatMessage) => void;
  sessionId?: string;
  onOpenLightbox?: (images: LightboxImageItem[], initialIndex?: number) => void;
  onOpenFilePopout?: (target: string) => void;
  onAddFileToChat?: (path: string) => void;
  onOpenExternal?: (target: string, mode: 'open' | 'reveal' | 'browser') => void;
  onInsertIntoDraft?: (text: string, append?: boolean) => void;
  onHandoffDraft?: (targetAgent: AgentId, draftPrompt: string, label?: string) => void;
  onPinMeetingDecision?: (text: string) => void;
  onNotify?: (message: string) => void;
}> = ({
  msg,
  messageIndex,
  onEditResend,
  pending,
  resendRouteLabel,
  onOpenFile,
  isSearchMatch,
  isSearchCurrent,
  meeting = false,
  onQuoteReply,
  sessionId,
  onOpenLightbox,
  onOpenFilePopout,
  onAddFileToChat,
  onOpenExternal,
  onInsertIntoDraft,
  onHandoffDraft,
  onPinMeetingDecision,
  onNotify,
}) => {
  const ui = useUiCopy();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(msg.text);
  const [previewImage, setPreviewImage] = useState<{ src: string; name: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const { contextMenu, openContextMenu, closeContextMenu } = useTurnContextMenu();

  useEffect(() => {
    if (!editing) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [editing]);

  useEffect(() => {
    if (!previewImage) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setPreviewImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewImage]);

  const images = useMemo<UserImageItem[]>(() => {
    const items: UserImageItem[] = [];
    const seen = new Set<string>();
    const push = (item: UserImageItem) => {
      const key = item.path || item.id;
      if (seen.has(key)) return;
      seen.add(key);
      items.push(item);
    };
    for (const attachment of msg.attachments ?? []) {
      push({ id: attachment.id, name: attachment.name, path: attachment.path, src: attachment.dataUrl });
    }
    for (const attachment of msg.fileAttachments ?? []) {
      if (attachment.kind !== 'image') continue;
      push({
        id: attachment.id,
        name: attachment.name,
        path: attachment.path,
        src: attachment.previewDataUrl,
      });
    }
    return items;
  }, [msg.attachments, msg.fileAttachments]);

  const fileAttachments = useMemo<ComposerAttachment[]>(
    () => (msg.fileAttachments ?? []).filter((attachment) => attachment.kind !== 'image'),
    [msg.fileAttachments],
  );

  const beginEdit = () => {
    setDraft(msg.text);
    setEditing(true);
  };

  const cancelEdit = () => {
    setDraft(msg.text);
    setEditing(false);
  };

  const submitEdit = () => {
    if (!onEditResend) return;
    const newText = draft.trim();
    if (newText.length === 0) return;
    onEditResend(messageIndex, newText);
    setEditing(false);
  };

  const handleEditKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submitEdit();
    }
  };

  const openImage = (image: UserImageItem) => {
    if (onOpenLightbox) {
      const lightboxItems: LightboxImageItem[] = images.map((item) => ({
        src: item.src,
        path: item.path,
        name: item.name,
      }));
      const clickedIndex = Math.max(
        0,
        images.findIndex((item) => item.id === image.id),
      );
      onOpenLightbox(lightboxItems, clickedIndex);
      return;
    }
    if (onOpenFile) {
      onOpenFile(image.path);
      return;
    }
    if (image.src) {
      setPreviewImage({ src: image.src, name: image.name });
      return;
    }
    void window.agentHub.openExternalTarget(image.path, 'open').catch(() => undefined);
  };

  const openAttachment = (path: string) => {
    if (onOpenFile) {
      onOpenFile(path);
      return;
    }
    void window.agentHub.openExternalTarget(path, 'open').catch(() => undefined);
  };

  const draftRows = Math.min(10, Math.max(3, draft.split('\n').length));
  const contextMenuGroups = contextMenu
    ? buildTurnContextGroups(contextMenu, {
        msg,
        sessionId,
        onOpenFile,
        onOpenFilePopout,
        onOpenLightbox,
        onAddFileToChat,
        onOpenExternal,
        onInsertIntoDraft,
        onQuoteReply,
        onHandoffDraft,
        onPinMeetingDecision,
        onNotify,
      })
    : [];

  return (
    <div
      className={`msg-user-wrap${pending ? ' is-sending' : ''}${isSearchMatch ? ' is-search-match' : ''}${
        isSearchCurrent ? ' is-search-current' : ''
      }`}
      data-msg-id={msg.id}
      onContextMenu={openContextMenu}
    >
      {editing ? (
        <div className="msg-edit-box">
          <textarea
            ref={textareaRef}
            className="msg-edit-textarea"
            value={draft}
            rows={draftRows}
            placeholder={ui("编辑后保存并重新发送…")}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleEditKeyDown}
          />
          <div className="msg-edit-actions">
            <button
              type="button"
              className="action-chip msg-edit-save"
              onClick={submitEdit}
              disabled={draft.trim().length === 0}
            >
              <Check size={11} />
              <span>{ui("重发")}</span>
            </button>
            <button type="button" className="action-chip" onClick={cancelEdit}>
              <span>{ui("取消")}</span>
            </button>
            <span className="msg-edit-hint">{resendRouteLabel} {ui("· Ctrl+Enter 重发 · Esc 取消")}</span>
          </div>
        </div>
      ) : (
        <div
          className={`msg-user-bubble gpt-user-bubble${meeting ? ' meeting-user-bubble' : ''}`}
          title={new Date(msg.createdAt).toLocaleString()}
          style={{ border: 0, boxShadow: 'none' }}
        >
          {meeting && msg.replyToPreview && <MeetingQuoteBox preview={msg.replyToPreview} />}
          {msg.referencedSessions && msg.referencedSessions.length > 0 && (
            <div className="msg-user-refs">
              {msg.referencedSessions.map((ref) => (
                <span key={ref.sessionId} className="msg-user-ref-pill" title={ref.workspacePath || ref.title}>
                  <MessageSquare size={10} />
                  <span>@{ref.title}</span>
                </span>
              ))}
            </div>
          )}
          {images.length > 0 && (
            <div className="msg-user-attachments msg-user-image-grid" role="group" aria-label={ui("消息附带图片")}>
              {images.map((image) => (
                <button
                  key={image.id}
                  type="button"
                  className="msg-user-image-card msg-user-image-button"
                  title={`${image.name} · ${image.path}`}
                  aria-label={ui("预览图片 {0}", image.name)}
                  onClick={() => openImage(image)}
                >
                  {image.src ? (
                    <img src={image.src} alt={image.name} className="msg-user-image-thumb" />
                  ) : (
                    <span className="msg-user-image-fallback">{image.name}</span>
                  )}
                  <span className="msg-user-image-name">{image.name}</span>
                </button>
              ))}
            </div>
          )}
          {fileAttachments.length > 0 && (
            <div className="msg-user-file-attachments" role="group" aria-label={ui("消息附带文件与变更")}>
              {fileAttachments.map((attachment) => (
                <button
                  key={attachment.id}
                  type="button"
                  className={`msg-attach-chip is-${attachment.kind}`}
                  title={attachment.path}
                  aria-label={ui("打开附件 {0}", attachment.name)}
                  onClick={() => openAttachment(attachment.path)}
                >
                  <span className="msg-attach-chip-icon" aria-hidden="true">
                    {attachment.kind === 'folder' ? (
                      <Folder size={11} />
                    ) : attachment.kind === 'git-diff' ? (
                      <FileDiff size={11} />
                    ) : (
                      <FileText size={11} />
                    )}
                  </span>
                  <span className="msg-attach-chip-name">{attachment.name}</span>
                  <span className="msg-attach-chip-kind">
                    {attachment.kind === 'folder' ? ui("目录") : attachment.kind === 'git-diff' ? 'Git' : ui("文件")}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div>{meeting ? renderMeetingMentions(msg.text) : msg.text}</div>
        </div>
      )}
      {pending && <div className="msg-send-state" role="status">{msg.nativeGuidance ? ui("正在提交引导…") : ui("正在发送…")}</div>}
      {!pending && msg.nativeGuidance && <div className="msg-send-state">{ui("已提交引导 ·")}{' '}{AGENT_LABEL[msg.nativeGuidance.agent]}</div>}
      {!pending && !editing && (onEditResend || (meeting && onQuoteReply)) && (
        <div className="msg-user-tag gpt-user-actions">
          {onEditResend && (
            <button
              type="button"
              className="msg-edit-trigger"
              onClick={beginEdit}
              aria-label={ui("编辑并重新发送这条消息")}
              title={ui("编辑并重新发送这条消息")}
            >
              <Pencil size={10} />
            </button>
          )}
          {meeting && onQuoteReply && (
            <button
              type="button"
              className="msg-edit-trigger meeting-quote-action"
              onClick={() => onQuoteReply(msg)}
              aria-label={ui("引用这条消息回复")}
              title={ui("引用这条消息回复")}
            >
              <MessageSquare size={10} />
              <span>{ui("引用")}</span>
            </button>
          )}
        </div>
      )}
      {previewImage && (
        <div
          className="msg-user-image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={ui("预览图片 {0}", previewImage.name)}
          onClick={() => setPreviewImage(null)}
        >
          <button
            type="button"
            className="msg-user-image-lightbox-close"
            aria-label={ui("关闭图片预览")}
            onClick={(event) => {
              event.stopPropagation();
              setPreviewImage(null);
            }}
          >
            <X size={16} />
          </button>
          <img
            src={previewImage.src}
            alt={previewImage.name}
            className="msg-user-image-lightbox-img"
            onClick={(event) => event.stopPropagation()}
          />
          <span className="msg-user-image-lightbox-caption">{previewImage.name}</span>
        </div>
      )}
      <ContextMenu
        open={Boolean(contextMenu)}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        groups={contextMenuGroups}
        ariaLabel={contextMenu?.kind === 'file' ? ui('文件操作') : ui('消息操作')}
        onClose={closeContextMenu}
      />
    </div>
  );
};

const MeetingAssistantTurn: React.FC<{
  msg: ChatMessage;
  workspacePath?: string;
  markdownComponents: Components;
  onOpenFile?: (target: string) => void;
  onQuoteReply?: (message: ChatMessage) => void;
  onPromoteMeetingToLead?: (message?: ChatMessage) => void;
  onPinMeetingDecision?: (text: string) => void;
  isSearchMatch?: boolean;
  isSearchCurrent?: boolean;
  sessionId?: string;
  onOpenLightbox?: (images: LightboxImageItem[], initialIndex?: number) => void;
  onOpenFilePopout?: (target: string) => void;
  onAddFileToChat?: (path: string) => void;
  onOpenExternal?: (target: string, mode: 'open' | 'reveal' | 'browser') => void;
  onInsertIntoDraft?: (text: string, append?: boolean) => void;
  onHandoffDraft?: (targetAgent: AgentId, draftPrompt: string, label?: string) => void;
  onNotify?: (message: string) => void;
}> = ({
  msg,
  workspacePath,
  markdownComponents,
  onOpenFile,
  onQuoteReply,
  onPromoteMeetingToLead,
  onPinMeetingDecision,
  isSearchMatch,
  isSearchCurrent,
  sessionId,
  onOpenLightbox,
  onOpenFilePopout,
  onAddFileToChat,
  onOpenExternal,
  onInsertIntoDraft,
  onHandoffDraft,
  onNotify,
}) => {
  const ui = useUiCopy();
  const [copied, setCopied] = useState(false);
  const { contextMenu, openContextMenu, closeContextMenu } = useTurnContextMenu();
  const agent: AgentId = msg.agent ?? 'anti';
  const running = msg.status === 'running';
  const failed =
    msg.interruptionReason !== 'steered' &&
    Boolean(msg.error || msg.status === 'failed' || msg.status === 'rate_limited');
  const meetingRole = msg.meetingRole?.trim() ?? '';
  const modelLabel = shortModelLabel(msg.model);
  const effortLabel = formatEffortLabel(msg.effort);
  const thinkingBlocks = (msg.blocks ?? []).filter(
    (block) => block.type === 'thinking' && Boolean(block.text?.trim()),
  );
  const thinkingText =
    thinkingBlocks.length > 0
      ? thinkingBlocks.map((block) => block.text?.trim() ?? '').filter(Boolean).join('\n\n')
      : (msg.thinking?.trim() ?? '');
  const thinkingMs = meetingThinkingDuration(msg);
  const tools = collectMeetingTools(msg);
  const toolSummary = meetingToolSummary(tools);
  const detailsLabel = [
    toolSummary || (tools.length > 0 ? `${tools.length} 个工具动作` : ''),
    thinkingMs > 0
      ? `思考 ${formatDuration(thinkingMs)}`
      : thinkingText
        ? '思考过程'
        : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const summaryText = msg.text.trim();

  const handleCopy = async () => {
    if (!summaryText) return;
    try {
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const contextMenuGroups = contextMenu
    ? buildTurnContextGroups(contextMenu, {
        msg,
        sessionId,
        onOpenFile,
        onOpenFilePopout,
        onOpenLightbox,
        onAddFileToChat,
        onOpenExternal,
        onInsertIntoDraft,
        onQuoteReply,
        onHandoffDraft,
        onPinMeetingDecision,
        onNotify,
      })
    : [];

  return (
    <article
      className={`meeting-msg-row agent-${agent}${isSearchMatch ? ' is-search-match' : ''}${
        isSearchCurrent ? ' is-search-current' : ''
      }`}
      data-msg-id={msg.id}
      onContextMenu={openContextMenu}
    >
      <div className={`meeting-avatar agent-${agent}`} aria-hidden="true">
        <AgentIcon agent={agent} size={18} />
      </div>
      <div className="meeting-msg-col">
        <header className="meeting-msg-header">
          <span className="meeting-msg-author">{AGENT_LABEL[agent]}</span>
          {meetingRole && <span className="meeting-role-badge">{meetingRole}</span>}
          {modelLabel && <span className="meeting-model-tag">{modelLabel}</span>}
          {effortLabel && <span className="meeting-effort-tag">{effortLabel}</span>}
          {running && (
            <span className="msg-meta-inline gpt-turn-status is-running">
              <AgentIcon agent={agent} size={12} animated />
              {ui("正在输入…")}{' '}</span>
          )}
          {failed && (
            <span
              className="msg-meta-inline gpt-turn-status is-error"
              title={msg.error || ui("执行异常")}
            >
              <AlertTriangle size={11} />
              {msg.status === 'rate_limited' ? ui("触发限流") : ui("执行异常")}
            </span>
          )}
          <time className="meeting-msg-time" dateTime={msg.createdAt}>
            {new Date(msg.createdAt).toLocaleTimeString()}
          </time>
        </header>

        {msg.meetingPassed ? (
          <div className="meeting-pass-pill">
            <Check size={10} aria-hidden="true" />
            {ui("已过麦 · 无新增补充")}{' '}</div>
        ) : (
          <div
            className={`meeting-bubble agent-${agent}${msg.meetingSummary ? ' is-summary' : ''}`}
          >
            {msg.meetingSummary && <div className="meeting-summary-kicker">{ui("会议纪要")}</div>}
            {msg.replyToPreview && <MeetingQuoteBox preview={msg.replyToPreview} />}

            {detailsLabel && (
              <details className="meeting-bubble-tools">
                <summary>
                  <ChevronRight
                    size={11}
                    className="meeting-tools-chevron"
                    aria-hidden="true"
                  />
                  <span className="meeting-bubble-tools-label">{detailsLabel}</span>
                </summary>
                {thinkingText && (
                  <div className="meeting-tools-thinking">{thinkingText}</div>
                )}
                {tools.length > 0 && (
                  <ul className="gpt-trace-list">
                    {tools.map((tool) => {
                      const status = tool.status ?? 'done';
                      return (
                        <li
                          className={`gpt-trace-step ${status}`}
                          key={tool.id}
                          title={tool.detail}
                        >
                          <span>{tool.label}</span>
                          {onOpenFile && tool.filePaths?.length
                            ? tool.filePaths.map((path) => (
                                <React.Fragment key={path}>
                                  {' · '}
                                  <button
                                    type="button"
                                    className="gpt-trace-file md-inline-file-code"
                                    title={path}
                                    onClick={() => onOpenFile(path)}
                                  >
                                    {traceFileName(path)}
                                  </button>
                                </React.Fragment>
                              ))
                            : tool.detail
                              ? <span className="gpt-trace-tool-detail"> · {tool.detail}</span>
                              : null}
                          {status !== 'done' && (
                            <span className="gpt-trace-step-status">
                              {' · '}
                              {ui(TOOL_STATUS_LABEL[status])}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </details>
            )}

            {summaryText ? (
              <div className="markdown-body meeting-bubble-markdown">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  urlTransform={markdownUrlTransform}
                  components={markdownComponents}
                >
                  {msg.text}
                </ReactMarkdown>
              </div>
            ) : running ? (
              <span className="meeting-typing">
                {ui("正在输入")}{' '}<span className="meeting-typing-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              </span>
            ) : failed ? (
              <span className="meeting-bubble-error">
                <AlertTriangle size={11} aria-hidden="true" />
                {msg.error || ui("本轮执行异常")}
              </span>
            ) : null}

            <TurnFiles message={msg} text={msg.text} workspacePath={workspacePath} onPreview={onOpenFile} onExternal={onOpenExternal} />
            {msg.meetingSummary &&
              (onPromoteMeetingToLead || onPinMeetingDecision) && (
                <div className="meeting-summary-footer">
                  {onPromoteMeetingToLead && (
                    <button
                      type="button"
                      className="action-chip"
                      onClick={() => onPromoteMeetingToLead(msg)}
                      title={ui("把会议纪要填入统筹输入框，落地执行")}
                    >
                      <Sparkles size={11} aria-hidden="true" />
                      <span>{ui("转交统筹执行")}</span>
                    </button>
                  )}
                  {onPinMeetingDecision && (
                    <button
                      type="button"
                      className="action-chip"
                      onClick={() => onPinMeetingDecision(msg.text)}
                      disabled={!summaryText}
                      title={ui("把这条会议结论写入会话黑板的固定决策")}
                    >
                      <BookmarkPlus size={11} aria-hidden="true" />
                      <span>{ui("写入黑板决策")}</span>
                    </button>
                  )}
                </div>
              )}
          </div>
        )}

        {msg.status === 'completed' && (
          <div className="meeting-hover-actions">
            {onQuoteReply && (
              <button
                type="button"
                className="action-chip"
                onClick={() => onQuoteReply(msg)}
                title={ui("在输入框中引用这条发言回复")}
              >
                <MessageSquare size={11} aria-hidden="true" />
                <span>{ui("引用回复")}</span>
              </button>
            )}
            {onPromoteMeetingToLead && (
              <button
                type="button"
                className="action-chip"
                onClick={() => onPromoteMeetingToLead(msg)}
                title={ui("把这条发言填入统筹输入框")}
              >
                <ArrowRightLeft size={11} aria-hidden="true" />
                <span>{ui("转交统筹")}</span>
              </button>
            )}
            <button
              type="button"
              className="action-chip"
              onClick={() => void handleCopy()}
              disabled={!summaryText}
              title={summaryText ? ui("复制这条发言") : ui("没有可复制的文本")}
            >
              {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
              <span>{copied ? ui("已复制") : ui("复制")}</span>
            </button>
          </div>
        )}
      </div>
      <ContextMenu
        open={Boolean(contextMenu)}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        groups={contextMenuGroups}
        ariaLabel={contextMenu?.kind === 'file' ? ui('文件操作') : ui('消息操作')}
        onClose={closeContextMenu}
      />
    </article>
  );
};

import { useLocale } from '../utils/locale';
import { readEngineLimit } from '../../core/adapters/rate-limit';
import { commandResultFacts, commandResultFallback } from '../../shared/command-result';

const EN_FAILURE_LABELS: Partial<Record<FailureKind, string>> = {
  approval_blocked: 'Approval blocked',
  empty_output_exit_0: 'Exited without a reply',
  spawn_error: 'Could not start',
  lock_conflict: 'Write lock conflict',
  rate_limited: 'Rate limited',
};

function workspaceCommandView(msg: ChatMessage) {
  const command = msg.workspaceCommand;
  const ids = new Set<string>();
  if (!command || msg.operationContinuation) return { text: msg.text, ids };

  const audit = msg.approvals?.slice().reverse().find((entry) => entry.kind === 'command_exec' &&
    entry.decision !== 'deny' && entry.workspacePath === command.workspacePath &&
    entry.command?.command === command.command);
  const tools = [...(msg.toolEvents ?? []), ...(msg.blocks ?? []).flatMap((block) => block.tool ? [block.tool] : [])];
  if (audit) ids.add(audit.id);
  for (const item of tools) if (item.isCommand && item.label === command.command) ids.add(item.id);
  if (msg.status !== 'running') for (const id of [...ids]) ids.add(`${id}-diagnosis`);
  let text = msg.text;
  const saved = /(?:^|\n\n)\*\*(命令失败分析|结果分析)\*\*\n\n([\s\S]+)$/.exec(text);
  if (saved) text = text.slice(0, saved.index);
  if (command.status === 'failed') {
    // Earlier versions embedded both the log tail and diagnosis in the prose
    // that preceded the tool event. Keep the saved diagnosis after the card.
    const inlineFailure = /(?:^|\n\n)(?:\*\*命令输出（末尾）\*\*\n\n {4}[^\n]*(?:\n {4}[^\n]*)*|命令没有返回标准输出或错误输出。)(?:\n\n(\*\*命令失败分析\*\*[\s\S]*))?\s*$/.exec(text);
    if (inlineFailure) {
      text = text.slice(0, inlineFailure.index);
    }
  }
  const legacy = /(?:^|\n\n)终端输出\n\n( {4}[^\n]*(?:\n {4}[^\n]*)*)\s*$/.exec(text);
  const legacyOutput = legacy?.[1].replace(/^ {4}/gm, '');
  if (legacy && command.output.trimEnd() && legacyOutput?.trimEnd().endsWith(command.output.trimEnd())) text = text.slice(0, legacy.index);
  return { command, ids, text, savedAnalysis: saved?.[2] };
}

function legacyFileOutcome(message: ChatMessage) {
  if (message.status === 'running' || message.workspaceCommand || message.operationContinuation) return;
  const applied = new Set<string>();
  const created = new Set<string>();
  let partial = false;
  for (const { kind, decision, outcome } of message.approvals ?? []) {
    if (kind !== 'workspace_write' || decision === 'deny' ||
        (outcome?.status !== 'applied' && outcome?.status !== 'partial')) continue;
    for (const path of outcome.paths) applied.add(path);
    for (const path of outcome.createdPaths ?? []) created.add(path);
    partial ||= outcome.status === 'partial';
  }
  if (applied.size) return { count: applied.size, created: [...created].filter((path) => applied.has(path)).length, partial };
}

const AssistantTurn: React.FC<{
  msg: ChatMessage;
  workspacePath?: string;
  previousPart?: boolean;
  messageIndex: number;
  onRegenerate?: (messageIndex: number) => void;
  onCancelJob: (jobId: string) => void;
  onCancelLeadRun: (messageId: string) => void;
  onCancelCouncilRun: (messageId: string) => void;
  onOpenTrackDeck: (trackId?: string) => void;
  onPromoteVerdictToLead: (verdictText: string) => void;
  onRetryWithAgent?: (messageIndex: number, agent: AgentId) => void;
  searchNeedle?: string;
  onHandoffDraft: (targetAgent: AgentId, draftPrompt: string, label?: string) => void;
  onOpenCouncilCompare?: (message: ChatMessage) => void;
  onHandleMemorySuggestion?: (messageId: string, suggestionId: string, accept: boolean) => void;
  waitingForApproval?: boolean;
  /** Optional: collapse completed thinking/tool step groups (default true). */
  autoCollapseActions?: boolean;
  onOpenDiffDrawer?: (path?: string) => void;
  onOpenFile?: (target: string) => void;
  markdownComponents: Components;
  isSearchMatch?: boolean;
  isSearchCurrent?: boolean;
  sessionId?: string;
  onOpenLightbox?: (images: LightboxImageItem[], initialIndex?: number) => void;
  onOpenFilePopout?: (target: string) => void;
  onAddFileToChat?: (path: string) => void;
  onOpenExternal?: (target: string, mode: 'open' | 'reveal' | 'browser') => void;
  onInsertIntoDraft?: (text: string, append?: boolean) => void;
  onQuoteReply?: (message: ChatMessage) => void;
  onPinMeetingDecision?: (text: string) => void;
  onNotify?: (message: string) => void;
}> = ({
  msg,
  workspacePath,
  previousPart,
  messageIndex,
  onRegenerate,
  onCancelJob,
  onCancelLeadRun,
  onCancelCouncilRun,
  onOpenTrackDeck,
  onPromoteVerdictToLead,
  onRetryWithAgent,
  searchNeedle,
  onHandoffDraft,
  onOpenCouncilCompare,
  onHandleMemorySuggestion,
  waitingForApproval,
  autoCollapseActions = true,
  onOpenDiffDrawer,
  onOpenFile,
  markdownComponents,
  isSearchMatch,
  isSearchCurrent,
  sessionId,
  onOpenLightbox,
  onOpenFilePopout,
  onAddFileToChat,
  onOpenExternal,
  onInsertIntoDraft,
  onQuoteReply,
  onPinMeetingDecision,
  onNotify,
}) => {
  const ui = useUiCopy();
  const { locale, t } = useLocale();
  const [copied, setCopied] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [handoffAgent, setHandoffAgent] = useState<AgentId>(msg.agent ?? 'anti');
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const { contextMenu, openContextMenu, closeContextMenu } = useTurnContextMenu();

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreMenuOpen]);

  const agent: AgentId = msg.agent ?? 'anti';
  const directJobId = msg.jobId;
  const otherAgents: AgentId[] = AGENTS.filter((candidate) => candidate !== agent);
  const { command, ids: commandToolIds, text: displayText, savedAnalysis } = workspaceCommandView(msg);
  const resultAnalysis = msg.status !== 'running' && command && (command.analysis ||
    (command.status === 'failed' && savedAnalysis) || commandResultFacts(command, locale === 'en-US') || savedAnalysis ||
    commandResultFallback(command, locale === 'en-US'));
  const resultHeading = t('结果分析', 'Result analysis');
  const fileOutcome = previousPart ? undefined : legacyFileOutcome(msg);
  const receiptLines = new Set<string>();
  if (command?.status === 'applied' && command.exitCode === 0) receiptLines.add('Tape 已执行命令，退出码 0。');
  const commandNotice = command?.output.split(/\r?\n/, 1)[0];
  if (commandNotice && /^(终端命令|未批准终端命令)/.test(commandNotice)) receiptLines.add(commandNotice);
  for (const audit of msg.approvals ?? []) {
    if (audit.kind === 'workspace_write' && audit.decision !== 'deny' && audit.outcome?.paths.length) {
      receiptLines.add(`Tape 已修改：${audit.outcome.paths.join('、')}。`);
    }
  }
  const stripReceipts = (body: string) => receiptLines.size ? body.split('\n').map((line) => {
    const trimmed = line.trim();
    if (receiptLines.has(trimmed)) return '';
    const combined = [...receiptLines].find((receipt) => trimmed.startsWith(`${receipt} `));
    return combined ? trimmed.slice(combined.length).trimStart() : line;
  }).join('\n') : body;
  const displayedReply = [stripReceipts(displayText).trim(), resultAnalysis && `**${resultHeading}**\n\n${resultAnalysis}`].filter(Boolean).join('\n\n');
  const orderedBlocks = (msg.blocks ?? []).filter((block) => !block.tool || !commandToolIds.has(block.tool.id));
  const orderedToolIds = new Set(orderedBlocks.flatMap((block) => block.tool ? [block.tool.id, block.id] : []));
  const hasOrderedText = orderedBlocks.some((block) => block.type === 'text' && block.text?.trim());
  const orderedSegments = buildOrderedSegments(orderedBlocks);
  const lastOrderedBlockId = orderedBlocks.at(-1)?.id;
  const legacyThinking = orderedBlocks.length === 0 ? msg.thinking : undefined;
  const toolGroups = collectToolGroups(msg);
  const traceRows = toolGroups.flatMap((group) => group.tools.map((tool) => ({ group, tool })))
    .filter(({ group, tool }) => group.role !== 'main' || (!commandToolIds.has(tool.id) && !orderedToolIds.has(tool.id)))
    .sort((left, right) => (left.tool.ts ?? msg.createdAt).localeCompare(right.tool.ts ?? msg.createdAt));
  const showToolSources =
    toolGroups.length > 1 || toolGroups.some((group) => group.role !== 'main');
  const runningAction = latestMessageAction(msg) || runningFallbackAction(msg);
  const canStop =
    msg.status === 'running' &&
    (msg.mode === 'lead' || msg.mode === 'council' || Boolean(directJobId));
  const showDiffChip =
    msg.status === 'completed' && Boolean(onOpenDiffDrawer) && hasWriteActivity(msg);
  const cacheStats = computeCacheHitStats(msg.usage);
  const modelLabel = shortModelLabel(msg.model);
  const effortLabel = formatEffortLabel(msg.effort);
  const running = msg.status === 'running';
  const limited = msg.status === 'rate_limited';
  const failed = msg.interruptionReason !== 'steered' && Boolean(msg.error || msg.status === 'failed' || limited);
  const limit = limited ? readEngineLimit(msg.error ?? '', Date.parse(msg.createdAt) + (msg.durationMs ?? 0)) : null;
  const resetLabel = limit?.resetAt ? new Date(limit.resetAt).toLocaleString(locale) : undefined;
  const failureLabels = locale === 'en-US' ? EN_FAILURE_LABELS : FAILURE_LABELS;
  const failureLabel = limited
    ? limit?.kind === 'quota_exhausted' ? t('额度已耗尽', 'Quota exhausted') : t('触发限流', 'Rate limited')
    : command?.status === 'failed' ? t('命令执行失败', 'Command failed')
      : (msg.failureKind && failureLabels[msg.failureKind]) || t('执行异常', 'Execution failed');
  const runtimeDetails = [
    runtimeTitle(msg),
    msg.engineSessionId ? `续聊线程 ${msg.engineSessionId}` : '',
    msg.durationMs ? `本轮用时 ${formatDuration(msg.durationMs)}` : '',
    msg.usage?.inputTokens !== undefined ? `${compactTokenCount(msg.usage.inputTokens)} in / ${compactTokenCount(msg.usage.outputTokens ?? 0)} out` : '',
    cacheStats.cachedTokens > 0 && cacheStats.hitRatePct !== null ? `缓存 ${cacheStats.hitRatePct}%` : '',
    msg.mode === 'lead' && msg.leadRound !== undefined ? `统筹第 ${msg.leadRound}${msg.leadMaxRounds ? `/${msg.leadMaxRounds}` : ''} 轮` : '',
    msg.agent === 'codex' && msg.networkAccess
      ? `出站网络：${msg.networkAccess === 'enabled' ? '已开启' : '已关闭'}`
      : '',
  ].filter(Boolean).join('\n');
  const liveActivityText = describeLiveActivity(msg, runningAction, ui);
  const completedWithText = msg.status === 'completed' && displayText.trim().length > 0;
  const pendingMemorySuggestions = (msg.memorySuggestions ?? []).filter(
    (suggestion) => !suggestion.dismissed && !suggestion.accepted,
  );
  const showActionBar = !previousPart && (
    completedWithText ||
    (Boolean(onRegenerate) && msg.status !== 'running') ||
    showDiffChip ||
    (msg.status === 'completed' && Boolean(sessionId)));
  const contextMenuGroups = contextMenu
    ? buildTurnContextGroups(contextMenu, {
        msg,
        sessionId,
        onOpenFile,
        onOpenFilePopout,
        onOpenLightbox,
        onAddFileToChat,
        onOpenExternal,
        onInsertIntoDraft,
        onQuoteReply,
        onHandoffDraft,
        onPinMeetingDecision,
        onNotify,
      })
    : [];

  const handleCopy = async () => {
    if (!displayedReply) return;
    try {
      await navigator.clipboard.writeText(displayedReply);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleStop = () => {
    if (msg.mode === 'council') {
      onCancelCouncilRun(msg.id);
      return;
    }
    if (msg.mode === 'lead') {
      onCancelLeadRun(msg.id);
      return;
    }
    if (directJobId) onCancelJob(directJobId);
  };

  const triggerHandoff = (target: AgentId, intent: keyof typeof HANDOFF_INTENTS) => {
    onHandoffDraft(target, `${HANDOFF_INTENTS[intent].instruction}\n\n${quoteForDraft(msg.text)}`, HANDOFF_INTENTS[intent].label);
  };

  const handleCopyDeepLink = () => {
    if (!sessionId) return;
    notifyClipboard(buildMessageDeepLink(sessionId, msg.id), '已复制消息深链', onNotify);
  };

  return (
    <article
      className={`msg-turn gpt-assistant-turn tape-reply agent-${agent}${previousPart ? ' is-earlier-part' : ''}${isSearchMatch ? ' is-search-match' : ''}${
        isSearchCurrent ? ' is-search-current' : ''
      }`}
      data-msg-id={msg.id}
      style={{ borderInlineStart: 0, paddingInlineStart: 0 }}
      onContextMenu={openContextMenu}
    >
      <div className="msg-turn-head gpt-assistant-head">
        <div className="msg-turn-head-left">
          <div className={`msg-agent-label ${agent}`}>
            <AgentIcon agent={agent} size={16} animated={running && !waitingForApproval && !previousPart} />
            <span>{AGENT_LABEL[agent]}</span>
          </div>

          {(modelLabel || effortLabel) && (
            <span className="msg-meta-inline gpt-model-label gpt-turn-model" title={runtimeDetails || undefined}>
              {[modelLabel, effortLabel].filter(Boolean).join(' · ')}
            </span>
          )}
          {waitingForApproval ? (
            <span className="msg-meta-inline gpt-turn-status is-approval" role="status">{ui("等待审批")}</span>
          ) : running ? (
            <span className="msg-meta-inline gpt-turn-status is-running" title={runningAction}>
              <LiveElapsed createdAt={msg.createdAt} running className="live-clock" />
            </span>
          ) : failed ? (
            <span className="msg-meta-inline gpt-turn-status is-error" title={msg.error || failureLabel} tabIndex={msg.error ? 0 : undefined}>
              <AlertTriangle size={12} />{failureLabel}
            </span>
          ) : msg.interruptionReason === 'steered' ? (
            <span className="msg-meta-inline gpt-turn-status" title={msg.error}>{ui("已转向")}</span>
          ) : msg.status === 'canceled' ? (
            <span className="msg-meta-inline gpt-turn-status">{ui("已停止")}</span>
          ) : null}
          {msg.mode === 'council' && msg.councilQuorumMet === false && (
            <span className="gpt-turn-note context-receipt-round1">
              {ui("议会未达法定人数")}{' '}{msg.councilAbsentAgents?.length
                ? ` · 缺席 ${msg.councilAbsentAgents
                    .map((candidate) => AGENT_LABEL[candidate])
                    .join('、')}`
                : ''}
            </span>
          )}
        </div>

        <div className="msg-turn-head-right">
          {running && canStop && (
            <button
              type="button"
              className="chrome-icon-btn gpt-turn-stop"
              aria-label={ui("停止本轮")}
              title={ui("停止本轮")}
              onClick={handleStop}
            >
              <Square size={10} />
            </button>
          )}
        </div>
      </div>

      <ThinkingDisclosure
        thinking={legacyThinking}
        thinkingTokens={orderedBlocks.length === 0 ? msg.usage?.thinkingTokens : undefined}
        running={orderedBlocks.length === 0 && running && !waitingForApproval && Boolean(legacyThinking || traceRows.length)}
        activity={summarizeToolTrace(traceRows.map(({ tool }) => tool))}
        forceOpen={Boolean(searchNeedle && traceRows.some(({ tool }) => toolMatchesQuery(tool, searchNeedle)))}
        agent={agent}
      >
        {traceRows.length > 0 && <ul className="gpt-trace-list">
          {traceRows.map(({ group, tool }) => {
            const status = tool.status ?? 'done';
            return <li className={`gpt-trace-step ${status}`} key={`${group.key}:${tool.id}`} title={tool.detail}>
              {showToolSources && <span className="gpt-trace-source">{group.agent ? `${AGENT_LABEL[group.agent]} · ` : ''}{group.label} · </span>}
              <span>{tool.label}</span>
              {onOpenFile && tool.filePaths?.map((path) => (
                <React.Fragment key={path}>{' · '}<button type="button" className="gpt-trace-file md-inline-file-code" title={path} onClick={() => onOpenFile(path)}>{searchNeedle && path.toLowerCase().includes(searchNeedle) ? path : traceFileName(path)}</button></React.Fragment>
              ))}
              {tool.detail && <span className="gpt-trace-tool-detail"> · {tool.detail}</span>}
              {status !== 'done' && <span className="gpt-trace-step-status"> · {ui(TOOL_STATUS_LABEL[status])}</span>}
            </li>;
          })}
        </ul>}
      </ThinkingDisclosure>
      {msg.approvals?.length ? <ul className="approval-receipt-strip" aria-label={ui("本轮审批回执")}>
        {msg.approvals.map((entry) => {
          const action = APPROVAL_RECEIPT_ACTIONS[entry.kind];
          const { decision } = entry;
          const aiApproved = entry.actor?.channel === 'ai' && entry.aiReview?.verdict === 'approve' ? entry.aiReview : undefined;
          const canceled = entry.outcome?.status === 'canceled' && entry.actor?.channel === 'task';
          const source = entry.actor?.channel;
          const approvalLabel = source === 'workspace' ? ui('工作区权限已放行')
            : source === 'full-access' ? ui('完全权限自动放行')
            : source === 'task' ? ui('任务授权已放行')
            : source === 'rule' ? ui('已复用授权')
            : source === 'desktop' ? ui('手动批准') : source === 'telegram' ? ui('Telegram 批准') : ui('已批准');
          return <li
            className={`approval-receipt-item msg-meta-inline${aiApproved ? ' is-ai-approved' : ''}`}
            key={entry.id}
            data-decision={decision}
            title={[entry.title, entry.nativeTool?.target, entry.outcome?.error].filter(Boolean).join('\n')}
          >
            {aiApproved
              ? `${ui('AI 审核已放行')} · ${AGENT_META[aiApproved.agent].short} · ${aiApproved.reason}`
              : canceled ? ui('已取消') : decision === 'deny'
                ? `${ui('已拒绝')} · ${ui(action.denied)}`
                : `${approvalLabel} · ${ui(action.allowed)}${decision === 'allow_once' ? '' : ' · ' + ui(APPROVAL_RECEIPT_SCOPE[decision])}`}
            {decision !== 'deny' && entry.outcome ? ` · ${ui(APPROVAL_OUTCOME_LABELS[entry.outcome.status])}` : ''}
            {!aiApproved && entry.note && !canceled && source !== 'full-access' ? ` · ${entry.note}` : ''}
          </li>;
        })}
      </ul> : null}

      <InlineTrackPill message={msg} onOpenTrackDeck={onOpenTrackDeck} />

      {(() => {
        const orderedText = orderedBlocks.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
        const removedSuffix = msg.text.slice(displayText.length);
        const cutAt = removedSuffix && orderedText.endsWith(removedSuffix)
          ? orderedText.length - removedSuffix.length : orderedText.length;
        let textOffset = 0;
        const renderText = (body: string, key?: string) => {
          const visible = stripReceipts(body);
          if (!visible.trim()) return null;
          return (
            <div className="markdown-body gpt-text-block" key={key}>
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                urlTransform={markdownUrlTransform}
                components={markdownComponents}
              >
                {visible}
              </ReactMarkdown>
            </div>
          );
        };
        const renderActions = (blocks: MessageBlock[], key: string) => blocks.length > 0 && (
          <StepGroupDisclosure
            key={key}
            blocks={blocks}
            running={running}
            waitingForApproval={waitingForApproval}
            containsLastBlock={blocks.some((block) => block.id === lastOrderedBlockId)}
            lastBlockId={lastOrderedBlockId}
            autoCollapseActions={autoCollapseActions}
            searchNeedle={searchNeedle}
            agent={agent}
            onOpenFile={onOpenFile}
          />
        );
        return (
          <div className={`codex-block-stream${running && !waitingForApproval ? ' is-streaming' : ''}`}>
            {orderedSegments.map((segment) => {
              if (segment.kind === 'text') {
                const body = segment.block.text ?? '';
                const visible = body.slice(0, Math.max(0, cutAt - textOffset));
                textOffset += body.length;
                return renderText(visible, segment.key);
              }
              return renderActions(segment.blocks, segment.key);
            })}

            {!hasOrderedText && renderText(displayText)}
            {resultAnalysis && <section className="gpt-command-analysis" aria-label={resultHeading}>
              <div className="gpt-command-analysis-heading">
                {command?.status === 'applied' && <CheckCircle2 size={14} aria-hidden="true" />}
                <strong>{resultHeading}</strong>
              </div>
              {renderText(resultAnalysis)}
            </section>}
            {fileOutcome && <div className="gpt-file-receipt">
              {fileOutcome.partial ? <AlertTriangle size={14} aria-hidden="true" /> : <CheckCircle2 size={14} aria-hidden="true" />}
              <span>{fileOutcome.partial
                ? t(`部分文件修改已应用（${fileOutcome.count} 个文件）`, `Some edits were applied (${fileOutcome.count} files)`)
                : fileOutcome.count === fileOutcome.created
                  ? t(`已在工作区创建 ${fileOutcome.count} 个文件`, fileOutcome.count === 1 ? 'Created 1 file in the workspace' : `Created ${fileOutcome.count} files in the workspace`)
                  : t(`已写入工作区（${fileOutcome.count} 个文件）`, `Saved changes to the workspace (${fileOutcome.count} ${fileOutcome.count === 1 ? 'file' : 'files'})`)}</span>
            </div>}

            {running && !waitingForApproval && orderedSegments.at(-1)?.kind !== 'actions' &&
              !(orderedBlocks.length === 0 && (legacyThinking || traceRows.length > 0)) && (
              <div className="tape-reply-activity" role="status">
                <TaskSignal agent={agent} state="running" />
                <span>{liveActivityText}</span>
              </div>
            )}
          </div>
        );
      })()}

      {!previousPart && <TurnFiles message={msg} text={displayText} workspacePath={workspacePath}
        onPreview={onOpenFile} onExternal={onOpenExternal} onReview={onOpenDiffDrawer} />}

      {limited && (msg.error || onRetryWithAgent) && (
        <div className="gpt-turn-recovery">
          {msg.error && <details>
            <summary>{t('查看限制原因', 'View limit details')}{resetLabel ? ` · ${t(`预计恢复 ${resetLabel}`, `Expected recovery ${resetLabel}`)}` : ''}</summary>
            <pre className="gpt-step-detail-text">{msg.error}</pre>
          </details>}
          {onRetryWithAgent && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {otherAgents.map((alternative) => (
              <button type="button" key={alternative} className="action-chip" onClick={() => onRetryWithAgent(messageIndex, alternative)}>
                {t(`用 ${AGENT_LABEL[alternative]} 重试`, `Retry with ${AGENT_LABEL[alternative]}`)}
              </button>
            ))}
          </div>}
        </div>
      )}
      {onRegenerate && (msg.status === 'failed' || msg.status === 'rate_limited') && (
        <div className="gpt-turn-recovery">
          <button type="button" className="action-chip recovery-chip retry" onClick={() => onRegenerate(messageIndex)} title={t('在当前对话重试这条回复', 'Retry this reply in the current chat')}>
            <RotateCcw size={11} />
            <span>{t('重试', 'Retry')}</span>
          </button>
        </div>
      )}

      {msg.status === 'completed' &&
        onHandleMemorySuggestion &&
        pendingMemorySuggestions.map((suggestion) => (
          <div
            className="memory-suggest-bar"
            key={suggestion.id}
            role="note"
            aria-label={ui("项目记忆建议")}
          >
            <BookmarkPlus size={11} aria-hidden="true" />
            <span className="memory-suggest-label">{ui("记住习惯：")}</span>
            <span className="memory-suggest-text" title={suggestion.reason}>
              {suggestion.text}
            </span>
            <span className="memory-suggest-actions">
              <button
                type="button"
                className="memory-suggest-btn is-accept"
                onClick={() => onHandleMemorySuggestion(msg.id, suggestion.id, true)}
                title={ui("写入工作区项目记忆")}
              >
                {ui("记住")}{' '}</button>
              <button
                type="button"
                className="memory-suggest-btn"
                onClick={() => onHandleMemorySuggestion(msg.id, suggestion.id, false)}
                title={ui("忽略此建议")}
              >
                {ui("忽略")}{' '}</button>
            </span>
          </div>
        ))}

      {showActionBar && (
        <div className="turn-actions gpt-turn-actions">
          <div
            className={`msg-hover-actions${msg.mode === 'council' && completedWithText ? ' has-verdict' : ''}`}
            role="group"
            aria-label={ui("消息操作")}
          >
            {completedWithText && (
              <button
                type="button"
                className="msg-action-btn"
                onClick={handleCopy}
                title={copied ? ui("已复制") : ui("复制")}
                aria-label={copied ? ui("已复制") : ui("复制")}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </button>
            )}
            {onRegenerate && msg.status !== 'running' && (
              <button
                type="button"
                className="msg-action-btn"
                onClick={() => onRegenerate(messageIndex)}
                title={ui("重新生成这条回复")}
                aria-label={ui("重新生成")}
              >
                <RotateCcw size={13} />
              </button>
            )}
            {msg.mode === 'council' &&
              completedWithText &&
              onOpenCouncilCompare &&
              (msg.councilEntries?.length ?? 0) > 0 && (
                <button
                  type="button"
                  className="msg-action-btn msg-council-action"
                  onClick={() => onOpenCouncilCompare(msg)}
                  title={ui("打开议会对照，比较各引擎方案并选择性结构化移交统筹")}
                >
                  <Columns2 size={12} />
                  <span>{ui("议会对照与采纳")}</span>
                </button>
              )}
            {msg.mode === 'council' && completedWithText && (
              <button
                type="button"
                className="msg-action-btn msg-council-action"
                onClick={() => onPromoteVerdictToLead(msg.text)}
                title={ui("把议会定稿结论填入统筹输入框")}
              >
                <Sparkles size={12} />
                <span>{ui("转交统筹落地")}</span>
              </button>
            )}
            {(completedWithText || showDiffChip || sessionId) && (
              <div className="msg-more-wrap" ref={moreMenuRef}>
                <button
                  type="button"
                  className="msg-action-btn"
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  aria-label={ui("更多消息操作")}
                  title={ui("更多操作")}
                  onClick={() => setMoreMenuOpen((open) => !open)}
                >
                  <MoreHorizontal size={14} />
                </button>
                {moreMenuOpen && (
                  <div className="msg-more-menu" role="menu" aria-label={ui("更多消息操作")}>
                    {completedWithText && (
                      <div className="msg-handoff-actions" role="group" aria-label={ui("交接到模型")}>
                        <select aria-label={ui("交接目标模型")} value={handoffAgent}
                          onChange={(event) => setHandoffAgent(event.target.value as AgentId)}>
                          {AGENTS.map((target) => <option key={target} value={target}>{AGENT_LABEL[target]}</option>)}
                        </select>
                        {(Object.keys(HANDOFF_INTENTS) as Array<keyof typeof HANDOFF_INTENTS>).map((intent) => (
                          <button key={intent} className="msg-more-item" type="button" role="menuitem"
                            onClick={() => { setMoreMenuOpen(false); triggerHandoff(handoffAgent, intent); }}>
                            <ArrowRightLeft size={13} />{HANDOFF_INTENTS[intent].label}
                          </button>
                        ))}
                      </div>
                    )}
                    {showDiffChip && (
                      <button
                        type="button"
                        role="menuitem"
                        className="msg-more-item"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          onOpenDiffDrawer?.();
                        }}
                      >
                        <FileDiff size={13} />
                        <span>{ui("查看工作区 Diff")}</span>
                      </button>
                    )}
                    {msg.mode === 'council' && completedWithText && (
                      <>
                        {onOpenCouncilCompare && (msg.councilEntries?.length ?? 0) > 0 && (
                          <button
                            type="button"
                            role="menuitem"
                            className="msg-more-item"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              onOpenCouncilCompare(msg);
                            }}
                          >
                            <Columns2 size={13} />
                            <span>{ui("议会对照与采纳")}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          className="msg-more-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onPromoteVerdictToLead(msg.text);
                          }}
                        >
                          <Sparkles size={13} />
                          <span>{ui("转交统筹落地")}</span>
                        </button>
                      </>
                    )}
                    {sessionId && (
                      <button
                        type="button"
                        role="menuitem"
                        className="msg-more-item"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          handleCopyDeepLink();
                        }}
                      >
                        <Link2 size={13} />
                        <span>{ui("复制消息深链")}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          <span className="msg-meta-inline gpt-turn-time">
            {new Date(msg.createdAt).toLocaleTimeString()}
          </span>
        </div>
      )}
      <ContextMenu
        open={Boolean(contextMenu)}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        groups={contextMenuGroups}
        ariaLabel={contextMenu?.kind === 'file' ? ui('文件操作') : ui('消息操作')}
        onClose={closeContextMenu}
      />
    </article>
  );
};

/**
 * Scroll-driven window changes re-render ChatTimeline frequently. These memo
 * wrappers keep already-mounted turns from re-parsing Markdown on every range
 * update; a turn re-renders only when its message or one of its props changes.
 */
const MemoUserTurn = React.memo(UserTurn);
const MemoMeetingAssistantTurn = React.memo(MeetingAssistantTurn);
const MemoAssistantTurn = React.memo(AssistantTurn);

function ChatMarkdownImage({ source, workspacePath, onOpen, alt, title, className, ...props }:
  Omit<React.ComponentProps<'img'>, 'src'> & {
    source: string; workspacePath?: string; onOpen?: (item: LightboxImageItem) => void;
  }) {
  const ui = useUiCopy();
  const remote = isHttpUrl(source);
  const [preview, setPreview] = useState<{ src: string; path: string }>();
  const [failed, setFailed] = useState(false);
  const name = alt?.trim() || source.split(/[\\/]/).at(-1) || ui('图片');
  useEffect(() => {
    if (remote || !source || !workspacePath) return;
    let active = true;
    void window.agentHub.readFilePreview(source, { workspacePath, workspaceImageOnly: true }).then((result) => {
      if (!active) return;
      if (result.ok && result.kind === 'image' && result.dataUrl) {
        setPreview({ src: result.dataUrl, path: result.path });
      } else {
        setFailed(true);
      }
    }, () => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [remote, source, workspacePath]);

  const image = remote ? { src: source, path: source } : preview;
  if (failed || !image) {
    return (
      <span role="status">
        {name} · {ui(failed || !workspacePath || !source ? '无法内部预览该文件' : '正在加载文件预览…')}
      </span>
    );
  }

  return (
    <img
      {...props}
      src={image.src}
      alt={alt ?? ''}
      className={[onOpen && 'md-zoomable-image', className].filter(Boolean).join(' ')}
      title={onOpen ? ui('点击全屏放大查看') : title}
      decoding="async"
      loading="lazy"
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onError={() => setFailed(true)}
      onClick={onOpen && ((event) => {
        event.stopPropagation();
        onOpen({ ...image, name });
      })}
      onKeyDown={onOpen && ((event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        onOpen({ ...image, name });
      })}
    />
  );
}

export const ChatTimeline: React.FC<ChatTimelineProps> = ({
  welcomeTitle,
  sessionId,
  messages: sourceMessages,
  onCancelJob,
  onCancelLeadRun,
  onCancelCouncilRun,
  onOpenTrackDeck,
  onPromoteVerdictToLead,
  pendingMessageId,
  resendRouteLabel,
  onRetryWithAgent,
  onHandoffDraft,
  onEditResend,
  onRegenerate,
  onOpenCouncilCompare,
  onHandleMemorySuggestion,
  searchOpen,
  onCloseSearch,
  scrollToMessageId,
  approvalMessageIds,
  autoCollapseActions = true,
  onOpenDiffDrawer,
  onOpenFile,
  onOpenExternal,
  onQuoteReply,
  onPromoteMeetingToLead,
  onPinMeetingDecision,
  workspacePath,
  onOpenWorkspacePicker,
  onOpenLightbox,
  onOpenFilePopout,
  onAddFileToChat,
  onInsertIntoDraft,
  onOpenDeepLink,
  onNotify,
}) => {
  const ui = useUiCopy();
  const messages = useMemo(() => projectGuidanceTimeline(sourceMessages), [sourceMessages]);
  const sourceIndexById = useMemo(() => new Map(sourceMessages.map((message, index) => [message.id, index])),
    [sourceMessages]);
  const lightboxRef = useRef(onOpenLightbox);
  useLayoutEffect(() => { lightboxRef.current = onOpenLightbox; }, [onOpenLightbox]);
  const hasLightbox = Boolean(onOpenLightbox);
  const markdownImage = useMemo<NonNullable<Components['img']>>(() => ({ src, node: _node, ...props }) => {
    const source = typeof src === 'string' ? src : '';
    return <ChatMarkdownImage {...props} key={source} source={source} workspacePath={workspacePath}
      onOpen={hasLightbox ? (item) => lightboxRef.current?.([item], 0) : undefined} />;
  }, [workspacePath, hasLightbox]);
  const markdownComponents = useMemo(() => ({
    ...buildMarkdownComponents(onOpenFile, onOpenExternal, onOpenLightbox, onOpenDeepLink, ui),
    img: markdownImage,
  }), [onOpenFile, onOpenExternal, onOpenLightbox, onOpenDeepLink, ui, markdownImage]);
  const workspaceName = workspacePath
    ? workspacePath.split(/[\\/]/).filter(Boolean).at(-1) ?? workspacePath
    : '';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const isPinnedToBottomRef = useRef(true);
  const lastSessionIdRef = useRef<string | undefined>(undefined);
  const lastMessageCountRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const restoredAnchor = useRef<{ id: string; offset: number } | null>(null);
  const readingPositions = useRef(new Map<string, { id: string; offset: number }>());
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const [newOutput, setNewOutput] = useState(false);
  /** While set, ignore scroll events and keep the viewport at the newest turn. */
  const forceBottomUntilRef = useRef(0);
  /** Timestamp of explicit wheel/key/scrollbar input that means "let me read history". */
  const lastUserScrollIntentRef = useRef(0);
  const revealSequence = useRef(0);
  const revealUntil = useRef(0);
  const [virtualMeasureVersion, setVirtualMeasureVersion] = useState(0);
  const [virtualRange, setVirtualRange] = useState<{ start: number; end: number }>(() => ({
    start: Math.max(0, messages.length - 1 - 32),
    end: Math.max(0, messages.length - 1),
  }));
  const measuredBySession = useRef(new Map<string | undefined, Map<string, number>>());
  const heightsRef = useRef(new Map<string, number>());
  if (!measuredBySession.current.has(sessionId)) {
    if (measuredBySession.current.size >= 8) measuredBySession.current.delete(measuredBySession.current.keys().next().value);
    measuredBySession.current.set(sessionId, new Map());
  }
  heightsRef.current = measuredBySession.current.get(sessionId)!;
  const virtualMetricsRef = useRef<VirtualMetrics>({
    heights: [],
    offsets: [],
    totalHeight: 0,
  });
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const virtualEnabledRef = useRef(false);
  const firstVisibleIndexRef = useRef(0);
  const scrollSyncRafRef = useRef<number | null>(null);
  const measureRafRef = useRef<number | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const observedVirtualNodesRef = useRef<Set<HTMLElement>>(new Set());
  const measureSuppressUntilRef = useRef(0);
  /** A pending reveal owns the scroll position; skip the initial bottom jump. */
  const suppressAutoBottomUntilRef = useRef(0);
  const suppressAutoBottomSessionRef = useRef<string | undefined>(undefined);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const deepLinkHighlightTimerRef = useRef<number | null>(null);
  const deepLinkHighlightTargetRef = useRef<HTMLElement | null>(null);
  const lastHandledScrollToMessageRef = useRef<{ id: string; seq: number } | null>(null);
  const lastSearchScrollTargetRef = useRef<string | null>(null);
  const lastVirtualSessionIdRef = useRef<string | undefined>(sessionId);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const lastMessage = messages.at(-1);
  const subtaskProgress =
    lastMessage?.subtasks?.map((subtask) => subtask.text.length).join(',') ?? '';
  const councilProgress =
    lastMessage?.councilEntries?.map((entry) => entry.text.length).join(',') ?? '';

  const isSearchOpen = searchOpen === true;
  const searchNeedle = searchQuery.trim().toLowerCase();
  const isSearchActive = isSearchOpen && searchNeedle.length > 0;

  const searchMatches = useMemo(() => {
    if (!isSearchActive) return [] as number[];
    const matches: number[] = [];
    messages.forEach((msg, index) => {
      if (messageMatchesQuery(msg, searchNeedle)) matches.push(index);
    });
    return matches;
  }, [isSearchActive, messages, searchNeedle]);
  const searchMatchSet = useMemo(() => new Set(searchMatches), [searchMatches]);
  const searchMatchCount = searchMatches.length;
  const safeActiveMatchIndex =
    searchMatchCount > 0 ? Math.min(activeMatchIndex, searchMatchCount - 1) : -1;
  const currentSearchMessage =
    safeActiveMatchIndex >= 0 ? messages[searchMatches[safeActiveMatchIndex]] : undefined;
  const currentSearchMessageId = currentSearchMessage?.id;
  const { t } = useLocale();
  const searchCounterText = !isSearchActive
    ? t('输入关键词', 'Type to search')
    : searchMatchCount > 0
      ? t(`第 ${safeActiveMatchIndex + 1} / ${searchMatchCount} 条`, `${safeActiveMatchIndex + 1} of ${searchMatchCount}`)
      : t('无匹配', 'No matches');

  const virtualEnabled = messages.length > VIRTUALIZE_THRESHOLD;
  virtualEnabledRef.current = virtualEnabled;

  const messageIndexById = useMemo(() => {
    const indexById = new Map<string, number>();
    messages.forEach((msg, index) => indexById.set(msg.id, index));
    return indexById;
  }, [messages]);
  const messageIndexByIdRef = useRef(messageIndexById);
  messageIndexByIdRef.current = messageIndexById;

  const virtualMetrics = useMemo<VirtualMetrics>(() => {
    if (!virtualEnabled) return EMPTY_VIRTUAL_METRICS;
    const count = messages.length;
    const heights = new Array<number>(count);
    const offsets = new Array<number>(count);
    let cursor = 0;
    for (let index = 0; index < count; index += 1) {
      const measured = heightsRef.current.get(messages[index].id);
      const height = measured ?? estimateMessageHeight(messages[index]);
      heights[index] = height;
      offsets[index] = cursor;
      // Every message is followed by the same flex gap in `.timeline-inner`.
      cursor += height + VIRTUAL_ITEM_GAP;
    }
    return {
      heights,
      offsets,
      totalHeight: count > 0 ? Math.max(0, cursor - VIRTUAL_ITEM_GAP) : 0,
    };
  }, [messages, virtualMeasureVersion, sessionId, virtualEnabled]);
  virtualMetricsRef.current = virtualMetrics;

  const syncVirtualRange = useCallback(() => {
    const container = containerRef.current;
    const count = messagesRef.current.length;
    if (!container || !virtualEnabledRef.current || count === 0) return;
    const metrics = virtualMetricsRef.current;
    if (metrics.offsets.length !== count) return;
    const viewportHeight = Math.max(1, container.clientHeight);
    const firstVisible = findVirtualIndexAtOffset(metrics.offsets, container.scrollTop);
    const lastVisible = findVirtualIndexAtOffset(
      metrics.offsets,
      container.scrollTop + viewportHeight,
    );
    firstVisibleIndexRef.current = firstVisible;
    const start = Math.max(0, firstVisible - VIRTUAL_OVERSCAN);
    const end = Math.min(count - 1, lastVisible + 1 + VIRTUAL_OVERSCAN);
    setVirtualRange((current) =>
      current.start === start && current.end === end ? current : { start, end },
    );
  }, []);

  const scheduleVirtualRangeSync = useCallback(() => {
    if (scrollSyncRafRef.current !== null) return;
    scrollSyncRafRef.current = window.requestAnimationFrame(() => {
      scrollSyncRafRef.current = null;
      syncVirtualRange();
    });
  }, [syncVirtualRange]);

  const scheduleMeasurementRefresh = useCallback(() => {
    if (measureRafRef.current !== null) return;
    measureRafRef.current = window.requestAnimationFrame(() => {
      measureRafRef.current = null;
      setVirtualMeasureVersion((version) => version + 1);
    });
  }, []);

  /**
   * Persist real DOM heights. A single rAF batches all entries from one observer
   * callback; the 2px epsilon stops resize feedback loops.
   */
  const applyMeasuredHeights = useCallback(
    (entries: Array<{ node: HTMLElement; height: number }>) => {
      const container = containerRef.current;
      const count = messagesRef.current.length;
      if (!container || count === 0) return;
      const pinned = isPinnedToBottomRef.current;
      const suppressAnchor = Date.now() < measureSuppressUntilRef.current;
      let changed = false;
      let anchorDelta = 0;
      for (const { node, height } of entries) {
        if (!Number.isFinite(height) || height <= 0) continue;
        const index = Number(node.dataset.virtualIndex);
        if (!Number.isInteger(index) || index < 0 || index >= count) continue;
        const message = messagesRef.current[index];
        const messageId = node.dataset.virtualId;
        if (!message || !messageId || message.id !== messageId) continue;
        const previous = heightsRef.current.get(messageId);
        if (previous === undefined) {
          heightsRef.current.set(messageId, height);
          const estimated = estimateMessageHeight(message);
          if (Math.abs(height - estimated) >= VIRTUAL_HEIGHT_EPSILON) changed = true;
          // The spacer above this message still used `estimated`, so compensate
          // now; otherwise the viewport would jump while scrolling upward.
          if (!pinned && !suppressAnchor && index < firstVisibleIndexRef.current) {
            anchorDelta += height - estimated;
          }
        } else if (Math.abs(height - previous) >= VIRTUAL_HEIGHT_EPSILON) {
          heightsRef.current.set(messageId, height);
          changed = true;
          if (!pinned && !suppressAnchor && index < firstVisibleIndexRef.current) {
            anchorDelta += height - previous;
          }
        }
      }
      if (anchorDelta !== 0) {
        container.scrollTop += anchorDelta;
        lastScrollTopRef.current = container.scrollTop;
      }
      if (changed) scheduleMeasurementRefresh();
    },
    [scheduleMeasurementRefresh],
  );

  const measureMountedVirtualMessages = useCallback(() => {
    const inner = innerRef.current;
    if (!inner) return;
    const nodes = Array.from(
      inner.querySelectorAll<HTMLElement>('[data-virtual-index]'),
    );
    if (nodes.length === 0) return;
    applyMeasuredHeights(
      nodes.map((node) => ({ node, height: node.getBoundingClientRect().height })),
    );
  }, [applyMeasuredHeights]);

  const handleVirtualResize = useCallback(
    (entries: ResizeObserverEntry[]) => {
      applyMeasuredHeights(
        entries
          .filter((entry) => entry.target instanceof HTMLElement)
          .map((entry) => ({
            node: entry.target as HTMLElement,
            height: entry.contentRect.height,
          })),
      );
    },
    [applyMeasuredHeights],
  );

  /** Reveal any message by index, mounting it first when it is outside the window. */
  const scrollToMessage = useCallback((index: number, options: ScrollToMessageOptions = {}) => {
    const container = containerRef.current;
    const count = messagesRef.current.length;
    if (!container || index < 0 || index >= count) return;
    const metrics = virtualMetricsRef.current;
    const offset = metrics.offsets[index] ?? 0;
    const height = metrics.heights[index] ?? 0;
    const targetTop = Math.max(
      0,
      offset - (options.anchorOffset ?? Math.max(0, (container.clientHeight - height) / 2)),
    );
    const messageId = messagesRef.current[index]?.id;
    const sequence = ++revealSequence.current;

    if (options.anchorOffset === undefined) restoredAnchor.current = null;
    isPinnedToBottomRef.current = false;
    revealUntil.current = Date.now() + 650;
    forceBottomUntilRef.current = 0;
    lastUserScrollIntentRef.current = Date.now();
    // Ignore anchor compensation while the programmatic jump settles.
    measureSuppressUntilRef.current = Date.now() + 700;
    // If this runs before the session-hydration effect, let the reveal win over
    // the automatic jump to the newest message.
    suppressAutoBottomSessionRef.current = sessionIdRef.current;
    suppressAutoBottomUntilRef.current = Date.now() + 1200;

    if (virtualEnabledRef.current) {
      const start = Math.max(0, index - VIRTUAL_OVERSCAN * 2);
      const end = Math.min(count - 1, index + VIRTUAL_OVERSCAN * 2);
      setVirtualRange((current) =>
        current.start === start && current.end === end ? current : { start, end },
      );
      // The virtual layout already reserves the target's exact offset, so the
      // container can jump there before the target row is mounted.
      container.scrollTop = targetTop;
      lastScrollTopRef.current = container.scrollTop;
    }
    if (!messageId) return;

    const targetSession = sessionIdRef.current;
    let attempts = 0;
    const reveal = () => {
      if (revealSequence.current !== sequence || sessionIdRef.current !== targetSession ||
        (options.anchorOffset !== undefined && restoredAnchor.current?.id !== messageId)) return;
      const target = Array.from(
        container.querySelectorAll<HTMLElement>('[data-msg-id]'),
      ).find((node) => node.dataset.msgId === messageId);
      if (!target) {
        // The range state update may not have committed on the first frame.
        if (attempts < 4) {
          attempts += 1;
          window.requestAnimationFrame(reveal);
        }
        return;
      }
      // The first reveal can use estimated spacers. Keep the row anchored while the
      // newly mounted neighbors are measured, until the user scrolls or navigates.
      const anchorRow = (offset: number) => {
        const bounds = container.getBoundingClientRect();
        container.scrollTop += target.getBoundingClientRect().top - bounds.top - offset;
        lastScrollTopRef.current = container.scrollTop;
        if (!virtualEnabledRef.current || !targetSession) return;
        const anchor = { id: messageId, offset };
        restoredAnchor.current = anchor;
        readingPositions.current.set(targetSession, anchor);
        setAwayFromBottom(container.scrollHeight - container.scrollTop - container.clientHeight > 80);
        scheduleVirtualRangeSync();
      };
      if (options.searchNeedle) {
        const needle = options.searchNeedle;
        const query = new RegExp(Array.from(needle, (char) => '\\u{' + char.codePointAt(0)?.toString(16) + '}').join(''), 'giu');
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        const ranges: Range[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const match of (node.textContent ?? '').matchAll(query)) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            if (range.getBoundingClientRect().height > 0) ranges.push(range);
          }
        }
        if (typeof Highlight !== 'undefined') CSS.highlights?.set('tape-find', new Highlight(...ranges));
        const first = ranges[0];
        if (first) {
          const offsetInRow = first.getBoundingClientRect().top - target.getBoundingClientRect().top;
          anchorRow(container.clientHeight / 2 - offsetInRow);
          return;
        }
      }
      if (options.anchorOffset !== undefined) {
        container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top - options.anchorOffset;
        lastScrollTopRef.current = container.scrollTop;
      } else if (virtualEnabledRef.current) {
        anchorRow(Math.max(0, (container.clientHeight - target.getBoundingClientRect().height) / 2));
      } else {
        const bounds = container.getBoundingClientRect();
        const row = target.getBoundingClientRect();
        container.scrollTo({
          top: container.scrollTop + row.top - bounds.top - Math.max(0, (container.clientHeight - row.height) / 2),
          behavior: options.smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto',
        });
      }
      if (options.highlight) {
        deepLinkHighlightTargetRef.current?.classList.remove('is-deeplink-highlight');
        deepLinkHighlightTargetRef.current = target;
        target.classList.add('is-deeplink-highlight');
        if (deepLinkHighlightTimerRef.current !== null) {
          window.clearTimeout(deepLinkHighlightTimerRef.current);
        }
        deepLinkHighlightTimerRef.current = window.setTimeout(() => {
          target.classList.remove('is-deeplink-highlight');
          if (deepLinkHighlightTargetRef.current === target) {
            deepLinkHighlightTargetRef.current = null;
          }
          deepLinkHighlightTimerRef.current = null;
        }, 1800);
      }
    };
    if (options.searchNeedle) reveal();
    else window.requestAnimationFrame(reveal);
  }, [scheduleVirtualRangeSync]);

  useLayoutEffect(() => {
    if (!isSearchOpen) return;
    const input = searchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [isSearchOpen]);

  useEffect(() => () => { CSS.highlights?.delete('tape-find'); }, []);
  useEffect(() => {
    if (isSearchActive && searchMatchCount > 0) return;
    CSS.highlights?.delete('tape-find');
  }, [isSearchActive, searchMatchCount]);

  useEffect(() => {
    if (isSearchOpen) return;
    setSearchQuery('');
    setActiveMatchIndex(0);
    lastSearchScrollTargetRef.current = null;
  }, [isSearchOpen]);

  useEffect(() => {
    setActiveMatchIndex((current) => {
      if (searchMatchCount === 0) return 0;
      return Math.min(current, searchMatchCount - 1);
    });
  }, [searchMatchCount]);

  useLayoutEffect(() => {
    if (!isSearchActive || !currentSearchMessageId) {
      lastSearchScrollTargetRef.current = null;
      return;
    }
    const index = messageIndexById.get(currentSearchMessageId);
    if (index === undefined) return;
    const targetKey = `${sessionId}:${currentSearchMessageId}:${safeActiveMatchIndex}:${searchNeedle}`;
    if (lastSearchScrollTargetRef.current === targetKey) return;
    lastSearchScrollTargetRef.current = targetKey;
    scrollToMessage(index, { smooth: true, highlight: false, searchNeedle });
  }, [
    isSearchActive,
    sessionId,
    currentSearchMessageId,
    safeActiveMatchIndex,
    searchNeedle,
    messageIndexById,
    scrollToMessage,
  ]);

  // Optional prop: reveal a message even when it is outside the virtual window.
  useLayoutEffect(() => {
    if (!scrollToMessageId) return;
    const index = messageIndexById.get(scrollToMessageId.id);
    if (index === undefined) return;
    const previous = lastHandledScrollToMessageRef.current;
    if (previous?.id === scrollToMessageId.id && previous.seq === scrollToMessageId.seq) {
      return;
    }
    lastHandledScrollToMessageRef.current = {
      id: scrollToMessageId.id,
      seq: scrollToMessageId.seq,
    };
    scrollToMessage(index, { smooth: true, highlight: true });
  }, [
    scrollToMessageId?.id,
    scrollToMessageId?.seq,
    messageIndexById,
    messages.length,
    scrollToMessage,
  ]);

  // Consume a cross-session deep-link click once App.tsx has loaded that session.
  useLayoutEffect(() => {
    const pending = pendingDeepLinkReveal;
    if (!pending || !sessionId || pending.sessionId !== sessionId) return;
    const index = messageIndexById.get(pending.id);
    if (index === undefined) return;
    pendingDeepLinkReveal = null;
    scrollToMessage(index, { smooth: true, highlight: true });
  }, [sessionId, messageIndexById, messages.length, scrollToMessage]);

  // Window event escape hatch for callers that cannot pass the prop directly.
  useEffect(() => {
    const handleScrollRequest = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      let id: string | undefined;
      let seq: number | undefined;
      let highlight = true;
      if (typeof detail === 'string') {
        id = detail;
      } else if (detail && typeof detail === 'object') {
        const record = detail as {
          id?: unknown;
          messageId?: unknown;
          seq?: unknown;
          highlight?: unknown;
        };
        id =
          typeof record.id === 'string'
            ? record.id
            : typeof record.messageId === 'string'
              ? record.messageId
              : undefined;
        seq = typeof record.seq === 'number' ? record.seq : undefined;
        highlight = record.highlight !== false;
      }
      if (!id) return;
      const index = messageIndexByIdRef.current.get(id);
      if (index === undefined) return;
      lastHandledScrollToMessageRef.current = { id, seq: seq ?? Date.now() };
      scrollToMessage(index, { smooth: true, highlight });
    };
    window.addEventListener(TAPE_SCROLL_TO_MESSAGE_EVENT, handleScrollRequest);
    window.addEventListener(TAPE_SCROLL_TO_MESSAGE_EVENT_ALT, handleScrollRequest);
    return () => {
      window.removeEventListener(TAPE_SCROLL_TO_MESSAGE_EVENT, handleScrollRequest);
      window.removeEventListener(TAPE_SCROLL_TO_MESSAGE_EVENT_ALT, handleScrollRequest);
    };
  }, [scrollToMessage]);

  useLayoutEffect(() => {
    if (!virtualEnabled || typeof ResizeObserver === 'undefined') {
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
      observedVirtualNodesRef.current = new Set();
      return;
    }
    const observer = new ResizeObserver(handleVirtualResize);
    resizeObserverRef.current = observer;
    return () => {
      observer.disconnect();
      if (resizeObserverRef.current === observer) resizeObserverRef.current = null;
      observedVirtualNodesRef.current = new Set();
    };
  }, [virtualEnabled, handleVirtualResize]);

  // Observe the current window after every render and measure synchronously so
  // newly mounted rows are stable before the browser paints.
  useLayoutEffect(() => {
    if (!virtualEnabled) return;
    measureMountedVirtualMessages();
    const observer = resizeObserverRef.current;
    const inner = innerRef.current;
    if (!observer || !inner) return;
    const nodes = Array.from(
      inner.querySelectorAll<HTMLElement>('[data-virtual-index]'),
    );
    const nextNodes = new Set(nodes);
    for (const previous of observedVirtualNodesRef.current) {
      if (!nextNodes.has(previous)) observer.unobserve(previous);
    }
    for (const node of nodes) observer.observe(node);
    observedVirtualNodesRef.current = nextNodes;
  });

  useEffect(
    () => () => {
      if (scrollSyncRafRef.current !== null) {
        window.cancelAnimationFrame(scrollSyncRafRef.current);
      }
      if (measureRafRef.current !== null) {
        window.cancelAnimationFrame(measureRafRef.current);
      }
      if (deepLinkHighlightTimerRef.current !== null) {
        window.clearTimeout(deepLinkHighlightTimerRef.current);
      }
      deepLinkHighlightTargetRef.current?.classList.remove('is-deeplink-highlight');
      deepLinkHighlightTargetRef.current = null;
    },
    [],
  );

  const stepSearchMatch = (delta: number) => {
    if (searchMatchCount === 0) return;
    setActiveMatchIndex((current) => {
      const base = Math.min(current, searchMatchCount - 1);
      return (base + delta + searchMatchCount) % searchMatchCount;
    });
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCloseSearch?.();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      stepSearchMatch(event.shiftKey ? -1 : 1);
    }
  };


  const markUserScrollIntent = () => {
    restoredAnchor.current = null;
    revealSequence.current++;
    revealUntil.current = 0;
    measureSuppressUntilRef.current = 0;
    lastUserScrollIntentRef.current = Date.now();
  };

  const rememberReadingPosition = (el: HTMLDivElement, id: string) => {
    const viewport = el.getBoundingClientRect();
    const anchor = Array.from(el.querySelectorAll<HTMLElement>('[data-msg-id]')).find((node) => {
      const bounds = node.getBoundingClientRect();
      return bounds.bottom > viewport.top + 1 && bounds.top < viewport.bottom;
    });
    if (anchor?.dataset.msgId) {
      readingPositions.current.set(id, { id: anchor.dataset.msgId, offset: anchor.getBoundingClientRect().top - viewport.top });
    }
  };

  const handleScroll = () => {
    if (virtualEnabledRef.current) scheduleVirtualRangeSync();
    const el = containerRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const previousTop = lastScrollTopRef.current;
    lastScrollTopRef.current = top;

    if (el.scrollHeight <= el.clientHeight + 2) {
      isPinnedToBottomRef.current = true;
      setAwayFromBottom(false);
      setNewOutput(false);
      return;
    }
    if (restoredAnchor.current) return;
    const distanceFromBottom = el.scrollHeight - top - el.clientHeight;
    if (distanceFromBottom <= 80) {
      if (Date.now() < revealUntil.current) return;
      isPinnedToBottomRef.current = true;
      if (sessionId) readingPositions.current.delete(sessionId);
      setAwayFromBottom(false);
      setNewOutput(false);
      return;
    }

    const recentlyForced = Date.now() < forceBottomUntilRef.current;
    const userIntent = Date.now() - lastUserScrollIntentRef.current < 800;
    // A single, immediate jump from the bottom to the very top without wheel /
    // key / scrollbar intent is a programmatic reset (hydration, focus, layout),
    // not the user reading history. Snap back instead of losing the newest turn.
    const jumpedToTop =
      isPinnedToBottomRef.current &&
      top <= 1 &&
      previousTop > Math.max(120, el.clientHeight / 2);
    if (!userIntent && (recentlyForced || jumpedToTop)) {
      isPinnedToBottomRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }

    isPinnedToBottomRef.current = false;
    setAwayFromBottom(true);
    if (sessionId) {
      rememberReadingPosition(el, sessionId);
      if (virtualEnabledRef.current) syncVirtualRange();
    }
  };

  const handleScrollbarPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (!el) return;
    const target = event.target as HTMLElement | null;
    // In-message anchor links intentionally jump to an earlier section.
    if (target?.closest('a[href^="#"]')) {
      markUserScrollIntent();
      isPinnedToBottomRef.current = false;
      return;
    }
    const rect = el.getBoundingClientRect();
    // Pointer down on the scrollbar track/thumb is an explicit "let me read
    // history" signal; ordinary clicks inside the conversation are not.
    if (event.clientX - rect.left >= el.clientWidth) markUserScrollIntent();
  };

  // Open on the newest message whenever the conversation is switched/loaded:
  // synchronously before paint, again across frames, and once after late
  // markdown/font layout settles.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const switchedSession = lastSessionIdRef.current !== sessionId;
    const hydratedFromEmpty = lastMessageCountRef.current === 0 && messages.length > 0;
    const suppressAutoBottom =
      !isPinnedToBottomRef.current &&
      suppressAutoBottomSessionRef.current === sessionId &&
      Date.now() < suppressAutoBottomUntilRef.current;
    if (suppressAutoBottom) {
      // The reveal has taken over; do not re-run the bottom jump for this batch.
      suppressAutoBottomSessionRef.current = undefined;
      suppressAutoBottomUntilRef.current = 0;
    }
    lastSessionIdRef.current = sessionId;
    lastMessageCountRef.current = messages.length;

    if (switchedSession && !suppressAutoBottom) {
      restoredAnchor.current = null;
      setNewOutput(false);
      const saved = sessionId ? readingPositions.current.get(sessionId) : undefined;
      const index = saved ? messageIndexByIdRef.current.get(saved.id) : undefined;
      if (saved && index !== undefined) {
        setAwayFromBottom(true);
        restoredAnchor.current = saved;
        scrollToMessage(index, { anchorOffset: saved.offset });
        return;
      }
      setAwayFromBottom(false);
    }
    if ((switchedSession || hydratedFromEmpty) && !suppressAutoBottom) {
      isPinnedToBottomRef.current = true;
      forceBottomUntilRef.current = Date.now() + 1200;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;

      const rafs: number[] = [];
      const settle = (remaining: number) => {
        const raf = window.requestAnimationFrame(() => {
          if (isPinnedToBottomRef.current && containerRef.current) {
            containerRef.current.scrollTop = containerRef.current.scrollHeight;
            lastScrollTopRef.current = containerRef.current.scrollTop;
          }
          if (remaining > 0) settle(remaining - 1);
        });
        rafs.push(raf);
      };
      settle(3);
      const timer = window.setTimeout(() => {
        if (isPinnedToBottomRef.current && containerRef.current) {
          containerRef.current.scrollTop = containerRef.current.scrollHeight;
          lastScrollTopRef.current = containerRef.current.scrollTop;
        }
      }, 180);

      return () => {
        for (const raf of rafs) window.cancelAnimationFrame(raf);
        window.clearTimeout(timer);
      };
    }

    if (isPinnedToBottomRef.current && !suppressAutoBottom) {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
    }
  }, [sessionId, messages.length, lastMessage?.text, subtaskProgress, councilProgress, scrollToMessage]);

  useEffect(() => {
    if (!isPinnedToBottomRef.current && lastMessage?.status === 'running') setNewOutput(true);
  }, [lastMessage?.id, lastMessage?.text, lastMessage?.status]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || !pendingMessageId) return;
    isPinnedToBottomRef.current = true;
    restoredAnchor.current = null;
    if (sessionId) readingPositions.current.delete(sessionId);
    el.scrollTop = el.scrollHeight;
    setAwayFromBottom(false);
    setNewOutput(false);
  }, [pendingMessageId, sessionId]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || !sessionId || isPinnedToBottomRef.current) return;
    const saved = restoredAnchor.current;
    if (!saved) {
      rememberReadingPosition(el, sessionId);
      return;
    }
    const anchor = Array.from(el.querySelectorAll<HTMLElement>('[data-msg-id]'))
      .find((node) => node.dataset.msgId === saved.id);
    if (!messageIndexByIdRef.current.has(saved.id)) {
      restoredAnchor.current = null;
      readingPositions.current.delete(sessionId);
      syncVirtualRange();
      return;
    }
    if (anchor) {
      el.scrollTop += anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset;
      lastScrollTopRef.current = el.scrollTop;
      // Never enqueue a synchronous render while correcting a fractional scroll offset.
      // The scroll event coalesces measurements on the next animation frame.
    }
  });

  // A new conversation starts with a clean height cache; the synchronous bottom
  // jump above is immediately reflected in the virtual window.
  useLayoutEffect(() => {
    if (lastVirtualSessionIdRef.current !== sessionId) {
      lastVirtualSessionIdRef.current = sessionId;
      firstVisibleIndexRef.current = 0;
    }
    if (virtualEnabled && !restoredAnchor.current) syncVirtualRange();
  }, [sessionId, messages.length, virtualEnabled, virtualMeasureVersion, syncVirtualRange]);

  // Markdown images and fonts can grow after the first pass; keep the viewport
  // anchored while the user has not intentionally scrolled away.
  useLayoutEffect(() => {
    const el = containerRef.current;
    const inner = innerRef.current;
    if (!el || !inner || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (isPinnedToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
      }
      // Viewport/content size changes alter how many rows fit in the window.
      if (virtualEnabledRef.current) scheduleVirtualRangeSync();
    });
    observer.observe(inner);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const virtualRenderItems = useMemo<VirtualRenderItem[]>(() => {
    if (!virtualEnabled) return [];
    const count = messages.length;
    if (count === 0) return [];

    const start = Math.max(0, Math.min(virtualRange.start, count - 1));
    const end = Math.max(start, Math.min(virtualRange.end, count - 1));
    const ranges: Array<{ start: number; end: number }> = [{ start, end }];

    // Streaming tail: keep the running message mounted even if the user has
    // scrolled far up, without rendering the whole conversation in between.
    // While pinned at the bottom, always mount the newest message immediately.
    const tail = messages[count - 1];
    if (
      tail &&
      (isPinnedToBottomRef.current ||
        tail.status === 'running' ||
        tail.status === 'queued')
    ) {
      ranges.push({ start: count - 1, end: count - 1 });
    }

    // Search highlight: the active hit must always have a live DOM node so
    // scrollIntoView can center it immediately after the range update.
    const activeMatchIndex =
      safeActiveMatchIndex >= 0 ? searchMatches[safeActiveMatchIndex] : undefined;
    if (isSearchActive && activeMatchIndex !== undefined) {
      ranges.push({ start: activeMatchIndex, end: activeMatchIndex });
    }

    ranges.sort((left, right) => left.start - right.start);
    const groups: Array<{ start: number; end: number }> = [];
    for (const range of ranges) {
      const previous = groups.at(-1);
      if (previous && range.start <= previous.end + 1) {
        previous.end = Math.max(previous.end, range.end);
      } else {
        groups.push({ ...range });
      }
    }

    const items: VirtualRenderItem[] = [];
    let previousRenderedEnd = -1;
    for (const group of groups) {
      if (group.start > previousRenderedEnd + 1) {
          // A spacer sits between two children of the flex column, so its
        // own height excludes the two gaps around it (or one gap at the top).
        let height: number;
        if (previousRenderedEnd < 0) {
          height = Math.max(
            0,
            (virtualMetrics.offsets[group.start] ?? 0) - VIRTUAL_ITEM_GAP,
          );
        } else {
          const previousBottom =
            (virtualMetrics.offsets[previousRenderedEnd] ?? 0) +
            (virtualMetrics.heights[previousRenderedEnd] ?? 0);
          height = Math.max(
            0,
            (virtualMetrics.offsets[group.start] ?? 0) -
              previousBottom -
              VIRTUAL_ITEM_GAP * 2,
          );
        }
        items.push({
          kind: 'spacer',
          key: `virtual-spacer-${group.start}`,
          height,
        });
      }

      for (let index = group.start; index <= group.end; index += 1) {
        const msg = messages[index];
        if (msg) items.push({ kind: 'message', key: msg.id, index, msg });
      }
      previousRenderedEnd = group.end;
    }

    if (previousRenderedEnd >= 0 && previousRenderedEnd < count - 1) {
      const previousBottom =
        (virtualMetrics.offsets[previousRenderedEnd] ?? 0) +
        (virtualMetrics.heights[previousRenderedEnd] ?? 0);
      items.push({
        kind: 'spacer',
        key: 'virtual-spacer-bottom',
        height: Math.max(
          0,
          virtualMetrics.totalHeight - previousBottom - VIRTUAL_ITEM_GAP,
        ),
      });
    }
    return items;
  }, [
    virtualEnabled,
    messages,
    virtualRange.start,
    virtualRange.end,
    virtualMetrics,
    isSearchActive,
    searchMatches,
    safeActiveMatchIndex,
  ]);

  const handleTimelineClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    const rawTarget = event.target;
    const targetElement =
      rawTarget instanceof Element
        ? rawTarget
        : rawTarget instanceof Node
          ? rawTarget.parentElement
          : null;
    if (!targetElement) return;
    const anchor = targetElement.closest('a[href^="tape://"]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const parsed = parseTapeDeepLink(anchor.getAttribute('href') ?? '');
    if (!parsed?.messageId) return;
    if (sessionId && parsed.sessionId !== sessionId) {
      pendingDeepLinkReveal = {
        sessionId: parsed.sessionId,
        id: parsed.messageId,
        seq: Date.now(),
      };
      return;
    }
    if (!virtualEnabled) return;
    const index = messageIndexById.get(parsed.messageId);
    if (index === undefined) return;
    scrollToMessage(index, { smooth: true, highlight: true });
  };

  const renderMessage = (msg: TimelineMessage, index: number) => {
    const sourceIndex = sourceIndexById.get(msg.id) ?? -1;
    const isSearchMatch = searchMatchSet.has(index);
    const isSearchCurrent =
      isSearchMatch && index === searchMatches[safeActiveMatchIndex];
    if (msg.role === 'system') {
      if (msg.text.startsWith('[上下文已压缩]')) {
        return <details className={`context-checkpoint${isSearchMatch ? ' is-search-match' : ''}${isSearchCurrent ? ' is-search-current' : ''}`}
          data-msg-id={msg.id} key={msg.id}>
          <summary><span className="checkpoint-mark" aria-hidden="true"><i /><i /><i /></span>{ui('上下文已压缩')}</summary>
          <p>{msg.text.slice('[上下文已压缩]'.length).trim()}</p>
        </details>;
      }
      if (msg.mode === 'meeting') {
        return (
          <div
            className={`meeting-system-divider${isSearchMatch ? ' is-search-match' : ''}${
              isSearchCurrent ? ' is-search-current' : ''
            }`}
            data-msg-id={msg.id}
            key={msg.id}
            role="separator"
          >
            <span>{msg.text}</span>
          </div>
        );
      }
      return (
        <div
          className={`msg-system-banner${isSearchMatch ? ' is-search-match' : ''}${
            isSearchCurrent ? ' is-search-current' : ''
          }`}
          data-msg-id={msg.id}
          key={msg.id}
        >
          {msg.text}
        </div>
      );
    }
    if (msg.role === 'user') {
      return (
        <MemoUserTurn
          key={msg.clientRequestId ?? msg.id}
          msg={msg}
          messageIndex={sourceIndex}
          pending={msg.id === pendingMessageId}
          resendRouteLabel={resendRouteLabel}
          onEditResend={msg.nativeGuidance ? undefined : onEditResend}
          onOpenFile={onOpenFile}
          isSearchMatch={isSearchMatch}
          isSearchCurrent={isSearchCurrent}
          meeting={msg.mode === 'meeting'}
          onQuoteReply={msg.previousPart ? undefined : onQuoteReply}
          sessionId={sessionId}
          onOpenLightbox={onOpenLightbox}
          onOpenFilePopout={onOpenFilePopout}
          onAddFileToChat={onAddFileToChat}
          onOpenExternal={onOpenExternal}
          onInsertIntoDraft={onInsertIntoDraft}
          onHandoffDraft={onHandoffDraft}
          onPinMeetingDecision={onPinMeetingDecision}
          onNotify={onNotify}
        />
      );
    }
    if (msg.mode === 'meeting') {
      return (
        <MemoMeetingAssistantTurn
          workspacePath={workspacePath}
          key={msg.id}
          msg={msg}
          markdownComponents={markdownComponents}
          onOpenFile={onOpenFile}
          onQuoteReply={onQuoteReply}
          onPromoteMeetingToLead={onPromoteMeetingToLead}
          onPinMeetingDecision={onPinMeetingDecision}
          isSearchMatch={isSearchMatch}
          isSearchCurrent={isSearchCurrent}
          sessionId={sessionId}
          onOpenLightbox={onOpenLightbox}
          onOpenFilePopout={onOpenFilePopout}
          onAddFileToChat={onAddFileToChat}
          onOpenExternal={onOpenExternal}
          onInsertIntoDraft={onInsertIntoDraft}
          onHandoffDraft={onHandoffDraft}
          onNotify={onNotify}
        />
      );
    }
    return (
      <MemoAssistantTurn
        workspacePath={workspacePath}
        key={msg.id}
        msg={msg}
        messageIndex={sourceIndex}
        previousPart={msg.previousPart}
        onRegenerate={msg.previousPart ? undefined : onRegenerate}
        onCancelJob={onCancelJob}
        onCancelLeadRun={onCancelLeadRun}
        onCancelCouncilRun={onCancelCouncilRun}
        onOpenTrackDeck={onOpenTrackDeck}
        onPromoteVerdictToLead={onPromoteVerdictToLead}
        onRetryWithAgent={onRetryWithAgent}
        searchNeedle={isSearchCurrent ? searchNeedle : undefined}
        onHandoffDraft={onHandoffDraft}
        onOpenCouncilCompare={onOpenCouncilCompare}
        onHandleMemorySuggestion={onHandleMemorySuggestion}
        waitingForApproval={approvalMessageIds?.has(msg.id)}
        autoCollapseActions={autoCollapseActions}
        onOpenDiffDrawer={onOpenDiffDrawer}
        onOpenFile={onOpenFile}
        markdownComponents={markdownComponents}
        isSearchMatch={isSearchMatch}
        isSearchCurrent={isSearchCurrent}
        sessionId={sessionId}
        onOpenLightbox={onOpenLightbox}
        onOpenFilePopout={onOpenFilePopout}
        onAddFileToChat={onAddFileToChat}
        onOpenExternal={onOpenExternal}
        onInsertIntoDraft={onInsertIntoDraft}
        onQuoteReply={onQuoteReply}
        onPinMeetingDecision={onPinMeetingDecision}
        onNotify={onNotify}
      />
    );
  };

  return (
    <div className="timeline-viewport">
    <ConversationRail key={sessionId} messages={messages} scrollRef={containerRef}
      onJump={(index) => scrollToMessage(index, { smooth: !window.matchMedia('(prefers-reduced-motion: reduce)').matches, highlight: true })} />
    <div
      className="timeline"
      ref={containerRef}
      style={
        virtualEnabled
          ? { overflowAnchor: 'none', scrollbarGutter: 'stable' }
          : undefined
      }
      onScroll={handleScroll}
      onClickCapture={handleTimelineClickCapture}
      onWheel={markUserScrollIntent}
      onTouchMove={markUserScrollIntent}
      onKeyDown={markUserScrollIntent}
      onPointerDown={handleScrollbarPointerDown}
    >
      {isSearchOpen && (
        <div className="timeline-search-bar" role="search" aria-label={ui("搜索当前会话全部消息")}>
          <Search size={14} className="timeline-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            className="timeline-search-input"
            value={searchQuery}
            placeholder={ui("搜索当前会话全部消息…")}
            aria-label={ui("搜索当前会话全部消息")}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setActiveMatchIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
          />
          <span
            className={`timeline-search-count${
              isSearchActive && searchMatchCount === 0 ? ' is-empty' : ''
            }`}
            aria-live="polite"
          >
            {searchCounterText}
          </span>
          <button
            type="button"
            className="timeline-search-nav"
            onClick={() => stepSearchMatch(-1)}
            disabled={searchMatchCount === 0}
            title={ui("上一个匹配 (Shift+Enter)")}
            aria-label={ui("上一个匹配")}
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className="timeline-search-nav"
            onClick={() => stepSearchMatch(1)}
            disabled={searchMatchCount === 0}
            title={ui("下一个匹配 (Enter)")}
            aria-label={ui("下一个匹配")}
          >
            <ChevronDown size={14} />
          </button>
          <button
            type="button"
            className="timeline-search-close"
            onClick={() => onCloseSearch?.()}
            title={ui("关闭搜索 (Esc)")}
            aria-label={ui("关闭搜索")}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div className="timeline-inner" ref={innerRef} style={virtualEnabled ? { rowGap: VIRTUAL_ITEM_GAP } : undefined}>
        {messages.length === 0 ? (
          <div className="welcome">
            <div className="welcome-mark" key={welcomeTitle} aria-hidden="true">
              <span /><TapeLogo size={40} className="welcome-tape-logo" /><span />
            </div>
            <h1 className="welcome-title">{welcomeTitle ?? ui("从一个想法开始")}</h1>
            {workspacePath && onOpenWorkspacePicker && (
              <button
                type="button"
                className="welcome-workspace-pill"
                title={ui("切换工作区：{0}", workspacePath)}
                aria-label={ui("切换工作区，当前 {0}", workspacePath)}
                onClick={(event) => onOpenWorkspacePicker?.(event.currentTarget)}
              >
                <FolderOpen size={13} aria-hidden="true" />
                <span className="welcome-workspace-name">{workspaceName || workspacePath}</span>
                <ChevronDown size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        ) : (
          <>
            {virtualEnabled
              ? virtualRenderItems.map((item) =>
                  item.kind === 'spacer' ? (
                    <div
                      key={item.key}
                      aria-hidden="true"
                      data-virtual-spacer="true"
                      style={{ height: item.height, flex: 'none' }}
                    />
                  ) : (
                    <div
                      key={item.msg.clientRequestId ?? item.key}
                      data-virtual-index={String(item.index)}
                      data-virtual-id={item.msg.id}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        flex: 'none',
                        minWidth: 0,
                      }}
                    >
                      {renderMessage(item.msg, item.index)}
                    </div>
                  ),
                )
              : messages.map((msg, index) => renderMessage(msg, index))}
          </>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
    {awayFromBottom && (
      <button type="button" className="timeline-jump-latest" onClick={() => {
        const container = containerRef.current;
        if (!container) return;
        isPinnedToBottomRef.current = true;
        restoredAnchor.current = null;
        if (sessionId) readingPositions.current.delete(sessionId);
        container.scrollTop = container.scrollHeight;
        setAwayFromBottom(false);
        setNewOutput(false);
      }}>
        <ChevronDown size={14} aria-hidden="true" />{newOutput ? ui("有新输出 · 回到最新") : ui("回到最新")}
      </button>
    )}
    </div>
  );
};
