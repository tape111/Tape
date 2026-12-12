import { mergeWorkerRouting } from '../../shared/worker-routing';
import { matchesModelName, modelSearchTerms } from '../../shared/model-search';
import { AGENT_IDS as AGENTS, AGENT_CATALOG, isAgentId, selectableAgents } from '../../shared/agents';
import { resolveMeetingMembers } from '../../core/meeting-protocol';
import { isFullAccessAuthorization, type DesktopApprovalMode } from '../../shared/approval-access';
import { useUiCopy } from "../utils/locale";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronDown,
  File as FileIcon,
  FileDiff,
  Folder,
  CornerUpRight,
  ImagePlus,
  MessageSquare,
  Play,
  Plus,
  RotateCcw,
  Shield,
  ShieldAlert,
  Sparkles,
  Square,
  Users,
  X,
} from 'lucide-react';
import type {
  AgentId,
  ApprovalMode,
  ChatMode,
  ComposerAttachment,
  EngineStatusSnapshot,
  LeadWorkerRouting,
  TaskReviewEngine,
  ChatMessage,
  NativeGuidanceInput,
  NativeSteerTarget,
  MeetingConfig,
  MeetingStateSnapshot,
  QueuedPromptItem,
  SendMeetingOptions,
  SessionPreferences,
  SessionReferenceRef,
  SessionSummary,
  SteerActiveRunOptions,
  WorkspaceFileEntry,
} from '../../shared/types';
import { AGENT_META, AgentIcon } from './AgentIcon';
import { engineSignal, signalLabel, TaskSignal } from './TaskSignal';
import { useLocale } from '../utils/locale';
import { useOverlayLayer } from '../utils/overlay-stack';
import { createGitDiffAttachment } from '../utils/git-diff-attachment';
import {
  EMPTY_SESSION_DRAFT,
  hasMeaningfulDraft,
  loadSessionDrafts,
  sanitizeDraftKey,
  saveSessionDrafts,
  type SessionDraft,
  type SessionDraftReply,
  type SessionDraftHandoff,
} from '../utils/session-drafts';

interface ComposerProps {
  activeAgent: AgentId;
  mode: ChatMode;
  /** 当前会话工作区；为空时安全禁用 @ 文件补全。 */
  workspacePath?: string;
  /** 可通过 @ 引用的其他会话列表 */
  sessions?: SessionSummary[];
  activeSessionId?: string | null;
  showStarters?: boolean;
  engines: EngineStatusSnapshot[];
  selectedModels: Partial<Record<AgentId, string>>;
  defaultModels?: Partial<Record<AgentId, string>>;
  defaultAntiEffort?: ComposerProps['antiEffort'];
  defaultCodexEffort?: ComposerProps['codexReasoningEffort'];
  previousPrompt?: string;
  followUpBehavior: 'queue' | 'redirect';
  onSendPreview: (sessionId: string, message: ChatMessage | null) => void;
  nativeSteerTargets: NativeSteerTarget[];
  onNativeSteer: (input: NativeGuidanceInput) => Promise<boolean>;
  leadMaxRounds: number;
  leadMaxDelegations: number;
  councilParticipants: AgentId[];
  councilChair: AgentId;
  councilMaxRounds: number;
  approvalMode: ApprovalMode;
  defaultAiReviewer?: TaskReviewEngine;
  pendingApprovalCount?: number;
  inlineApprovalOpen?: boolean;
  onMinimizeInlineApproval?: () => void;
  approvalAgents?: ReadonlySet<AgentId>;
  onOpenPendingApprovals?: () => void;
  antiMode?: SessionPreferences['antiMode'];
  codexSandbox?: SessionPreferences['codexSandbox'];
  onChangeAntiMode?: (mode: SessionPreferences['antiMode']) => void;
  onChangeCodexSandbox?: (sandbox: SessionPreferences['codexSandbox']) => void;
  antiEffort: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  codexReasoningEffort: '' | 'low' | 'medium' | 'high' | 'xhigh';
  hasEngineSession: boolean;
  isBusy: boolean;
  runningJobId?: string;
  runningLeadMessageId?: string;
  runningCouncilMessageId?: string;
  externalDraft: {
    id: number;
    text?: string;
    append?: boolean;
    addReferencedSessionId?: string;
    handoff?: SessionDraftHandoff;
    sessionId?: string;
  } | null;
  /** Delete a session's stored draft after the session itself is removed. */
  discardedSessionDraft?: { id: number; sessionId: string } | null;
  externalAttachment?: ComposerAttachment;
  onExternalAttachmentUsed?: () => void;
  /** Optional controlled attachment list (parent owns add/remove). */
  fileAttachments?: ComposerAttachment[];
  onAddFileAttachments?: (items: ComposerAttachment[]) => void;
  onRemoveFileAttachment?: (id: string) => void;
  onPickAttachments?: (mode: 'any' | 'image' | 'folder') => Promise<void> | void;
  onAttachGitDiff?: () => Promise<void> | void;
  onOpenFile?: (target: string) => void;
  onSelectAgent: (agent: AgentId) => void;
  onSelectModel: (agent: AgentId, model: string) => void;
  workerDefaults?: LeadWorkerRouting;
  onWorkerRoutingChange: (patch: LeadWorkerRouting) => void;
  onResetEngineSession: (agent: AgentId) => void;
  onCompactEngineThread?: (agent: AgentId) => void;
  onChangeMode: (mode: ChatMode) => void;
  onLeadMaxRoundsChange: (value: number) => void;
  onLeadMaxDelegationsChange: (value: number) => void;
  onToggleCouncilParticipant: (agent: AgentId) => void;
  onChangeCouncilChair: (agent: AgentId) => void;
  onChangeCouncilMaxRounds: (rounds: number) => void;
  onChangeApprovalMode: (mode: DesktopApprovalMode) => Promise<void>;
  onAuthorizeFullAccess: (message: string) => Promise<void>;
  onChangeAntiEffort: (effort: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max') => void;
  onChangeCodexReasoningEffort: (
    effort: '' | 'low' | 'medium' | 'high' | 'xhigh',
  ) => void;
  onSend: (opts: {
    clientRequestId?: string;
    agent: AgentId;
    prompt: string;
    approvalMode?: DesktopApprovalMode;
    model?: string;
    aiReviewer?: TaskReviewEngine;
    antiEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    codexReasoningEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh';
    fileAttachments?: ComposerAttachment[];
    referencedSessionIds?: string[];
  }) => Promise<boolean>;
  onSendLead: (opts: {
    clientRequestId?: string;
    leadAgent: AgentId;
    prompt: string;
    approvalMode?: DesktopApprovalMode;
    model?: string;
    models: Partial<Record<AgentId, string>>;
    aiReviewer?: TaskReviewEngine;
    leadWorkerRouting?: LeadWorkerRouting;
    maxRounds: number;
    maxDelegations: number;
    antiEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    codexReasoningEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh';
    fileAttachments?: ComposerAttachment[];
    referencedSessionIds?: string[];
  }) => Promise<boolean>;
  onSendCouncil: (opts: {
    clientRequestId?: string;
    prompt: string;
    participants: AgentId[];
    chairAgent: AgentId;
    maxRounds: number;
    models: Partial<Record<AgentId, string>>;
    antiEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    codexReasoningEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh';
    fileAttachments?: ComposerAttachment[];
    referencedSessionIds?: string[];
  }) => Promise<boolean>;
  onQueuePrompt: (draft: Omit<QueuedPromptItem, 'id' | 'createdAt'>) => Promise<boolean>;
  onSteerRun?: (options: Omit<SteerActiveRunOptions, 'sessionId'>) => Promise<boolean>;
  onCancelJob: (jobId: string) => void;
  onCancelLeadRun: (messageId: string) => void;
  onCancelCouncilRun: (messageId: string) => void;
  /** Notify the sidebar whenever any session draft changes (badges update immediately). */
  onSessionDraftsChange?: (drafts: Record<string, SessionDraft>) => void;
  /** Quote-reply target for the active meeting message. */
  replyTo?: SessionDraftReply | null;
  onClearReplyTo?: () => void;
  meetingConfig?: MeetingConfig;
  meetingState?: MeetingStateSnapshot | null;
  onSendMeeting?: (opts: Omit<SendMeetingOptions, 'sessionId'>) => Promise<boolean>;
  onContinueMeetingRound?: () => Promise<boolean>;
  onCancelMeeting?: () => void;
  onSummarizeMeeting?: () => void;
  onPromoteMeetingToLead?: () => void;
  hasMeetingMessages?: boolean;
}



const APPROVAL_OPTIONS = [
  { value: 'workspace', label: '要审批', hint: '常规编辑、构建和验证直接执行。超出范围时由你审批。' },
  { value: 'ai-auto', label: '帮我审批', hint: 'AI 审核符合条件的请求，其余交给你确认。' },
  { value: 'full-access', label: '完全权限', hint: '本对话可用当前系统用户权限操作文件、终端和网络。' },
] as const satisfies readonly { value: DesktopApprovalMode; label: string; hint: string }[];

const FILE_MENTION_DEBOUNCE_MS = 120;
const FILE_MENTION_LIMIT = 12;
const FILE_MENTION_ENGINE_RE = new RegExp('^(?:' + AGENTS.join('|') + ')$', 'i');

interface MeetingMentionOption {
  target: 'all' | AgentId;
  token: string;
  label: string;
  hint: string;
  aliases: readonly string[];
}

const MEETING_MENTION_OPTIONS: readonly MeetingMentionOption[] = [
  {
    target: 'all',
    token: '@所有人',
    label: '所有人',
    hint: '让全体成员依次发言',
    aliases: ['all', '所有人', '全体成员', '全体', 'everyone'],
  },
  ...AGENTS.map((agent): MeetingMentionOption => ({
    target: agent, token: '@' + AGENT_META[agent].short, label: AGENT_META[agent].short,
    hint: AGENT_META[agent].role,
    aliases: [agent, AGENT_META[agent].short.toLowerCase(), ...(agent === 'dsh' ? ['deepseek'] : [])],
  })),
];

function filterMeetingMentionOptions(query: string): MeetingMentionOption[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...MEETING_MENTION_OPTIONS];
  return MEETING_MENTION_OPTIONS.filter(
    (option) =>
      option.label.toLowerCase().includes(needle) ||
      option.aliases.some((alias) => alias.toLowerCase().startsWith(needle)),
  );
}

interface FileMentionQuery {
  start: number;
  end: number;
  query: string;
}

/**
 * 找出光标前正在输入的 @ 补全片段。普通模式下 @ 必须位于行首或空白之后；
 * 会议群聊模式允许 @ 出现在任意位置（含第 0 个字符），以便随时点名群成员。
 */
function findFileMentionQuery(
  text: string,
  caret: number,
  meetingMode = false,
): FileMentionQuery | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  let atIndex = -1;

  for (let index = safeCaret - 1; index >= 0; index -= 1) {
    const char = text[index];
    if (char === '@') {
      atIndex = index;
      break;
    }
    if (/\s/.test(char)) return null;
  }

  if (atIndex < 0) return null;
  if (!meetingMode && atIndex > 0 && !/\s/.test(text[atIndex - 1])) return null;

  const query = text.slice(atIndex + 1, safeCaret);
  if (!meetingMode && atIndex === 0 && FILE_MENTION_ENGINE_RE.test(query)) return null;

  return { start: atIndex, end: safeCaret, query };
}

/** 保留原有行首 @anti/@codex/@dsh 引擎切换弹层的触发条件。 */
function isEngineMentionPrefix(value: string): boolean {
  const match = value.match(/^@([a-z]{0,5})$/i);
  if (!match) return false;
  const token = match[1].toLowerCase();
  return AGENTS.some((agent) => agent.startsWith(token));
}

function buildAttachedContextHeader(files: WorkspaceFileEntry[]): string {
  if (files.length === 0) return '';
  const lines = files.map(
    (file) => `- ${file.isDir ? '目录' : '文件'}: ${file.path}`,
  );
  return `[参考上下文]\n${lines.join('\n')}\n\n`;
}

function isWorkspaceFileSearchAvailable(workspacePath?: string): boolean {
  return (
    Boolean(workspacePath?.trim()) &&
    typeof window !== 'undefined' &&
    typeof window.agentHub?.listWorkspaceFiles === 'function'
  );
}

const COMPOSER_HEIGHT_STORAGE_KEY = 'tape.composerHeight';
const RECENT_MODELS_STORAGE_KEY = 'tape.recentModels';
const MODEL_LABELS_STORAGE_KEY = 'tape.selectedModelLabels';
const MAX_RECENT_MODELS = 4;

type AntiEffort = '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
type CodexEffort = '' | 'low' | 'medium' | 'high' | 'xhigh';

const EFFORT_LABELS: Record<Exclude<AntiEffort, ''>, string> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
};

const EFFORT_OPTIONS: ReadonlyArray<{ value: AntiEffort; label: string }> = [
  { value: '', label: '默认' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '极高' },
  { value: 'max', label: '最大' },
];

function effortText(effort: string): string {
  if (!effort) return '';
  return EFFORT_LABELS[effort as Exclude<AntiEffort, ''>] ?? effort;
}

function toShortModelLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return '默认模型';
  return trimmed.length > 24 ? `${trimmed.slice(0, 23)}…` : trimmed;
}

function isRasterImageFile(file: File): boolean {
  if (file.type) return /^image\/(?:png|jpe?g|webp|gif)$/i.test(file.type);
  return /\.(?:png|jpe?g|webp|gif)$/i.test(file.name);
}

function imageMimeForFile(file: File): string {
  if (file.type) return file.type;
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'webp') return 'image/webp';
  if (extension === 'gif') return 'image/gif';
  return 'image/png';
}

function attachmentKindIcon(kind: ComposerAttachment['kind']): React.ReactNode {
  if (kind === 'image') return <ImagePlus size={12} aria-hidden="true" />;
  if (kind === 'folder') return <Folder size={12} aria-hidden="true" />;
  if (kind === 'git-diff') return <FileDiff size={12} aria-hidden="true" />;
  return <FileIcon size={12} aria-hidden="true" />;
}

function attachmentKindLabel(kind: ComposerAttachment['kind']): string {
  if (kind === 'image') return '图片';
  if (kind === 'folder') return '目录';
  if (kind === 'git-diff') return 'Git';
  return '文件';
}

const ANTI_EFFORT_SUFFIX_RE = /\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i;

interface GroupedAntiModel {
  id: string;
  label: string;
  variantsByEffort: Partial<Record<Exclude<AntiEffort, ''>, string>>;
  hasVariants: boolean;
}

function groupAntiModels(rawModels: Array<{ id: string; label: string }>): {
  options: GroupedAntiModel[];
  rawToCanonical: Map<string, string>;
  byCanonical: Map<string, GroupedAntiModel>;
} {
  const byBaseLabel = new Map<string, { label: string; variants: Partial<Record<Exclude<AntiEffort, ''>, string>>; firstId: string; hasVariants: boolean }>();
  const order: string[] = [];

  for (const model of rawModels) {
    const match = model.label.match(ANTI_EFFORT_SUFFIX_RE);
    const baseLabel = match ? model.label.replace(ANTI_EFFORT_SUFFIX_RE, '').trim() : model.label.trim();
    const key = baseLabel.toLowerCase();
    let group = byBaseLabel.get(key);
    if (!group) {
      group = { label: baseLabel || model.label, variants: {}, firstId: model.id, hasVariants: false };
      byBaseLabel.set(key, group);
      order.push(key);
    }
    if (match) {
      const rawLevel = match[1].toLowerCase();
      const mapped: Exclude<AntiEffort, ''> =
        rawLevel === 'minimal' ? 'low' : (rawLevel as Exclude<AntiEffort, ''>);
      if (!group.variants[mapped]) group.variants[mapped] = model.id;
      group.hasVariants = true;
    }
  }

  const options: GroupedAntiModel[] = [];
  const rawToCanonical = new Map<string, string>();
  const byCanonical = new Map<string, GroupedAntiModel>();

  for (const key of order) {
    const group = byBaseLabel.get(key)!;
    const canonicalId = group.variants.medium ?? group.firstId;
    const item: GroupedAntiModel = {
      id: canonicalId,
      label: group.label,
      variantsByEffort: group.variants,
      hasVariants: group.hasVariants,
    };
    options.push(item);
    byCanonical.set(canonicalId, item);
    rawToCanonical.set(group.firstId, canonicalId);
    for (const variantId of Object.values(group.variants)) {
      if (variantId) rawToCanonical.set(variantId, canonicalId);
    }
  }

  return { options, rawToCanonical, byCanonical };
}

function readStoredModelLabels(): Partial<Record<AgentId, string>> {
  try {
    const raw = window.localStorage.getItem(MODEL_LABELS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const rec = parsed as Record<string, unknown>;
    const out: Partial<Record<AgentId, string>> = {};
    for (const agent of AGENTS) {
      if (typeof rec[agent] === 'string' && rec[agent].trim()) out[agent] = rec[agent].trim();
    }
    return out;
  } catch {
    return {};
  }
}

function writeStoredModelLabels(labels: Partial<Record<AgentId, string>>): void {
  try {
    window.localStorage.setItem(MODEL_LABELS_STORAGE_KEY, JSON.stringify(labels));
  } catch {
    // ignore storage errors
  }
}
const MIN_COMPOSER_HEIGHT = 60;
const MAX_COMPOSER_HEIGHT = 420;
const AUTO_COMPOSER_MAX_HEIGHT = 180;
const AUTO_COMPOSER_MIN_HEIGHT = 44;
const COMPOSER_RESIZE_STEP = 16;

type RecentModelsByAgent = Partial<Record<AgentId, string[]>>;

function sanitizeRecentModels(value: unknown): RecentModelsByAgent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const result: RecentModelsByAgent = {};
  for (const agent of AGENTS) {
    const entries = record[agent];
    if (!Array.isArray(entries)) continue;
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const entry of entries) {
      if (typeof entry !== 'string') continue;
      const model = entry.trim();
      if (!model || seen.has(model)) continue;
      seen.add(model);
      cleaned.push(model);
      if (cleaned.length >= MAX_RECENT_MODELS) break;
    }
    if (cleaned.length > 0) result[agent] = cleaned;
  }
  return result;
}

function readRecentModels(): RecentModelsByAgent {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(RECENT_MODELS_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeRecentModels(JSON.parse(raw));
  } catch {
    return {};
  }
}

function persistRecentModels(recentModels: RecentModelsByAgent): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RECENT_MODELS_STORAGE_KEY, JSON.stringify(recentModels));
  } catch {
    // localStorage can be unavailable in restricted renderers; history still works in-memory.
  }
}

function clampComposerHeight(height: number): number {
  return Math.min(MAX_COMPOSER_HEIGHT, Math.max(MIN_COMPOSER_HEIGHT, Math.round(height)));
}

function readStoredComposerHeight(): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.localStorage.getItem(COMPOSER_HEIGHT_STORAGE_KEY);
    if (!stored) return null;
    const parsed = Number(stored);
    return Number.isFinite(parsed) ? clampComposerHeight(parsed) : null;
  } catch {
    return null;
  }
}

function persistComposerHeight(height: number | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (height === null) {
      window.localStorage.removeItem(COMPOSER_HEIGHT_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(
      COMPOSER_HEIGHT_STORAGE_KEY,
      String(clampComposerHeight(height)),
    );
  } catch {
    // localStorage can be unavailable in restricted renderers; resizing still works in-memory.
  }
}

const MODES: Array<{ value: ChatMode; label: string; accentClass: string; hint: string }> = [
  {
    value: 'direct',
    label: '直聊',
    accentClass: '',
    hint: '直聊：只与当前引擎一对一对话，不拆解、不派发',
  },
  {
    value: 'lead',
    label: '统筹',
    accentClass: 'active-lead',
    hint: '统筹：拆解目标、按需派发子任务，并汇总结果',
  },
  {
    value: 'meeting',
    label: '会议',
    accentClass: 'active-council',
    hint: '会议：微信群聊式多模型共同讨论，随时 @点名、引用与插话',
  },
];

function StarterPrompts({ mode, onFill }: { mode: ChatMode; onFill: (text: string) => void }) {
  const { t } = useLocale();
  const prompts = mode === 'meeting' || mode === 'council' ? [
    [Users, t('方案评审', 'Compare designs'), t('比较成本和取舍', 'Compare trade-offs'), t('请各自提出一个实现方案，再比较成本、维护难度和风险。要解决的问题是', 'Propose alternative designs and compare their cost, maintenance and risks. The problem is ')],
    [Shield, t('风险推演', 'Explore risks'), t('检查安全与性能', 'Security and speed'), t('请从安全、性能和用户体验三个角度，讨论以下改动可能引发的问题。', 'Discuss the security, performance and usability risks of this change. ')],
    [MessageSquare, t('达成决策', 'Make a decision'), t('整理分歧和结论', 'Agree on next steps'), t('请先各自给出判断，再整理分歧、共同结论和下一步。议题是', 'Give independent opinions, then summarize disagreements, consensus and next steps. Topic ')],
  ] as const : mode === 'lead' ? [
    [Users, t('拆分任务', 'Break down work'), t('梳理依赖，并行推进', 'Plan parallel tasks'), t('请拆分以下目标，列出依赖和验收条件，并行处理互不冲突的任务，最后汇总验证结果。', 'Break down this goal, identify dependencies and acceptance criteria, run independent tasks in parallel and summarize the evidence. ')],
    [FileDiff, t('交叉审查', 'Cross-review'), t('分头检查逻辑和测试', 'Review code and tests'), t('请分派子任务分别检查当前改动的逻辑、边界条件和测试覆盖，汇总有证据的问题，暂不修改。', 'Review logic, edge cases and test coverage of the current changes in parallel. Consolidate verified findings without editing files.')],
    [Shield, t('上线前检查', 'Release checks'), t('检查构建和配置', 'Check build and config'), t('请分别检查构建、测试与配置，汇总上线前必须解决的问题和复现步骤。', 'Check the build, tests and configuration independently. Report launch blockers and reproduction steps.')],
  ] as const : [
    [Folder, t('了解项目', 'Explore project'), t('查看入口和运行步骤', 'Find where to start'), t('请梳理这个项目的目录结构、关键入口和本地运行步骤，先不要修改文件。', 'Explain the project structure, entry points and how to run it locally. Leave files unchanged.')],
    [FileDiff, t('审查改动', 'Review changes'), t('检查风险和测试覆盖', 'Check risks and tests'), t('请审查当前未提交的改动，按严重程度列出问题、文件位置和验证方法。', 'Review the uncommitted changes. List issues by severity, with file locations and verification steps.')],
    [Sparkles, t('排查报错', 'Debug an error'), t('复现问题，定位原因', 'Find the root cause'), t('请根据以下报错定位原因，先复现，再给出最小修复和验证方法。\n', 'Reproduce this error, identify its cause and suggest a minimal fix with verification steps.\n')],
  ] as const;
  return <div key={mode} className="composer-starters" role="group" aria-label={t('填入示例提示', 'Insert a sample prompt')}>
    {prompts.map(([Icon, label, detail, prompt]) => (
      <button key={label} type="button" onClick={() => onFill(prompt)} title={prompt} aria-label={label}>
        <Icon size={16} aria-hidden="true" />
        <span>{label}</span><small>{detail}</small>
      </button>
    ))}
  </div>;
}

export const Composer: React.FC<ComposerProps> = ({
  activeAgent,
  mode,
  workspacePath,
  sessions = [],
  activeSessionId = null,
  showStarters = false,
  engines,
  selectedModels,
  leadMaxRounds,
  leadMaxDelegations,
  councilParticipants,
  councilChair,
  councilMaxRounds,
  approvalMode,
  defaultAiReviewer,
  pendingApprovalCount = 0,
  inlineApprovalOpen,
  onMinimizeInlineApproval,
  approvalAgents,
  onOpenPendingApprovals,
  antiMode,
  antiEffort,
  codexReasoningEffort,
  hasEngineSession,
  isBusy,
  runningJobId,
  runningLeadMessageId,
  runningCouncilMessageId,
  externalDraft,
  discardedSessionDraft,
  externalAttachment,
  onExternalAttachmentUsed,
  fileAttachments,
  onAddFileAttachments,
  onRemoveFileAttachment,
  onPickAttachments,
  onAttachGitDiff,
  onOpenFile,
  onSelectAgent,
  onSelectModel,
  workerDefaults,
  onWorkerRoutingChange,
  onResetEngineSession,
  onCompactEngineThread,
  onChangeMode,
  onLeadMaxRoundsChange,
  onLeadMaxDelegationsChange,
  onToggleCouncilParticipant,
  onChangeCouncilChair,
  onChangeCouncilMaxRounds,
  onChangeApprovalMode,
  onAuthorizeFullAccess,
  onChangeAntiEffort,
  onChangeCodexReasoningEffort,
  onSend,
  onSendLead,
  onSendCouncil,
  onQueuePrompt,
  onSteerRun,
  defaultModels,
  nativeSteerTargets,
  onNativeSteer,
  defaultAntiEffort,
  defaultCodexEffort,
  previousPrompt,
  followUpBehavior,
  onSendPreview,
  onCancelJob,
  onCancelLeadRun,
  onCancelCouncilRun,
  onSessionDraftsChange,
  replyTo,
  onClearReplyTo,
  meetingConfig,
  meetingState,
  onSendMeeting,
  onContinueMeetingRound,
  onCancelMeeting,
  onSummarizeMeeting,
  onPromoteMeetingToLead,
  hasMeetingMessages = false,
}) => {
  const ui = useUiCopy();
  const { locale, t } = useLocale();
  const availableAgents = selectableAgents(engines, activeAgent);
  const stateFor = (agent: AgentId) => engineSignal(engines.find((item) => item.agent === agent), approvalAgents?.has(agent));
  const [sessionDrafts, setSessionDrafts] = useState<Record<string, SessionDraft>>(
    () => loadSessionDrafts(),
  );
  const draftKey = sanitizeDraftKey(activeSessionId);
  const [taskSettings, setTaskSettings] = useState<Record<string, {
    aiReviewer?: TaskReviewEngine;
    leadWorkerRouting?: LeadWorkerRouting;
  }>>({});
  const taskSelection = taskSettings[draftKey];
  const aiReviewer = taskSelection?.aiReviewer ?? defaultAiReviewer ?? { agent: 'dsh' };
  const workersOnce = taskSelection?.leadWorkerRouting !== undefined;
  const leadWorkerRouting = taskSelection?.leadWorkerRouting ?? workerDefaults ?? {};
  const draftKeyRef = useRef(draftKey);
  const activeDraft = sessionDrafts[draftKey] ?? EMPTY_SESSION_DRAFT;
  const text = activeDraft.text;
  const attachedFiles = activeDraft.attachedFiles;
  const referencedSessions = activeDraft.referencedSessions;
  const draftReplyTo = activeDraft.replyTo;
  const effectiveReplyTo = draftReplyTo ?? null;
  const meetingRunning = meetingState?.status === 'running';
  const meetingPaused = meetingState?.status === 'paused';

  useEffect(() => {
    draftKeyRef.current = draftKey;
  }, [draftKey]);

  const updateDraft = useCallback(
    (key: string, updater: (draft: SessionDraft) => SessionDraft) => {
      setSessionDrafts((previous) => {
        const current = previous[key] ?? EMPTY_SESSION_DRAFT;
        const next = updater(current);
        if (next === current) return previous;
        const stamped: SessionDraft = { ...next, updatedAt: Date.now() };
        const keep =
          stamped.text.length > 0 ||
          hasMeaningfulDraft(stamped) ||
          Boolean(stamped.replyTo?.messageId?.trim());
        if (!keep) {
          if (!(key in previous)) return previous;
          const copy = { ...previous };
          delete copy[key];
          return copy;
        }
        return { ...previous, [key]: stamped };
      });
    },
    [],
  );

  const setText = useCallback(
    (update: React.SetStateAction<string>) => {
      updateDraft(draftKey, (draft) => {
        const next = typeof update === 'function' ? update(draft.text) : update;
        return next === draft.text ? draft : { ...draft, text: next };
      });
    },
    [draftKey, updateDraft],
  );

  const setAttachedFiles = useCallback(
    (update: React.SetStateAction<WorkspaceFileEntry[]>) => {
      updateDraft(draftKey, (draft) => {
        const next =
          typeof update === 'function' ? update(draft.attachedFiles) : update;
        return next === draft.attachedFiles ? draft : { ...draft, attachedFiles: next };
      });
    },
    [draftKey, updateDraft],
  );

  const setReferencedSessions = useCallback(
    (update: React.SetStateAction<SessionReferenceRef[]>) => {
      updateDraft(draftKey, (draft) => {
        const next =
          typeof update === 'function' ? update(draft.referencedSessions) : update;
        return next === draft.referencedSessions
          ? draft
          : { ...draft, referencedSessions: next };
      });
    },
    [draftKey, updateDraft],
  );

  const composerAttachments = fileAttachments ?? activeDraft.attachments;
  const setComposerAttachments = useCallback(
    (update: React.SetStateAction<ComposerAttachment[]>) => {
      updateDraft(draftKey, (draft) => {
        const next =
          typeof update === 'function' ? update(draft.attachments) : update;
        return next === draft.attachments ? draft : { ...draft, attachments: next };
      });
    },
    [draftKey, updateDraft],
  );
  const addAttachments = useCallback((incoming: ComposerAttachment[]) => {
    if (incoming.length === 0) return;
    if (fileAttachments !== undefined) onAddFileAttachments?.(incoming);
    else setComposerAttachments((items) => {
      const next = [...items];
      for (const item of incoming) {
        const index = next.findIndex((entry) => entry.id === item.id || (entry.kind === item.kind && entry.path === item.path));
        if (index < 0) next.push(item);
        else if (item.kind === 'git-diff') next[index] = item;
      }
      return next;
    });
  }, [fileAttachments, onAddFileAttachments, setComposerAttachments]);
  const removeFileAttachment = useCallback((id: string) => {
    if (onRemoveFileAttachment) onRemoveFileAttachment(id);
    if (fileAttachments === undefined) {
      setComposerAttachments((items) => items.filter((item) => item.id !== id));
    }
  }, [fileAttachments, onRemoveFileAttachment, setComposerAttachments]);
  const [dragOver, setDragOver] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [previewImage, setPreviewImage] = useState<{ src: string; name: string } | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const plusButtonRef = useRef<HTMLButtonElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);
  const [showMentions, setShowMentions] = useState(false);
  const [fileMention, setFileMention] = useState<FileMentionQuery | null>(null);
  const [fileResults, setFileResults] = useState<WorkspaceFileEntry[]>([]);
  const [fileHighlight, setFileHighlight] = useState(0);
  const [fileMentionLoading, setFileMentionLoading] = useState(false);
  const [configPanel, setConfigPanel] = useState<'permissions' | 'routing' | null>(null);
  const configPanelRef = useRef<HTMLDivElement | null>(null);
  const accessTriggerRef = useRef<HTMLButtonElement | null>(null);
  const routingTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [manualHeight, setManualHeight] = useState<number | null>(readStoredComposerHeight);
  const [isResizing, setIsResizing] = useState(false);
  const [recentModels, setRecentModels] = useState<RecentModelsByAgent>(readRecentModels);
  const [cachedModelLabels, setCachedModelLabels] =
    useState<Partial<Record<AgentId, string>>>(readStoredModelLabels);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const manualHeightRef = useRef<number | null>(manualHeight);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const fileMentionTimerRef = useRef<number | null>(null);
  const fileMentionRequestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const draftsRef = useRef<Record<string, SessionDraft>>(sessionDrafts);
  const lastNotifiedDraftsRef = useRef<Record<string, SessionDraft> | null>(null);
  const externalReplyRef = useRef<SessionDraftReply | null>(null);
  const replySessionRef = useRef(draftKey);
  const appliedExternalDraftRef = useRef<number | null>(null);
  const appliedDiscardedDraftRef = useRef<number | null>(null);
  const replyPropRef = useRef<SessionDraftReply | null>(null);
  const rawAntiModels = engines.find((engine) => engine.agent === 'anti')?.models ?? [];
  const antiGrouped = groupAntiModels(rawAntiModels);
  const currentEngine = engines.find((engine) => engine.agent === activeAgent);
  const rawModelOptions = currentEngine?.models ?? [];
  const modelOptions = activeAgent === 'anti' ? antiGrouped.options : rawModelOptions;
  const activeSelectedModelValue =
    activeAgent === 'anti'
      ? (antiGrouped.rawToCanonical.get(selectedModels.anti ?? '') ?? selectedModels.anti ?? '')
      : (selectedModels[activeAgent] ?? '');
  const recentModelIds = (recentModels[activeAgent] ?? []).map((id) =>
    activeAgent === 'anti' ? (antiGrouped.rawToCanonical.get(id) ?? id) : id,
  );
  const uniqueRecentModelIds = [...new Set(recentModelIds)];
  const recentModelIdSet = new Set(uniqueRecentModelIds);
  const terms = modelSearchTerms(modelQuery);
  const visibleModels = terms.length ? modelOptions.filter(model => matchesModelName(model, terms)) : modelOptions;
  const catalog = currentEngine?.modelRefresh;
  const catalogSource = catalog?.stale && (catalog.source === 'api' || catalog.source === 'native') ? t('待刷新','Stale') : catalog && {
    native: t('客户端','Client'), api: 'API', cache: t('本地缓存','Cache'),
    history: t('使用记录','History'), builtin: t('内置列表','Built-in'),
    unavailable: t('暂不可用','Unavailable'), unsupported: t('不支持查询','Unsupported'),
  }[catalog.source];
  const recentModelOptions = uniqueRecentModelIds
    .map((modelId) => visibleModels.find((model) => model.id === modelId))
    .filter((model): model is (typeof modelOptions)[number] => Boolean(model));
  const remainingModelOptions = visibleModels.filter((model) => !recentModelIdSet.has(model.id));
  const modelLabel = modelOptions.find((model) => model.id === activeSelectedModelValue)?.label;
  const cacheKey = `${activeSelectedModelValue}\u0000`;
  const cachedLabel = cachedModelLabels[activeAgent];
  const matchedLabel = activeSelectedModelValue && cachedLabel?.startsWith(cacheKey)
    ? cachedLabel.slice(cacheKey.length) : undefined;
  const activeEffort: AntiEffort =
    activeAgent === 'anti' ? antiEffort : activeAgent === 'codex' ? codexReasoningEffort : '';
  const effortOptions =
    activeAgent === 'anti'
      ? EFFORT_OPTIONS
      : EFFORT_OPTIONS.filter((option) => option.value !== 'max');
  const activeModelSummary = ui(toShortModelLabel(modelLabel || matchedLabel || activeSelectedModelValue));
  const compactModelSummary = activeEffort
    ? `${activeModelSummary} · ${ui(effortText(activeEffort))}`
    : activeModelSummary;

  // Qualify saved labels by model ID so they cannot appear on a different selection.
  useEffect(() => {
    if (!activeSelectedModelValue || !modelLabel) return;
    const entry = `${cacheKey}${modelLabel}`;
    if (cachedLabel === entry) return;
    const next = { ...cachedModelLabels, [activeAgent]: entry };
    setCachedModelLabels(next);
    writeStoredModelLabels(next);
  }, [activeAgent, activeSelectedModelValue, cacheKey, cachedLabel, cachedModelLabels, modelLabel]);
  const hasText = text.trim().length > 0;
  const canStopRunning = Boolean(runningCouncilMessageId || runningLeadMessageId || runningJobId);

  useEffect(() => {
    if (!externalDraft) return;
    if (appliedExternalDraftRef.current === externalDraft.id) return;
    appliedExternalDraftRef.current = externalDraft.id;
    const targetKey = sanitizeDraftKey(externalDraft.sessionId ?? activeSessionId);
    const referencedSessionId = externalDraft.addReferencedSessionId?.trim();
    updateDraft(targetKey, (draft) => {
      let next = externalDraft.handoff ? { ...draft, handoff: externalDraft.handoff } : draft;
      if (externalDraft.text !== undefined) {
        const incomingText = externalDraft.text;
        const nextText =
          externalDraft.append && draft.text.trim().length > 0
            ? `${draft.text.trimEnd()}\n\n${incomingText}`
            : incomingText;
        if (nextText !== draft.text) next = { ...next, text: nextText };
      }
      if (
        referencedSessionId &&
        !next.referencedSessions.some((reference) => reference.sessionId === referencedSessionId)
      ) {
        const referencedSession = sessions.find((session) => session.id === referencedSessionId);
        const reference: SessionReferenceRef = {
          sessionId: referencedSessionId,
          title: referencedSession?.title?.trim() || '未命名会话',
          ...(referencedSession?.workspacePath
            ? { workspacePath: referencedSession.workspacePath }
            : {}),
        };
        next = { ...next, referencedSessions: [...next.referencedSessions, reference] };
      }
      return next;
    });
    if (targetKey === sanitizeDraftKey(activeSessionId)) {
      setFileMention(null);
      setShowMentions(false);
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [externalDraft, activeSessionId, sessions, updateDraft]);

  useEffect(() => {
    if (!discardedSessionDraft) return;
    if (appliedDiscardedDraftRef.current === discardedSessionDraft.id) return;
    appliedDiscardedDraftRef.current = discardedSessionDraft.id;
    setTaskSettings((previous) => {
      const key = sanitizeDraftKey(discardedSessionDraft.sessionId);
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
    setSessionDrafts((previous) => {
      if (!(discardedSessionDraft.sessionId in previous)) return previous;
      const next = { ...previous };
      delete next[discardedSessionDraft.sessionId];
      return next;
    });
  }, [discardedSessionDraft]);

  useEffect(() => {
    if (!externalAttachment) return;
    addAttachments([externalAttachment]);
    onExternalAttachmentUsed?.();
  }, [externalAttachment, onExternalAttachmentUsed, addAttachments]);

  useEffect(() => {
    if (mode === 'council' || mode === 'meeting') setShowMentions(false);
  }, [mode]);

  // Persist every session draft (debounced) and tell the sidebar right away so
  // its [草稿] badges never trail the text the user is actually typing.
  useEffect(() => {
    const timer = window.setTimeout(() => saveSessionDrafts(sessionDrafts), 250);
    return () => window.clearTimeout(timer);
  }, [sessionDrafts]);

  useEffect(() => {
    if (!onSessionDraftsChange) return;
    if (lastNotifiedDraftsRef.current === sessionDrafts) return;
    lastNotifiedDraftsRef.current = sessionDrafts;
    onSessionDraftsChange(sessionDrafts);
  }, [sessionDrafts, onSessionDraftsChange]);

  useEffect(() => {
    draftsRef.current = sessionDrafts;
  }, [sessionDrafts]);

  useEffect(
    () => () => {
      saveSessionDrafts(draftsRef.current);
    },
    [],
  );

  // Adopt a quote coming from the timeline once; on session switches the draft
  // itself is the source of truth so a stale banner never follows the user.
  useEffect(() => {
    replyPropRef.current = replyTo ?? null;
    if (replySessionRef.current !== draftKey) {
      replySessionRef.current = draftKey;
      externalReplyRef.current = replyTo ?? null;
      return;
    }
    if (replyTo === externalReplyRef.current) return;
    externalReplyRef.current = replyTo ?? null;
    if (replyTo) {
      updateDraft(draftKey, (draft) => ({ ...draft, replyTo }));
    } else {
      updateDraft(draftKey, (draft) =>
        draft.replyTo ? { ...draft, replyTo: undefined } : draft,
      );
    }
  }, [replyTo, draftKey, updateDraft]);

  // Debounced workspace file/directory completion for the active @query.
  useEffect(() => {
    const requestId = ++fileMentionRequestIdRef.current;
    if (fileMentionTimerRef.current !== null) {
      window.clearTimeout(fileMentionTimerRef.current);
      fileMentionTimerRef.current = null;
    }

    const targetWorkspace = workspacePath?.trim() ?? '';
    if (!fileMention || !isWorkspaceFileSearchAvailable(targetWorkspace)) {
      setFileMentionLoading(false);
      setFileResults([]);
      return undefined;
    }

    const query = fileMention.query;
    setFileMentionLoading(true);
    setFileResults([]);
    setFileHighlight(0);
    fileMentionTimerRef.current = window.setTimeout(() => {
      fileMentionTimerRef.current = null;
      try {
        const request = window.agentHub.listWorkspaceFiles(
          targetWorkspace,
          query,
          FILE_MENTION_LIMIT,
        );
        void request.then(
          (entries) => {
            if (requestId !== fileMentionRequestIdRef.current || !mountedRef.current) return;
            setFileResults(
              Array.isArray(entries) ? entries.slice(0, FILE_MENTION_LIMIT) : [],
            );
            setFileMentionLoading(false);
            setFileHighlight(0);
          },
          () => {
            if (requestId !== fileMentionRequestIdRef.current || !mountedRef.current) return;
            setFileResults([]);
            setFileMentionLoading(false);
          },
        );
      } catch {
        if (requestId === fileMentionRequestIdRef.current && mountedRef.current) {
          setFileMentionLoading(false);
          setFileResults([]);
        }
      }
    }, FILE_MENTION_DEBOUNCE_MS);

    return () => {
      if (fileMentionTimerRef.current !== null) {
        window.clearTimeout(fileMentionTimerRef.current);
        fileMentionTimerRef.current = null;
      }
    };
  }, [fileMention, workspacePath]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (fileMentionTimerRef.current !== null) {
        window.clearTimeout(fileMentionTimerRef.current);
        fileMentionTimerRef.current = null;
      }
      dragCleanupRef.current?.();
    };
  }, []);

  const shrinkFrom = useRef<number | undefined>(undefined);
  const sendDockFrom = useRef<number | undefined>(undefined);
  const dockRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const applyHeight = () => {
      const fixedHeight = manualHeightRef.current;
      if (fixedHeight !== null) {
        textarea.style.height = `${fixedHeight}px`;
        textarea.style.maxHeight = `${MAX_COMPOSER_HEIGHT}px`;
        textarea.style.overflowY = 'auto';
        return;
      }

      textarea.style.maxHeight = '';
      textarea.style.height = 'auto';
      const contentHeight = textarea.scrollHeight;
      const nextHeight = Math.min(
        Math.max(contentHeight, AUTO_COMPOSER_MIN_HEIGHT),
        AUTO_COMPOSER_MAX_HEIGHT,
      );
      textarea.style.height = `${nextHeight}px`;
      textarea.style.overflowY = contentHeight > AUTO_COMPOSER_MAX_HEIGHT ? 'auto' : 'hidden';
    };

    applyHeight();
    const previousHeight = shrinkFrom.current;
    shrinkFrom.current = undefined;
    const nextHeight = textarea.getBoundingClientRect().height;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dock = dockRef.current;
    const dockTop = sendDockFrom.current;
    sendDockFrom.current = undefined;
    if (dock && dockTop !== undefined && !reduceMotion) {
      const offset = dockTop - dock.getBoundingClientRect().top;
      if (offset < -80) dock.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }], {
        duration: 210, easing: 'cubic-bezier(.2,.7,.25,1)',
      });
    }
    if (previousHeight && nextHeight < previousHeight && !reduceMotion) {
      textarea.animate([{ height: `${previousHeight}px` }, { height: `${nextHeight}px` }], {
        duration: 160, easing: 'ease-out',
      });
    }
    if (manualHeight !== null) return undefined;

    window.addEventListener('resize', applyHeight);
    return () => window.removeEventListener('resize', applyHeight);
  }, [text, manualHeight]);

  const applyComposerHeight = (height: number | null) => {
    manualHeightRef.current = height;
    setManualHeight(height);
  };

  const resetComposerHeight = () => {
    applyComposerHeight(null);
    persistComposerHeight(null);
    setIsResizing(false);
    textareaRef.current?.focus({ preventScroll: true });
  };

  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragCleanupRef.current) return;

    const handle = event.currentTarget;
    const textarea = textareaRef.current;
    const renderedHeight = textarea?.getBoundingClientRect().height ?? MIN_COMPOSER_HEIGHT;
    const startHeight = manualHeightRef.current ?? clampComposerHeight(renderedHeight);
    const startY = event.clientY;
    const pointerId = event.pointerId;
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    let latestHeight = startHeight;
    let moved = false;
    let finished = false;

    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'ns-resize';
    setIsResizing(true);
    try {
      handle.setPointerCapture(pointerId);
    } catch {
      // Pointer capture is an enhancement; window listeners still handle the drag.
    }

    const suppressSelection = (selectEvent: Event) => selectEvent.preventDefault();
    document.addEventListener('selectstart', suppressSelection);
    document.addEventListener('dragstart', suppressSelection);

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      moveEvent.preventDefault();
      const nextHeight = clampComposerHeight(startHeight - (moveEvent.clientY - startY));
      if (nextHeight === latestHeight) return;
      latestHeight = nextHeight;
      moved = true;
      applyComposerHeight(nextHeight);
    };

    function onPointerEnd(endEvent: PointerEvent) {
      if (endEvent.pointerId !== pointerId) return;
      finish();
    }

    function cleanup() {
      if (finished) return;
      finished = true;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      document.removeEventListener('selectstart', suppressSelection);
      document.removeEventListener('dragstart', suppressSelection);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      dragCleanupRef.current = null;
      try {
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      } catch {
        // The pointer may already have been released by the browser.
      }
      if (mountedRef.current) {
        setIsResizing(false);
        textareaRef.current?.focus({ preventScroll: true });
      }
    }

    function finish() {
      if (finished) return;
      if (moved) persistComposerHeight(latestHeight);
      cleanup();
    }

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
  };

  const handleResizeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      resetComposerHeight();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;

    event.preventDefault();
    const textarea = textareaRef.current;
    const baseHeight =
      manualHeightRef.current ?? clampComposerHeight(textarea?.getBoundingClientRect().height ?? MIN_COMPOSER_HEIGHT);
    const delta = event.key === 'ArrowUp' ? COMPOSER_RESIZE_STEP : -COMPOSER_RESIZE_STEP;
    const nextHeight = clampComposerHeight(baseHeight + delta);
    if (nextHeight === baseHeight) return;
    applyComposerHeight(nextHeight);
    persistComposerHeight(nextHeight);
  };

  const updateFileMention = (value: string, caret: number) => {
    setFileMention((previous) => {
      const next = findFileMentionQuery(value, caret, mode === 'meeting');
      if (!next) return previous === null ? previous : null;
      if (
        previous &&
        previous.start === next.start &&
        previous.end === next.end &&
        previous.query === next.query
      ) {
        return previous;
      }
      return next;
    });
  };

  const handleTextChange = (value: string, caret?: number) => {
    setText(value);
    const nextCaret = caret ?? value.length;
    setShowMentions(mode !== 'council' && mode !== 'meeting' && isEngineMentionPrefix(value));
    updateFileMention(value, nextCaret);
  };

  const closeFileMentions = () => {
    fileMentionRequestIdRef.current += 1;
    if (fileMentionTimerRef.current !== null) {
      window.clearTimeout(fileMentionTimerRef.current);
      fileMentionTimerRef.current = null;
    }
    setFileMention(null);
    setFileResults([]);
    setFileMentionLoading(false);
    setFileHighlight(0);
  };

  // Switching sessions must never leave a stale @ popover, error or reply
  // banner from the conversation the user just left. (Effect lives below the
  // submit-error state declaration so the hook always sees an initialized setter.)

  const applyFileMention = (entry: WorkspaceFileEntry) => {
    const mention = fileMention;
    if (!mention) return;
    const { start, end } = mention;

    setText((previous) => `${previous.slice(0, start)}${previous.slice(end)}`);
    setAttachedFiles((previous) =>
      previous.some((file) => file.path === entry.path) ? previous : [...previous, entry],
    );
    setShowMentions(false);
    closeFileMentions();

    const restoreCaret = () => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      const caret = Math.min(start, textarea.value.length);
      textarea.setSelectionRange(caret, caret);
    };
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(restoreCaret);
    } else {
      window.setTimeout(restoreCaret, 0);
    }
  };

  const meetingMentionOptions = React.useMemo(
    () =>
      mode === 'meeting' && fileMention
        ? filterMeetingMentionOptions(fileMention.query)
        : [],
    [mode, fileMention],
  );

  const applyMeetingMention = (option: MeetingMentionOption) => {
    const mention = fileMention;
    if (!mention) return;
    const { start, end } = mention;
    const inserted = `${option.token} `;
    setText((previous) => `${previous.slice(0, start)}${inserted}${previous.slice(end)}`);
    setShowMentions(false);
    closeFileMentions();

    const restoreCaret = () => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      const caret = Math.min(start + inserted.length, textarea.value.length);
      textarea.setSelectionRange(caret, caret);
    };
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(restoreCaret);
    } else {
      window.setTimeout(restoreCaret, 0);
    }
  };

  const matchingSessions = React.useMemo(() => {
    if (!fileMention) return [] as SessionSummary[];
    const rawQuery = fileMention.query.trim().toLowerCase();
    const cleaned = rawQuery.replace(/^(?:会话|session|s)[:：]?/i, '').trim();
    const candidates = sessions.filter((s) => s.id !== activeSessionId && !s.archived);
    if (!cleaned) return candidates.slice(0, 5);
    return candidates
      .filter((s) => {
        const hay = `${s.title} ${s.workspacePath}`.toLowerCase();
        return hay.includes(cleaned);
      })
      .slice(0, 5);
  }, [fileMention, sessions, activeSessionId]);

  const applySessionMention = (session: SessionSummary) => {
    const mention = fileMention;
    if (!mention) return;
    const { start, end } = mention;
    setText((previous) => `${previous.slice(0, start)}${previous.slice(end)}`);
    setReferencedSessions((previous) =>
      previous.some((ref) => ref.sessionId === session.id)
        ? previous
        : [...previous, { sessionId: session.id, title: session.title, workspacePath: session.workspacePath }],
    );
    setShowMentions(false);
    closeFileMentions();
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      const caret = Math.min(start, textarea.value.length);
      textarea.setSelectionRange(caret, caret);
    });
  };

  const removeReferencedSession = (sessionId: string) => {
    setReferencedSessions((previous) => previous.filter((ref) => ref.sessionId !== sessionId));
  };

  const clearReplyTo = () => {
    updateDraft(draftKey, (draft) =>
      draft.replyTo ? { ...draft, replyTo: undefined } : draft,
    );
    externalReplyRef.current = null;
    onClearReplyTo?.();
  };


  const handlePickAttachments = async (mode: 'any' | 'image' | 'folder') => {
    setShowPlusMenu(false);
    setImageError(null);
    try {
      if (onPickAttachments) {
        await onPickAttachments(mode);
        return;
      }
      const selected = await window.agentHub.pickComposerAttachments({ mode, workspacePath });
      addAttachments(selected);
    } catch (error) {
      setImageError((error as Error)?.message || '附件选择失败');
    }
  };

  const ingestImageFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter(isRasterImageFile);
    if (list.length === 0) return;
    setImageError(null);
    const added: ComposerAttachment[] = [];
    for (const file of list) {
      try {
        const dataUrl = await new Promise<string>((resolveRead, rejectRead) => {
          const reader = new FileReader();
          reader.onload = () => resolveRead(typeof reader.result === 'string' ? reader.result : '');
          reader.onerror = () => rejectRead(new Error('读取图片失败'));
          reader.readAsDataURL(file);
        });
        if (!dataUrl) continue;
        const saved = await window.agentHub.saveAttachment({
          name: file.name || `image-${Date.now()}.png`,
          mimeType: imageMimeForFile(file),
          base64: dataUrl,
        });
        added.push({
          id: saved.id,
          kind: 'image',
          name: saved.name,
          path: saved.path,
          mimeType: saved.mimeType,
          sizeBytes: saved.sizeBytes,
          ...(saved.dataUrl ? { previewDataUrl: saved.dataUrl } : {}),
        });
      } catch (err) {
        setImageError((err as Error)?.message || '图片附带失败');
      }
    }
    addAttachments(added);
  };

  const ingestDroppedFiles = async (files: File[]) => {
    setImageError(null);
    try {
      const paths: string[] = [];
      const inlineImages: File[] = [];
      const unavailable: string[] = [];
      for (const file of files) {
        const path = window.agentHub.getPathForFile(file);
        if (path) paths.push(path);
        else if (isRasterImageFile(file)) inlineImages.push(file);
        else unavailable.push(file.name);
      }
      if (paths.length) addAttachments(await window.agentHub.describeDroppedAttachments(paths));
      await ingestImageFiles(inlineImages);
      if (unavailable.length) setImageError(`无法获取本地路径，请用添加附件打开：${unavailable.join('、')}`);
    } catch (error) {
      setImageError((error as Error)?.message || '读取拖入的附件失败');
    }
  };

  const handleAttachGitDiff = async () => {
    setShowPlusMenu(false);
    setImageError(null);
    try {
      if (onAttachGitDiff) {
        await onAttachGitDiff();
        return;
      }
      const target = workspacePath?.trim();
      if (!target) throw new Error('请先选择工作区');
      const status = await window.agentHub.getGitStatus(target);
      if (!status.isGitRepo) throw new Error(status.error || '当前工作区不是 Git 仓库');
      if (status.files.length === 0) throw new Error('当前工作区没有 Git 变更');
      const attachments = await Promise.all(
        status.files.slice(0, 20).map(async (file) => {
          const diff = await window.agentHub.getFileDiff(target, file.path);
          if (diff.error) throw new Error(`${file.path}：${diff.error}`);
          return createGitDiffAttachment(diff);
        }),
      );
      addAttachments(attachments);
    } catch (error) {
      setImageError((error as Error)?.message || '读取 Git 变更失败');
    }
  };

  const insertAtMention = () => {
    setShowPlusMenu(false);
    const textarea = textareaRef.current;
    const caret = textarea?.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    const token = before.length > 0 && !/\s$/.test(before) ? ' @' : '@';
    const nextText = `${before}${token}${text.slice(caret)}`;
    const nextCaret = caret + token.length;
    setText(nextText);
    setShowMentions(false);
    window.requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(nextCaret, nextCaret);
      updateFileMention(nextText, nextCaret);
    });
  };

  const openImagePreview = async (attachment: ComposerAttachment) => {
    if (onOpenFile) {
      onOpenFile(attachment.path);
      return;
    }
    let src = attachment.previewDataUrl;
    if (!src) {
      try {
        const preview = await window.agentHub.readFilePreview(attachment.path, { workspacePath });
        if (preview.ok && preview.dataUrl) src = preview.dataUrl;
      } catch {
        src = undefined;
      }
    }
    if (src) {
      setPreviewImage({ src, name: attachment.name });
      return;
    }
    try {
      await window.agentHub.openExternalTarget(attachment.path, 'open', { workspacePath });
    } catch {
      // The OS may refuse to open a path that has since moved; the chip stays visible.
    }
  };

  const removeAttachedFile = (path: string) => {
    setAttachedFiles((previous) => previous.filter((file) => file.path !== path));
  };

  const syncFileMentionFromTextarea = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const caret = textarea.selectionStart ?? textarea.value.length;
    updateFileMention(textarea.value, caret);
  };

  const handleFileMentionKeyDown = (
    event: React.KeyboardEvent<HTMLTextAreaElement>,
  ): boolean => {
    if (!fileMention) return false;
    const meetingCount = meetingMentionOptions.length;
    const sessionCount = matchingSessions.length;
    const totalCount = meetingCount + sessionCount + fileResults.length;

    if (event.key === 'Escape') {
      event.preventDefault();
      closeFileMentions();
      return true;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (totalCount === 0) return false;
      event.preventDefault();
      setFileHighlight((previous) => {
        const base = previous >= 0 && previous < totalCount ? previous : 0;
        return event.key === 'ArrowDown' ? (base + 1) % totalCount : (base - 1 + totalCount) % totalCount;
      });
      return true;
    }

    if (event.key === 'Enter' && event.shiftKey) return false;
    if (event.key === 'Enter' || event.key === 'Tab') {
      if (totalCount === 0) return false;
      event.preventDefault();
      const idx = Math.min(Math.max(fileHighlight, 0), totalCount - 1);
      if (idx < meetingCount) {
        const option = meetingMentionOptions[idx];
        if (option) applyMeetingMention(option);
      } else if (idx < meetingCount + sessionCount) {
        const sess = matchingSessions[idx - meetingCount];
        if (sess) applySessionMention(sess);
      } else {
        const entry = fileResults[idx - meetingCount - sessionCount];
        if (entry) applyFileMention(entry);
      }
      return true;
    }

    return false;
  };

  const applyMention = (agent: AgentId) => {
    onSelectAgent(agent);
    setShowMentions(false);
    setText((prev) => prev.replace(/^@[a-z]*\s*/i, ''));
    closeFileMentions();
    textareaRef.current?.focus();
  };

  const handleSelectModel = (model: string) => {
    onSelectModel(activeAgent, model);
    if (!model.trim()) return;
    const nextModel = model.trim();
    setRecentModels((previous) => {
      const existing = previous[activeAgent] ?? [];
      const next: RecentModelsByAgent = { ...previous };
      next[activeAgent] = [
        nextModel,
        ...existing.filter((entry) => entry !== nextModel),
      ].slice(0, MAX_RECENT_MODELS);
      persistRecentModels(next);
      return next;
    });
  };

  const handleSelectEffort = (effort: AntiEffort) => {
    if (activeAgent === 'anti') {
      onChangeAntiEffort(effort);
      return;
    }
    if (activeAgent === 'codex') {
      onChangeCodexReasoningEffort(effort === 'max' ? '' : effort);
    }
  };

  const handleStopRunning = () => {
    if (runningCouncilMessageId) {
      onCancelCouncilRun(runningCouncilMessageId);
      return;
    }
    if (runningLeadMessageId) {
      onCancelLeadRun(runningLeadMessageId);
      return;
    }
    if (runningJobId) onCancelJob(runningJobId);
  };

  const handleStopCurrent = () => {
    if (
      mode === 'meeting' &&
      onCancelMeeting &&
      (meetingRunning || meetingPaused || isBusy)
    ) {
      onCancelMeeting();
      return;
    }
    handleStopRunning();
  };

  const queueSaving = useRef(new Set<string>());
  const [savingKeys, setSavingKeys] = useState<string[]>([]);
  const savingPrompt = savingKeys.includes(draftKey);
  const [commandDismissed, setCommandDismissed] = useState(false);
  const commands = [
    ...(!isBusy && onCompactEngineThread ? [{ name: '/compact', label: '压缩当前引擎上下文' }] : []),
    ...(mode === 'meeting' && onSummarizeMeeting ? [{ name: '/summary', label: '整理会议纪要' }] : []),
  ].filter((command) => command.name.startsWith(text.toLowerCase().trim()));
  const showCommands = !commandDismissed && /^\/[a-z]*$/i.test(text.trim()) && commands.length > 0;
  const [commandIndex, setCommandIndex] = useState(0);
  const defaultRedirect = mode === 'meeting' || followUpBehavior === 'redirect';
  const [selectedSteerJob, setSelectedSteerJob] = useState('');
  const nativeTarget = nativeSteerTargets.find((target) => target.jobId === selectedSteerJob)
    ?? nativeSteerTargets.find((target) => target.agent === activeAgent) ?? nativeSteerTargets[0];
  const [submitError, setSubmitError] = useState<React.ReactNode>(null);
  const nativeReceipts = useRef(new Map<string, () => React.ReactNode>());

  useEffect(() => {
    setShowMentions(false);
    setShowPlusMenu(false);
    setShowModelMenu(false);
    setConfigPanel(null);
    setImageError(null);
    setSubmitError(nativeReceipts.current.get(draftKey)?.() ?? null);
    setCommandDismissed(false);
    setCommandIndex(0);
    closeFileMentions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  const canSteerRun = Boolean(onSteerRun);
  const hasContext = composerAttachments.length > 0 || attachedFiles.length > 0 || referencedSessions.length > 0 || Boolean(activeDraft.handoff);
  const handleSubmit = (redirect = false) => {
    if (!activeSessionId || queueSaving.current.has(draftKey) ||
      (redirect && isBusy && mode !== 'meeting' && !canSteerRun)) return;
    const handoff = activeDraft.handoff;
    const mention = handoff && mode === 'meeting' ? `@${AGENT_META[handoff.agent].short} ` : '';
    const attachedHeader = mention + buildAttachedContextHeader(attachedFiles) + (handoff ? handoff.context.trimEnd() + '\n\n' : '');
    const raw = text.trim() || (hasContext ? (handoff ? '请按交接要求处理。' : '请查看引用内容并结合当前上下文回答。') : '');
    if (!raw) return;

    if (!isBusy && /^\/compact$/i.test(raw) && onCompactEngineThread) {
      setText('');
      setShowMentions(false);
      closeFileMentions();
      onCompactEngineThread(activeAgent);
      return;
    }

    if (mode === 'meeting' && onSummarizeMeeting && /^\/(?:summary|纪要)$/i.test(raw)) {
      setText((value) => (value.trim() === raw ? '' : value));
      setShowMentions(false);
      closeFileMentions();
      onSummarizeMeeting();
      return;
    }

    // Snapshot everything this submission owns. The async success handler must
    // only clear these fields for this session — never the session the user may
    // have switched to while the request was in flight.
    const sendKey = draftKey;
    const sentText = text;
    const sentAttachedFiles = attachedFiles;
    const sentReferencedSessions = referencedSessions;
    const sentAttachments = composerAttachments;
    const sentReplyTo = effectiveReplyTo;
    const currentFileAttachmentValue = sentAttachments.length > 0 ? sentAttachments : undefined;
    const currentRefSessionIds =
      sentReferencedSessions.length > 0
        ? sentReferencedSessions.map((reference) => reference.sessionId)
        : undefined;

    let targetAgent: AgentId = handoff?.agent ?? activeAgent;
    let prompt = raw;
    if (mode !== 'council' && mode !== 'meeting') {
      const mention = raw.match(/^@([a-z0-9_-]+)\s+([\s\S]+)$/i);
      const mentioned = mention?.[1].toLowerCase();
      if (mention && isAgentId(mentioned) && availableAgents.includes(mentioned)) {
        targetAgent = mentioned;
        prompt = mention[2].trim();
        if (!prompt) return;
        if (!isBusy) onSelectAgent(targetAgent);
      }
    }

    // Resolve Antigravity clean base model + effort into concrete variant ID if available.
    const resolveAntiSelection = (): { model?: string; effort?: AntiEffort } => {
      const selected = selectedModels.anti;
      if (!selected) return { model: undefined, effort: antiEffort || undefined };
      const canonical = antiGrouped.rawToCanonical.get(selected) ?? selected;
      const entry = antiGrouped.byCanonical.get(canonical);
      if (entry?.hasVariants && antiEffort) {
        const variantId = entry.variantsByEffort[antiEffort];
        if (variantId) return { model: variantId, effort: undefined };
        // The chosen id already embeds an effort suffix but has no matching
        // variant for the requested level. Return an explicit empty effort so
        // steerActiveRun cannot fall back to a stale preferences.antiEffort.
        if (/-(?:minimal|low|medium|high|xhigh|max)$/i.test(selected)) {
          return { model: selected, effort: '' };
        }
      }
      if (/-(?:minimal|low|medium|high|xhigh|max)$/i.test(selected)) {
        return { model: selected, effort: '' };
      }
      return { model: selected, effort: antiEffort || undefined };
    };
    const resolvedAnti = resolveAntiSelection();
    const resolvedModels: Partial<Record<AgentId, string>> = {
      ...selectedModels,
      ...(resolvedAnti.model ? { anti: resolvedAnti.model } : {}),
    };

    const input = `${attachedHeader}${mode === 'council' ? raw : prompt}`;
    const clientRequestId = crypto.randomUUID();
    const authorizesFullAccess = !hasContext && !sentReplyTo && (mode === 'direct' || mode === 'lead') &&
      isFullAccessAuthorization(raw);
    const enqueue = isBusy && !redirect && !authorizesFullAccess;
    const native = isBusy && redirect && !authorizesFullAccess ? nativeTarget : undefined;
    const reviewSelection = approvalMode === 'ai-auto' && (mode === 'direct' || mode === 'lead') ? aiReviewer : undefined;
    const workerSelection = mode === 'lead' ? leadWorkerRouting : undefined;
    const submit = async () => {
      if (authorizesFullAccess) {
        await onAuthorizeFullAccess(raw);
        if (isBusy) return true;
      }
      if (enqueue) return onQueuePrompt({
        text: mode === 'council' ? raw : prompt,
        contextPrefix: attachedHeader || undefined,
        agent: targetAgent,
        mode,
        fileAttachments: currentFileAttachmentValue,
        referencedSessionIds: currentRefSessionIds,
        replyToMessageId: sentReplyTo?.messageId,
        meetingConfig,
        routing: {
          models: { ...defaultModels, ...resolvedModels },
          antiEffort: resolvedAnti.effort ?? (resolvedAnti.model && /-(?:minimal|low|medium|high|xhigh|max)$/i.test(resolvedAnti.model)
            ? '' : defaultAntiEffort ?? ''),
          codexReasoningEffort: codexReasoningEffort || defaultCodexEffort || '',
          leadMaxRounds, leadMaxDelegations, councilMaxRounds,
          participants: councilParticipants, chairAgent: handoff?.agent ?? councilChair,
          approvalMode,
          aiReviewer: reviewSelection, leadWorkerRouting: workerSelection,
        },
      });
      if (mode === 'meeting') {
        if (!onSendMeeting) {
          setSubmitError('会议发送通道尚未连接，请稍后重试。');
          return false;
        }
        // A meeting is a live group chat: speaking while a wave runs preempts
        // the current turn on the backend instead of silently queueing.
        return onSendMeeting({
          clientRequestId,
          prompt: input,
          members: meetingConfig?.members,
          host: meetingConfig?.host,
          pacing: meetingConfig?.pacing,
          relayRounds: meetingConfig?.relayRounds,
          autoMaxTurns: meetingConfig?.autoMaxTurns,
          conciseMode: meetingConfig?.conciseMode,
          roles: meetingConfig?.roles,
          ...(sentReplyTo?.messageId ? { replyToMessageId: sentReplyTo.messageId } : {}),
          models: resolvedModels,
          approvalMode,
          antiMode,
          antiEffort: resolvedAnti.effort,
          codexReasoningEffort: codexReasoningEffort || undefined,
          fileAttachments: currentFileAttachmentValue,
          referencedSessionIds: currentRefSessionIds,
        });
      }
      if (isBusy) {
        return onSteerRun?.({
          clientRequestId,
          prompt: input, agent: targetAgent, mode, model: resolvedModels[targetAgent] || undefined,
          models: resolvedModels,
          aiReviewer: reviewSelection, leadWorkerRouting: workerSelection,
          fileAttachments: currentFileAttachmentValue, referencedSessionIds: currentRefSessionIds,
          antiEffort: resolvedAnti.effort, codexReasoningEffort: codexReasoningEffort || undefined,
          maxRounds: mode === 'council' ? councilMaxRounds : leadMaxRounds,
          maxDelegations: leadMaxDelegations, participants: councilParticipants, chairAgent: handoff?.agent ?? councilChair,
        });
      }
      const common = {
        clientRequestId,
        prompt: input,
        antiEffort: resolvedAnti.effort,
        codexReasoningEffort: codexReasoningEffort || undefined,
        fileAttachments: currentFileAttachmentValue,
        referencedSessionIds: currentRefSessionIds,
        aiReviewer: reviewSelection,
        ...(authorizesFullAccess ? { approvalMode: 'full-access' as const } : {}),
      };
      if (mode === 'lead') return onSendLead({
        ...common, leadAgent: targetAgent, model: resolvedModels[targetAgent] || undefined,
        models: resolvedModels, leadWorkerRouting: workerSelection, maxRounds: leadMaxRounds, maxDelegations: leadMaxDelegations,
      });
      if (mode === 'council') return onSendCouncil({
        ...common,
        participants: councilParticipants,
        chairAgent: handoff?.agent ?? councilChair,
        maxRounds: councilMaxRounds,
        models: resolvedModels,
      });
      return onSend({ ...common, agent: targetAgent, model: resolvedModels[targetAgent] || undefined });
    };

    const clearSentDraft = () => {
      if (!native && !(authorizesFullAccess && isBusy) && taskSelection && (reviewSelection || workerSelection)) {
        setTaskSettings((settings) => {
          const current = settings[sendKey];
          if (!current) return settings;
          const aiReviewer = reviewSelection === current.aiReviewer ? undefined : current.aiReviewer;
          const leadWorkerRouting = workerSelection === current.leadWorkerRouting ? undefined : current.leadWorkerRouting;
          const next = { ...settings };
          if (aiReviewer || leadWorkerRouting) next[sendKey] = { aiReviewer, leadWorkerRouting };
          else delete next[sendKey];
          return next;
        });
      }
      updateDraft(sendKey, (draft) => {
        let next = draft;
        if (sentAttachedFiles.length > 0) {
          const sentPaths = new Set(sentAttachedFiles.map((file) => file.path));
          next = {
            ...next,
            attachedFiles: next.attachedFiles.filter((file) => !sentPaths.has(file.path)),
          };
        }
        if (sentReferencedSessions.length > 0) {
          const sentIds = new Set(sentReferencedSessions.map((ref) => ref.sessionId));
          next = {
            ...next,
            referencedSessions: next.referencedSessions.filter((ref) => !sentIds.has(ref.sessionId)),
          };
        }
        if (sentAttachments.length > 0) {
          const sentIds = new Set(sentAttachments.map((item) => item.id));
          next = {
            ...next,
            attachments: next.attachments.filter((item) => !sentIds.has(item.id)),
          };
        }
        if (handoff && next.handoff === handoff) next = { ...next, handoff: undefined };
        if (sentReplyTo && next.replyTo?.messageId === sentReplyTo.messageId) {
          next = { ...next, replyTo: undefined };
        }
        return next;
      });
    };

    queueSaving.current.add(sendKey);
    setSavingKeys((keys) => [...keys, sendKey]);
    setSubmitError(null);
    if (!native) {
      shrinkFrom.current = textareaRef.current?.getBoundingClientRect().height;
      sendDockFrom.current = dockRef.current?.getBoundingClientRect().top;
      setText('');
    }
    setShowMentions(false);
    closeFileMentions();
    textareaRef.current?.focus({ preventScroll: true });
    if (!enqueue && !native && !(authorizesFullAccess && isBusy)) onSendPreview(activeSessionId, {
      id: clientRequestId, role: 'user', agent: targetAgent, mode, text: input,
      fileAttachments: currentFileAttachmentValue, referencedSessions: sentReferencedSessions,
      replyToMessageId: sentReplyTo?.messageId, createdAt: new Date().toISOString(),
    });

    const unlock = () => {
      queueSaving.current.delete(sendKey);
      setSavingKeys((keys) => keys.filter((key) => key !== sendKey));
    };
    if (native) {
      const request = {
        sessionId: activeSessionId, jobId: native.jobId, clientRequestId, prompt: input,
        fileAttachments: currentFileAttachmentValue, referencedSessionIds: currentRefSessionIds,
      };
      let checking = false;
      let outcome: 'pending' | 'unverifiable' = 'pending';
      const t = (zh: string, en: string) => document.documentElement.lang === 'en-US' ? en : zh;
      const renderReceipt = () => (
        <>
          {outcome === 'pending'
            ? t('引导已提交，等待确认。草稿已保留。', 'Guidance submitted. Confirmation pending. Draft kept.')
            : t('引导结果无法核实。草稿已保留。', 'Guidance could not be verified. Draft kept.')}
          {' '}
          <button type="button" className="composer-pill-btn" disabled={checking}
            title={`${t('请求编号', 'Request ID')}: ${clientRequestId}`} onClick={() => void verify()}>
            {checking ? t('正在核对…', 'Checking…') : t('核对原请求', 'Check original request')}
          </button>
        </>
      );
      const showReceipt = () => {
        nativeReceipts.current.set(sendKey, renderReceipt);
        if (sendKey === draftKeyRef.current) setSubmitError(renderReceipt());
      };
      const verify = async (checkOnly = true) => {
        if (checking) return;
        checking = true;
        if (checkOnly) showReceipt();
        try {
          const options = { ...request, checkOnly };
          if (!await onNativeSteer(options)) throw new Error('TAPE_NATIVE_GUIDANCE_UNVERIFIABLE');
          nativeReceipts.current.delete(sendKey);
          updateDraft(sendKey, (draft) => draft.text === sentText ? { ...draft, text: '' } : draft);
          clearSentDraft();
          if (fileAttachments !== undefined) {
            for (const item of sentAttachments) removeFileAttachment(item.id);
          }
          unlock();
          if (sendKey === draftKeyRef.current) {
            setSubmitError(t('引导已确认。', 'Guidance confirmed.'));
            if (sentReplyTo && replyPropRef.current?.messageId === sentReplyTo.messageId) onClearReplyTo?.();
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : '';
          if (detail.includes('TAPE_NATIVE_GUIDANCE_NOT_SENT')) {
            nativeReceipts.current.delete(sendKey);
            unlock();
            if (sendKey === draftKeyRef.current) {
              setSubmitError(t('引导未发送，草稿已保留。', 'Guidance was not sent. Draft kept.'));
            }
          } else {
            outcome = detail.includes('TAPE_NATIVE_GUIDANCE_PENDING') ? 'pending' : 'unverifiable';
            checking = false;
            showReceipt();
          }
        } finally {
          checking = false;
        }
      };
      void verify(false);
      return;
    }

    void submit().then((saved) => {
      if (!saved) throw new Error('请求未被接收');
      clearSentDraft();
      if (fileAttachments !== undefined) {
        for (const item of sentAttachments) removeFileAttachment(item.id);
      }
      if (sendKey === draftKeyRef.current) {
        setShowMentions(false);
        closeFileMentions();
        setImageError(null);
        if (
          sentReplyTo &&
          replyPropRef.current?.messageId === sentReplyTo.messageId
        ) {
          onClearReplyTo?.();
        }
      }
    }).catch((error: unknown) => {
      updateDraft(sendKey, (draft) => sentText
        ? { ...draft, text: [sentText, draft.text].filter(Boolean).join('\n\n') }
        : draft);
      if (sendKey !== draftKeyRef.current) return;
      const action = enqueue ? '未加入队列' : mode === 'meeting' ? '发言未发送' : '消息未发送';
      const detail = error instanceof Error
        ? error.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
        : '';
      const reason = /^Session not found/i.test(detail) ? '会话已关闭' : detail;
      setSubmitError(`${action}。草稿已保留${reason ? `（${reason}）` : '。'}`);
    }).finally(() => {
      if (!enqueue) onSendPreview(activeSessionId, null);
      unlock();
    });
  };

  const [meetingActionBusy, setMeetingActionBusy] = useState(false);
  const handleContinueMeetingRound = () => {
    if (!onContinueMeetingRound || meetingActionBusy) return;
    const actionKey = draftKey;
    setMeetingActionBusy(true);
    setSubmitError(null);
    void onContinueMeetingRound()
      .then((ok) => {
        if (!ok && draftKeyRef.current === actionKey) {
          setSubmitError('未能继续下一轮讨论，请稍后重试。');
        }
      })
      .catch((error: unknown) => {
        if (draftKeyRef.current !== actionKey) return;
        setSubmitError(
          `继续讨论失败：${error instanceof Error ? error.message : '未知错误'}`,
        );
      })
      .finally(() => setMeetingActionBusy(false));
  };

  // Only one-shot selections live in the draft. They are consumed after a successful
  // send or enqueue, while a rejected send leaves the selection available for retry.
  const setWorkersOnce = (enabled: boolean) => {
    if (enabled === workersOnce) return;
    setTaskSettings((settings) => {
      const next = { ...settings };
      const current = settings[draftKey];
      if (enabled) next[draftKey] = { ...current, leadWorkerRouting: { ...workerDefaults } };
      else if (current?.aiReviewer) next[draftKey] = { aiReviewer: current.aiReviewer };
      else delete next[draftKey];
      return next;
    });
  };

  const updateWorkerRouting = (patch: LeadWorkerRouting) => {
    if (!workersOnce) {
      onWorkerRoutingChange(patch);
      return;
    }
    setTaskSettings((settings) => {
      const current = settings[draftKey];
      return { ...settings, [draftKey]: { ...current,
        leadWorkerRouting: mergeWorkerRouting(current?.leadWorkerRouting, patch),
      } };
    });
  };

  const resetWorkerRouting = () => {
    const reset: LeadWorkerRouting = {};
    for (const agent of AGENTS) {
      if (leadWorkerRouting[agent]) reset[agent] = { model: '', effort: '' };
    }
    updateWorkerRouting(reset);
  };

  const updateAiReviewer = (reviewer: TaskReviewEngine) => {
    setTaskSettings((settings) => ({ ...settings, [draftKey]: { ...settings[draftKey], aiReviewer: reviewer } }));
  };

  const renderRuntimeControls = (agents: readonly AgentId[], label: string) => (
    <div className="council-config-rows" role="group" aria-label={label}>
      {agents.map((agent) => {
        const models = agent === 'anti' ? antiGrouped.options : engines.find((engine) => engine.agent === agent)?.models ?? [];
        const isWorker = mode === 'lead';
        const worker = isWorker ? leadWorkerRouting?.[agent] : undefined;
        const inherits = !isWorker;
        const selected = worker?.model ?? (inherits ? selectedModels[agent] : undefined) ?? '';
        const model = agent === 'anti' ? antiGrouped.rawToCanonical.get(selected) ?? selected : selected;
        const effort = worker?.effort ?? (inherits ? (agent === 'anti' ? antiEffort : codexReasoningEffort) : '');
        return <div key={agent} className="council-config-row">
          <span className="council-config-agent"><AgentIcon agent={agent} size={12} /><span>{AGENT_META[agent].short}</span></span>
          <select className="mini-select" value={model} disabled={isWorker && !activeSessionId} onChange={(event) => {
            if (isWorker) updateWorkerRouting({ [agent]: { model: event.target.value } });
            else onSelectModel(agent, event.target.value);
          }} aria-label={ui("{0} {1} 模型", label, AGENT_META[agent].short)}>
            <option value="">{ui("默认模型")}</option>
            {model && !models.some((entry) => entry.id === model) && <option value={model}>{model}</option>}
            {models.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
          {AGENT_CATALOG[agent].effort === null ? <span className="council-config-note">{ui("强度自适应")}</span> :
            <select className="mini-select" value={effort} aria-label={ui("{0} {1} 思考强度", label, AGENT_META[agent].short)}
              disabled={isWorker && !activeSessionId}
              onChange={(event) => {
                if (isWorker) updateWorkerRouting({ [agent]: { effort: event.target.value as AntiEffort } });
                else if (agent === 'anti') onChangeAntiEffort(event.target.value as AntiEffort);
                else onChangeCodexReasoningEffort(event.target.value as CodexEffort);
              }}>
              <option value="">{ui("默认强度")}</option><option value="low">{ui("低")}</option><option value="medium">{ui("中")}</option>
              <option value="high">{ui("高")}</option><option value="xhigh">{ui("极高")}</option>
              {agent === 'anti' && <option value="max">{ui("最大")}</option>}
            </select>}
        </div>;
      })}
    </div>
  );
  const placeholder = mode === 'meeting'
    ? ui('发言或用 @ 点名成员')
    : mode === 'council'
      ? ui('输入议题，或用 @ 引用资料')
      : mode === 'lead'
        ? ui('向 {0} 说明目标和验收条件', AGENT_META[activeAgent].short)
        : ui('向 {0} 发送消息，输入 @ 引用资料', AGENT_META[activeAgent].short);

  useEffect(() => {
    setConfigPanel(null);
    setShowPlusMenu(false);
    setShowModelMenu(false);
  }, [mode]);

  useLayoutEffect(() => {
    if (!inlineApprovalOpen) return;
    setConfigPanel(null);
    setShowPlusMenu(false);
    setShowModelMenu(false);
  }, [inlineApprovalOpen]);

  const closeConfigPanel = () => {
    const trigger = configPanel === 'permissions' ? accessTriggerRef.current : routingTriggerRef.current;
    setConfigPanel(null);
    trigger?.focus();
  };
  useOverlayLayer(configPanel !== null, 60, closeConfigPanel);

  useEffect(() => {
    if (!configPanel) return undefined;
    configPanelRef.current?.querySelector('button')?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (configPanelRef.current?.contains(target) || accessTriggerRef.current?.contains(target) ||
          routingTriggerRef.current?.contains(target)) return;
      setConfigPanel(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [configPanel]);

  useEffect(() => {
    if (!showPlusMenu) return undefined;
    plusMenuRef.current?.querySelector('button')?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (plusMenuRef.current?.contains(target)) return;
      if (plusButtonRef.current?.contains(target)) return;
      setShowPlusMenu(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [showPlusMenu]);

  useOverlayLayer(showPlusMenu, 55, () => {
    setShowPlusMenu(false);
    plusButtonRef.current?.focus();
  });

  useEffect(() => {
    if (!showModelMenu) {
      setModelQuery('');
      return undefined;
    }
    modelMenuRef.current?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (modelMenuRef.current?.contains(target)) return;
      if (modelBtnRef.current?.contains(target)) return;
      setShowModelMenu(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [showModelMenu]);

  useOverlayLayer(showModelMenu, 58, () => {
    setShowModelMenu(false);
    modelBtnRef.current?.focus();
  });
  useOverlayLayer(previewImage !== null, 100, () => setPreviewImage(null));

  const canSearchWorkspaceFiles = isWorkspaceFileSearchAvailable(workspacePath);
  const showFileMentionPopover =
    Boolean(fileMention) &&
    (meetingMentionOptions.length > 0 ||
      canSearchWorkspaceFiles ||
      matchingSessions.length > 0);
  const canSubmitNow = hasText || hasContext;
  const canStopMeeting =
    mode === 'meeting' &&
    Boolean(onCancelMeeting) &&
    (meetingRunning || meetingPaused || isBusy);
  const canStopAnything = canStopRunning || canStopMeeting;
  const composerImageAttachments = composerAttachments.filter((item) => item.kind === 'image');
  const composerFileAttachments = composerAttachments.filter((item) => item.kind !== 'image');
  const selectedApproval = APPROVAL_OPTIONS.find((option) => option.value === approvalMode);
  const approvalConfigOpen = configPanel === 'permissions';
  const routingConfigOpen = configPanel === 'routing' && mode !== 'direct';
  const routingLabel = ui(mode === 'meeting' ? '成员模型' : mode === 'council' ? '议会设置' : '子代理');
  const permissionLabel = ui('工作区权限');
  const accessLabel = ui(selectedApproval?.label ?? '只读');
  const toggleConfigPanel = (panel: NonNullable<typeof configPanel>) => {
    if (configPanel !== panel && inlineApprovalOpen) onMinimizeInlineApproval?.();
    setShowModelMenu(false);
    setShowPlusMenu(false);
    setConfigPanel((open) => open === panel ? null : panel);
  };
  const toggleModelMenu = () => {
    if (!showModelMenu && inlineApprovalOpen) onMinimizeInlineApproval?.();
    setShowPlusMenu(false);
    setConfigPanel(null);
    setShowModelMenu((open) => !open);
  };

  const accessTrigger = (
    <button
      ref={accessTriggerRef}
      type="button"
      className={`composer-pill-btn composer-access-trigger is-${approvalMode}${approvalConfigOpen ? ' is-open' : ''}`}
      onClick={() => toggleConfigPanel('permissions')}
      aria-expanded={approvalConfigOpen}
      aria-label={`${ui("权限")} · ${accessLabel}`}
      title={`${ui("权限")} · ${selectedApproval ? ui(selectedApproval.label) : accessLabel}`}
    >
      {approvalMode === 'full-access' ? (
        <ShieldAlert size={12} aria-hidden="true" />
      ) : approvalMode === 'ai-auto' ? (
        <Sparkles size={12} aria-hidden="true" />
      ) : (
        <Shield size={12} aria-hidden="true" />
      )}
      <span className="composer-access-label">{accessLabel}</span>
      <ChevronDown size={10} className="composer-access-chevron" aria-hidden="true" />
    </button>
  );

  const routingTrigger = mode !== 'direct' && (
    <button type="button" ref={routingTriggerRef}
      className={`composer-pill-btn composer-routing-trigger${routingConfigOpen ? ' is-open' : ''}`}
      onClick={() => toggleConfigPanel('routing')} aria-expanded={routingConfigOpen} aria-label={routingLabel} title={routingLabel}>
      <Users size={12} aria-hidden="true" />
      <span>{routingLabel}{mode === 'lead' && workersOnce && ` · ${ui('仅本次')}`}</span>
      <ChevronDown size={10} aria-hidden="true" />
    </button>
  );

  const approvalControls = (
    <div className="composer-config-field approval-mode-controls">
      {mode === 'council' || mode === 'meeting' ? <p className="approval-unified-hint">{ui("讨论和评审席只读。需要修改文件时，可在直接对话或 Lead 中执行。")}</p> : <><div className="mode-switch approval-mode-segment" role="group" aria-label={ui("工作区权限")}>
        {APPROVAL_OPTIONS.map((option) => (
          <button key={option.value} type="button"
            className={`mode-seg approval-mode-option${approvalMode === option.value ? ' active' : ''}`}
            aria-pressed={approvalMode === option.value} title={ui(option.hint)}
            onClick={() => void onChangeApprovalMode(option.value).catch((error: unknown) => {
              setSubmitError(error instanceof Error ? error.message : String(error));
            })}>
            {ui(option.label)}
          </button>
        ))}
      </div>
      <span className="composer-config-label approval-mode-hint" aria-live="polite">{selectedApproval && ui(selectedApproval.hint)}</span>
      {approvalMode === 'ai-auto' && <div className="council-config-rows" role="group" aria-label={ui("本次任务的 AI 审核")}>
        <span className="composer-config-label">{ui("本次任务的 AI 审核")}</span>
        <label>{ui("审核引擎")}
          <select className="mini-select" value={aiReviewer.agent} onChange={(event) => {
            const agent = event.target.value;
            if (isAgentId(agent)) updateAiReviewer({ agent });
          }}>
            {[...new Set([aiReviewer.agent, ...availableAgents])].map((agent) => <option key={agent} value={agent}>{AGENT_META[agent].name}</option>)}
          </select>
        </label>
        <label>{ui("审核模型")}
          <select className="mini-select" value={aiReviewer.model ?? ''}
            onChange={(event) => updateAiReviewer({ agent: aiReviewer.agent, model: event.target.value || undefined })}>
            <option value="">{ui("默认模型")}</option>
            {aiReviewer.model && !engines.find(({ agent }) => agent === aiReviewer.agent)?.models?.some(({ id }) => id === aiReviewer.model) &&
              <option value={aiReviewer.model}>{aiReviewer.model}</option>}
            {engines.find(({ agent }) => agent === aiReviewer.agent)?.models?.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      </div>}
      </>}
    </div>
  );

  // Keep the draft map mounted while no conversation is selected.
  if (!activeSessionId) return null;
  return (
    <div className="composer-dock" ref={dockRef}>
      <div
        className={`composer-shell${dragOver ? ' is-drag-over' : ''}`}
        onDragOver={(event) => {
          if (Array.from(event.dataTransfer.types).includes('Files')) {
            event.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          setDragOver(false);
          const files: File[] = Array.from(event.dataTransfer.files ?? []);
          if (files.length === 0) return;
          event.preventDefault();
          void ingestDroppedFiles(files);
        }}
      >
        {mode === 'meeting' && (hasMeetingMessages || meetingRunning || meetingPaused) && (
          <div className="meeting-actions-bar" role="toolbar" aria-label={ui("会议操作")}>
            <div className="meeting-actions-left">
              <span className="meeting-actions-hint">{isBusy
                ? ui("直接发言会打断当前轮次")
                : ui("继续追问，或把当前议题交给统筹")}</span>
            </div>
            <div className="meeting-actions-right">
              {!isBusy && hasMeetingMessages && onContinueMeetingRound && (
                <button
                  type="button"
                  className="composer-pill-btn"
                  onClick={handleContinueMeetingRound}
                  disabled={meetingActionBusy}
                  title={ui("在现有讨论基础上再推进一轮")}
                >
                  <Play size={11} aria-hidden="true" />
                  <span>{meetingActionBusy ? ui("继续中…") : ui("继续讨论")}</span>
                </button>
              )}
              {!isBusy && hasMeetingMessages && onPromoteMeetingToLead && (
                <button
                  type="button"
                  className="composer-pill-btn"
                  onClick={onPromoteMeetingToLead}
                  title={ui("把会议结论转交统筹落地执行")}
                >
                  <Sparkles size={11} aria-hidden="true" />
                  <span>{ui("转交统筹执行")}</span>
                </button>
              )}
            </div>
          </div>
        )}

        <div
          className={`composer-resize-handle${isResizing ? ' is-resizing' : ''}`}
          role="separator"
          aria-orientation="horizontal"
          aria-label={ui("调整输入框高度")}
          aria-valuemin={MIN_COMPOSER_HEIGHT}
          aria-valuemax={MAX_COMPOSER_HEIGHT}
          aria-valuenow={manualHeight ?? undefined}
          aria-valuetext={manualHeight === null ? ui('自动高度') : ui('{0} 像素', manualHeight)}
          tabIndex={0}
          title={ui("上下拖动调整输入框高度；双击恢复自动高度")}
          onPointerDown={handleResizePointerDown}
          onDoubleClick={(event) => {
            event.preventDefault();
            resetComposerHeight();
          }}
          onKeyDown={handleResizeKeyDown}
          style={{
            position: 'absolute',
            top: 1,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 64,
            height: 10,
            cursor: 'ns-resize',
            touchAction: 'none',
            userSelect: 'none',
            zIndex: 3,
          }}
        >
          <span
            className="composer-resize-pill"
            aria-hidden="true"
            style={{
              width: 34,
              height: 3,
              borderRadius: 99,
              background: 'var(--border-strong)',
              opacity: isResizing ? 0.9 : 0.55,
              transition: 'opacity 120ms ease, background-color 120ms ease',
            }}
          />
        </div>

        {(approvalConfigOpen || routingConfigOpen) && (
          <div key={configPanel} ref={configPanelRef}
            className={`composer-config-popover composer-${configPanel}-popover`}
            role="region" aria-label={approvalConfigOpen ? permissionLabel : routingLabel}>
            <div className="council-config-head">
              <span>{approvalConfigOpen ? permissionLabel : routingLabel}</span>
              <button
                type="button"
                className="council-config-close"
                onClick={closeConfigPanel}
              >
                {ui("完成")}{' '}</button>
            </div>
            {approvalConfigOpen && approvalControls}
            {routingConfigOpen && mode === 'lead' && <div className="composer-config-grid">
              <div className="composer-config-pair">
                <label className="composer-config-field">
                  <span className="composer-config-label">{ui("最多轮次")}</span>
                  <select
                    className="mini-select"
                    value={leadMaxRounds}
                    onChange={(event) => onLeadMaxRoundsChange(Number(event.target.value))}
                    aria-label={ui("统筹最多执行轮数")}
                  >
                    {[1, 2, 3].map((rounds) => (
                      <option key={rounds} value={rounds}>
                        {rounds} {ui("轮")}{' '}</option>
                    ))}
                  </select>
                </label>
                <label className="composer-config-field">
                  <span className="composer-config-label">{ui("子任务上限")}</span>
                  <select
                    className="mini-select"
                    value={leadMaxDelegations}
                    onChange={(event) => onLeadMaxDelegationsChange(Number(event.target.value))}
                    aria-label={ui("统筹最多派发子任务数")}
                  >
                    {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((limit) => (
                      <option key={limit} value={limit}>
                        {limit} {ui("项")}{' '}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="worker-route-header">
                <div className="worker-scope" role="group" aria-label={ui('子代理设置范围')}>
                  <button type="button" aria-pressed={!workersOnce} onClick={() => setWorkersOnce(false)}>{ui('记住此对话')}</button>
                  <button type="button" aria-pressed={workersOnce} onClick={() => setWorkersOnce(true)}>{ui('仅本次')}</button>
                </div>
                <button type="button" className="worker-reset" disabled={!activeSessionId || !Object.keys(leadWorkerRouting).length}
                  onClick={resetWorkerRouting}><RotateCcw size={12} />{ui('恢复默认')}</button>
              </div>
              <div className="worker-route-hint">{workersOnce
                ? ui('发送或加入队列后，自动恢复此对话的设置。')
                : ui('自动保存到此对话。未指定的选项使用引擎默认值。')}</div>
              {renderRuntimeControls(availableAgents, workersOnce ? ui('本次任务的子代理') : ui('此对话的子代理'))}
            </div>}

            {routingConfigOpen && mode === 'meeting' &&
              renderRuntimeControls(resolveMeetingMembers(meetingConfig?.members, availableAgents), routingLabel)}
            {routingConfigOpen && mode === 'council' && <>
            <div className="composer-config-pair" style={{ marginBottom: 10 }}>
              <label className="composer-config-field">
                <span className="composer-config-label">{ui("汇总主席")}</span>
                <select
                  className="mini-select"
                  value={councilChair}
                  onChange={(event) => onChangeCouncilChair(event.target.value as AgentId)}
                  aria-label={ui("议会主席")}
                >
                  {availableAgents.map((agent) => (
                    <option key={agent} value={agent}>
                      {AGENT_META[agent].short}
                    </option>
                  ))}
                </select>
              </label>
              <label className="composer-config-field">
                <span className="composer-config-label">{ui("轮次")}</span>
                <select
                  className="mini-select"
                  value={councilMaxRounds}
                  onChange={(event) => onChangeCouncilMaxRounds(Number(event.target.value))}
                  aria-label={ui("议会轮数")}
                >
                  {[1, 2, 3].map((rounds) => (
                    <option key={rounds} value={rounds}>
                      {rounds} {ui("轮（首轮独立提案）")}{' '}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="council-participant-row" role="group" aria-label={ui("议会参会引擎")}>
              {availableAgents.map((agent) => {
                const selected = councilParticipants.includes(agent);
                return <button key={agent} type="button" className={`council-participant-chip ${agent} ${selected ? 'is-active' : ''}`}
                  disabled={selected && councilParticipants.length <= 2} aria-pressed={selected} onClick={() => onToggleCouncilParticipant(agent)}>
                  <AgentIcon agent={agent} size={11} />{AGENT_META[agent].short}
                </button>;
              })}
            </div>
            {renderRuntimeControls(councilParticipants, ui('参会引擎'))}
            </>}
          </div>
        )}

        {showModelMenu && (
          <div ref={modelMenuRef} className="composer-model-popover" role="dialog" aria-label={ui("选择模型与推理强度")}>
            <div className="composer-model-section">
              <div className="composer-model-catalog">
                <strong>{ui("模型")}</strong>
                <span role="status">{catalogSource && catalogSource + ' · '}{terms.length ? visibleModels.length + ' / ' : ''}{modelOptions.length}</span>
              </div>
              <input type="search" className="composer-model-search" value={modelQuery}
                placeholder={t('搜索模型名称或 ID', 'Search by model name or ID')}
                aria-label={t('搜索模型', 'Search models')}
                onChange={event => setModelQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'ArrowDown' || (event.key === 'Enter' && terms.length)) {
                    event.preventDefault();
                    event.stopPropagation();
                    const option = modelMenuRef.current?.querySelector<HTMLButtonElement>('[role="option"]');
                    if (event.key === 'Enter') option?.click();
                    else option?.focus();
                  }
                }} />
              {terms.length > 0 && !visibleModels.length &&
                <span className="composer-model-empty">{t('当前列表中没有匹配的模型', 'No matching models in this list')}</span>}
              <div className="composer-model-list" role="listbox" aria-label={ui("模型")}>
                {!terms.length && <button
                  type="button"
                  role="option"
                  aria-selected={!activeSelectedModelValue}
                  className={`composer-model-option${!activeSelectedModelValue ? ' is-selected' : ''}`}
                  onClick={() => {
                    handleSelectModel('');
                    setShowModelMenu(false);
                  }}
                >
                  <span className="composer-model-option-label">{ui("默认模型")}</span>
                </button>}
                {recentModelOptions.length > 0 && (
                  <>
                    <div className="composer-model-group-label" role="presentation">{ui("最近使用")}</div>
                    {recentModelOptions.map((model) => (
                      <button
                        key={`recent-${model.id}`}
                        type="button"
                        role="option"
                        aria-selected={activeSelectedModelValue === model.id}
                        className={`composer-model-option${activeSelectedModelValue === model.id ? ' is-selected' : ''}`}
                        title={model.id === model.label ? model.label : model.label + ' · ' + model.id}
                        onClick={() => {
                          handleSelectModel(model.id);
                          setShowModelMenu(false);
                        }}
                      >
                        <span className="composer-model-option-label">{model.label}</span>
                      </button>
                    ))}
                  </>
                )}
                {remainingModelOptions.length > 0 && (
                  <>
                    <div className="composer-model-group-label" role="presentation">{ui("全部模型")}</div>
                    {remainingModelOptions.map((model) => (
                      <button
                        key={model.id}
                        type="button"
                        role="option"
                        aria-selected={activeSelectedModelValue === model.id}
                        className={`composer-model-option${activeSelectedModelValue === model.id ? ' is-selected' : ''}`}
                        title={model.id === model.label ? model.label : model.label + ' · ' + model.id}
                        onClick={() => {
                          handleSelectModel(model.id);
                          setShowModelMenu(false);
                        }}
                      >
                        <span className="composer-model-option-label">{model.label}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            </div>
            {(AGENT_CATALOG[activeAgent].effort !== null) && (
              <div className="composer-model-section">
                <div className="composer-model-section-title">{ui("推理强度")}</div>
                <div
                  className="composer-effort-bar"
                  role="group"
                  aria-label={ui("{0} 推理强度", AGENT_META[activeAgent].short)}
                >
                  {effortOptions.map((option) => (
                    <button
                      key={option.value || 'default'}
                      type="button"
                      className={`composer-effort-pill${activeEffort === option.value ? ' is-selected' : ''}`}
                      aria-pressed={activeEffort === option.value}
                      onClick={() => handleSelectEffort(option.value)}
                    >
                      {ui(option.label)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {hasEngineSession && <button type="button" className="composer-pill-btn composer-reset-context"
              onClick={() => { setShowModelMenu(false); onResetEngineSession(activeAgent); }}>
              <RotateCcw size={12} aria-hidden="true" /> {ui("新上下文")}</button>}
          </div>
        )}

        {showPlusMenu && (
          <div ref={plusMenuRef} className="composer-plus-menu" role="menu" aria-label={ui("添加上下文与附件")}
            onKeyDown={(event) => {
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              const items = Array.from(event.currentTarget.querySelectorAll('button'));
              if (items.length === 0) return;
              const current = items.indexOf(document.activeElement as HTMLButtonElement);
              const step = event.key === 'ArrowDown' ? 1 : -1;
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : (current + step + items.length) % items.length;
              event.preventDefault();
              items[next].focus();
            }}>
            <button
              type="button"
              role="menuitem"
              className="composer-plus-menu-item"
              onClick={() => void handlePickAttachments('image')}
            >
              <span className="composer-plus-menu-icon"><ImagePlus size={14} /></span>
              <span className="composer-plus-menu-label">{ui("上传图片")}</span>
              <span className="composer-plus-menu-hint">Ctrl+V</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="composer-plus-menu-item"
              onClick={() => void handlePickAttachments('any')}
            >
              <span className="composer-plus-menu-icon"><FileIcon size={14} /></span>
              <span className="composer-plus-menu-label">{ui("插入文件")}</span>
              <span className="composer-plus-menu-hint">{ui("代码 / 文档")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="composer-plus-menu-item"
              onClick={() => void handlePickAttachments('folder')}
            >
              <span className="composer-plus-menu-icon"><Folder size={14} /></span>
              <span className="composer-plus-menu-label">{ui("插入文件夹")}</span>
              <span className="composer-plus-menu-hint">{ui("目录")}</span>
            </button>
            <div className="composer-plus-menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="composer-plus-menu-item"
              onClick={insertAtMention}
            >
              <span className="composer-plus-menu-icon"><MessageSquare size={14} /></span>
              <span className="composer-plus-menu-label">{ui("引用历史对话")}</span>
              <span className="composer-plus-menu-hint">@</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="composer-plus-menu-item"
              title={ui("附加当前工作区前 20 个变更文件的差异片段")}
              onClick={() => void handleAttachGitDiff()}
            >
              <span className="composer-plus-menu-icon"><FileDiff size={14} /></span>
              <span className="composer-plus-menu-label">{ui("附加当前 Git 变更")}</span>
              <span className="composer-plus-menu-hint">Diff</span>
            </button>
          </div>
        )}

        {showMentions && mode !== 'council' && mode !== 'meeting' && (
          <div className="mention-popover">
            {availableAgents.map((agent) => (
              <button key={agent} className="mention-option" onClick={() => applyMention(agent)}>
                <span className={`engine-id ${agent}`}>
                  <AgentIcon agent={agent} size={13} />
                  <span>@{agent}</span>
                </span>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {ui(AGENT_META[agent].role)}
                </span>
              </button>
            ))}
          </div>
        )}

        {showFileMentionPopover && (
          <div
            className="file-mention-popover"
            role="listbox"
            aria-label={ui("工作区文件与目录补全")}
            style={{
              position: 'absolute',
              bottom: 'calc(100% + 8px)',
              left: showMentions && mode !== 'council' && mode !== 'meeting' ? 284 : 12,
              right: 12,
              maxHeight: 280,
              overflowY: 'auto',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow-popover)',
              padding: 5,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              zIndex: 21,
            }}
          >
            {fileMentionLoading &&
            fileResults.length === 0 &&
            matchingSessions.length === 0 &&
            meetingMentionOptions.length === 0 ? (
              <div
                className="file-mention-empty"
                style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-muted)' }}
              >
                {ui("正在检索工作区与会话…")}{' '}</div>
            ) : fileResults.length === 0 &&
              matchingSessions.length === 0 &&
              meetingMentionOptions.length === 0 ? (
              <div
                className="file-mention-empty"
                style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-muted)' }}
              >
                {ui("没有匹配的群成员、文件、目录或会话")}{' '}</div>
            ) : (
              <>
                {mode === 'meeting' && meetingMentionOptions.length > 0 && (
                  <>
                    <div className="composer-mention-section-title">{ui("群成员")}</div>
                    {meetingMentionOptions.map((option, optionIndex) => {
                      const active = optionIndex === fileHighlight;
                      return (
                        <button
                          key={`meeting:${option.target}`}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={`file-mention-option${active ? ' is-highlighted' : ''}`}
                          onMouseEnter={() => setFileHighlight(optionIndex)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => applyMeetingMention(option)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '7px 9px',
                            border: 'none',
                            borderRadius: 'var(--radius-xs)',
                            background: active ? 'var(--bg-hover)' : 'transparent',
                            color: 'var(--text-primary)',
                            textAlign: 'left',
                            cursor: 'pointer',
                          }}
                        >
                          <span
                            className={`file-mention-icon${option.target === 'all' ? '' : ` agent-${option.target}`}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              color:
                                option.target === 'all'
                                  ? 'var(--text-secondary)'
                                  : `var(--${option.target})`,
                              flexShrink: 0,
                            }}
                          >
                            {option.target === 'all' ? (
                              <Users size={13} />
                            ) : (
                              <AgentIcon agent={option.target} size={13} />
                            )}
                          </span>
                          <span
                            className="file-mention-text"
                            style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}
                          >
                            <span
                              className="file-mention-name"
                              style={{
                                fontSize: 12.5,
                                color: 'var(--text-primary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {option.token}
                            </span>
                            <span
                              className="file-mention-path"
                              style={{
                                fontSize: 10.5,
                                color: 'var(--text-muted)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {option.hint}
                            </span>
                          </span>
                          <span
                            className="file-mention-kind"
                            style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0 }}
                          >
                            {ui("群成员")}{' '}</span>
                        </button>
                      );
                    })}
                  </>
                )}
                {matchingSessions.length > 0 && (
                  <div
                    style={{
                      padding: '4px 8px 2px',
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                    }}
                  >
                    {ui("引用其他会话（仅拉取黑板摘要与结论）")}{' '}</div>
                )}
                {matchingSessions.map((sess, sIndex) => {
                  const globalIdx = meetingMentionOptions.length + sIndex;
                  const active = globalIdx === fileHighlight;
                  return (
                    <button
                      key={`session:${sess.id}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`file-mention-option${active ? ' is-highlighted' : ''}`}
                      onMouseEnter={() => setFileHighlight(globalIdx)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applySessionMention(sess)}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 9px',
                        border: 'none',
                        borderRadius: 'var(--radius-xs)',
                        background: active ? 'var(--bg-hover)' : 'transparent',
                        color: 'var(--text-primary)',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span
                        className="file-mention-icon"
                        style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--accent)', flexShrink: 0 }}
                      >
                        <MessageSquare size={13} />
                      </span>
                      <span
                        className="file-mention-text"
                        style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}
                      >
                        <span
                          className="file-mention-name"
                          style={{
                            fontSize: 12.5,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {sess.title}
                        </span>
                        <span
                          className="file-mention-path"
                          style={{
                            fontSize: 10.5,
                            color: 'var(--text-muted)',
                            fontFamily: 'var(--font-mono)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {sess.workspacePath} · {sess.messageCount} {ui("条消息")}{' '}</span>
                      </span>
                      <span
                        className="file-mention-kind"
                        style={{ fontSize: 10, color: 'var(--accent)', flexShrink: 0 }}
                      >
                        {ui("会话")}{' '}</span>
                    </button>
                  );
                })}
                {fileResults.length > 0 &&
                  (matchingSessions.length > 0 || meetingMentionOptions.length > 0) && (
                  <div
                    style={{
                      padding: '6px 8px 2px',
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                      borderTop: '1px solid var(--border-hairline)',
                      marginTop: 2,
                    }}
                  >
                    {ui("工作区文件与目录")}{' '}</div>
                )}
                {fileResults.map((entry, index) => {
                  const globalIdx =
                    meetingMentionOptions.length + matchingSessions.length + index;
                  const active = globalIdx === fileHighlight;
                  return (
                    <button
                      key={`${entry.isDir ? 'dir' : 'file'}:${entry.path}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`file-mention-option${active ? ' is-highlighted' : ''}`}
                      onMouseEnter={() => setFileHighlight(globalIdx)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyFileMention(entry)}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '7px 9px',
                        border: 'none',
                        borderRadius: 'var(--radius-xs)',
                        background: active ? 'var(--bg-hover)' : 'transparent',
                        color: 'var(--text-primary)',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span
                        className="file-mention-icon"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          color: entry.isDir ? 'var(--text-secondary)' : 'var(--text-muted)',
                          flexShrink: 0,
                        }}
                      >
                        {entry.isDir ? <Folder size={13} /> : <FileIcon size={13} />}
                      </span>
                      <span
                        className="file-mention-text"
                        style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}
                      >
                        <span
                          className="file-mention-name"
                          style={{
                            fontSize: 12.5,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {entry.name}
                        </span>
                        <span
                          className="file-mention-path"
                          style={{
                            fontSize: 10.5,
                            color: 'var(--text-muted)',
                            fontFamily: 'var(--font-mono)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {entry.path}
                        </span>
                      </span>
                      <span
                        className="file-mention-kind"
                        style={{
                          fontSize: 10,
                          color: 'var(--text-muted)',
                          flexShrink: 0,
                        }}
                      >
                        {entry.isDir ? ui("目录") : ui("文件")}
                      </span>
                    </button>
                  );
                })}
              </>
            )}
          </div>
        )}

        {(attachedFiles.length > 0 || referencedSessions.length > 0 || composerAttachments.length > 0 || imageError) && (
          <div className="composer-attachment-area">
            {composerImageAttachments.length > 0 && (
              <div className="composer-attachment-images" role="list" aria-label={ui("图片附件")}>
                {composerImageAttachments.map((attachment) => (
                  <div
                    key={attachment.id}
                    role="listitem"
                    className="composer-attachment-image"
                    title={attachment.path}
                  >
                    <button
                      type="button"
                      className="composer-attachment-preview"
                      onClick={() => void openImagePreview(attachment)}
                      aria-label={ui("预览图片 {0}", attachment.name)}
                      title={ui("点击预览 {0}", attachment.name)}
                    >
                      {attachment.previewDataUrl ? (
                        <img
                          src={attachment.previewDataUrl}
                          alt={attachment.name}
                          className="composer-attachment-thumb"
                        />
                      ) : (
                        <ImagePlus size={18} aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="composer-attachment-remove"
                      onClick={() => removeFileAttachment(attachment.id)}
                      title={ui("移除图片 {0}", attachment.name)}
                      aria-label={ui("移除图片 {0}", attachment.name)}
                    >
                      <X size={10} />
                    </button>
                    <span className="composer-attachment-image-name">{attachment.name}</span>
                  </div>
                ))}
              </div>
            )}

            <div
              className="composer-attachment-chips"
              role="list"
              aria-label={ui("已挂载的参考上下文与附件")}
            >
              {referencedSessions.map((ref) => (
                <span
                  key={`ref-${ref.sessionId}`}
                  role="listitem"
                  className="composer-context-chip is-session"
                  title={ui("跨会话引用：{0}（{1}）", ref.title, ref.workspacePath ?? '')}
                >
                  <MessageSquare size={11} />
                  <span className="composer-context-chip-name">@{ref.title}</span>
                  <button
                    type="button"
                    className="composer-context-chip-remove"
                    onClick={() => removeReferencedSession(ref.sessionId)}
                    title={ui("移除引用会话 {0}", ref.title)}
                    aria-label={ui("移除引用会话 {0}", ref.title)}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}

              {composerFileAttachments.map((attachment) => (
                <span
                  key={attachment.id}
                  role="listitem"
                  className={`composer-attachment-chip is-${attachment.kind}`}
                  title={`${attachment.name} · ${attachment.path}`}
                >
                  <span className="composer-attachment-chip-icon">
                    {attachmentKindIcon(attachment.kind)}
                  </span>
                  <span className="composer-attachment-chip-name">{attachment.name}</span>
                  <span className="composer-attachment-chip-kind">
                    {attachmentKindLabel(attachment.kind)}
                  </span>
                  <button
                    type="button"
                    className="composer-attachment-remove"
                    onClick={() => removeFileAttachment(attachment.id)}
                    title={ui("移除附件 {0}", attachment.name)}
                    aria-label={ui("移除附件 {0}", attachment.name)}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}

              {attachedFiles.map((file) => (
                <span
                  key={file.path}
                  role="listitem"
                  className={`composer-attachment-chip ${file.isDir ? 'is-folder' : 'is-file'}`}
                  title={file.path}
                >
                  <span className="composer-attachment-chip-icon">
                    {file.isDir ? <Folder size={11} /> : <FileIcon size={11} />}
                  </span>
                  <span className="composer-attachment-chip-name">{file.name}</span>
                  <span className="composer-attachment-chip-kind">
                    {file.isDir ? ui("目录") : ui("文件")}
                  </span>
                  <button
                    type="button"
                    className="composer-attachment-remove"
                    onClick={() => removeAttachedFile(file.path)}
                    title={ui("移除 {0}", file.path)}
                    aria-label={ui("移除 {0}", file.path)}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>

            {imageError && <span className="composer-image-error" role="alert">{imageError}</span>}
          </div>
        )}

        {effectiveReplyTo && (
          <div
            className={`composer-reply-banner${
              effectiveReplyTo.agent ? ` agent-${effectiveReplyTo.agent}` : ''
            }`}
            role="note"
            aria-label={ui("引用回复 {0}", effectiveReplyTo.author)}
          >
            <span className="composer-reply-author">{ui("回复")}{' '}{effectiveReplyTo.author}：</span>
            <span className="composer-reply-snippet" title={effectiveReplyTo.excerpt}>
              {effectiveReplyTo.excerpt.replace(/\s+/g, ' ').trim() || ui("（原消息无文本）")}
            </span>
            <button
              type="button"
              className="composer-reply-close"
              onClick={clearReplyTo}
              aria-label={ui("取消引用回复")}
              title={ui("取消引用回复")}
            >
              <X size={12} />
            </button>
          </div>
        )}

        {activeDraft.handoff && (
          <div className="composer-handoff-reference composer-handoff-preview">
            <details>
              <summary>{ui('查看交接内容')} · {AGENT_META[activeDraft.handoff.agent].short}</summary>
              <div className="composer-handoff-text">{activeDraft.handoff.context}</div>
            </details>
            <button type="button" aria-label={ui("移除交接引用")}
              onClick={() => updateDraft(draftKey, (draft) => ({ ...draft, handoff: undefined }))}><X size={12} /></button>
          </div>
        )}
        <textarea
          ref={textareaRef}
          className="composer-textarea"
          rows={2}
          value={text}
          aria-label={ui("消息内容")}
          aria-autocomplete="list"
          aria-controls={showCommands ? 'composer-command-list' : undefined}
          onPaste={(event) => {
            const clipboard = event.clipboardData;
            if (!clipboard) return;
            const files: File[] = Array.from(clipboard.files ?? []);
            for (const item of Array.from(clipboard.items ?? [])) {
              if (item.kind !== 'file') continue;
              const file = item.getAsFile();
              if (!file) continue;
              if (files.some((existing) => existing.name === file.name && existing.size === file.size)) continue;
              files.push(file);
            }
            if (files.length === 0) return;
            event.preventDefault();
            void ingestDroppedFiles(files);
          }}
          onChange={(event) => {
            setCommandDismissed(false);
            setCommandIndex(0);
            handleTextChange(event.target.value, event.target.selectionStart ?? undefined);
          }}
          onSelect={syncFileMentionFromTextarea}
          onClick={syncFileMentionFromTextarea}
          onKeyUp={(event) => {
            if (
              event.key === 'ArrowDown' ||
              event.key === 'ArrowUp' ||
              event.key === 'Enter' ||
              event.key === 'Tab' ||
              event.key === 'Escape'
            ) {
              return;
            }
            syncFileMentionFromTextarea();
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (showCommands) {
              const command = commands[Math.min(commandIndex, commands.length - 1)];
              if (event.key === 'Escape') {
                event.preventDefault();
                setCommandDismissed(true);
                return;
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                setCommandIndex((index) => (index + commands.length + delta) % commands.length);
                return;
              }
              if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey && text.trim() !== command.name) {
                event.preventDefault();
                setText(command.name);
                setCommandDismissed(true);
                return;
              }
            }
            if (!text && previousPrompt && event.key === 'ArrowUp' && !event.ctrlKey && !event.altKey && !event.metaKey) {
              event.preventDefault();
              setText(previousPrompt);
              return;
            }
            if (event.key === 'Enter' && !event.shiftKey && (event.ctrlKey || event.metaKey) && isBusy) {
              event.preventDefault();
              handleSubmit(!defaultRedirect);
              return;
            }
            if (handleFileMentionKeyDown(event)) return;
            if (event.key === 'Escape' && showMentions) {
              event.preventDefault();
              setShowMentions(false);
              return;
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              handleSubmit(isBusy && defaultRedirect);
            }
          }}
          placeholder={placeholder}
        />

        {showCommands && (
          <div className="composer-command-list" id="composer-command-list" role="listbox" aria-label={ui("可用命令")}>
            {commands.map((command, index) => (
              <button key={command.name} type="button" role="option" aria-selected={index === commandIndex}
                onClick={() => { setText(command.name); setCommandDismissed(true); textareaRef.current?.focus(); }}>
                <code>{command.name}</code><span>{ui(command.label)}</span>
              </button>
            ))}
          </div>
        )}
        {submitError && <div className="composer-submit-error" role="alert">{submitError}</div>}
        {isBusy && nativeTarget && (
          <div className="composer-handoff-reference composer-native-target">
            {nativeSteerTargets.length === 1 ? <span>{ui("引导")}{' '}{AGENT_META[nativeTarget.agent].short} {ui("当前轮")}</span> : (
              <label>{ui("引导轨道")}{' '}<select value={nativeTarget.jobId} onChange={(event) => setSelectedSteerJob(event.target.value)}>
                {nativeSteerTargets.map((target, index) => <option key={target.jobId} value={target.jobId}>
                  {AGENT_META[target.agent].short} · {nativeSteerTargets.filter((item) => item.agent === target.agent).length > 1 ? `轨道 ${index + 1} · ` : ''}{target.label}
                </option>)}
              </select></label>
            )}
          </div>
        )}
        <div className="composer-bar">
          <div className="composer-bar-left">
            <button
              ref={plusButtonRef}
              type="button"
              className={`composer-icon-btn composer-plus-btn${showPlusMenu ? ' is-open' : ''}`}
              title={ui("添加附件或引用上下文")}
              aria-label={ui("添加附件或引用上下文")}
              aria-haspopup="menu"
              aria-expanded={showPlusMenu}
              onClick={() => {
                setShowModelMenu(false);
                setConfigPanel(null);
                if (!showPlusMenu && inlineApprovalOpen) onMinimizeInlineApproval?.();
                setShowPlusMenu((open) => !open);
              }}
            >
              <Plus size={16} />
            </button>

            <div
              className="mode-switch composer-mode-switch"
              role="group"
              aria-label={ui("对话模式")}
            >
              {MODES.map((item) => {
                const isActive = mode === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={`mode-seg ${
                      isActive ? `active ${item.accentClass}` : ''
                    }`}
                    onClick={() => onChangeMode(item.value)}
                    aria-pressed={isActive}
                    title={ui(item.hint)}
                  >
                    {ui(item.label)}
                  </button>
                );
              })}
            </div>

            <select className="composer-compact-select" aria-label={ui("对话模式")} value={mode}
              onChange={(event) => onChangeMode(event.target.value as ChatMode)}>
              {MODES.map((item) => <option key={item.value} value={item.value}>{ui(item.label)}</option>)}
            </select>
            <span className="composer-bar-sep" aria-hidden="true" />

            {mode === 'council' ? (
              <div className="composer-bar-params">{routingTrigger}{accessTrigger}</div>
            ) : (
              <div className="composer-controls-row">
                <div
                  className="composer-engine-strip"
                  role="tablist"
                  aria-label={ui("选择执行引擎")}
                >
                  {availableAgents.map((agent) => {
                    const state = stateFor(agent);
                    const label = `${AGENT_META[agent].short} · ${signalLabel(state, locale)}`;
                    const isActive = activeAgent === agent;
                    return (
                      <button
                        key={agent}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className={`tri-pill composer-engine-btn ${isActive ? `is-active agent-${agent}` : ''}`}
                        onClick={() => onSelectAgent(agent)}
                        aria-label={label}
                        title={label}
                      >
                        <AgentIcon agent={agent} size={12} />
                        <span>{AGENT_META[agent].short}</span>
                        <TaskSignal agent={agent} state={state} />
                      </button>
                    );
                  })}
                </div>

                <div className="composer-engine-compact" title={signalLabel(stateFor(activeAgent), locale)}>
                  <span style={{ display: 'inline-flex', color: AGENT_META[activeAgent].colorVar }}><AgentIcon agent={activeAgent} size={15} /></span>
                  <TaskSignal agent={activeAgent} state={stateFor(activeAgent)} />
                  <select className="composer-compact-select composer-compact-engine" aria-label={ui("执行引擎")}
                    value={activeAgent} onChange={(event) => onSelectAgent(event.target.value as AgentId)}>
                    {availableAgents.map((agent) => <option key={agent} value={agent}>{AGENT_META[agent].short}</option>)}
                  </select>
                </div>
                <span className="composer-bar-sep" aria-hidden="true" />
                <div className="composer-bar-params">
                  <button
                    ref={modelBtnRef}
                    type="button"
                    className={`composer-pill-btn composer-model-trigger${showModelMenu ? ' is-open' : ''}`}
                    onClick={toggleModelMenu}
                    aria-haspopup="dialog"
                    aria-expanded={showModelMenu}
                    title={ui("{0} 模型与推理强度：{1}", AGENT_META[activeAgent].short, compactModelSummary)}
                  >
                    <span className="composer-model-trigger-label">{compactModelSummary}</span>
                    <ChevronDown size={11} className="composer-model-trigger-chevron" aria-hidden="true" />
                  </button>
                  {routingTrigger}
                  {accessTrigger}
                </div>
              </div>
            )}
          </div>

          <div className="composer-bar-right">
            {pendingApprovalCount > 0 && !inlineApprovalOpen && (
              <button type="button" className="composer-pill-btn approval-pending-button"
                title={ui("{0} 项待审批，立即处理", pendingApprovalCount)} aria-label={ui("{0} 项待审批，立即处理", pendingApprovalCount)}
                disabled={!onOpenPendingApprovals} onClick={onOpenPendingApprovals}>
                <ShieldAlert size={12} aria-hidden="true" /><span>{ui("待批")}{' '}{pendingApprovalCount}</span>
              </button>
            )}
            {isBusy ? (
              mode === 'meeting' ? (
                <>
                  {canSubmitNow && onSendMeeting && (
                    <button
                      type="button"
                      className="composer-pill-btn composer-meeting-interrupt follow-up-primary"
                      title={nativeTarget ? ui("将指令追加到选中的发言轨道（Enter）") : ui("插话并开启下一轮（Enter）")}
                      aria-keyshortcuts="Enter"
                      disabled={savingPrompt}
                      onClick={() => handleSubmit(true)}
                    >
                      <MessageSquare size={13} aria-hidden="true" />
                      <span>{nativeTarget ? ui("引导本轮") : ui("插话")}</span>
                    </button>
                  )}
                  {canSubmitNow && (
                    <button type="button" className="composer-pill-btn composer-queue-btn" disabled={savingPrompt}
                      title={ui("本轮结束后发送（Ctrl+Enter）")} onClick={() => handleSubmit(false)}>{ui("排队")}</button>
                  )}
                  <button
                    className="circle-submit stop"
                    title={ui("停止本次会议")}
                    aria-label={ui("停止本次会议")}
                    onClick={handleStopCurrent}
                    disabled={!canStopAnything}
                  >
                    <Square size={12} fill="currentColor" />
                  </button>
                </>
              ) : (
                <>
                  {canSubmitNow && canSteerRun && (
                    <button
                      type="button"
                      className={`composer-pill-btn composer-steer-btn${defaultRedirect ? ' follow-up-primary' : ''}`}
                      title={`${nativeTarget ? ui("追加指令到选中的当前轮") : ui("停止当前运行并按新指示继续")}（${defaultRedirect ? 'Enter' : 'Ctrl+Enter'}）`}
                      aria-keyshortcuts={defaultRedirect ? 'Enter' : 'Control+Enter Meta+Enter'}
                      disabled={savingPrompt}
                      onClick={() => handleSubmit(true)}
                    >
                      <CornerUpRight size={15} />
                      <span>{nativeTarget ? ui("引导本轮") : ui("停止并继续")}</span>
                    </button>
                  )}
                  {canSubmitNow && (
                    <button
                      type="button"
                      className={`composer-pill-btn composer-queue-btn${defaultRedirect ? '' : ' follow-up-primary'}`}
                      title={ui("本轮成功完成后发送（{0}）", defaultRedirect ? 'Ctrl+Enter' : 'Enter')}
                      aria-keyshortcuts={defaultRedirect ? 'Control+Enter Meta+Enter' : 'Enter'}
                      disabled={savingPrompt}
                      onClick={() => handleSubmit()}
                    >
                      {ui("排队")}{' '}</button>
                  )}
                  <button
                    className="circle-submit stop"
                    title={ui("停止当前任务")}
                    aria-label={ui("停止当前任务")}
                    onClick={handleStopRunning}
                    disabled={!canStopRunning}
                  >
                    <Square size={12} fill="currentColor" />
                  </button>
                </>
              )
            ) : (
              <button
                className={`circle-submit${savingPrompt ? ' is-sending' : ''}`}
                aria-busy={savingPrompt}
                disabled={!canSubmitNow || savingPrompt}
                title={
                  mode === 'meeting'
                    ? ui("在会议中发言（Enter）")
                    : mode === 'lead'
                      ? ui("发起统筹（Enter）")
                      : mode === 'council'
                        ? ui("发起议会（Enter）")
                        : ui("发送消息（Enter）")
                }
                aria-label={
                  mode === 'meeting'
                    ? ui("会议发言")
                    : mode === 'lead'
                      ? ui("发起统筹")
                      : mode === 'council'
                        ? ui("发起议会")
                        : ui("发送消息")
                }
                onClick={() => handleSubmit()}
              >
                {savingPrompt ? <span className="composer-sending-indicator" /> : <ArrowUp size={16} strokeWidth={2.3} />}
              </button>
            )}
          </div>
        </div>

        {previewImage && (
          <div
            className="composer-image-preview-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={ui("预览图片 {0}", previewImage.name)}
            onClick={() => setPreviewImage(null)}
          >
            <button
              type="button"
              className="composer-image-preview-close"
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
              className="composer-image-preview-img"
              onClick={(event) => event.stopPropagation()}
            />
            <span className="composer-image-preview-caption">{previewImage.name}</span>
          </div>
        )}
      </div>
      {showStarters && !isBusy && (
        <div className="starter-slot" aria-hidden={Boolean(text || hasContext || draftReplyTo)}>
          <StarterPrompts mode={mode} onFill={(prompt) => {
            setText(prompt);
            textareaRef.current?.focus({ preventScroll: true });
          }} />
        </div>
      )}
    </div>
  );
};
