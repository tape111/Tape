import { mergeWorkerRouting } from '../shared/worker-routing';
import { useUiCopy } from './utils/locale';
import { nextRefreshDeadline } from '../shared/quota-display';
import { AGENT_IDS as AGENTS, DEFAULT_AGENT_IDS, isAgentId } from '../shared/agents';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { captureGuidancePosition, getGuidedRegeneration } from '../shared/guidance-timeline';
import { desktopApprovalMode, type DesktopApprovalMode } from '../shared/approval-access';
import {
  ArrowLeft,
  BookMarked,
  ChevronDown,
  Disc3,
  FolderOpen,
  GitCompare,
  MoreHorizontal,
  OctagonX,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
} from 'lucide-react';
import type {
  AgentId,
  AppConfig,
  ApprovalAuditEntry,
  ApprovalDecision,
  ApprovalMode,
  ApprovalRequest,
  ApprovalResolveOptions,
  ApprovalRule,
  BotStatusSnapshot,
  ChatMessage,
  ChatMode,
  ChatSession,
  CouncilEntry,
  CouncilPhase,
  EngineStatusSnapshot,
  ExternalAgentThread,
  TaskReviewEngine,
  TaskWorkerRoute,
  LeadWorkerRouting,
  ExternalDiscoverySnapshot,
  ExternalTaskItem,
  HubStreamEvent,
  ComposerAttachment,
  ImageAttachment,
  MessageBlock,
  JobRecordSummary,
  LeadSubtask,
  MeetingConfig,
  MeetingStateSnapshot,
  NativeSteerTarget,
  QueuedPromptItem,
  ReasoningEffort,
  SendMeetingOptions,
  SessionPreferences,
  SessionSummary,
  SteerActiveRunOptions,
  ToolEventItem,
} from '../shared/types';
import { currentMeetingTopic, DEFAULT_MEETING_CONFIG, normalizeMeetingConfig } from '../core/meeting-protocol';
import { AGENT_META } from './components/AgentIcon';
import { ApprovalModal } from './components/ApprovalModal';
import { ChatTimeline } from './components/ChatTimeline';
import { Composer } from './components/Composer';
import type { LightboxImageItem } from './components/ImageLightbox';
import type { AuxTab } from './components/InspectorPanel';
import { MeetingHeaderBar } from './components/MeetingHeaderBar';
import { NavRail, type AppMainView } from './components/NavRail';
import { Sidebar, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH } from './components/Sidebar';
import type { SettingsTab } from './components/SettingsCenter';
import { TapeDeckBar } from './components/TapeDeckBar';
import { TapeLogo } from './components/TapeLogo';
import { WorkbenchPane, WorkspaceExplorer, type WorkbenchTab, type WorkbenchTrackKind } from './components/WorkbenchPane';
import { isImageFilePath, parseTapeDeepLink } from './utils/deep-links';
import { useOverlayLayer } from './utils/overlay-stack';
import { createGitDiffAttachment } from './utils/git-diff-attachment';
import {
  draftPreviewText,
  loadSessionDrafts,
  saveSessionDrafts,
  type SessionDraft,
  type SessionDraftReply,
  type SessionDraftHandoff,
} from './utils/session-drafts';


const EMPTY_APPROVAL_RULES: ApprovalRule[] = [];

const SIDEBAR_WIDTH_STORAGE_KEY = 'tape.sidebarWidth';
const EMPTY_COMPOSER_ATTACHMENTS: ComposerAttachment[] = [];
const FILES_TAB: WorkbenchTab = { id: 'files', kind: 'files', title: '文件' };
const CHANGES_TAB: WorkbenchTab = { id: 'changes', kind: 'changes', title: '变更' };
const CONTEXT_TAB: WorkbenchTab = { id: 'context', kind: 'context', title: '总览' };
const VIEW_SHORTCUTS: Record<string, AppMainView> = {
  '1': 'chat',
  '2': 'automations',
  '3': 'extensions',
  '4': 'bots',
};

/*
 * Phase 4.1b — heavy overlays leave the first-paint bundle. Each component uses
 * a named export, so the loader adapts it back to `default` for React.lazy.
 * The components are mounted only while their UI is actually visible (see the
 * render tree below); InspectorPanel now lives as the WorkbenchPane's embedded
 * context tab instead of a standalone floating drawer.
 */
const LazySettingsCenter = lazy(() =>
  import('./components/SettingsCenter').then((module) => ({ default: module.SettingsCenter })),
);
const LazyGettingStarted = lazy(() =>
  import('./components/GettingStarted').then(({ GettingStarted }) => ({ default: GettingStarted })),
);
function workspaceKey(path: string) {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

const GETTING_STARTED_KEY = 'tape:getting-started:v1';
const LazyCommandPalette = lazy(() =>
  import('./components/CommandPalette').then((module) => ({ default: module.CommandPalette })),
);
import { PanelsTopLeft } from 'lucide-react';
const DeveloperTools = lazy(() => import('./components/DeveloperTools'));
const LazyDiffReviewDrawer = lazy(() =>
  import('./components/DiffReviewDrawer').then((module) => ({ default: module.DiffReviewDrawer })),
);
const LazyCouncilCompareDrawer = lazy(() =>
  import('./components/CouncilCompareDrawer').then((module) => ({
    default: module.CouncilCompareDrawer,
  })),
);
const LazyImageLightbox = lazy(() =>
  import('./components/ImageLightbox').then((module) => ({ default: module.ImageLightbox })),
);
const LazyFilePreviewModal = lazy(() =>
  import('./components/FilePreviewModal').then((module) => ({ default: module.FilePreviewModal })),
);
const LazyInspectorPanel = lazy(() =>
  import('./components/InspectorPanel').then((module) => ({ default: module.InspectorPanel })),
);
const LazyAutomationsView = lazy(() =>
  import('./components/AutomationsView').then((module) => ({ default: module.AutomationsView })),
);
const LazyExtensionsView = lazy(() =>
  import('./components/ExtensionsView').then((module) => ({ default: module.ExtensionsView })),
);
const LazyBotsView = lazy(() =>
  import('./components/BotsView').then((module) => ({ default: module.BotsView })),
);
const LazyWorkspacePickerPopover = lazy(() =>
  import('./components/WorkspacePickerPopover').then((module) => ({
    default: module.WorkspacePickerPopover,
  })),
);

type RuntimeSessionPreferences = Required<
  Pick<
    SessionPreferences,
    | 'chatMode'
    | 'selectedModels'
    | 'councilParticipants'
    | 'councilChair'
    | 'councilMaxRounds'
    | 'antiEffort'
    | 'codexReasoningEffort'
    | 'leadAgent'
    | 'meetingConfig'
  >
>;

type SessionDraftSummary = {
  text?: string;
  preview?: string;
  attachmentCount?: number;
};

const ANTI_MODEL_EFFORT_SUFFIX_RE = /-(?:minimal|low|medium|high|xhigh|max)$/i;

function summarizeSessionDrafts(
  drafts: Record<string, SessionDraft>,
): Record<string, SessionDraftSummary> {
  const summary: Record<string, SessionDraftSummary> = {};
  for (const [sessionId, draft] of Object.entries(drafts)) {
    summary[sessionId] = {
      text: draft.text,
      preview: draftPreviewText(draft),
      attachmentCount: draft.attachedFiles.length + draft.attachments.length + (draft.handoff ? 1 : 0),
    };
  }
  return summary;
}

/** Never send an explicit effort for an Antigravity model that already encodes one. */
function resolveAntiEffort(
  models: Partial<Record<AgentId, string>>,
  effort: ReasoningEffort,
): ReasoningEffort | undefined {
  const selected = models.anti;
  if (selected && ANTI_MODEL_EFFORT_SUFFIX_RE.test(selected)) return undefined;
  return effort || undefined;
}

function readStoredString(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Global fallbacks captured once at startup. Session switches MUST resolve
 * missing preferences against this frozen snapshot, never against the state of
 * the session the user just left.
 */
const INITIAL_RUNTIME_PREFERENCES: RuntimeSessionPreferences = (() => {
  const savedMode = readStoredString('tape.chatMode');
  const chatMode: ChatMode = savedMode === 'lead' ? 'lead'
    : savedMode === 'meeting' || savedMode === 'council' ? 'meeting' : 'direct';

  let selectedModels: Partial<Record<AgentId, string>> = {};
  try {
    const parsed = JSON.parse(readStoredString('tape.selectedModels') ?? 'null') as unknown;
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      for (const agent of AGENTS) {
        const value = record[agent];
        if (typeof value === 'string' && value.trim()) selectedModels[agent] = value.trim();
      }
    }
  } catch {
    selectedModels = {};
  }

  let councilParticipants = [...DEFAULT_AGENT_IDS];
  try {
    const parsed = JSON.parse(readStoredString('tape.councilParticipants') ?? 'null') as unknown;
    if (Array.isArray(parsed)) {
      const valid = parsed.filter(
        isAgentId,
      );
      if (valid.length >= 2) councilParticipants = [...new Set(valid)];
    }
  } catch {
    // keep fallback
  }

  const savedChair = readStoredString('tape.councilChair');
  const councilChair: AgentId = isAgentId(savedChair) ? savedChair : 'anti';

  const savedRounds = Number(readStoredString('tape.councilMaxRounds'));
  const councilMaxRounds =
    Number.isFinite(savedRounds) && savedRounds >= 1 && savedRounds <= 3
      ? Math.trunc(savedRounds)
      : 2;


  const savedAntiEffort = readStoredString('tape.effort.anti');
  const antiEffort: ReasoningEffort =
    savedAntiEffort === 'low' ||
    savedAntiEffort === 'medium' ||
    savedAntiEffort === 'high' ||
    savedAntiEffort === 'xhigh' ||
    savedAntiEffort === 'max'
      ? savedAntiEffort
      : '';


  const savedCodexEffort = readStoredString('tape.effort.codex');
  const codexReasoningEffort: RuntimeSessionPreferences['codexReasoningEffort'] =
    savedCodexEffort === 'low' ||
    savedCodexEffort === 'medium' ||
    savedCodexEffort === 'high' ||
    savedCodexEffort === 'xhigh'
      ? savedCodexEffort
      : '';

  return {
    chatMode,
    selectedModels,
    councilParticipants,
    councilChair,
    councilMaxRounds,
    antiEffort,
    codexReasoningEffort,
    leadAgent: 'anti',
    meetingConfig: { ...DEFAULT_MEETING_CONFIG },
  };
})();

/** Resolve the global defaults for a session that never stored a preference. */
function resolveRuntimePreferences(config: AppConfig | null): RuntimeSessionPreferences {
  const defaults = config?.defaults;
  return {
    ...INITIAL_RUNTIME_PREFERENCES,
    selectedModels: { ...INITIAL_RUNTIME_PREFERENCES.selectedModels },
    chatMode: defaults?.chatMode === 'council' ? 'meeting' : defaults?.chatMode ?? INITIAL_RUNTIME_PREFERENCES.chatMode,
    councilParticipants:
      defaults?.councilParticipants ?? INITIAL_RUNTIME_PREFERENCES.councilParticipants,
    councilChair: defaults?.councilChair ?? INITIAL_RUNTIME_PREFERENCES.councilChair,
    councilMaxRounds:
      defaults?.councilMaxRounds ?? INITIAL_RUNTIME_PREFERENCES.councilMaxRounds,
    leadAgent: defaults?.activeAgent ?? INITIAL_RUNTIME_PREFERENCES.leadAgent,
    meetingConfig: {
      ...DEFAULT_MEETING_CONFIG,
      ...(defaults?.meetingConfig ?? {}),
    },
  };
}

function mergePreferencePatch(
  current: SessionPreferences | undefined,
  patch: SessionPreferences,
): SessionPreferences {
  const next: SessionPreferences = { ...(current ?? {}), ...patch };
  if (patch.leadWorkerRouting !== undefined) {
    const routes = mergeWorkerRouting(current?.leadWorkerRouting, patch.leadWorkerRouting);
    if (Object.keys(routes).length) next.leadWorkerRouting = routes;
    else delete next.leadWorkerRouting;
  }
  if (patch.selectedModels !== undefined) {
    // The persisted shape never keeps empty strings; they only travel in the
    // patch as an explicit "clear this engine" signal for the session store.
    const selectedModels: Partial<Record<AgentId, string>> = {};
    for (const [agent, model] of Object.entries(patch.selectedModels)) {
      if (typeof model === 'string' && model.trim()) {
        selectedModels[agent as AgentId] = model;
      }
    }
    if (Object.keys(selectedModels).length > 0) next.selectedModels = selectedModels;
    else delete next.selectedModels;
  }
  return next;
}

function readStoredWidth(key: string, initial: number, min: number, max = Infinity): number {
  try {
    const value = Number(localStorage.getItem(key));
    if (Number.isFinite(value) && value >= min) return Math.min(max, Math.round(value));
  } catch { /* storage disabled */ }
  return initial;
}

function hasLiveSessionWork(session: ChatSession): boolean {
  const isLive = (item: { status?: ChatMessage['status'] }) => item.status === 'running' || item.status === 'queued';
  return session.messages.some((message) => isLive(message) || message.subtasks?.some(isLive) || message.councilEntries?.some(isLive));
}

function folderBasename(p: string): string {
  const clean = p.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean || '选择工作区';
}

function upsertById<Item extends { id: string }>(items: Item[] = [], item: Item, updateOnly = false): Item[] {
  const index = items.findIndex((entry) => entry.id === item.id);
  if (index < 0) return updateOnly ? items : [...items, item];
  return items.map((entry, position) => position === index ? item : entry);
}

export default function App() {
  const { t } = NavRail.useLocale();
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('agent-hub-theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<ChatSession | null>(null);
  const [nativeSteerBySession, setNativeSteerBySession] = useState<Record<string, NativeSteerTarget[]>>({});
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalRequest[]>([]);
  const [activeView, setActiveView] = useState<AppMainView>('chat');
  const [minimizedApprovalSession, setMinimizedApprovalSession] = useState<string>();
  const [pendingMessages, setPendingMessages] = useState<Record<string, ChatMessage>>({});
  const pendingMessage = activeSession && pendingMessages[activeSession.id];
  const visibleMessages = useMemo(() => {
    const messages = activeSession?.messages ?? [];
    if (!pendingMessage || messages.some((message) => message.clientRequestId === pendingMessage.id)) return messages;
    return [...messages, pendingMessage];
  }, [activeSession?.messages, pendingMessage]);
  const visibleApprovals = useMemo(() => pendingApprovals.filter((request) =>
    request.sessionId === activeSession?.id), [pendingApprovals, activeSession?.id]);
  const [workspaceApprovalRules, setWorkspaceApprovalRules] = useState<{ path: string; rules: ApprovalRule[] }>();
  const [approvalAudit, setApprovalAudit] = useState<ApprovalAuditEntry[]>([]);
  const approvalMinimized = Boolean(activeSession && minimizedApprovalSession === activeSession.id);
  const approvalOpen = activeView === 'chat' && visibleApprovals.length > 0 && !approvalMinimized;
  const pendingApprovalMessageIds = useMemo(
    () => new Set(visibleApprovals.flatMap((request) => request.messageId ? [request.messageId] : [])),
    [visibleApprovals],
  );
  const pendingApprovalSessionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { sessionId } of pendingApprovals) counts.set(sessionId, (counts.get(sessionId) ?? 0) + 1);
    return counts;
  }, [pendingApprovals]);
  const approvalAgents = useMemo(() => new Set(visibleApprovals.map((request) => request.agent)), [visibleApprovals]);
  const [engines, setEngines] = useState<EngineStatusSnapshot[]>([]);
  const [jobs, setJobs] = useState<JobRecordSummary[]>([]);
  /** One-shot deep-link reveal target, consumed by ChatTimeline even when virtualized. */
  const [scrollToMessage, setScrollToMessage] = useState<{ id: string; seq: number } | null>(
    null,
  );
  const [sidebarWidth, setSidebarWidth] = useState(() => readStoredWidth(SIDEBAR_WIDTH_STORAGE_KEY,
    SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchTabs, setWorkbenchTabs] = useState<WorkbenchTab[]>([]);
  const [workbenchActiveId, setWorkbenchActiveId] = useState('');
  const [expandedFolders, setExpandedFolders] = useState<ReadonlySet<string>>(() => new Set());
  const workbenchTriggerRef = useRef<HTMLButtonElement>(null);
  const titlebarMenuRef = useRef<HTMLDivElement>(null);
  const workbenchTab = workbenchTabs.find((tab) => tab.id === workbenchActiveId) ?? workbenchTabs.at(-1);
  const tapeDeckOpen = workbenchOpen && workbenchTab?.kind === 'tracks';
  const focusedTrackId = !workbenchOpen ? null : workbenchTab?.kind === 'track' ? workbenchTab.target
    : workbenchTab?.kind === 'tracks' ? workbenchTab.activeSubTrackId ?? workbenchTab.messageId : null;
  const [toolSession,setToolSession] = useState('');
  const [gitRevision,setGitRevision] = useState(0);
  useEffect(()=>{
    if (approvalOpen || activeView !== 'chat' || activeSession?.id !== toolSession) setToolSession('');
  },[approvalOpen,activeView,activeSession?.id,toolSession]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.compact = String(!!config?.ui?.compactLayout);
    root.dataset.motionOff = String(!!config?.ui?.reduceMotion);
    root.dataset.keysOff = String(config?.ui?.keyboardShortcuts === false);
    if (config?.ui?.chatFontSize) root.style.setProperty('--tape-chat-size',config.ui.chatFontSize+'px');
    else root.style.removeProperty('--tape-chat-size');
  },[config?.ui]);
  const [showSettings, setShowSettings] = useState(false);
  const [showGettingStarted, setShowGettingStarted] = useState(false);
  const [bootstrapError, setBootstrapError] = useState('');
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [lightboxState, setLightboxState] = useState<{
    images: LightboxImageItem[];
    initialIndex: number;
  } | null>(null);
  const openChatLightbox = useCallback((images: LightboxImageItem[], initialIndex = 0) => {
    setLightboxState({ images, initialIndex });
  }, []);
  const [popoutFileTarget, setPopoutFileTarget] = useState<string | null>(null);
  const lastQuotaRefreshedAt = engines.filter(e => e.enabled !== false && !e.quotaRefresh?.stale)
    .map(e => e.quotaRefresh?.updatedAt ?? '').sort().at(-1) || null;
  const handledReset = useRef(Date.now());
  const [refreshingQuotas, setRefreshingQuotas] = useState(false);
  const [draftBus, setDraftBus] = useState<{
    id: number;
    text?: string;
    append?: boolean;
    addReferencedSessionId?: string;
    handoff?: SessionDraftHandoff;
    sessionId?: string;
  } | null>(null);
  const [sessionDraftSummary, setSessionDraftSummary] = useState<Record<string, SessionDraftSummary>>(
    () => summarizeSessionDrafts(loadSessionDrafts()),
  );
  const [discardedSessionDraft, setDiscardedSessionDraft] = useState<{
    id: number;
    sessionId: string;
  } | null>(null);
  const [replyToBySession, setReplyToBySession] = useState<Record<string, SessionDraftReply>>({});
  const [chatMode, setChatMode] = useState<ChatMode>(INITIAL_RUNTIME_PREFERENCES.chatMode);
  const [meetingConfig, setMeetingConfig] = useState<MeetingConfig>(() =>
    normalizeMeetingConfig({ ...DEFAULT_MEETING_CONFIG }),
  );
  const [meetingStates, setMeetingStates] = useState<Record<string, MeetingStateSnapshot>>({});
  const [leadMaxRounds, setLeadMaxRounds] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('tape.leadMaxRounds'));
      if (Number.isFinite(n) && n >= 1 && n <= 3) return Math.trunc(n);
    } catch {
      // ignore
    }
    return 2;
  });
  const [leadMaxDelegations, setLeadMaxDelegations] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('tape.leadMaxDelegations'));
      if (Number.isFinite(n) && n >= 1 && n <= 12) return Math.trunc(n);
    } catch {
      // ignore
    }
    return 6;
  });
  const [councilParticipants, setCouncilParticipants] = useState<AgentId[]>([
    ...INITIAL_RUNTIME_PREFERENCES.councilParticipants,
  ]);
  const [councilChair, setCouncilChair] = useState<AgentId>(
    INITIAL_RUNTIME_PREFERENCES.councilChair,
  );
  const [councilMaxRounds, setCouncilMaxRounds] = useState<number>(
    INITIAL_RUNTIME_PREFERENCES.councilMaxRounds,
  );
  const queuedPrompts = activeSession?.promptQueue ?? [];
  const [attachmentDrafts, setAttachmentDrafts] = useState<Record<string, ComposerAttachment[]>>({});
  const attachmentDraftKey = JSON.stringify([activeSession?.id, activeSession?.workspacePath ?? config?.defaultWorkspace]);
  const composerFileAttachments = attachmentDrafts[attachmentDraftKey] ?? EMPTY_COMPOSER_ATTACHMENTS;
  const addComposerAttachments = useCallback((incoming: ComposerAttachment[]) => {
    if (!incoming.length) return;
    setAttachmentDrafts((drafts) => {
      const next = [...(drafts[attachmentDraftKey] ?? [])];
      for (const item of incoming) {
        const index = next.findIndex((entry) => entry.id === item.id || (entry.kind === item.kind && entry.path === item.path));
        if (index < 0) next.push(item);
        else if (item.kind === 'git-diff') next[index] = item;
      }
      return { ...drafts, [attachmentDraftKey]: next };
    });
  }, [attachmentDraftKey]);
  const removeComposerAttachment = useCallback((id: string) => {
    setAttachmentDrafts((drafts) => ({ ...drafts,
      [attachmentDraftKey]: (drafts[attachmentDraftKey] ?? []).filter((attachment) => attachment.id !== id),
    }));
  }, [attachmentDraftKey]);
  const queueWrites = useRef(new Map<string, Promise<void>>());
  const sendingQueueSessions = useRef(new Set<string>());
  const [selectedModels, setSelectedModels] = useState<Partial<Record<AgentId, string>>>({
    ...INITIAL_RUNTIME_PREFERENCES.selectedModels,
  });
  const [antiEffort, setAntiEffort] = useState<ReasoningEffort>(
    INITIAL_RUNTIME_PREFERENCES.antiEffort,
  );
  const [codexReasoningEffort, setCodexReasoningEffort] = useState<
    RuntimeSessionPreferences['codexReasoningEffort']
  >(INITIAL_RUNTIME_PREFERENCES.codexReasoningEffort);
  const [discovery, setDiscovery] = useState<ExternalDiscoverySnapshot | null>(null);
  const [auxTab, setAuxTab] = useState<AuxTab>(() => {
    try {
      const saved = localStorage.getItem('tape.auxTab');
      if (saved === 'tasks' || saved === 'usage' || saved === 'jobs' || saved === 'context' || saved === 'memory') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'tasks';
  });
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('general');
  const [schedulePrefill, setSchedulePrefill] = useState<{
    name: string;
    cron: string;
    prompt: string;
    agent?: AgentId;
  } | null>(null);
  const [enabledScheduleCount, setEnabledScheduleCount] = useState(0);
  const [botStatus, setBotStatus] = useState<BotStatusSnapshot | null>(null);
  const ui = useUiCopy();
  const [toast, setToast] = useState<{ key: string; values: unknown[] } | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [changedFileCount, setChangedFileCount] = useState(0);
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [titlebarMenuOpen, setTitlebarMenuOpen] = useState(false);
  const [unreadStates, setUnreadStates] = useState<Record<string, 'completed' | 'failed'>>({});
  const toastTimer = useRef<number | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const activeSessionRef = useRef<ChatSession | null>(null);
  const wsPathRef = useRef<string>('');
  const loadSessionSeqRef = useRef(0);
  const ephemeralSessionIdsRef = useRef<Set<string>>(new Set());
  const workspaceAnchorRef = useRef<HTMLElement | null>(null);
  const workspaceCrumbRef = useRef<HTMLButtonElement | null>(null);
  const lastQuotaRefreshMsRef = useRef(Date.now());
  const quotaRefreshInFlightRef = useRef(false);
  const sessionDraftSummaryRef = useRef(sessionDraftSummary);
  const composerFileAttachmentsRef = useRef(composerFileAttachments);
  const approvalEventRevision = useRef(0);
  const approvalListRevision = useRef(0);
  const handledTrackRuns = useRef(new Set<string>());
  /** Session whose preferences were last hydrated; prevents re-applying on stream deltas. */
  const hydratedSessionIdRef = useRef<string | null>(null);
  /** True while a session switch is writing restored values, so they are not persisted back. */
  const hydratingSessionRef = useRef(false);
  /** Monotonic id so a stale updateSessionMeta response cannot overwrite newer edits. */
  const preferenceMutationSeqRef = useRef(0);
  /** Monotonic id so rapid engine clicks settle on the last selection, not the last response. */
  const agentSelectionSeqRef = useRef(0);
  /** Last locally applied preferences per session, so switch-back is instant. */
  const localPreferencesRef = useRef(new Map<string, SessionPreferences>());
  const selectedModelsRef = useRef<Partial<Record<AgentId, string>>>(selectedModels);
  const meetingConfigRef = useRef<MeetingConfig>(meetingConfig);

  const wsPath = activeSession?.workspacePath ?? config?.defaultWorkspace ?? '';
  const approvalRules = workspaceApprovalRules?.path === wsPath ? workspaceApprovalRules.rules : EMPTY_APPROVAL_RULES;
  const defaultApprovalMode = config?.approvals?.defaultMode ?? 'workspace';
  const defaultFullAccess = config?.approvals?.desktopFullAccessByDefault === true;
  const [fullAccess, setFullAccess] = useState<{ sessionId: string; workspace: string; enabled: boolean }>();
  const sessionId = activeSession?.id;
  const sessionWorkspace = activeSession?.workspacePath;
  useEffect(() => {
    if (!sessionId || !sessionWorkspace) return;
    let current = true;
    void window.agentHub.getConversationFullAccess(sessionId).then((enabled) => {
      if (current) setFullAccess({ sessionId, workspace: sessionWorkspace, enabled });
    }, () => {});
    return () => { current = false; };
  }, [sessionId, sessionWorkspace]);
  const getApprovalOptions = useCallback((session: ChatSession | null) => {
    const preferences = session ? localPreferencesRef.current.get(session.id) ?? session.preferences : undefined;
    const mode = preferences?.approvalMode ?? defaultApprovalMode;
    const sessionFull = session && fullAccess?.sessionId === session.id && fullAccess.workspace === session.workspacePath && fullAccess.enabled;
    const approvalMode: DesktopApprovalMode = sessionFull || (!preferences?.approvalMode && defaultFullAccess)
      ? 'full-access' : desktopApprovalMode(mode);
    return { approvalMode };
  }, [defaultApprovalMode, defaultFullAccess, fullAccess]);
  const approvalMode: ApprovalMode = chatMode === 'council' || chatMode === 'meeting' ? 'read-only'
    : getApprovalOptions(activeSession).approvalMode;
  const approvalPreferences = activeSession && (localPreferencesRef.current.get(activeSession.id) ?? activeSession.preferences);
  const viewLabel =
    activeView === 'automations'
      ? '定时计划'
      : activeView === 'extensions'
        ? '扩展中心'
        : activeView === 'bots'
          ? 'Bot 远程接入'
          : '';
  const botOnline = botStatus?.telegram.state === 'connected';
  const botError =
    botStatus?.telegram.state === 'error' ||
    Boolean(botStatus?.feishu.lastError) ||
    Boolean(botStatus?.genericWebhook.lastError);

  const flashToast = useCallback((key: string, ...values: unknown[]) => {
    setToast({ key, values });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast(null);
      toastTimer.current = null;
    }, 3200);
  }, []);

  // A notification belongs to the screen where the action happened.
  useEffect(() => { setToast(null); }, [activeView, activeSession?.id]);

  const openSettingsTab = useCallback((tab: SettingsTab = 'general') => {
    setSettingsInitialTab(tab);
    setShowSettings(true);
  }, []);

  const openApprovalModal = useCallback(() => setMinimizedApprovalSession(undefined), []);
  const minimizeApproval = useCallback(() => {
    setMinimizedApprovalSession(activeSessionIdRef.current ?? undefined);
  }, []);

  /** An empty, unsent session that can be recycled instead of piling up tabs. */
  const isUntouchedEmptySession = useCallback((session: ChatSession | null): boolean => {
    if (!session) return false;
    if (session.messages.length > 0) return false;
    if (session.pinned || session.archived) return false;
    if (session.promptQueue?.length) return false;
    if (session.title && session.title !== '新会话') return false;
    const draft = sessionDraftSummaryRef.current[session.id];
    if (draft) {
      if ((draft.text?.trim().length ?? 0) > 0) return false;
      if ((draft.attachmentCount ?? 0) > 0) return false;
    }
    if (composerFileAttachmentsRef.current.length > 0) return false;
    return true;
  }, []);

  /**
   * Delete the previous ephemeral blank session before navigating away. This is
   * deliberately silent: the user only ever sees the session they asked for.
   */
  const recycleEphemeralSession = useCallback(
    async (nextId?: string) => {
      const prev = activeSessionRef.current;
      if (!prev) return;
      if (nextId !== undefined && prev.id === nextId) return;
      if (!ephemeralSessionIdsRef.current.has(prev.id)) return;
      if (!isUntouchedEmptySession(prev)) return;
      ephemeralSessionIdsRef.current.delete(prev.id);
      setSessions((list) => list.filter((session) => session.id !== prev.id));
      try {
        await window.agentHub.deleteSession(prev.id);
      } catch {
        // Silent by design: the next session list refresh reconciles a failure.
      }
    },
    [isUntouchedEmptySession],
  );

  const refreshApprovalLists = useCallback(async (workspacePath: string) => {
    const revision = ++approvalListRevision.current;
    const [rules, audit] = await Promise.allSettled([
      workspacePath ? window.agentHub.listApprovalRules(workspacePath) : Promise.resolve(EMPTY_APPROVAL_RULES),
      window.agentHub.listApprovalAudit(50),
    ]);
    if (revision !== approvalListRevision.current || workspacePath !== wsPathRef.current) return;
    if (rules.status === 'fulfilled') setWorkspaceApprovalRules({ path: workspacePath, rules: rules.value });
    if (audit.status === 'fulfilled') setApprovalAudit(audit.value);
  }, []);

  const resolveApproval = useCallback(async (
    requestId: string,
    decision: ApprovalDecision,
    note?: string,
    options?: ApprovalResolveOptions,
  ) => {
    const result = await window.agentHub.resolveApproval(requestId, decision, note, options);
    if (!result.ok) throw new Error(result.error || '审批提交失败，请重试。');
  }, []);

  const removeApprovalRule = useCallback(async (ruleId: string) => {
    const result = await window.agentHub.removeApprovalRule(ruleId);
    if (!result.ok) throw new Error('无法撤销该审批规则。');
    await refreshApprovalLists(wsPathRef.current);
  }, [refreshApprovalLists]);

  const clearApprovalRules = useCallback(async () => {
    if (!wsPath) return;
    const result = await window.agentHub.clearApprovalRules(wsPath);
    if (!result.ok) throw new Error('无法清空当前工作区的审批规则。');
    await refreshApprovalLists(wsPathRef.current);
  }, [wsPath, refreshApprovalLists]);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('agent-hub-theme', theme);
    void window.agentHub.setThemeOverlay(theme);
  }, [theme]);

  useLayoutEffect(() => {
    activeSessionIdRef.current = activeSession?.id ?? null;
  }, [activeSession?.id]);

  useLayoutEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);

  useLayoutEffect(() => {
    wsPathRef.current = wsPath;
  }, [wsPath]);

  useLayoutEffect(() => {
    selectedModelsRef.current = selectedModels;
  }, [selectedModels]);

  useLayoutEffect(() => {
    meetingConfigRef.current = meetingConfig;
  }, [meetingConfig]);

  useLayoutEffect(() => {
    sessionDraftSummaryRef.current = sessionDraftSummary;
  }, [sessionDraftSummary]);

  useLayoutEffect(() => {
    composerFileAttachmentsRef.current = composerFileAttachments;
  }, [composerFileAttachments]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
    } catch { /* storage disabled */ }
  }, [sidebarWidth]);

  useEffect(() => {
    try {
      // Chat mode / council shape are per-session now; only global UI state and
      // Lead limits stay in localStorage as defaults for brand-new sessions.
      localStorage.setItem('tape.leadMaxRounds', String(leadMaxRounds));
      localStorage.setItem('tape.leadMaxDelegations', String(leadMaxDelegations));
      localStorage.setItem('tape.auxTab', auxTab);
    } catch {
      // ignore storage errors
    }
  }, [leadMaxRounds, leadMaxDelegations, auxTab]);

  /**
   * Restore the session's own habits. Missing fields fall back to the frozen
   * global defaults — never to whatever the previously active session left in
   * React state.
   */
  useLayoutEffect(() => {
    const session = activeSession;
    // Wait for config so `config.defaults` can be used for legacy sessions.
    if (!session || !config) return;
    if (hydratedSessionIdRef.current === session.id) return;
    hydratedSessionIdRef.current = session.id;
    hydratingSessionRef.current = true;

    const defaults = resolveRuntimePreferences(config);
    const preferences =
      localPreferencesRef.current.get(session.id) ?? session.preferences ?? {};
    // Legacy sessions may still store `council`; open them directly in the
    // Meeting UI so the next message flows through Meeting 2.0.
    setChatMode(preferences.chatMode === 'council' ? 'meeting' : preferences.chatMode ?? defaults.chatMode);
    const preferenceMeeting = preferences.meetingConfig ?? (preferences.chatMode === 'council' && preferences.councilParticipants?.length
      ? { members: preferences.councilParticipants }
      : {});
    const hydratedMeetingConfig = normalizeMeetingConfig({
      ...defaults.meetingConfig,
      ...preferenceMeeting,
      roles: {
        ...(defaults.meetingConfig.roles ?? {}),
        ...(preferenceMeeting.roles ?? {}),
      },
    });
    setMeetingConfig(hydratedMeetingConfig);
    meetingConfigRef.current = hydratedMeetingConfig;
    setSelectedModels({ ...(preferences.selectedModels ?? defaults.selectedModels) });
    setCouncilParticipants([
      ...(preferences.councilParticipants ?? defaults.councilParticipants),
    ]);
    setCouncilChair(preferences.councilChair ?? defaults.councilChair);
    setCouncilMaxRounds(preferences.councilMaxRounds ?? defaults.councilMaxRounds);
    setAntiEffort(preferences.antiEffort ?? defaults.antiEffort);
    setCodexReasoningEffort(
      preferences.codexReasoningEffort ?? defaults.codexReasoningEffort,
    );

    // Hydration is synchronous and no effect auto-persists state, so the guard
    // can clear immediately. Clearing it in a rAF would be cancelled by the
    // next streamed message and permanently block preference writes.
    hydratingSessionRef.current = false;
  }, [activeSession, config]);

  /**
   * Apply a user preference change to the live UI, the sidebar cache, and the
   * current session file. Only the active session is ever touched.
   */
  const persistPreferences = useCallback(
    (patch: SessionPreferences) => {
      const session = activeSessionRef.current;
      if (!session || hydratingSessionRef.current) return;
      const sessionId = session.id;
      const seq = ++preferenceMutationSeqRef.current;
      localPreferencesRef.current.set(
        sessionId,
        mergePreferencePatch(
          localPreferencesRef.current.get(sessionId) ?? session.preferences,
          patch,
        ),
      );

      setActiveSession((prev) =>
        prev && prev.id === sessionId
          ? { ...prev, preferences: mergePreferencePatch(prev.preferences, patch) }
          : prev,
      );
      setSessions((prev) =>
        prev.map((summary) =>
          summary.id === sessionId
            ? {
                ...summary,
                preferences: mergePreferencePatch(summary.preferences, patch),
              }
            : summary,
        ),
      );

      void window.agentHub
        .updateSessionMeta(sessionId, { preferences: patch })
        .then((updated) => {
          if (seq !== preferenceMutationSeqRef.current) return;
          if (updated.preferences) {
            localPreferencesRef.current.set(updated.id, updated.preferences);
          }
          if (activeSessionIdRef.current !== updated.id) return;
          setActiveSession((prev) =>
            prev && prev.id === updated.id
              ? { ...prev, preferences: updated.preferences }
              : prev,
          );
          setSessions((prev) =>
            prev.map((summary) =>
              summary.id === updated.id
                ? { ...summary, preferences: updated.preferences }
                : summary,
            ),
          );
        })
        .catch((error) => {
          if (seq !== preferenceMutationSeqRef.current) return;
          flashToast('保存会话偏好失败：{0}', (error as Error).message);
        });
    },
    [flashToast],
  );

  const openWorkbenchTab = useCallback((tab: WorkbenchTab) => {
    setWorkbenchTabs((previous) => previous.some((entry) => entry.id === tab.id) ? previous : [...previous, tab]);
    setWorkbenchActiveId(tab.id);
    setWorkbenchOpen(true);
  }, []);

  /** Opens the unified workbench's context tab, optionally focusing an Inspector sub-tab. */
  const openContextTab = useCallback((tab: AuxTab = 'context') => {
    setAuxTab(tab);
    openWorkbenchTab(CONTEXT_TAB);
  }, [openWorkbenchTab]);

  const openTracks = useCallback(({ sessionId, messageId, activeSubTrackId }: {
    sessionId: string; messageId?: string; activeSubTrackId?: string;
  }) => {
    if (activeSessionIdRef.current !== sessionId) return;
    const id = `tracks:${sessionId}`;
    setWorkbenchTabs((tabs) => {
      const tab = tabs.find((item) => item.id === id);
      if (tab?.kind === 'tracks') {
        return messageId ? tabs.map((item) => item.id === id ? { ...tab, messageId, activeSubTrackId } : item) : tabs;
      }
      return [...tabs, { id, title: '运行轨道', kind: 'tracks', sessionId, messageId, activeSubTrackId }];
    });
    setWorkbenchActiveId(id);
    setWorkbenchOpen(true);
  }, []);

  const selectSubTrack = (tabId: string, messageId: string, activeSubTrackId?: string) => {
    setWorkbenchTabs((tabs) => tabs.map((tab) => tab.id === tabId && tab.kind === 'tracks'
      ? { ...tab, messageId, activeSubTrackId } : tab));
  };

  const detachSubTrack = (messageId: string, trackId: string, trackKind: WorkbenchTrackKind, title: string) => {
    openWorkbenchTab({ kind: 'track', id: `track:${messageId}:${trackId}`, target: trackId, messageId, trackKind, title });
  };

  const suppressActiveTrackRuns = () => {
    if (!activeSession) return;
    for (const message of activeSession.messages) {
      if (message.role !== 'assistant') continue;
      const hasRunningChild = message.subtasks?.some((track) => track.status === 'running')
        || message.councilEntries?.some((track) => track.status === 'running');
      if (hasRunningChild || ((message.mode === 'lead' || message.mode === 'council')
        && (message.status === 'running' || message.status === 'queued'))) {
        handledTrackRuns.current.add(`${activeSession.id}:${message.id}`);
      }
    }
  };

  const hideWorkbench = () => {
    suppressActiveTrackRuns();
    setWorkbenchOpen(false);
    workbenchTriggerRef.current?.focus({ preventScroll: true });
  };

  const closeWorkbenchTabs = (removed: WorkbenchTab[], preferredId?: string) => {
    if (!removed.length) return;
    if (removed.some((tab) => tab.kind === 'tracks')) suppressActiveTrackRuns();
    const removedIds = new Set(removed.map((tab) => tab.id));
    const remaining = workbenchTabs.filter((tab) => !removedIds.has(tab.id));
    setWorkbenchTabs(remaining);
    if (!remaining.length) {
      hideWorkbench();
      setWorkbenchActiveId('');
    } else if (workbenchTab && removedIds.has(workbenchTab.id)) {
      const nextId = preferredId ?? remaining.at(-1)!.id;
      setWorkbenchActiveId(nextId);
      document.getElementById(`workbench-tab-${encodeURIComponent(nextId)}`)?.focus();
    }
  };

  const orderedWorkbenchTabs = [...workbenchTabs.filter((tab) => tab.pinned), ...workbenchTabs.filter((tab) => !tab.pinned)];
  const closeWorkbenchTab = (id: string) => {
    const index = orderedWorkbenchTabs.findIndex((tab) => tab.id === id && !tab.pinned);
    if (index < 0) return;
    closeWorkbenchTabs([orderedWorkbenchTabs[index]], (orderedWorkbenchTabs[index + 1] ?? orderedWorkbenchTabs[index - 1])?.id);
  };

  const reorderWorkbenchTabs = (fromId: string, toId: string) => {
    setWorkbenchTabs((tabs) => {
      const from = tabs.findIndex((tab) => tab.id === fromId);
      const to = tabs.findIndex((tab) => tab.id === toId);
      if (from < 0 || to < 0 || Boolean(tabs[from].pinned) !== Boolean(tabs[to].pinned)) return tabs;
      const next = [...tabs];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  const toggleTapeDeck = () => {
    if (tapeDeckOpen) hideWorkbench();
    else if (activeSession) openTracks({ sessionId: activeSession.id });
  };

  useOverlayLayer(workbenchOpen && Boolean(workbenchTab), 20, hideWorkbench);
  useOverlayLayer(sessionSearchOpen, 40, () => setSessionSearchOpen(false));
  useOverlayLayer(titlebarMenuOpen, 45, () => setTitlebarMenuOpen(false));
  useEffect(() => {
    if (!titlebarMenuOpen) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && titlebarMenuRef.current?.contains(event.target)) return;
      setTitlebarMenuOpen(false);
    };
    window.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => window.removeEventListener('pointerdown', handleOutsidePointerDown, true);
  }, [titlebarMenuOpen]);

  const openTrackDeck = (trackId?: string) => {
    const session = activeSessionRef.current;
    if (!session) return;
    const message = trackId ? session.messages.find((item) => item.role === 'assistant' && (item.id === trackId
      || item.subtasks?.some((track) => track.id === trackId) || item.councilEntries?.some((track) => track.id === trackId))) : undefined;
    if (message && message.mode !== 'lead' && message.mode !== 'council' && message.id === trackId) {
      detachSubTrack(message.id, trackId, 'main', '主轨');
    } else {
      openTracks({ sessionId: session.id, messageId: message?.id, activeSubTrackId: trackId });
    }
  };

  const [requestedDiff, setRequestedDiff] = useState<{ path: string; workspacePath: string }>();
  const openChanges = useCallback((path?: string) => {
    setRequestedDiff(path ? { path, workspacePath: wsPath } : undefined);
    openWorkbenchTab(CHANGES_TAB);
  }, [openWorkbenchTab, wsPath]);
  const openFilePreview = useCallback(
    (nextTarget: string, opts?: { forceWorkbench?: boolean }) => {
      if (!opts?.forceWorkbench && isImageFilePath(nextTarget)) {
        setLightboxState({
          images: [{ path: nextTarget, name: folderBasename(nextTarget) }],
          initialIndex: 0,
        });
        return;
      }
      openWorkbenchTab({
        kind: 'file',
        id: `file:${nextTarget}`,
        target: nextTarget,
        title: folderBasename(nextTarget),
      });
    },
    [openWorkbenchTab],
  );

  const pickComposerAttachments = async (mode: 'any' | 'image' | 'folder') => {
    addComposerAttachments(await window.agentHub.pickComposerAttachments({ mode, workspacePath: wsPath }));
  };

  useLayoutEffect(() => {
    setWorkbenchTabs((previous) => previous.filter((tab) => tab.kind !== 'track' && tab.kind !== 'tracks' && tab.kind !== 'council'));
  }, [activeSession?.id]);

  useEffect(() => {
    setWorkbenchTabs((previous) => previous.filter((tab) => tab.kind !== 'file'));
    setExpandedFolders(new Set());
  }, [wsPath]);

  useEffect(() => {
    if (!activeSession || !config || config.ui?.autoOpenTracks === false) return;
    const pending = activeSession.messages.flatMap((message) => {
      const key = `${activeSession.id}:${message.id}`;
      if (message.role !== 'assistant' || handledTrackRuns.current.has(key)) return [];
      const track = message.subtasks?.find((item) => item.status === 'running')
        ?? message.councilEntries?.find((item) => item.status === 'running');
      return track ? [{ key, messageId: message.id, activeSubTrackId: track.id }] : [];
    });
    const target = pending.at(-1);
    if (!target) return;
    for (const { key } of pending) handledTrackRuns.current.add(key);
    openTracks({ sessionId: activeSession.id, messageId: target.messageId, activeSubTrackId: target.activeSubTrackId });
  }, [activeSession, config, openTracks]);

  const loadSession = useCallback(async (sessionId: string) => {
    setActiveView('chat');
    setSessionSearchOpen(false);
    setUnreadStates((prev) => {
      if (!prev[sessionId]) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    const seq = ++loadSessionSeqRef.current;
    await recycleEphemeralSession(sessionId);
    if (seq !== loadSessionSeqRef.current) return;
    const full = await window.agentHub.getSession(sessionId);
    if (seq !== loadSessionSeqRef.current) return;
    if (full) {
      if (activeSessionIdRef.current !== full.id) setMinimizedApprovalSession(undefined);
      setActiveSession(full);
    }
    const targets = await window.agentHub.getNativeSteerTargets(sessionId).catch(() => []);
    if (seq === loadSessionSeqRef.current) setNativeSteerBySession((items) => ({ ...items, [sessionId]: targets }));
  }, [recycleEphemeralSession]);

  const handleAddFileToChat = useCallback(
    async (filePath: string) => {
      try {
        const items = await window.agentHub.describeDroppedAttachments([filePath]);
        addComposerAttachments(items);
        flashToast('已加入当前对话附件');
      } catch (error) {
        flashToast('加入当前对话附件失败：{0}', (error as Error).message);
      }
    },
    [addComposerAttachments, flashToast],
  );

  const handleInsertIntoDraft = useCallback((text: string, append = true) => {
    setDraftBus({
      id: Date.now(),
      text,
      append,
      sessionId: activeSessionRef.current?.id,
    });
  }, []);

  const handleReferenceSession = useCallback(
    (sessionId: string) => {
      setDraftBus({
        id: Date.now(),
        addReferencedSessionId: sessionId,
        sessionId: activeSessionRef.current?.id,
      });
      flashToast('已将会话加入 @ 引用');
    },
    [flashToast],
  );

  const handleCopySessionDeepLink = useCallback(
    async (_sessionId: string, link: string) => {
      try {
        if (!navigator.clipboard?.writeText) throw new Error('剪贴板不可用');
        await navigator.clipboard.writeText(link);
        flashToast('已复制会话深度链接');
      } catch (error) {
        flashToast('复制会话深度链接失败：{0}', (error as Error).message);
      }
    },
    [flashToast],
  );

  const handleOpenExternalTarget = useCallback(
    (target: string, mode: 'open' | 'reveal' | 'browser') => {
      void window.agentHub
        .openExternalTarget(target, mode, { workspacePath: wsPathRef.current })
        .then((result) => {
          if (!result.ok) flashToast(result.error || '无法打开目标');
        })
        .catch((error: Error) => flashToast('打开目标失败：{0}', error.message));
    },
    [flashToast],
  );

  const handleOpenDeepLink = useCallback(
    async (rawUrl: string) => {
      const parsed = parseTapeDeepLink(rawUrl);
      if (!parsed) {
        flashToast('无法识别的 Tape 深链');
        return;
      }
      if (activeSessionIdRef.current !== parsed.sessionId) {
        await loadSession(parsed.sessionId);
      }
      const messageId = parsed.messageId;
      if (!messageId) return;
      // Drive the timeline reveal through props as well: a target outside the
      // virtual window has no DOM node yet, so the querySelector fallback below
      // alone would miss it.
      setScrollToMessage({ id: messageId, seq: Date.now() });
      requestAnimationFrame(() => {
        const target = document.querySelector<HTMLElement>(`[data-msg-id="${messageId}"]`);
        if (!target) return;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('is-deeplink-highlight');
        window.setTimeout(() => target.classList.remove('is-deeplink-highlight'), 1800);
      });
    },
    [flashToast, loadSession],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (showGettingStarted) return;
      if (approvalOpen || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      if (document.documentElement.dataset.keysOff === 'true' && (event.ctrlKey || event.metaKey)) return;
      if (event.ctrlKey && event.code === 'Backquote' && !showSettings && !commandPaletteOpen) {
        event.preventDefault();
        document.querySelector<HTMLButtonElement>('[data-open-tools]')?.click();
        return;
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') {
        if (showSettings || commandPaletteOpen) return;
        event.preventDefault();
        if (!event.repeat) setSidebarCollapsed((closed) => !closed);
        return;
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
        const nextView = VIEW_SHORTCUTS[event.key];
        if (nextView) {
          if (
            showSettings ||
            commandPaletteOpen ||
            workspacePickerOpen ||
            lightboxState ||
            popoutFileTarget
          ) {
            return;
          }
          event.preventDefault();
          setActiveView(nextView);
          return;
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (showSettings) return;
        event.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        if (commandPaletteOpen || showSettings) return;
        event.preventDefault();
        setSessionSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    approvalOpen,
    commandPaletteOpen,
    showSettings,
    showGettingStarted,
    workspacePickerOpen,
    lightboxState,
    popoutFileTarget,
  ]);

  const gitCountRequest = useRef(0);
  const refreshGitChangedCount = useCallback(async (workspacePath?: string) => {
    const request = ++gitCountRequest.current;
    if (!workspacePath) {
      setChangedFileCount(0);
      return;
    }
    try {
      const snap = await window.agentHub.getGitStatus(workspacePath);
      if (request === gitCountRequest.current) setChangedFileCount(snap.isGitRepo ? snap.files.length : 0);
    } catch {
      // Best-effort badge refresh; keep last known value.
    }
  }, []);

  const discoveryRequest = useRef(0);
  const refreshDiscovery = useCallback(async (workspacePath?: string) => {
    const request = ++discoveryRequest.current;
    try {
      const snapshot = await window.agentHub.discoverExternalTasks(workspacePath);
      if (request === discoveryRequest.current) setDiscovery(snapshot);
    } catch {
      // Auto-discovery is best-effort; keep the previous snapshot on failure.
    }
  }, []);

  const hasWorkspaceSession = Boolean(activeSession?.id);
  useEffect(() => {
    setChangedFileCount(0);
    if (!wsPath || !hasWorkspaceSession) return;
    const refresh = window.setTimeout(() => void refreshGitChangedCount(wsPath), 220);
    return () => {
      window.clearTimeout(refresh);
      gitCountRequest.current++;
    };
  }, [wsPath, hasWorkspaceSession, refreshGitChangedCount]);

  const showExternalTasks = workbenchOpen && workbenchTab?.kind === 'context' && auxTab === 'tasks';
  useEffect(() => {
    if (!wsPath) {
      return;
    }
    if (!showExternalTasks) return;
    setDiscovery(null);
    const scan = window.setTimeout(() => {
      void refreshDiscovery(wsPath);
    }, 220);
    return () => {
      window.clearTimeout(scan);
      discoveryRequest.current++;
    };
  }, [wsPath, showExternalTasks, refreshDiscovery]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const boot = await window.agentHub.getBootstrap();
      if (!mounted) return;
      setConfig(boot.config);
      setSessions(boot.sessions);
      setEngines(boot.engines);
      setJobs(boot.jobs);

      const startupWorkspace = workspaceKey(boot.config.defaultWorkspace);
      const firstInWorkspace = boot.sessions.find(({ workspacePath, archived }) => !archived && workspaceKey(workspacePath) === startupWorkspace);
      if (firstInWorkspace) {
        const first = await window.agentHub.getSession(firstInWorkspace.id);
        if (mounted && first && loadSessionSeqRef.current === 0) setActiveSession(first);
      }
      if (mounted && !boot.config.ui?.setupGuideShown) {
        let legacyGuideShown = false;
        try { legacyGuideShown = Boolean(localStorage.getItem(GETTING_STARTED_KEY)); }
        catch { /* Profile settings are sufficient when browser storage is unavailable. */ }
        await window.agentHub.markSetupGuideShown();
        if (mounted && !boot.sessions.length && !legacyGuideShown) setShowGettingStarted(true);
      }
      setBootstrapError('');
    })().catch((error: unknown) => {
      if (mounted) setBootstrapError(error instanceof Error ? error.message : String(error));
    });
    return () => {
      mounted = false;
    };
  }, [bootstrapAttempt]);

  /** Seeds the NavRail badges once at startup; live updates arrive via onEvent. */
  useEffect(() => {
    let live = true;
    void window.agentHub
      .listSchedules()
      .then((list) => {
        if (live) setEnabledScheduleCount(list.filter((task) => task.enabled).length);
      })
      .catch(() => {});
    void window.agentHub
      .getBotStatus()
      .then((status) => {
        if (live) setBotStatus(status);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const creatingSession = useRef(false);
  const [startingChat, setStartingChat] = useState(false);
  const handleNewSession = useCallback(
    async (targetWorkspace?: string) => {
      setActiveView('chat');
      setSessionSearchOpen(false);
      const current = activeSessionRef.current;
      const ws = targetWorkspace ?? current?.workspacePath ?? config?.defaultWorkspace;
      if (current && isUntouchedEmptySession(current) && current.workspacePath === ws) {
        flashToast('当前已是空白新会话');
        return;
      }
      if (creatingSession.current) return;
      creatingSession.current = true;
      setStartingChat(true);
      const seq = ++loadSessionSeqRef.current;
      try {
        const preferred = config?.defaults?.activeAgent ?? current?.activeAgent ?? 'anti';
        const enabled = engines.filter((entry) => entry.enabled !== false && entry.configured);
        const agent = enabled.find((entry) => entry.agent === preferred)?.agent ?? enabled[0]?.agent ?? preferred;
        const created = await window.agentHub.createSession(ws, agent);
        if (seq === loadSessionSeqRef.current) {
          // Keep the old blank chat usable if creation fails.
          await recycleEphemeralSession(created.id);
          if (seq === loadSessionSeqRef.current) {
            ephemeralSessionIdsRef.current.add(created.id);
            setActiveSession(created);
          }
        }
        setSessions(await window.agentHub.listSessions());
      } finally {
        creatingSession.current = false;
        setStartingChat(false);
      }
    },
    [config, engines, flashToast, isUntouchedEmptySession, recycleEphemeralSession],
  );

  const startChat = useCallback((workspacePath?: string) => {
    void handleNewSession(workspacePath).catch((error) =>
      flashToast(t('无法新建对话', 'Could not start chat') + ' · ' + String(error)));
  }, [handleNewSession, flashToast, t]);

  const handleSelectWorkspace = useCallback(
    async (workspacePath: string) => {
      const session = activeSessionRef.current;
      if (session && session.messages.length === 0) {
        const updated = await window.agentHub.updateSessionMeta(session.id, { workspacePath });
        if (activeSessionIdRef.current === updated.id) setActiveSession(updated);
        setSessions(await window.agentHub.listSessions());
      } else {
        await handleNewSession(workspacePath);
      }
      setConfig(await window.agentHub.getConfig());
    },
    [handleNewSession],
  );

  const closeGettingStarted = () => {
    setShowGettingStarted(false);
  };

  const handleWorkspaceCreated = useCallback(
    async (workspacePath: string) => {
      await handleSelectWorkspace(workspacePath);
      flashToast('已创建并切换到新工作区');
    },
    [handleSelectWorkspace, flashToast],
  );

  const openWorkspacePicker = useCallback((anchorEl?: HTMLElement) => {
    workspaceAnchorRef.current = anchorEl ?? workspaceCrumbRef.current;
    setWorkspacePickerOpen(true);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (approvalOpen || showGettingStarted || document.querySelector('dialog[open]') || document.documentElement.dataset.keysOff === 'true') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        startChat();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [approvalOpen, showGettingStarted, startChat]);

  useEffect(() => {
    let pendingFragments: HubStreamEvent[] = [];
    let fragmentFrame = 0;
    const flushFragments = () => {
      if (fragmentFrame) window.cancelAnimationFrame(fragmentFrame);
      fragmentFrame = 0;
      if (!pendingFragments.length) return;
      const fragments = pendingFragments;
      pendingFragments = [];
      setActiveSession((session) => {
        if (!session) return session;
        const byMessage = new Map<string, HubStreamEvent[]>();
        for (const fragment of fragments) {
          if (fragment.sessionId !== session.id || !fragment.messageId) continue;
          const existing = byMessage.get(fragment.messageId);
          if (existing) existing.push(fragment);
          else byMessage.set(fragment.messageId, [fragment]);
        }
        if (!byMessage.size) return session;
        return { ...session, messages: session.messages.map((message) => {
          const updates = byMessage.get(message.id);
          if (!updates) return message;
          const next = { ...message };
          for (const { type, payload } of updates) {
            const delta = String(payload.delta ?? '');
            const block = payload.block as MessageBlock | undefined;
            if (Array.isArray(payload.blocks) && type === 'message_delta') next.blocks = payload.blocks as MessageBlock[];
            else if (block) next.blocks = upsertById(next.blocks, block);
            if (type === 'message_thinking') next.thinking = (next.thinking ?? '') + delta;
            else {
              next.text = payload.replace ? delta : next.text + delta;
              if (typeof payload.leadRound === 'number') next.leadRound = payload.leadRound;
            }
          }
          return next;
        }) };
      });
    };
    const unsubscribe = window.agentHub.onEvent((event: HubStreamEvent) => {
      if (event.type === 'message_delta' || event.type === 'message_thinking') {
        if (event.sessionId === activeSessionIdRef.current && event.messageId) {
          pendingFragments.push(event);
          if (pendingFragments.length >= 120) flushFragments();
          else if (!fragmentFrame) fragmentFrame = window.requestAnimationFrame(flushFragments);
        }
        return;
      }
      // Apply text before any receipt or status snapshot that may replace it.
      flushFragments();
      if (event.type === 'approval_requested') {
        approvalEventRevision.current += 1;
        const request = event.payload.request as ApprovalRequest;
        setPendingApprovals((items) => items.some((item) => item.id === request.id)
          ? items.map((item) => item.id === request.id ? request : item) : [...items, request]);
        if (!request.aiReview && request.sessionId === activeSessionIdRef.current) setMinimizedApprovalSession(undefined);
      }
      if (event.type === 'approval_resolved') {
        approvalEventRevision.current += 1;
        setPendingApprovals((items) => items.filter((item) => item.id !== event.payload.requestId));
      }
      if (event.type === 'approval_resolved' || event.type === 'approval_outcome') {
        void refreshApprovalLists(wsPathRef.current);
        const message = event.payload.message as ChatMessage | undefined;
        if (message) setActiveSession((prev) => prev?.id === event.sessionId && prev ? {
          ...prev, messages: prev.messages.map((item) => item.id === message.id ? { ...item, approvals: message.approvals } : item),
        } : prev);
      }
      if (event.type === 'engine_status' && Array.isArray(event.payload.engines)) {
        setEngines(event.payload.engines as EngineStatusSnapshot[]);
        const { previousCodexPath, detectedCodexPath } = event.payload;
        if (typeof detectedCodexPath === 'string' && detectedCodexPath) {
          setConfig(current => {
            if (!current || !current.engines.codex.autoDiscover || current.engines.codex.exePath !== previousCodexPath) return current;
            return { ...current, engines: { ...current.engines, codex: { ...current.engines.codex, exePath: detectedCodexPath } } };
          });
        }
      }
      if (event.type === 'session_updated' && Array.isArray(event.payload.sessions)) {
        setSessions(event.payload.sessions as SessionSummary[]);
      }
      if (event.type === 'session_updated' && event.sessionId && Array.isArray(event.payload.nativeSteerTargets)) {
        const targets = event.payload.nativeSteerTargets as NativeSteerTarget[];
        const id = event.sessionId;
        setNativeSteerBySession((items) => {
          if (targets.length) return { ...items, [id]: targets };
          const next = { ...items };
          delete next[id];
          return next;
        });
      }
      if (event.type === 'session_updated' && event.sessionId === activeSessionIdRef.current) {
        const userMessage = event.payload.userMessage as ChatMessage | undefined;
        if (userMessage) setActiveSession((previous) => previous?.id === event.sessionId && previous
          ? { ...previous, messages: upsertById(previous.messages, userMessage) } : previous);
        if (Array.isArray(event.payload.promptQueue)) {
          const promptQueue = event.payload.promptQueue as QueuedPromptItem[];
          setActiveSession((previous) => previous?.id === event.sessionId && previous
            ? { ...previous, promptQueue } : previous);
        }
        if (event.payload.queueError) flashToast('待发消息仍在队列中：{0}', event.payload.queueError);
      }
      if (event.type === 'schedule_updated') {
        if (event.payload.failedSchedule) flashToast(t('定时任务失败 · ','Schedule failed · ') + String(event.payload.failedSchedule));
        // Scheduler saves, toggles and fired tasks can create or rename sessions.
        // Refresh the sidebar and the NavRail badge without blocking the stream.
        void window.agentHub.listSessions().then(setSessions).catch(() => {});
        void window.agentHub
          .listSchedules()
          .then((list) => setEnabledScheduleCount(list.filter((task) => task.enabled).length))
          .catch(() => {});
      }
      if (event.type === 'bot_status') {
        const status = event.payload.status as BotStatusSnapshot | undefined;
        if (status) setBotStatus(status);
      }
      if (event.type === 'message_tool' && event.sessionId && event.messageId) {
        const item = event.payload.item as ToolEventItem | undefined;
        const block = event.payload.block as MessageBlock | undefined;
        if (!item) return;
        setActiveSession((prev) => {
          if (!prev || prev.id !== event.sessionId) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) =>
              m.id === event.messageId ? {
                ...m, toolEvents: upsertById(m.toolEvents, item, Boolean(m.blocks?.some((entry) => entry.id === item.id))).slice(-60),
                ...(block ? { blocks: upsertById(m.blocks, block) } : {}),
              } : m,
            ),
          };
        });
      }
      if (event.type === 'lead_subtask_updated' && event.sessionId && event.messageId) {
        const subtask = event.payload.subtask as LeadSubtask | undefined;
        if (!subtask) return;
        const leadRound =
          typeof event.payload.leadRound === 'number' ? event.payload.leadRound : undefined;
        setActiveSession((prev) => {
          if (!prev || prev.id !== event.sessionId) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) => {
              if (m.id !== event.messageId) return m;
              const existing = m.subtasks ?? [];
              const index = existing.findIndex((item) => item.id === subtask.id);
              const subtasks =
                index >= 0
                  ? existing.map((item, itemIndex) => (itemIndex === index ? subtask : item))
                  : [...existing, subtask];
              return {
                ...m,
                subtasks,
                ...(leadRound !== undefined ? { leadRound } : {}),
              };
            }),
          };
        });
      }
      if (event.type === 'council_entry_updated' && event.sessionId && event.messageId) {
        const entry = event.payload.entry as CouncilEntry | undefined;
        if (!entry) return;
        const councilPhase = event.payload.councilPhase as CouncilPhase | undefined;
        const councilRound =
          typeof event.payload.councilRound === 'number' ? event.payload.councilRound : undefined;
        const councilConverged =
          typeof event.payload.councilConverged === 'boolean'
            ? event.payload.councilConverged
            : undefined;
        setActiveSession((prev) => {
          if (!prev || prev.id !== event.sessionId) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) => {
              if (m.id !== event.messageId) return m;
              const existing = m.councilEntries ?? [];
              const index = existing.findIndex((item) => item.id === entry.id);
              const councilEntries =
                index >= 0
                  ? existing.map((item, itemIndex) => (itemIndex === index ? entry : item))
                  : [...existing, entry];
              return {
                ...m,
                councilEntries,
                ...(councilPhase !== undefined ? { councilPhase } : {}),
                ...(councilRound !== undefined ? { councilRound } : {}),
                ...(councilConverged !== undefined ? { councilConverged } : {}),
              };
            }),
          };
        });
      }
      if (event.type === 'meeting_state' && event.sessionId) {
        const state = event.payload.state as MeetingStateSnapshot | undefined;
        if (state) {
          setMeetingStates((prev) => ({ ...prev, [event.sessionId!]: state }));
        }
      }
      if (event.type === 'session_updated' && typeof event.payload.focusSessionId === 'string') {
        void loadSession(event.payload.focusSessionId);
      }
      if (event.type === 'message_status' && event.sessionId && event.messageId) {
        const updatedMsg = event.payload.message as ChatMessage | undefined;
        const msgStatus = event.payload.status;
        if (
          event.sessionId !== activeSessionIdRef.current &&
          (msgStatus === 'completed' || msgStatus === 'failed' || msgStatus === 'rate_limited')
        ) {
          setUnreadStates((prev) => ({
            ...prev,
            [event.sessionId!]: msgStatus === 'rate_limited' ? 'failed' : msgStatus,
          }));
        }
        setActiveSession((prev) => {
          if (!prev || prev.id !== event.sessionId) return prev;
          return {
            ...prev,
            // Meeting waves create assistant bubbles server-side; upsert so a
            // brand-new message appears immediately and subsequent deltas land.
            messages: updatedMsg ? upsertById(prev.messages, updatedMsg) : prev.messages,
          };
        });
        if (event.sessionId === activeSessionIdRef.current && (
          msgStatus === 'completed' || msgStatus === 'failed' || msgStatus === 'canceled' ||
          msgStatus === 'rate_limited' || msgStatus === 'queued' || msgStatus === 'running')) {
          void window.agentHub.getSession(event.sessionId).then((fresh) => {
            if (fresh && activeSessionIdRef.current === fresh.id) setActiveSession(fresh);
          });
          if (msgStatus !== 'running' && msgStatus !== 'queued') void refreshGitChangedCount(wsPathRef.current);
        }
        void window.agentHub.listJobs(30).then(setJobs);
        void window.agentHub.listSessions().then(setSessions);
      }
    });
    return () => {
      unsubscribe();
      flushFragments();
    };
  }, [flashToast, loadSession, refreshApprovalLists, refreshGitChangedCount]);

  useEffect(() => {
    let live = true;
    const syncApprovals = async () => {
      let revision: number;
      do {
        revision = approvalEventRevision.current;
        const pending = await window.agentHub.listPendingApprovals();
        if (!live) return;
        if (revision === approvalEventRevision.current) setPendingApprovals(pending);
      } while (revision !== approvalEventRevision.current);
    };
    void syncApprovals().catch(() => {});
    void refreshApprovalLists(wsPath);
    return () => { live = false; };
  }, [wsPath, refreshApprovalLists]);

  const activeAgent: AgentId = activeSession?.activeAgent ?? 'anti';
  const activeMeetingState = activeSession ? meetingStates[activeSession.id] ?? null : null;
  const showMeetingHeader =
    chatMode === 'meeting' ||
    activeMeetingState?.status === 'running' ||
    activeMeetingState?.status === 'paused';
  const activeReplyTo = activeSession ? replyToBySession[activeSession.id] ?? null : null;
  const hasMeetingMessages = useMemo(() => activeSession
    ? currentMeetingTopic(activeSession.messages).some((message) => !message.meetingSummary)
    : false, [activeSession?.messages]);
  const anyRunning = useMemo(() => engines.some((e) => e.activeJobs > 0 || e.queuedJobs > 0), [engines]);
  const runningMsgForAgent = useMemo(
    () =>
      activeSession?.messages
        .slice()
        .reverse()
        .find((m) => m.role === 'assistant' && m.agent === activeAgent && m.status === 'running'),
    [activeSession, activeAgent],
  );
  const runningLeadMsg = useMemo(
    () =>
      activeSession?.messages
        .slice()
        .reverse()
        .find((m) => m.role === 'assistant' && m.mode === 'lead' && m.status === 'running'),
    [activeSession],
  );
  const runningCouncilMsg = useMemo(
    () =>
      activeSession?.messages
        .slice()
        .reverse()
        .find((m) => m.role === 'assistant' && m.mode === 'council' && m.status === 'running'),
    [activeSession],
  );

  const anyRunningInSession = Boolean(
    activeSession &&
      (hasLiveSessionWork(activeSession) ||
        activeMeetingState?.status === 'running' ||
        activeMeetingState?.status === 'paused'),
  );

  /** Clicking the icon of the already-open active workbench tab collapses it. */
  const toggleWorkbenchKind = (kind: 'files' | 'changes' | 'context', open: () => void) => {
    if (workbenchOpen && workbenchTab?.kind === kind) {
      hideWorkbench();
      return;
    }
    open();
  };

  const handleDeleteSession = async (id: string) => {
    const target = sessions.find((item) => item.id === id);
    if (!target) return;
    if (target.hasRunning || pendingApprovalSessionCounts.has(id)) {
      flashToast(t('请先停止这个对话中的任务或处理审批', 'Stop the tasks or resolve approvals in this chat first'));
      return;
    }
    const title = target.title || t('未命名会话', 'Untitled chat');
    if (!window.confirm(t(`永久删除「${title}」及其运行记录？如需保留记录，请选择归档。`,
      `Permanently delete “${title}” and its run history? Archive it instead to keep the history.`))) return;
    const seq = loadSessionSeqRef.current;
    try {
      const result = await window.agentHub.deleteSession(id);
      if (!result.ok) {
        flashToast(t('对话已不存在，正在刷新列表', 'Chat no longer exists. Refreshing the list.'));
      }
    } catch (error) {
      flashToast(t('未能删除对话', 'Could not delete chat') + ' · ' + String(error));
      return;
    }
    ephemeralSessionIdsRef.current.delete(id);

    // Drop the deleted session's composer draft from storage, the sidebar
    // summary, and Composer's in-memory draft map.
    const storedDrafts = loadSessionDrafts();
    if (storedDrafts[id]) {
      delete storedDrafts[id];
      saveSessionDrafts(storedDrafts);
    }
    setSessionDraftSummary((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
    setReplyToBySession((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
    setMeetingStates((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
    setDiscardedSessionDraft({ id: Date.now(), sessionId: id });

    const nextList = await window.agentHub.listSessions();
    setSessions(nextList);
    if (activeSessionIdRef.current === id && seq === loadSessionSeqRef.current) {
      const workspace = workspaceKey(wsPath);
      const next = nextList.find((item) => !item.archived && workspaceKey(item.workspacePath) === workspace);
      if (next) await loadSession(next.id);
      else setActiveSession((current) => current?.id === id ? null : current);
    }
  };

  const handleDuplicateSession = async (id: string) => {
    try {
      const copy = await window.agentHub.duplicateSession(id);
      await loadSession(copy.id);
      setSessions(await window.agentHub.listSessions());
      flashToast('已复制会话「{0}」', copy.title);
    } catch (err) {
      flashToast('复制会话失败：{0}', (err as Error).message);
    }
  };

  const handleRenameSession = async (id: string, title: string) => {
    if (!title.trim()) return;
    try {
      const updated = await window.agentHub.updateSessionMeta(id, { title: title.trim() });
      setActiveSession((previous) => previous?.id === id ? { ...previous, title: updated.title } : previous);
      setSessions((previous) => previous.map((session) => session.id === id ? { ...session, title: updated.title } : session));
    } catch (error) {
      flashToast('重命名失败：{0}', (error as Error).message);
    }
  };

  const handleCopySessionMarkdown = async (id: string) => {
    try {
      const result = await window.agentHub.exportSessionMarkdown(id, 'clipboard');
      if (!result.ok) throw new Error('会话不可用');
      flashToast('已复制会话 Markdown');
    } catch (error) {
      flashToast('复制 Markdown 失败：{0}', (error as Error).message);
    }
  };

  const handlePickWorkspace = async () => {
    const folder = await window.agentHub.pickWorkspaceFolder();
    if (!folder) return;
    const session = activeSessionRef.current;
    if (session) {
      const updated = await window.agentHub.updateSessionMeta(session.id, { workspacePath: folder });
      if (activeSessionIdRef.current === updated.id) setActiveSession(updated);
      setSessions(await window.agentHub.listSessions());
    }
    setConfig(await window.agentHub.getConfig());
  };

  const handleSelectAgent = useCallback(async (agent: AgentId) => {
    const session = activeSessionRef.current;
    if (!session) {
      flashToast('请先新建或选择一个会话');
      return;
    }

    const seq = ++agentSelectionSeqRef.current;
    const inCouncil = chatMode === 'council';
    const nextParticipants =
      inCouncil && !councilParticipants.includes(agent)
        ? AGENTS.filter((item) => councilParticipants.includes(item) || item === agent)
        : councilParticipants;
    const agentPatch: SessionPreferences = { activeAgent: agent, leadAgent: agent };
    if (inCouncil) {
      // Clicking an engine during a council run is a real action: make it the
      // chair (and a participant) instead of silently doing nothing.
      agentPatch.councilChair = agent;
      agentPatch.councilParticipants = nextParticipants;
      setCouncilChair(agent);
      setCouncilParticipants(nextParticipants);
    }
    const nextPreferences = mergePreferencePatch(
      localPreferencesRef.current.get(session.id) ?? session.preferences,
      agentPatch,
    );

    // Optimistic first: the sidebar highlight and the composer follow instantly,
    // even when the session-store write is slow.
    localPreferencesRef.current.set(session.id, nextPreferences);
    setActiveSession((prev) =>
      prev && prev.id === session.id
        ? { ...prev, activeAgent: agent, preferences: nextPreferences }
        : prev,
    );
    setSessions((prev) =>
      prev.map((summary) =>
        summary.id === session.id
          ? { ...summary, activeAgent: agent, preferences: nextPreferences }
          : summary,
      ),
    );
    try {
      const updated = await window.agentHub.updateSessionMeta(session.id, {
        activeAgent: agent,
        // Keep the stored lead target aligned with the engine the user selected.
        preferences: agentPatch,
      });
      if (seq !== agentSelectionSeqRef.current) return;
      // Merge against the latest local patch instead of replacing wholesale: a
      // model/effort edit may have landed while this response was in flight.
      const mergedPreferences = mergePreferencePatch(
        localPreferencesRef.current.get(updated.id) ?? updated.preferences,
        agentPatch,
      );
      localPreferencesRef.current.set(updated.id, mergedPreferences);
      setActiveSession((prev) =>
        prev && prev.id === updated.id
          ? { ...prev, activeAgent: updated.activeAgent, preferences: mergedPreferences }
          : prev,
      );
      setSessions((prev) =>
        prev.map((summary) =>
          summary.id === updated.id
            ? { ...summary, activeAgent: updated.activeAgent, preferences: mergedPreferences }
            : summary,
        ),
      );
    } catch (error) {
      if (seq !== agentSelectionSeqRef.current) return;
      flashToast('切换引擎失败：{0}', (error as Error).message);
      try {
        const fresh = await window.agentHub.getSession(session.id);
        if (fresh) {
          localPreferencesRef.current.set(fresh.id, fresh.preferences ?? {});
          setActiveSession((prev) => (prev && prev.id === fresh.id ? fresh : prev));
          setSessions(await window.agentHub.listSessions());
        }
      } catch {
        // Keep the optimistic state; the next session refresh reconciles it.
      }
    }
  }, [chatMode, councilParticipants, councilChair, flashToast]);

  const handleReorderSessions = useCallback(
    async (orderedIds: string[]) => {
      const order = new Map<string, number>();
      orderedIds.forEach((id, index) => order.set(id, index));
      setSessions((previous) => {
        const known = previous
          .filter((summary) => order.has(summary.id))
          .sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0));
        return [...known, ...previous.filter((summary) => !order.has(summary.id))];
      });
      try {
        setSessions(await window.agentHub.reorderSessions(orderedIds));
      } catch (error) {
        flashToast('保存会话顺序失败：{0}', (error as Error).message);
        try {
          setSessions(await window.agentHub.listSessions());
        } catch {
          // The optimistic order is still the best local guess.
        }
      }
    },
    [flashToast],
  );

  const handleExportSessionMarkdown = useCallback(
    async (sessionId: string) => {
      try {
        const result = await window.agentHub.exportSessionMarkdown(sessionId);
        if (result.canceled) return;
        if (result.ok && result.filePath) {
          flashToast('已导出 Markdown：{0}', result.filePath);
        } else {
          flashToast('导出 Markdown 失败');
        }
      } catch (error) {
        flashToast('导出 Markdown 失败：{0}', (error as Error).message);
      }
    },
    [flashToast],
  );

  const handleOpenWorkspaceFolder = useCallback(
    async (dir: string) => {
      if (!dir) return;
      try {
        const result = await window.agentHub.openExternalTarget(dir, 'open');
        if (!result.ok) flashToast(result.error || '无法打开工作区目录');
      } catch (error) {
        flashToast('打开工作区目录失败：{0}', (error as Error).message);
      }
    },
    [flashToast],
  );

  const handleResetSessionContext = useCallback(
    async (sessionId: string) => {
      const summary = sessions.find((item) => item.id === sessionId);
      const agent = summary?.activeAgent ?? activeSessionRef.current?.activeAgent ?? 'anti';
      try {
        const updated = await window.agentHub.resetEngineSession(sessionId, agent);
        if (activeSessionIdRef.current === sessionId) setActiveSession(updated);
        setSessions(await window.agentHub.listSessions());
        flashToast('已重置 {0} 的原生线程上下文', AGENT_META[agent].short);
      } catch (error) {
        flashToast('重置上下文失败：{0}', (error as Error).message);
      }
    },
    [sessions, flashToast],
  );

  const handleResetEngineSession = async (agent: AgentId) => {
    if (!activeSession) return;
    const updated = await window.agentHub.resetEngineSession(activeSession.id, agent);
    setActiveSession((current) => current?.id === updated.id ? updated : current);
  };

  const handleCompactEngineThread = useCallback(
    async (agent: AgentId) => {
      if (!activeSession) return;
      try {
        const res = await window.agentHub.compactEngineThread(activeSession.id, agent);
        setActiveSession((current) => current?.id === res.session.id ? res.session : current);
        setSessions(await window.agentHub.listSessions());
        flashToast('已为 {0} 压缩上下文并切换新原生线程', AGENT_META[agent].short);
      } catch (err) {
        flashToast('压缩续聊失败：{0}', (err as Error).message);
      }
    },
    [activeSession, flashToast],
  );

  const handleHandoffDraft = (targetAgent: AgentId, context: string, label = '继续') => {
    const sessionId = activeSessionRef.current?.id;
    setDraftBus({ id: Date.now(), handoff: { agent: targetAgent, context, label }, sessionId });
    if (chatMode !== 'council') void handleSelectAgent(targetAgent);
  };

  const handleChangeChatMode = useCallback(
    (next: ChatMode) => {
      const mode = next === 'council' ? 'meeting' : next;
      setChatMode(mode);
      persistPreferences({ chatMode: mode });
    },
    [persistPreferences],
  );

  const handleChangeMeetingConfig = useCallback(
    (patch: Partial<MeetingConfig>) => {
      const next = normalizeMeetingConfig({ ...meetingConfigRef.current, ...patch });
      meetingConfigRef.current = next;
      setMeetingConfig(next);
      persistPreferences({ meetingConfig: next });
    },
    [persistPreferences],
  );

  const handleSessionDraftsChange = useCallback((drafts: Record<string, SessionDraft>) => {
    setSessionDraftSummary(summarizeSessionDrafts(drafts));
  }, []);

  const handleQuoteReply = useCallback((message: ChatMessage) => {
    const session = activeSessionRef.current;
    if (!session) return;
    const excerpt = message.text.replace(/\s+/g, ' ').trim().slice(0, 160);
    const reply: SessionDraftReply = {
      messageId: message.id,
      author:
        message.role === 'user'
          ? '你'
          : message.agent
            ? AGENT_META[message.agent].short
            : '会议',
      excerpt,
      ...(message.role === 'assistant' && message.agent ? { agent: message.agent } : {}),
    };
    setReplyToBySession((previous) => ({ ...previous, [session.id]: reply }));
  }, []);

  const handleClearReplyTo = useCallback(() => {
    const sessionId = activeSessionRef.current?.id;
    if (!sessionId) return;
    setReplyToBySession((previous) => {
      if (!(sessionId in previous)) return previous;
      const next = { ...previous };
      delete next[sessionId];
      return next;
    });
  }, []);

  const handleAuthorizeFullAccess = async (authorization?: string) => {
    const session = activeSessionRef.current;
    if (!session) throw new Error(t('会话已关闭', 'This chat has closed'));
    const { approvedCount } = await window.agentHub.setConversationFullAccess(session.id, true, authorization);
    if (activeSessionRef.current?.id === session.id && activeSessionRef.current.workspacePath === session.workspacePath) {
      setFullAccess({ sessionId: session.id, workspace: session.workspacePath, enabled: true });
    }
    flashToast(approvedCount
      ? t(`本对话已启用完全权限，已放行 ${approvedCount} 项待审批操作`, `Full access enabled. Approved ${approvedCount} pending actions.`)
      : t('已为本对话启用完全权限', 'Full access enabled for this chat'));
  };
  const handleChangeApprovalMode = async (mode: DesktopApprovalMode) => {
    if (mode === 'full-access') return handleAuthorizeFullAccess();
    const session = activeSessionRef.current;
    if (!session) return;
    await window.agentHub.setConversationFullAccess(session.id, false);
    if (activeSessionRef.current?.id !== session.id || activeSessionRef.current.workspacePath !== session.workspacePath) return;
    setFullAccess({ sessionId: session.id, workspace: session.workspacePath, enabled: false });
    persistPreferences({ approvalMode: mode, antiMode: undefined, codexSandbox: undefined });
  };

  const handleSelectModel = useCallback(
    (agent: AgentId, model: string) => {
      const next: Partial<Record<AgentId, string>> = { ...selectedModelsRef.current };
      // The patch carries an empty string to delete the stored engine model;
      // the live UI state stores only real selections.
      const patchModels: Partial<Record<AgentId, string>> = { ...next };
      if (model) next[agent] = model;
      else delete next[agent];
      if (model) patchModels[agent] = model;
      else patchModels[agent] = '';
      selectedModelsRef.current = next;
      setSelectedModels(next);
      persistPreferences({ selectedModels: patchModels });
    },
    [persistPreferences],
  );

  const handleChangeAntiEffort = useCallback(
    (next: ReasoningEffort) => {
      setAntiEffort(next);
      persistPreferences({ antiEffort: next });
    },
    [persistPreferences],
  );

  const handleChangeCodexReasoningEffort = useCallback(
    (next: RuntimeSessionPreferences['codexReasoningEffort']) => {
      setCodexReasoningEffort(next);
      persistPreferences({ codexReasoningEffort: next });
    },
    [persistPreferences],
  );

  const handleSend = async (opts: {
    clientRequestId?: string;
    agent: AgentId;
    prompt: string;
    approvalMode?: DesktopApprovalMode;
    model?: string;
    aiReviewer?: TaskReviewEngine;
    antiEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    codexReasoningEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh';
    attachments?: ImageAttachment[];
    fileAttachments?: ComposerAttachment[];
    referencedSessionIds?: string[];
  }) => {
    if (!activeSession) return false;
    const res = await window.agentHub.sendMessage({
      sessionId: activeSession.id,
      clientRequestId: opts.clientRequestId,
      agent: opts.agent,
      prompt: opts.prompt,
      model: opts.model,
      approvalMode: opts.approvalMode ?? getApprovalOptions(activeSession).approvalMode,
      aiReviewer: opts.aiReviewer,
      antiEffort: opts.antiEffort,
      codexReasoningEffort: opts.codexReasoningEffort,
      attachments: opts.attachments,
      fileAttachments: opts.fileAttachments,
      referencedSessionIds: opts.referencedSessionIds,
    });
    refreshAfterSend(res.session);
    return true;
  };

  const handleSendLead = async (opts: {
    clientRequestId?: string;
    leadAgent: AgentId;
    prompt: string;
    approvalMode?: DesktopApprovalMode;
    parentRunId?: string;
    model?: string;
    models: Partial<Record<AgentId, string>>;
    aiReviewer?: TaskReviewEngine;
    leadWorkerRouting?: LeadWorkerRouting;
    maxRounds: number;
    maxDelegations: number;
    antiEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    codexReasoningEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh';
    attachments?: ImageAttachment[];
    fileAttachments?: ComposerAttachment[];
    referencedSessionIds?: string[];
  }) => {
    if (!activeSession) return false;
    handleChangeChatMode('lead');
    const res = await window.agentHub.sendLeadTask({
      sessionId: activeSession.id,
      clientRequestId: opts.clientRequestId,
      leadAgent: opts.leadAgent,
      prompt: opts.prompt,
      parentRunId: opts.parentRunId,
      model: opts.model,
      models: opts.models,
      leadWorkerRouting: opts.leadWorkerRouting,
      maxRounds: opts.maxRounds,
      maxDelegations: opts.maxDelegations,
      approvalMode: opts.approvalMode ?? getApprovalOptions(activeSession).approvalMode,
      aiReviewer: opts.aiReviewer,
      antiEffort: opts.antiEffort,
      codexReasoningEffort: opts.codexReasoningEffort,
      attachments: opts.attachments,
      fileAttachments: opts.fileAttachments,
      referencedSessionIds: opts.referencedSessionIds,
    });
    refreshAfterSend(res.session);
    return true;
  };

  const handleSendCouncil = async (opts: {
    clientRequestId?: string;
    prompt: string;
    participants: AgentId[];
    chairAgent: AgentId;
    maxRounds: number;
    models: Partial<Record<AgentId, string>>;
    antiEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    codexReasoningEffort?: '' | 'low' | 'medium' | 'high' | 'xhigh';
    attachments?: ImageAttachment[];
    fileAttachments?: ComposerAttachment[];
    referencedSessionIds?: string[];
  }) => {
    if (!activeSession) return false;
    handleChangeChatMode('council');
    const res = await window.agentHub.sendCouncilTask({
      sessionId: activeSession.id,
      clientRequestId: opts.clientRequestId,
      prompt: opts.prompt,
      participants: opts.participants,
      chairAgent: opts.chairAgent,
      maxRounds: opts.maxRounds,
      models: opts.models,
      ...getApprovalOptions(activeSession),
      antiEffort: opts.antiEffort,
      codexReasoningEffort: opts.codexReasoningEffort,
      attachments: opts.attachments,
      fileAttachments: opts.fileAttachments,
      referencedSessionIds: opts.referencedSessionIds,
    });
    refreshAfterSend(res.session);
    return true;
  };

  function refreshAfterSend(session: ChatSession) {
    ephemeralSessionIdsRef.current.delete(session.id);
    setActiveSession((current) => current?.id === session.id ? session : current);
    void Promise.all([window.agentHub.listJobs(30), window.agentHub.listSessions()]).then(([jobs, sessions]) => {
      setJobs(jobs);
      setSessions(sessions);
    }).catch((error: Error) => flashToast('消息已发送，刷新列表失败：{0}', error.message));
  }

  const handleTogglePin = useCallback(
    async (id: string, pinned: boolean) => {
      const updated = await window.agentHub.updateSessionMeta(id, { pinned });
      setActiveSession((current) => current?.id === id ? { ...current, archived: updated.archived, pinned: updated.pinned } : current);
      setSessions(await window.agentHub.listSessions());
      flashToast(pinned ? '已置顶会话' : '已取消置顶');
    },
    [flashToast],
  );

  const handleToggleArchive = useCallback(
    async (id: string, archived: boolean) => {
      const updated = await window.agentHub.updateSessionMeta(id, { archived });
      setActiveSession((current) => current?.id === id ? { ...current, archived: updated.archived, pinned: updated.pinned } : current);
      setSessions(await window.agentHub.listSessions());
      flashToast(archived ? '会话已归档' : '已从归档恢复');
    },
    [flashToast],
  );

  const handleMemorySuggestion = useCallback(
    async (messageId: string, suggestionId: string, accept: boolean) => {
      if (!activeSession) return;
      const res = await window.agentHub.dismissMemorySuggestion(
        activeSession.id,
        messageId,
        suggestionId,
        accept,
      );
      setActiveSession((current) => current?.id === res.session.id ? res.session : current);
      flashToast(accept ? '已写入工作区项目记忆（.tape/memory.md）' : '已忽略记忆建议');
    },
    [activeSession, flashToast],
  );

  const handleStructuredCouncilHandoff = useCallback(
    async (opts: { targetAgent: AgentId; prompt: string; parentRunId?: string }) => {
      if (!activeSession) return;
      await handleSelectAgent(opts.targetAgent);
      handleChangeChatMode('lead');
      const res = await window.agentHub.sendLeadTask({
        sessionId: activeSession.id,
        leadAgent: opts.targetAgent,
        ...getApprovalOptions(activeSession),
        prompt: opts.prompt,
        parentRunId: opts.parentRunId,
        maxRounds: leadMaxRounds,
        maxDelegations: leadMaxDelegations,
        models: selectedModels,
        model: selectedModels[opts.targetAgent] || undefined,
      });
      setActiveSession((current) => current?.id === res.session.id ? res.session : current);
      setJobs(await window.agentHub.listJobs(30));
      setSessions(await window.agentHub.listSessions());
      flashToast('已结构化移交至 {0} 统筹执行', AGENT_META[opts.targetAgent].short);
    },
    [activeSession, handleSelectAgent, getApprovalOptions, leadMaxRounds, leadMaxDelegations, selectedModels, flashToast],
  );

  const handleCancelCouncilRun = useCallback(async (messageId: string) => {
    await window.agentHub.cancelCouncilRun(messageId);
    setJobs(await window.agentHub.listJobs(30));
  }, []);

  const handlePromoteVerdictToLead = useCallback(
    (verdictText: string) => {
      const trimmed = verdictText.trim();
      if (!trimmed) return;
      const promptPrefix = '请作为统筹落地以下议会结论';
      const prompt = trimmed.startsWith(promptPrefix)
        ? trimmed
        : `${promptPrefix}，先拆解为可执行任务，再汇总验收：\n\n${trimmed}`;
      const sessionId = activeSessionRef.current?.id;
      handleChangeChatMode('lead');
      setDraftBus({ id: Date.now(), sessionId, handoff: {
        agent: activeSessionRef.current?.activeAgent ?? 'anti', label: '实施', context: prompt,
      } });
      flashToast('议会结论已附到统筹草稿');
    },
    [flashToast, handleChangeChatMode],
  );

  const handleSendMeeting = useCallback(
    async (opts: Omit<SendMeetingOptions, 'sessionId'>): Promise<boolean> => {
      const session = activeSessionRef.current;
      if (!session) return false;
      const res = await window.agentHub.sendMeetingMessage({
        ...opts,
        sessionId: session.id,
        ...getApprovalOptions(session),
        // When the caller supplies resolved models, an omitted effort is
        // intentional (e.g. an Antigravity `-high` variant); never re-add one.
        antiEffort:
          opts.antiEffort ??
          (opts.models ? undefined : resolveAntiEffort(selectedModelsRef.current, antiEffort)),
        codexReasoningEffort: opts.codexReasoningEffort ?? (codexReasoningEffort || undefined),
      });
      refreshAfterSend(res.session);
      return true;
    },
    [antiEffort, codexReasoningEffort, getApprovalOptions],
  );

  const handleContinueMeetingRound = useCallback(async (): Promise<boolean> => {
    const session = activeSessionRef.current;
    if (!session) return false;
    const config = meetingConfigRef.current;
    const res = await window.agentHub.continueMeetingRound({
      sessionId: session.id,
      members: config.members,
      host: config.host,
      pacing: config.pacing,
      autoMaxTurns: config.autoMaxTurns,
      conciseMode: config.conciseMode,
      roles: config.roles,
      models: selectedModelsRef.current,
      ...getApprovalOptions(session),
      antiEffort: resolveAntiEffort(selectedModelsRef.current, antiEffort),
      codexReasoningEffort: codexReasoningEffort || undefined,
    });
    refreshAfterSend(res.session);
    return true;
  }, [antiEffort, codexReasoningEffort, getApprovalOptions]);

  const handlePauseMeeting = useCallback(() => {
    const session = activeSessionRef.current;
    if (!session) return;
    void window.agentHub
      .pauseMeetingRun(session.id)
      .catch((error: Error) => flashToast('暂停会议失败：{0}', error.message));
  }, [flashToast]);

  const handleResumeMeeting = useCallback(() => {
    const session = activeSessionRef.current;
    if (!session) return;
    void window.agentHub
      .resumeMeetingRun(session.id)
      .catch((error: Error) => flashToast('恢复会议失败：{0}', error.message));
  }, [flashToast]);

  const handleCancelMeeting = useCallback(() => {
    const session = activeSessionRef.current;
    if (!session) return;
    void window.agentHub
      .cancelMeetingRun(session.id)
      .then(async (result) => {
        if (result.canceled) {
          setJobs(await window.agentHub.listJobs(30));
          flashToast('已停止本轮会议讨论');
        }
      })
      .catch((error: Error) => flashToast('停止会议失败：{0}', error.message));
  }, [flashToast]);

  const handleSummarizeMeeting = useCallback(async () => {
    const session = activeSessionRef.current;
    if (!session) return;
    try {
      const res = await window.agentHub.summarizeMeeting({
        sessionId: session.id,
        models: selectedModelsRef.current,
        antiEffort: resolveAntiEffort(selectedModelsRef.current, antiEffort),
        codexReasoningEffort: codexReasoningEffort || undefined,
      });
      setActiveSession((previous) =>
        previous?.id === res.session.id ? res.session : previous,
      );
      setJobs(await window.agentHub.listJobs(30));
      setSessions(await window.agentHub.listSessions());
      flashToast('已开始整理会议纪要');
    } catch (error) {
      flashToast('整理会议纪要失败：{0}', (error as Error).message);
    }
  }, [antiEffort, codexReasoningEffort, flashToast]);

  const handleInsertMeetingDivider = useCallback(async () => {
    const session = activeSessionRef.current;
    if (!session) return;
    try {
      const updated = await window.agentHub.insertMeetingDivider(session.id);
      setActiveSession((previous) => (previous?.id === updated.id ? updated : previous));
      flashToast('已插入新议题分隔线');
    } catch (error) {
      flashToast('插入议题失败：{0}', (error as Error).message);
    }
  }, [flashToast]);

  const handlePromoteMeetingToLead = useCallback(
    (message?: ChatMessage) => {
      const session = activeSessionRef.current;
      if (!session) return;
      let source = message?.text.trim() ?? '';
      if (!source) {
        const topic = currentMeetingTopic(session.messages);
        const latestSummary = [...topic].reverse().find((item) => item.meetingSummary);
        const next = latestSummary ? topic.indexOf(latestSummary) + 1 : 0;
        const recent = topic.slice(next).slice(-6)
          .map(
            (item) =>
              `【${
                item.role === 'user'
                  ? '我'
                  : item.agent
                    ? AGENT_META[item.agent].short
                    : '会议'
              }】${item.text.trim()}`,
          )
          .join('\n\n');
        source = [latestSummary?.text.trim(), recent].filter(Boolean).join('\n\n');
      }
      if (!source) {
        flashToast('还没有可转交统筹的会议内容');
        return;
      }
      const promptPrefix = '请作为统筹落地以下会议结论';
      const prompt = source.startsWith(promptPrefix)
        ? source
        : `${promptPrefix}，先拆解为可执行任务，再汇总验收：\n\n${source}`;
      handleChangeChatMode('lead');
      setDraftBus({ id: Date.now(), sessionId: session.id, handoff: {
        agent: session.activeAgent, label: '实施', context: prompt,
      } });
      flashToast('会议内容已附到统筹草稿');
    },
    [flashToast, handleChangeChatMode],
  );

  const handlePinMeetingDecision = useCallback(
    async (text: string) => {
      const session = activeSessionRef.current;
      const decision = text.trim();
      if (!session || !decision) return;
      try {
        const updated = await window.agentHub.updateSessionBlackboard(session.id, {
          addDecision: decision,
        });
        setActiveSession((previous) => (previous?.id === updated.id ? updated : previous));
        flashToast('已写入会话黑板固定决策');
      } catch (error) {
        flashToast('写入黑板决策失败：{0}', (error as Error).message);
      }
    },
    [flashToast],
  );

  const mutateQueue = useCallback((sessionId: string, update: (queue: QueuedPromptItem[]) => QueuedPromptItem[]) => {
    const pending = queueWrites.current.get(sessionId) ?? Promise.resolve();
    const write = pending.catch(() => undefined).then(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const session = await window.agentHub.getSession(sessionId);
        if (!session) throw new Error('会话已关闭');
        const queue = session.promptQueue ?? [];
        try {
          const updated = await window.agentHub.updateSessionQueue(sessionId, update(queue), queue);
          setActiveSession((previous) => previous?.id === sessionId ? { ...previous, promptQueue: updated.promptQueue } : previous);
          return;
        } catch (error) {
          if (attempt === 2 || !(error instanceof Error) || !error.message.includes('QUEUE_CHANGED')) throw error;
        }
      }
    });
    queueWrites.current.set(sessionId, write);
    const release = () => { if (queueWrites.current.get(sessionId) === write) queueWrites.current.delete(sessionId); };
    void write.then(release, release);
    return write;
  }, []);

  const handleQueuePrompt = useCallback(async (draft: Omit<QueuedPromptItem, 'id' | 'createdAt'>) => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || !draft.text.trim()) return false;
    try {
      const assistants = activeSessionRef.current?.messages.filter((message) => message.role === 'assistant') ?? [];
      const afterMessageId = assistants.slice().reverse().find((message) =>
        message.status === 'running' || message.status === 'queued')?.id ?? (draft.mode === 'meeting' ? assistants.at(-1)?.id : undefined);
      const item = { ...draft, afterMessageId, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      await mutateQueue(sessionId, (queue) => [...queue, item]);
      return true;
    } catch (error) {
      flashToast('保存待发消息失败：{0}', (error as Error).message);
      return false;
    }
  }, [mutateQueue, flashToast]);

  const handleRemoveQueuedPrompt = useCallback((id: string) => {
    const sessionId = activeSessionIdRef.current;
    if (sessionId) void mutateQueue(sessionId, (queue) => queue.filter((item) => item.id !== id))
      .catch((error) => flashToast('移除待发消息失败：{0}', (error as Error).message));
  }, [mutateQueue, flashToast]);

  const handleEditQueuedPrompt = (id: string, text: string) => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) return Promise.resolve();
    return mutateQueue(sessionId, (queue) => queue.map((item) => item.id === id ? { ...item, text } : item));
  };
  const handleMoveQueuedPrompt = (id: string, delta: number) => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) return Promise.resolve();
    return mutateQueue(sessionId, (queue) => {
      const index = queue.findIndex((item) => item.id === id);
      const nextIndex = index + delta;
      if (index < 0 || nextIndex < 0 || nextIndex >= queue.length) return queue;
      const next = [...queue];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
  };

  const handleToggleCouncilParticipant = useCallback(
    (agent: AgentId) => {
      const current = councilParticipants;
      let next: AgentId[];
      if (current.includes(agent)) {
        if (current.length <= 2) return;
        next = current.filter((item) => item !== agent);
      } else {
        next = AGENTS.filter((item) => current.includes(item) || item === agent);
      }
      setCouncilParticipants(next);
      persistPreferences({ councilParticipants: next });
    },
    [councilParticipants, persistPreferences],
  );

  const handleChangeCouncilChair = useCallback(
    (agent: AgentId) => {
      const nextParticipants = councilParticipants.includes(agent)
        ? councilParticipants
        : AGENTS.filter((item) => councilParticipants.includes(item) || item === agent);
      setCouncilChair(agent);
      setCouncilParticipants(nextParticipants);
      persistPreferences({
        councilChair: agent,
        councilParticipants: nextParticipants,
      });
    },
    [councilParticipants, persistPreferences],
  );

  const handleChangeCouncilMaxRounds = useCallback(
    (rounds: number) => {
      setCouncilMaxRounds(rounds);
      persistPreferences({ councilMaxRounds: rounds });
    },
    [persistPreferences],
  );

  const handleRefreshAllQuotasAndModels = useCallback(async () => {
    if (quotaRefreshInFlightRef.current) return;
    quotaRefreshInFlightRef.current = true;
    setRefreshingQuotas(true);
    try {
      const next = await window.agentHub.refreshAllQuotasAndModels();
      setEngines(next);
      lastQuotaRefreshMsRef.current = Date.now();
    } catch {
      // Keep the last known quotas when a refresh fails.
    } finally {
      quotaRefreshInFlightRef.current = false;
      setRefreshingQuotas(false);
    }
  }, []);

  // One refresh per deadline, even when an offline provider repeats an expired snapshot.
  useEffect(() => {
    if (refreshingQuotas) return;
    const deadline = nextRefreshDeadline(engines, handledReset.current);
    if (!Number.isFinite(deadline)) return;
    let timer: number | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (document.visibilityState !== 'visible') return;
      const delay = deadline + 500 - Date.now();
      if (delay > 0) {
        timer = window.setTimeout(schedule, Math.min(delay, 2_000_000_000));
      } else if (!quotaRefreshInFlightRef.current) {
        handledReset.current = Date.now();
        void handleRefreshAllQuotasAndModels();
      }
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [engines, refreshingQuotas, handleRefreshAllQuotasAndModels]);

  // Keep quota/model data warm: poll while visible, and refresh on return to
  // the foreground when the last update is more than a minute old.
  useEffect(() => {
    const refreshIfStale = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastQuotaRefreshMsRef.current < 60_000) return;
      void handleRefreshAllQuotasAndModels();
    };
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void handleRefreshAllQuotasAndModels();
      }
    }, 300_000);
    window.addEventListener('focus', refreshIfStale);
    document.addEventListener('visibilitychange', refreshIfStale);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshIfStale);
      document.removeEventListener('visibilitychange', refreshIfStale);
    };
  }, [handleRefreshAllQuotasAndModels]);

  const handleRefreshDiscovery = useCallback(() => {
    void refreshDiscovery(wsPath || undefined);
  }, [refreshDiscovery, wsPath]);

  const handlePruneWorkspaceMemory = useCallback(async () => {
    const workspace = wsPathRef.current;
    if (!workspace) {
      flashToast('请先选择工作区，再清理项目记忆');
      return;
    }
    const result = await window.agentHub.pruneWorkspaceMemory(workspace);
    if (result.removedCount > 0) {
      flashToast('已清理 {0} 条冗余项目记忆，保留 {1} 条', result.removedCount, result.keptCount);
    } else flashToast('项目记忆已足够精简，保留 {0} 条', result.keptCount);
  }, [flashToast]);

  const handleImportTaskToComposer = useCallback(
    (task: ExternalTaskItem, asLead: boolean) => {
      const lines = [
        `任务板任务：${task.id}`,
        `标题：${task.title}`,
        `状态：${task.status}`,
        `负责人：${task.owner || '未指派'}`,
      ];
      if (task.acceptance) lines.push(`验收标准：${task.acceptance}`);
      if (task.note) lines.push(`任务备注：${task.note}`);
      if (task.artifacts && task.artifacts.length > 0) {
        lines.push(`相关文件：\n${task.artifacts.map((file) => `- ${file}`).join('\n')}`);
      }
      lines.push(
        asLead
          ? '请作为统筹先核对上述任务上下文，再拆解并派发给合适的引擎执行，最后汇总结果。'
          : '请在当前工作区完成上述任务，并先核对相关文件与验收标准。',
      );
      const sessionId = activeSessionRef.current?.id;
      handleChangeChatMode(asLead ? 'lead' : 'direct');
      setDraftBus({ id: Date.now(), text: lines.join('\n\n'), sessionId, append: true });
      flashToast(asLead ? '任务已填入统筹输入框，请确认后发送' : '任务已填入输入框，请确认后发送');
    },
    [flashToast, handleChangeChatMode],
  );

  const handleAttachExternalThread = useCallback(async (thread: ExternalAgentThread) => {
      const agentLabel = AGENT_META[thread.agent].short;
    if (!window.confirm(t(`将「${thread.title}」复制到 ${wsPath}？`, `Copy “${thread.title}” to ${wsPath}?`))) return;
      try {
        const updated = await window.agentHub.importExternalSession(
        thread.agent, thread.id, wsPath, { title: thread.title, destination: 'tape-workspace' },
        );
        await loadSession(updated.id);
        setSessions(await window.agentHub.listSessions());
        flashToast(t(`已复制 ${agentLabel} 对话「${updated.title}」`, `Copied ${agentLabel} chat “${updated.title}”`));
      } catch (err) {
        flashToast(t(`导入外部对话失败：${(err as Error).message}`, `Chat import failed: ${(err as Error).message}`));
      }
    },
    [flashToast, loadSession, t, wsPath],
  );

  const handleCancelLeadRun = useCallback(async (messageId: string) => {
    await window.agentHub.cancelLeadRun(messageId);
    setJobs(await window.agentHub.listJobs(30));
  }, []);

  const handleRetryLeadSubtask = useCallback(
    async (messageId: string, subtaskId: string, routing?: TaskWorkerRoute) => {
      if (!activeSession) return;
      const sequence = loadSessionSeqRef.current;
      try {
        const updated = await window.agentHub.retryLeadSubtask(
          activeSession.id,
          messageId,
          subtaskId,
          routing,
        );
        if (activeSessionIdRef.current === activeSession.id && sequence === loadSessionSeqRef.current) await loadSession(updated.id);
        setSessions(await window.agentHub.listSessions());
        flashToast(t('正在重试子任务', 'Retrying the subtask'));
      } catch (err) {
        flashToast('重试子任务失败：{0}', (err as Error).message);
      }
    },
    [activeSession, flashToast, loadSession, t],
  );

  const handleRetryCouncilEntry = useCallback(
    async (messageId: string, entryId: string, mode: 'original' | 'current') => {
      if (!activeSession) return;
      const sequence = loadSessionSeqRef.current;
      try {
        const updated = await window.agentHub.retryCouncilEntry(
          activeSession.id,
          messageId,
          entryId,
          mode,
        );
        if (activeSessionIdRef.current === activeSession.id && sequence === loadSessionSeqRef.current) await loadSession(updated.id);
        setSessions(await window.agentHub.listSessions());
        flashToast(t('正在重试参会轨道', 'Retrying the council track'));
      } catch (err) {
        flashToast('重试参会轨道失败：{0}', (err as Error).message);
      }
    },
    [activeSession, flashToast, loadSession, t],
  );

  const replaySessionRef = useRef<string | undefined>(undefined);
  const handleEditResend = async (messageIndex: number, newText: string, target?: AgentId, previous?: ChatMessage) => {
    const session = activeSessionRef.current;
    const original = session?.messages[messageIndex];
    const prompt = newText.trim();
    if (!session || original?.role !== 'user' || !prompt || replaySessionRef.current) return;
    replaySessionRef.current = session.id;
    const sessionId = session.id;
    const clientRequestId = crypto.randomUUID();
    const agent = target ?? previous?.agent ?? session.activeAgent;
    const originalMode = previous ? previous.mode ?? 'direct' : chatMode;
    const mode = target ? 'direct' : originalMode;
    const models = !target && previous?.models ? { ...selectedModels, ...previous.models } : selectedModels;
    const model = (!target ? previous?.model : undefined) ?? models[agent];
    try {
      setPendingMessages((items) => ({ ...items, [sessionId]: {
        id: clientRequestId, role: 'user', agent, mode, text: prompt,
        fileAttachments: original.fileAttachments, attachments: original.attachments, createdAt: new Date().toISOString(),
      } }));
      const common = {
        sessionId, prompt, clientRequestId,
        attachments: original.attachments,
        fileAttachments: original.fileAttachments,
        referencedSessionIds: original.referencedSessions?.map((reference) => reference.sessionId),
        ...getApprovalOptions(session),
        aiReviewer: previous?.aiReviewer,
        antiEffort: resolveAntiEffort(models, antiEffort),
        codexReasoningEffort: codexReasoningEffort || undefined,
      };
      const result = mode === 'meeting'
        ? await window.agentHub.sendMeetingMessage({
            ...common, ...meetingConfigRef.current, models,
            replyToMessageId: original.replyToMessageId,
          })
        : mode === 'lead'
          ? await window.agentHub.sendLeadTask({
              ...common, leadAgent: agent, model, models,
              leadWorkerRouting: previous?.leadWorkerRouting,
              maxRounds: previous?.leadMaxRounds ?? leadMaxRounds, maxDelegations: previous?.leadMaxDelegations ?? leadMaxDelegations,
            })
          : mode === 'council'
            ? await window.agentHub.sendCouncilTask({
                ...common, participants: previous?.councilParticipants ?? councilParticipants, chairAgent: previous?.councilChair ?? councilChair,
                maxRounds: previous?.councilMaxRounds ?? councilMaxRounds, models,
              })
            : await window.agentHub.sendMessage({ ...common, agent, model, freshEngineSession: Boolean(previous &&
              (previous.status === 'failed' || previous.status === 'rate_limited' || previous.status === 'canceled')) });
      refreshAfterSend(result.session);
    } catch (error) {
      setDraftBus({ id: Date.now(), text: prompt, append: true, sessionId });
      const detail = (error as Error).message;
      flashToast(t(`重发失败：${detail}`, `Could not resend: ${detail}`));
    } finally {
      replaySessionRef.current = undefined;
      setPendingMessages((items) => {
        if (items[sessionId]?.id !== clientRequestId) return items;
        const next = { ...items };
        delete next[sessionId];
        return next;
      });
    }
  };

  const handleRegenerate = async (assistantIndex: number, target?: AgentId) => {
    const session = activeSessionRef.current;
    const assistantId = session?.messages[assistantIndex]?.id;
    if (!session || !assistantId) return;
    const current = activeSessionRef.current;
    if (!current || current.id !== session.id) return;
    const index = current.messages.findIndex((message) => message.id === assistantId);
    const previous = current.messages[index];
    if (!previous || previous.status === 'queued' || previous.status === 'running') return;
    const replay = getGuidedRegeneration(current.messages, index);
    if (!replay) {
      flashToast('未找到这条回复对应的用户消息');
      return;
    }
    await handleEditResend(replay.userIndex, replay.prompt, target, previous);
  };

  const handleExportMarkdown = useCallback(async () => {
    if (!activeSession) return;
    try {
      const res = await window.agentHub.exportSessionMarkdown(activeSession.id);
      if (res.canceled) return;
      if (res.ok && res.filePath) {
        flashToast('已导出 Markdown：{0}', res.filePath);
      } else {
        flashToast('导出 Markdown 失败');
      }
    } catch (err) {
      flashToast('导出 Markdown 失败：{0}', (err as Error).message);
    }
  }, [activeSession, flashToast]);

  const handleStopCurrentSession = useCallback(async () => {
    if (!activeSession) return;
    let stopped = false;
    if (runningLeadMsg?.id) {
      await window.agentHub.cancelLeadRun(runningLeadMsg.id);
      stopped = true;
    }
    if (runningCouncilMsg?.id) {
      await window.agentHub.cancelCouncilRun(runningCouncilMsg.id);
      stopped = true;
    }
    // Always ask the backend: a meeting may have started before its first
    // `meeting_state` event reached the renderer.
    const canceledMeeting = await window.agentHub.cancelMeetingRun(activeSession.id);
    if (canceledMeeting.canceled) stopped = true;
    for (const msg of activeSession.messages) {
      if (msg.status === 'running' && msg.jobId) {
        await window.agentHub.cancelJob(msg.jobId);
        stopped = true;
      }
    }
    if (stopped) {
      setJobs(await window.agentHub.listJobs(30));
      flashToast('已取消当前对话中的运行任务');
    }
  }, [activeSession, runningLeadMsg, runningCouncilMsg, flashToast]);

  const refreshDispatchedWork = async () => {
    await Promise.allSettled([
      window.agentHub.listSessions().then(setSessions),
      window.agentHub.listJobs(30).then(setJobs),
    ]);
  };

  const handleSteerRun = async (options: Omit<SteerActiveRunOptions, 'sessionId'>) => {
    const session = activeSessionRef.current;
    const meetingState = session ? meetingStates[session.id] : undefined;
    const meetingActive =
      meetingState?.status === 'running' || meetingState?.status === 'paused';
    if (!session || (!hasLiveSessionWork(session) && !meetingActive)) {
      throw new Error('当前运行已结束');
    }
    if (sendingQueueSessions.current.has(session.id)) throw new Error('正在发送这段会话的消息');
    sendingQueueSessions.current.add(session.id);
    try {
      const result = await window.agentHub.steerActiveRun({
        ...options,
        mode: options.mode ?? (meetingActive ? 'meeting' : undefined),
        ...getApprovalOptions(session),
        sessionId: session.id,
      });
      setActiveSession((previous) => previous?.id === session.id ? result.session : previous);
      flashToast('已发送引导');
      await refreshDispatchedWork();
      return true;
    } finally {
      sendingQueueSessions.current.delete(session.id);
    }
  };

  const handleSendQueuedPrompt = async (id: string, redirect = false) => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) return;
    await queueWrites.current.get(sessionId);
    const result = await window.agentHub.dispatchQueuedPrompt(sessionId, id, redirect);
    refreshAfterSend(result.session);
  };

  const displaySessionTitle = !activeSession?.title || (activeSession.title === '新会话' && activeSession.messages.length === 0)
    ? t('新会话', 'New chat') : activeSession.title;
  const handleTitleBlur = async (title: string) => {
    if (!activeSession || title.trim() === displaySessionTitle) return;
    await handleRenameSession(activeSession.id, title);
  };

  const applySettingsDefaults = (next: AppConfig) => {
    setConfig(next);
    if (next.defaults?.leadMaxRounds !== undefined) setLeadMaxRounds(next.defaults.leadMaxRounds);
    if (next.defaults?.leadMaxDelegations !== undefined) setLeadMaxDelegations(next.defaults.leadMaxDelegations);
    const session = activeSessionRef.current;
    const preferences = session && (localPreferencesRef.current.get(session.id) ?? session.preferences);
    const defaults = resolveRuntimePreferences(next);
    if (!preferences?.councilParticipants) setCouncilParticipants(defaults.councilParticipants);
    if (!preferences?.councilChair) setCouncilChair(defaults.councilChair);
    if (preferences?.councilMaxRounds === undefined) setCouncilMaxRounds(defaults.councilMaxRounds);
    if (preferences?.chatMode === undefined) setChatMode(defaults.chatMode);
    if (preferences?.meetingConfig === undefined) {
      const nextMeeting = normalizeMeetingConfig(defaults.meetingConfig);
      meetingConfigRef.current = nextMeeting;
      setMeetingConfig(nextMeeting);
    }
  };

  const saveSettings = async (next: AppConfig, previous = config) => {
    const saved = await window.agentHub.saveConfig(next);
    applySettingsDefaults(saved);
    const currentId = activeSessionIdRef.current;
    const codexModeChanged = saved.engines.codex.connectionMode === 'local'
      && previous?.engines.codex.localSessionMode !== saved.engines.codex.localSessionMode;
    if (currentId && (codexModeChanged || AGENTS.some(id => previous?.engines[id].connectionMode !== saved.engines[id].connectionMode))) {
      const refreshed = await window.agentHub.getSession(currentId);
      if (refreshed) setActiveSession(prev => prev?.id === currentId ? {
        ...prev, engineSessions: refreshed.engineSessions, engineSessionModes: refreshed.engineSessionModes,
        engineProfileVersion: refreshed.engineProfileVersion, localRuntimeVersion: refreshed.localRuntimeVersion,
        contextCursors: refreshed.contextCursors, threadSyncStates: refreshed.threadSyncStates,
        attachedExternalSessions: refreshed.attachedExternalSessions,
      } : prev);
    }
    setEngines(await window.agentHub.getEngines());
    flashToast(!codexModeChanged ? t('设置已保存', 'Settings saved') : saved.engines.codex.localSessionMode === 'resume'
      ? t('已保存 · Codex 主线程续接', 'Saved · Codex resumes main threads')
      : t('已保存 · Codex 全部临时', 'Saved · Temporary Codex threads only'));
  };

  const detectLocalEngines = async () => {
    const fresh = await window.agentHub.autoDetectPaths();
    setConfig(fresh);
    const detected = await window.agentHub.getEngines();
    setEngines(detected);
    const session = activeSessionRef.current;
    const ready = detected.filter((engine) => engine.configured && engine.enabled !== false);
    if (session && session.messages.length === 0 && ready.length > 0 &&
        !ready.some((engine) => engine.agent === session.activeAgent)) {
      await handleSelectAgent(ready.find((engine) => engine.agent === fresh.defaults?.activeAgent)?.agent ?? ready[0].agent);
    }
    return fresh;
  };

  const finishGettingStarted = async (workspace: string, importedId?: string, defer = false) => {
    const current = await window.agentHub.getConfig();
    if (current.defaultWorkspace !== workspace) {
      const saved = await window.agentHub.saveConfig({
        ...current, defaultWorkspace: workspace,
        recentWorkspaces: [workspace, ...current.recentWorkspaces.filter((path) => path.toLowerCase() !== workspace.toLowerCase())].slice(0, 12),
      });
      applySettingsDefaults(saved);
    } else {
      setConfig(current);
    }
    if (importedId) {
      setSessions(await window.agentHub.listSessions());
      await loadSession(importedId);
    } else if (!defer) {
      await handleNewSession(workspace);
    }
    closeGettingStarted();
  };

  const pageTitle = t(viewLabel, activeView === 'automations' ? 'Scheduled tasks'
    : activeView === 'extensions' ? 'Extensions'
    : activeView === 'bots' ? 'Bot access'
    : '');

  return (
    <div className="app-frame">
      {/* Seamless Codex / Antigravity Integrated Titlebar */}
      <header className="titlebar">
        <div className="titlebar-left">
          <button
            type="button"
            className="chrome-icon-btn sidebar-toggle no-drag"
            title={sidebarCollapsed ? t('展开侧边栏 (Ctrl+B)', 'Expand sidebar (Ctrl+B)') : t('收起侧边栏 (Ctrl+B)', 'Collapse sidebar (Ctrl+B)')}
            aria-label={sidebarCollapsed ? t('展开侧边栏', 'Expand sidebar') : t('收起侧边栏', 'Collapse sidebar')}
            onClick={() => setSidebarCollapsed((value) => !value)}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen size={15} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={15} aria-hidden="true" />
            )}
          </button>
          <div className="titlebar-brand">
            <TapeLogo size={20} title="Tape" />
          </div>
          <button
            ref={workspaceCrumbRef}
            className="workspace-crumb no-drag"
            onClick={() =>
              workspacePickerOpen ? setWorkspacePickerOpen(false) : openWorkspacePicker()
            }
            title={t(`切换工作区：${wsPath}`, `Switch workspace: ${wsPath}`)}
            aria-haspopup="dialog"
            aria-expanded={workspacePickerOpen}
          >
            <FolderOpen size={13} />
            <span>{folderBasename(wsPath)}</span>
            <ChevronDown size={11} className="workspace-crumb-caret" aria-hidden="true" />
          </button>
          <span className="titlebar-slash" aria-hidden="true">/</span>
          {activeView === 'chat' ? (
            <input
              key={JSON.stringify([activeSession?.id, displaySessionTitle])}
              className="titlebar-session-title no-drag"
              defaultValue={displaySessionTitle}
              title={displaySessionTitle}
              aria-label={t('会话标题', 'Chat title')}
              onBlur={(e) => void handleTitleBlur(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
          ) : (
            <span className="titlebar-view-label" title={pageTitle}>
              {pageTitle}
            </span>
          )}
        </div>

        <div className="titlebar-right no-drag">
          {anyRunning && (
            <button
              type="button"
              className="chrome-icon-btn is-danger"
              title={t("停止所有对话中正在运行的引擎任务", "Stop running jobs across all chats")}
              aria-label={t("停止全部", "Stop all jobs")}
              onClick={() => {
                if (window.confirm(t('确定停止所有对话中正在运行的引擎任务吗？', 'Stop running jobs across all chats?'))) {
                  void window.agentHub.cancelAllJobs();
                }
              }}
            >
              <OctagonX size={14} aria-hidden="true" />
            </button>
          )}
          {activeView === 'chat' && (
            <>
              <button
                ref={workbenchTriggerRef}
                type="button"
            className={`chrome-icon-btn titlebar-icon-btn ${workbenchOpen && workbenchTab?.kind === 'files' ? 'is-active' : ''}`}
            onClick={() => toggleWorkbenchKind('files', () => openWorkbenchTab(FILES_TAB))}
            title={t("工作区文件", "Workspace files")}
            aria-label={t("工作区文件", "Workspace files")}
            aria-expanded={workbenchOpen && workbenchTab?.kind === 'files'}
          >
            <FolderOpen size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`chrome-icon-btn titlebar-icon-btn ${workbenchOpen && workbenchTab?.kind === 'changes' ? 'is-active' : ''}`}
            onClick={() => toggleWorkbenchKind('changes', openChanges)}
            title={
              changedFileCount > 0
                ? t(`查看工作区未提交改动（${changedFileCount} 个文件）并支持单文件回退`, `Review and revert uncommitted changes in ${changedFileCount} files`)
                : t('查看工作区 Git Diff 与单文件回退', 'Review and revert Git changes by file')
            }
            aria-label={t("Git 变更", "Git changes")}
            aria-expanded={workbenchOpen && workbenchTab?.kind === 'changes'}
          >
            <GitCompare size={14} aria-hidden="true" />
            {changedFileCount > 0 && (
              <span className="titlebar-icon-badge">
                {changedFileCount > 99 ? '99+' : changedFileCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className={`chrome-icon-btn titlebar-icon-btn ${workbenchOpen && workbenchTab?.kind === 'tracks' ? 'is-active' : ''}`}
            onClick={toggleTapeDeck}
            title={t("运行轨道", "Run tracks")}
            aria-label={t("运行轨道", "Run tracks")}
            aria-expanded={workbenchOpen && workbenchTab?.kind === 'tracks'}
            disabled={!activeSession}
          >
            <Disc3 size={14} aria-hidden="true" />
            {(runningLeadMsg || runningCouncilMsg || activeMeetingState?.status === 'running' ||
              activeSession?.messages.some((message) => message.mode === 'lead'
                ? message.subtasks?.some((task) => task.status === 'running')
                : message.mode === 'council' && message.councilEntries?.some((entry) => entry.status === 'running')))
              && <span className="titlebar-live-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className={`chrome-icon-btn titlebar-icon-btn ${workbenchOpen && workbenchTab?.kind === 'context' ? 'is-active' : ''}`}
            onClick={() => toggleWorkbenchKind('context', () => openContextTab('context'))}
            title={t("总览（记忆、上下文、外部与用量）", "Overview (memory, context, external tools and usage)")}
            aria-label={t("总览（记忆、上下文、外部与用量）", "Overview (memory, context, external tools and usage)")}
            aria-expanded={workbenchOpen && workbenchTab?.kind === 'context'}
          >
            <BookMarked size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`chrome-icon-btn titlebar-icon-btn ${sessionSearchOpen ? 'is-active' : ''}`}
            onClick={() => setSessionSearchOpen((open) => !open)}
            title={t("会话内搜索 (Ctrl+F)", "Search this chat (Ctrl+F)")}
            aria-label={t("会话内搜索", "Search this chat")}
            aria-pressed={sessionSearchOpen}
          >
            <Search size={14} aria-hidden="true" />
          </button>
          <button type="button" data-open-tools className="chrome-icon-btn titlebar-icon-btn no-drag"
            disabled={activeView!=='chat' || !activeSession || activeSession.archived || !activeSession.workspacePath || approvalOpen}
            title={t('开发工具 · 运行、Git、终端、网页验收','Developer tools · Runs, Git, terminal and browser') + (config?.ui?.keyboardShortcuts === false ? '' : ' (Ctrl+`)')}
            aria-label={t('开发工具','Developer tools')} onClick={()=>setToolSession(activeSession!.id)}>
            <PanelsTopLeft size={15}/>
          </button>
          <div className="titlebar-overflow" ref={titlebarMenuRef}>
            <button
              type="button"
              className="chrome-icon-btn titlebar-icon-btn"
              aria-haspopup="menu"
              aria-expanded={titlebarMenuOpen}
              title={t("更多操作", "More actions")}
              aria-label={t("更多操作", "More actions")}
              onClick={() => setTitlebarMenuOpen((open) => !open)}
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>
            {titlebarMenuOpen && (
              <div className="titlebar-overflow-menu" role="menu" aria-label={t("更多操作", "More actions")}>
                <button
                  type="button"
                  role="menuitem"
                  className="titlebar-overflow-item"
                  disabled={!activeSession}
                  onClick={() => {
                    void handleExportMarkdown();
                    setTitlebarMenuOpen(false);
                  }}
                >
                  <span className="titlebar-overflow-label">{t("导出 Markdown", "Export Markdown")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="titlebar-overflow-item"
                  onClick={() => {
                    setCommandPaletteOpen(true);
                    setTitlebarMenuOpen(false);
                  }}
                >
                  <span className="titlebar-overflow-label">{t("命令面板", "Command palette")}</span>
                  <span className="titlebar-overflow-hint">Ctrl+K</span>
                </button>
                <button type="button" role="menuitem" className="titlebar-overflow-item"
                  onClick={() => { setTitlebarMenuOpen(false); setShowGettingStarted(true); }}>
                  <span className="titlebar-overflow-label">{t('新手引导', 'Setup guide')}</span>
                </button>
                {activeSession && (
                  <button type="button" role="menuitem" className="titlebar-overflow-item"
                    title={t('撤销本对话的完全权限和审批复用。', 'Revoke full access and reused approvals for this chat.')}
                    onClick={() => {
                      setTitlebarMenuOpen(false);
                      const revokeFullAccess = approvalMode === 'full-access';
                      void Promise.all([
                        window.agentHub.revokeConversationApprovals(activeSession.id),
                        revokeFullAccess ? handleChangeApprovalMode('workspace') : undefined,
                      ]).then(
                        ([{ removedCount }]) => flashToast(removedCount || revokeFullAccess
                          ? t('已撤销本对话授权', 'Conversation approvals revoked')
                          : t('本对话没有可撤销的授权', 'No reusable approvals in this chat')),
                        () => flashToast(t('撤销失败，请重试', 'Could not revoke approvals. Try again.')),
                      );
                    }}>
                    <span className="titlebar-overflow-label">{t('撤销本对话授权', 'Revoke chat approvals')}</span>
                  </button>
                )}
                {workbenchOpen && (
                  <button
                    type="button"
                    role="menuitem"
                    className="titlebar-overflow-item"
                    onClick={() => {
                      hideWorkbench();
                      setTitlebarMenuOpen(false);
                    }}
                  >
                    <span className="titlebar-overflow-label">{t("收起右侧工作台", "Hide workbench")}</span>
                  </button>
                )}
              </div>
            )}
          </div>
            </>
          )}
          {activeView !== 'chat' && (
            <button
              type="button"
              className="titlebar-back-chat-btn no-drag"
              onClick={() => setActiveView('chat')}
              title={t("返回对话 (Ctrl+1)", "Back to chat (Ctrl+1)")}
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>{t("返回对话", "Back to chat")}</span>
            </button>
          )}
        </div>
      </header>

      <div className="app-body" inert={showSettings || showGettingStarted || commandPaletteOpen || undefined}>
        <NavRail
          activeView={activeView}
          onSelectView={setActiveView}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((collapsed) => !collapsed)}
          anyRunning={anyRunning}
          unread={Object.values(unreadStates).includes('failed') ? 'failed'
            : Object.values(unreadStates).includes('completed') ? 'unread' : undefined}
          enabledScheduleCount={enabledScheduleCount}
          botOnline={botOnline}
          botError={botError}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onOpenSettings={() => openSettingsTab('general')}
        />
        <Sidebar
          jobs={jobs}
          width={sidebarWidth}
          collapsed={sidebarCollapsed}
          hideFooter
          onOpenEngineSettings={() => openSettingsTab('engines')}
          onChangeWidth={setSidebarWidth}
          onResetWidth={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
          onToggleCollapse={() => setSidebarCollapsed(true)}
          sessions={sessions}
          activeSessionId={activeSession?.id ?? null}
          activeAgent={activeAgent}
          engines={engines}
          unreadStates={unreadStates}
          pendingApprovalSessionCounts={pendingApprovalSessionCounts}
          sessionDrafts={sessionDraftSummary}
          theme={theme}
          onNewSession={() => startChat()}
          onNewSessionInWorkspace={(workspacePath) => startChat(workspacePath)}
          onSelectSession={(id) => {
            if (id === activeSession?.id && pendingApprovalSessionCounts.has(id)) openApprovalModal();
            return loadSession(id);
          }}
          onDeleteSession={handleDeleteSession}
          onDuplicateSession={(id) => void handleDuplicateSession(id)}
          onRenameSession={(id, title) => void handleRenameSession(id, title)}
          onCopySessionMarkdown={(id) => void handleCopySessionMarkdown(id)}
          onCopySessionDeepLink={handleCopySessionDeepLink}
          onReferenceSession={handleReferenceSession}
          onExportSessionMarkdown={(id) => void handleExportSessionMarkdown(id)}
          onOpenWorkspaceFolder={(dir) => void handleOpenWorkspaceFolder(dir)}
          onResetSessionContext={(id) => void handleResetSessionContext(id)}
          onReorderSessions={(orderedIds) => void handleReorderSessions(orderedIds)}
          onTogglePin={(id, pinned) => void handleTogglePin(id, pinned)}
          onToggleArchive={(id, archived) => void handleToggleArchive(id, archived)}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onSelectAgent={handleSelectAgent}
          onRefreshAllQuotasAndModels={() => void handleRefreshAllQuotasAndModels()}
          lastQuotaRefreshedAt={lastQuotaRefreshedAt}
          refreshingQuotas={refreshingQuotas}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onOpenSettings={() => openSettingsTab('general')}
        />

        <div className="workspace-split">
        {activeView === 'chat' ? (
          <>
        <div className="conversation-pane">
        <main className={`stage${visibleMessages.length === 0 ? ' is-empty-conversation' : ''}`}>
          {showMeetingHeader && (
            <MeetingHeaderBar
              config={meetingConfig}
              activeAgent={activeAgent}
              engines={engines}
              meetingState={activeMeetingState}
              hasMessages={hasMeetingMessages}
              summaryPending={Boolean(activeSession?.messages.some((message) => message.meetingSummary && message.status === 'running'))}
              onChangeConfig={handleChangeMeetingConfig}
              onPause={handlePauseMeeting}
              onResume={handleResumeMeeting}
              onCancel={handleCancelMeeting}
              onSummarize={() => void handleSummarizeMeeting()}
              onInsertDivider={() => void handleInsertMeetingDivider()}
              onOpenSettings={() => openSettingsTab('collaboration')}
            />
          )}

          <ChatTimeline
            welcomeTitle={!activeSession ? t('从工作区开始', 'Start in your workspace')
              : chatMode === 'lead' ? t('要一起完成什么？', 'What should we build together?')
              : chatMode === 'meeting' ? t('今天讨论什么？', 'What’s on the agenda?')
              : t('今天想做什么？', 'What would you like to do?')}
            sessionId={activeSession?.id}
            messages={visibleMessages}
            pendingMessageId={pendingMessage?.id}
            resendRouteLabel={`${chatMode === 'meeting' ? '会议' : chatMode === 'council' ? '议会' : AGENT_META[activeAgent].short} · ${selectedModels[activeAgent] || '当前默认模型'}`}
            onRetryWithAgent={(idx, agent) => void handleRegenerate(idx, agent)}
            approvalMessageIds={pendingApprovalMessageIds}
            autoCollapseActions={config?.ui?.autoCollapseActions !== false}
            activeAgent={activeAgent}
            workspacePath={wsPath}
            onOpenWorkspacePicker={openWorkspacePicker}
            onCancelJob={(jobId) => void window.agentHub.cancelJob(jobId)}
            onCancelLeadRun={(messageId) => void handleCancelLeadRun(messageId)}
            onCancelCouncilRun={(messageId) => void handleCancelCouncilRun(messageId)}
            onOpenTrackDeck={openTrackDeck}
            onPromoteVerdictToLead={handlePromoteVerdictToLead}
            onHandoffDraft={handleHandoffDraft}
            onEditResend={(idx, nextText) => void handleEditResend(idx, nextText)}
            onRegenerate={(idx) => void handleRegenerate(idx)}
            onOpenCouncilCompare={(msg) => openWorkbenchTab({ kind: 'council', id: `council:${msg.id}`, target: msg.id, title: '议会对照' })}
            onHandleMemorySuggestion={(msgId, sugId, accept) =>
              void handleMemorySuggestion(msgId, sugId, accept)
            }
            searchOpen={sessionSearchOpen}
            onCloseSearch={() => setSessionSearchOpen(false)}
            scrollToMessageId={scrollToMessage}
            onOpenDiffDrawer={openChanges}
            onOpenFile={openFilePreview}
            onOpenFilePopout={(target) => setPopoutFileTarget(target)}
            onOpenLightbox={openChatLightbox}
            onAddFileToChat={(filePath) => void handleAddFileToChat(filePath)}
            onInsertIntoDraft={handleInsertIntoDraft}
            onOpenDeepLink={handleOpenDeepLink}
            onNotify={flashToast}
            onQuoteReply={handleQuoteReply}
            onPromoteMeetingToLead={handlePromoteMeetingToLead}
            onPinMeetingDecision={(text) => void handlePinMeetingDecision(text)}
            onOpenExternal={handleOpenExternalTarget}
          />

          <TapeDeckBar
            session={activeSession}
            approvals={visibleApprovals}
            open={tapeDeckOpen}
            focusedTrackId={focusedTrackId}
            queuedPrompts={queuedPrompts}
            onToggleOpen={toggleTapeDeck}
            onFocusTrack={(trackId) => { if (trackId) openTrackDeck(trackId); }}
            onOpenTracks={openTracks}
            onOpenFile={openFilePreview}
            onRemoveQueuedPrompt={handleRemoveQueuedPrompt}
            onEditQueuedPrompt={handleEditQueuedPrompt}
            onMoveQueuedPrompt={handleMoveQueuedPrompt}
            onSendQueuedPrompt={handleSendQueuedPrompt}
            onSteerQueuedPrompt={(id) => handleSendQueuedPrompt(id, true)}
            onCancelJob={(jobId) => void window.agentHub.cancelJob(jobId)}
            onCancelLeadRun={(messageId) => void handleCancelLeadRun(messageId)}
            onCancelCouncilRun={(messageId) => void handleCancelCouncilRun(messageId)}
            onRetryLeadSubtask={(messageId, subtaskId) =>
              void handleRetryLeadSubtask(messageId, subtaskId)
            }
            onRetryCouncilEntry={(messageId, entryId, mode) =>
              void handleRetryCouncilEntry(messageId, entryId, mode)
            }
            onPromoteToLead={handlePromoteVerdictToLead}
            onStopAll={() => void handleStopCurrentSession()}
          />

          {visibleApprovals.length > 0 && (
            <ApprovalModal
              key={activeSession?.id}
              requests={visibleApprovals}
              minimized={approvalMinimized}
              onMinimize={minimizeApproval}
              onResolve={resolveApproval}
            />
          )}
          {!activeSession && config && (
            <div className="welcome-actions">
              <button type="button" className="primary-btn welcome-start" disabled={startingChat} onClick={() => startChat()}>
                {startingChat ? t('正在创建…', 'Starting…') : t('新建对话', 'Start a chat')}
              </button>
              <button type="button" className="pill-btn" onClick={() => setShowGettingStarted(true)}>
                {t('设置工作区与引擎', 'Set up workspace and engines')}
              </button>
            </div>
          )}
          <Composer
            showStarters={visibleMessages.length === 0 && !visibleApprovals.length}
            workspacePath={wsPath}
            sessions={sessions}
            activeSessionId={activeSession?.id ?? null}
            activeAgent={activeAgent}
            mode={chatMode}
            engines={engines}
            selectedModels={selectedModels}
            leadMaxRounds={leadMaxRounds}
            leadMaxDelegations={leadMaxDelegations}
            councilParticipants={councilParticipants}
            councilChair={councilChair}
            councilMaxRounds={councilMaxRounds}
            approvalMode={approvalMode}
            defaultAiReviewer={{ agent: config?.approvals?.aiGuardianAgent ?? 'dsh', model: config?.approvals?.aiGuardianModel }}
            pendingApprovalCount={visibleApprovals.length}
            inlineApprovalOpen={approvalOpen}
            onMinimizeInlineApproval={minimizeApproval}
            approvalAgents={approvalAgents}
            onOpenPendingApprovals={openApprovalModal}
            antiMode={approvalPreferences?.approvalMode === 'ask' ? approvalPreferences.antiMode : undefined}
            codexSandbox={chatMode !== 'council' && approvalPreferences?.approvalMode === 'ask' ? approvalPreferences.codexSandbox : undefined}
            antiEffort={antiEffort}
            codexReasoningEffort={codexReasoningEffort}
            hasEngineSession={Boolean(activeSession?.engineSessions?.[activeAgent])}
            isBusy={anyRunningInSession}
            runningJobId={runningMsgForAgent?.jobId ?? activeSession?.messages.find((message) => message.status === 'running' && message.jobId)?.jobId}
            runningLeadMessageId={runningLeadMsg?.id}
            runningCouncilMessageId={runningCouncilMsg?.id}
            externalDraft={draftBus}
            discardedSessionDraft={discardedSessionDraft}
            replyTo={activeReplyTo}
            onClearReplyTo={handleClearReplyTo}
            meetingConfig={meetingConfig}
            meetingState={activeMeetingState}
            hasMeetingMessages={hasMeetingMessages}
            onSessionDraftsChange={handleSessionDraftsChange}
            fileAttachments={composerFileAttachments}
            onAddFileAttachments={addComposerAttachments}
            onRemoveFileAttachment={removeComposerAttachment}
            onPickAttachments={pickComposerAttachments}
            onOpenFile={openFilePreview}
            onSelectAgent={handleSelectAgent}
            onSelectModel={handleSelectModel}
            workerDefaults={approvalPreferences?.leadWorkerRouting}
            onWorkerRoutingChange={(leadWorkerRouting) => persistPreferences({ leadWorkerRouting })}
            onResetEngineSession={handleResetEngineSession}
            onCompactEngineThread={(agent) => void handleCompactEngineThread(agent)}
            onChangeMode={handleChangeChatMode}
            onLeadMaxRoundsChange={(value) => setLeadMaxRounds(value)}
            onLeadMaxDelegationsChange={(value) => setLeadMaxDelegations(value)}
            onToggleCouncilParticipant={handleToggleCouncilParticipant}
            onChangeCouncilChair={handleChangeCouncilChair}
            onChangeCouncilMaxRounds={handleChangeCouncilMaxRounds}
            onChangeApprovalMode={handleChangeApprovalMode}
            onAuthorizeFullAccess={handleAuthorizeFullAccess}
            onChangeAntiEffort={handleChangeAntiEffort}
            onChangeCodexReasoningEffort={handleChangeCodexReasoningEffort}
            onSend={handleSend}
            onSendLead={handleSendLead}
            onSendCouncil={handleSendCouncil}
            previousPrompt={activeSession?.messages.slice().reverse().find((message) => message.role === 'user')?.text}
            followUpBehavior={config?.ui?.followUpBehavior ?? 'queue'}
            defaultAntiEffort={config?.engines.anti.defaultEffort}
            defaultCodexEffort={config?.engines.codex.defaultReasoningEffort}
            defaultModels={config ? Object.fromEntries(AGENTS.map((agent) => [agent, config.engines[agent].defaultModel])) : undefined}
            onSendPreview={(sessionId, message) => setPendingMessages((items) => {
              if (message) {
                const guidance = message.nativeGuidance;
                const target = guidance && activeSession?.id === sessionId
                  ? activeSession.messages.find((entry) => entry.id === guidance.messageId) : undefined;
                return { ...items, [sessionId]: guidance && target
                  ? { ...message, nativeGuidance: { ...guidance, position: captureGuidancePosition(target) } }
                  : message };
              }
              const next = { ...items };
              delete next[sessionId];
              return next;
            })}
            onQueuePrompt={handleQueuePrompt}
            onSteerRun={handleSteerRun}
            nativeSteerTargets={activeSession ? nativeSteerBySession[activeSession.id] ?? [] : []}
            onNativeSteer={async (input) => {
              const message = await window.agentHub.steerNativeTurn(input);
              setActiveSession((previous) => previous?.id === input.sessionId
                ? { ...previous, messages: upsertById(previous.messages, message) } : previous);
              return true;
            }}
            onCancelJob={(jobId) => void window.agentHub.cancelJob(jobId)}
            onCancelLeadRun={(messageId) => void handleCancelLeadRun(messageId)}
            onCancelCouncilRun={(messageId) => void handleCancelCouncilRun(messageId)}
            onSendMeeting={handleSendMeeting}
            onContinueMeetingRound={handleContinueMeetingRound}
            onCancelMeeting={handleCancelMeeting}
            onSummarizeMeeting={() => void handleSummarizeMeeting()}
            onPromoteMeetingToLead={() => handlePromoteMeetingToLead()}
          />
        </main>
        </div>

        {workbenchTab && (
          <WorkbenchPane open={workbenchOpen} tabs={workbenchTabs} activeId={workbenchTab.id} onSelect={setWorkbenchActiveId} onCloseTab={closeWorkbenchTab}
            session={activeSession} approvals={visibleApprovals} onReorderTabs={reorderWorkbenchTabs}
            onCloseOtherTabs={(id) => closeWorkbenchTabs(workbenchTabs.filter((tab) => tab.id !== id && !tab.pinned), id)}
            onCloseTabsToRight={(id) => closeWorkbenchTabs(orderedWorkbenchTabs.slice(orderedWorkbenchTabs.findIndex((tab) => tab.id === id) + 1).filter((tab) => !tab.pinned), id)}
            onTogglePinTab={(id) => setWorkbenchTabs((tabs) => tabs.map((tab) => tab.id === id ? { ...tab, pinned: !tab.pinned } : tab))}
            onDetachSubTrack={detachSubTrack} onSelectSubTrack={selectSubTrack}
            onQuickOpenFiles={() => openWorkbenchTab(FILES_TAB)}
            onQuickOpenContext={() => openWorkbenchTab(CONTEXT_TAB)}
            onQuickOpenTracks={() => { if (activeSession) openTracks({ sessionId: activeSession.id }); }}
            onQuickOpenChanges={openChanges}
            onOpenFile={openFilePreview} onCancelJob={(jobId) => void window.agentHub.cancelJob(jobId)}
            onCancelLeadRun={handleCancelLeadRun} onCancelCouncilRun={handleCancelCouncilRun}
            onRetryLeadSubtask={handleRetryLeadSubtask} onRetryCouncilEntry={handleRetryCouncilEntry}
            onHide={hideWorkbench}>
            {(tab) => <>
              {tab.kind === 'files' && (
                <WorkspaceExplorer key={wsPath} path={wsPath} onOpen={openFilePreview} expanded={expandedFolders}
                  onOpenPopout={(path) => setPopoutFileTarget(path)}
                  onAddToChat={(path) => void handleAddFileToChat(path)}
                  onOpenExternal={handleOpenExternalTarget}
                  onToggle={(path) => setExpandedFolders((previous) => {
                    const next = new Set(previous);
                    if (next.has(path)) next.delete(path);
                    else next.add(path);
                    return next;
                  })} />
              )}
              {workbenchOpen && tab.kind === 'file' && (
                <Suspense fallback={null}>
                  <LazyFilePreviewModal embedded target={tab.target} workspacePath={wsPath}
                    onTogglePopout={() => setPopoutFileTarget(tab.target)}
                    onOpenLightbox={(item) => setLightboxState({ images: [item], initialIndex: 0 })}
                    onNavigateTarget={openFilePreview} onOpenExplorer={() => openWorkbenchTab(FILES_TAB)} onClose={() => closeWorkbenchTab(tab.id)} />
                </Suspense>
              )}
              {workbenchOpen && tab.kind === 'changes' && (
                <Suspense fallback={null}>
                  <LazyDiffReviewDrawer key={gitRevision} embedded open workspacePath={wsPath} requestedFile={requestedDiff}
                    sessionId={activeSession?.id}
                    onComment={activeSession ? text => {
                      setDraftBus({id:Date.now(),sessionId:activeSession.id,text,append:true});
                      flashToast(t('评论已加入草稿','Comment added to draft'));
                    } : undefined}
                    onClose={() => closeWorkbenchTab(tab.id)} onChangedCount={setChangedFileCount}
                    onAttachDiff={activeSession ? (diff) => {
                      addComposerAttachments([createGitDiffAttachment(diff)]);
                      flashToast('已将 Git 变更加入草稿');
                    } : undefined} />
                </Suspense>
              )}
              {workbenchOpen && tab.kind === 'council' && (
                <Suspense fallback={null}>
                  <LazyCouncilCompareDrawer embedded open
                    message={activeSession?.messages.find((message) => message.id === tab.target) ?? null}
                    defaultLeadAgent={activeAgent} onClose={() => closeWorkbenchTab(tab.id)}
                    onHandoffToLead={(opts) => void handleStructuredCouncilHandoff(opts)} />
                </Suspense>
              )}
              {tab.kind === 'context' && (
                <Suspense fallback={null}>
                  <LazyInspectorPanel standalone={false}
                    pendingApprovals={visibleApprovals} approvalRules={approvalRules} approvalAudit={approvalAudit}
                    onOpenApprovalModal={openApprovalModal} onRemoveApprovalRule={removeApprovalRule} onClearApprovalRules={clearApprovalRules}
                    session={activeSession} engines={engines} jobs={jobs} discovery={discovery}
                    tab={auxTab} onTabChange={setAuxTab}
                    onRefreshJobs={() => void window.agentHub.listJobs(30).then(setJobs)}
                    onRefreshAllQuotasAndModels={() => void handleRefreshAllQuotasAndModels()}
                    onRefreshDiscovery={handleRefreshDiscovery} onResetEngineSession={handleResetEngineSession}
                    onImportTask={handleImportTaskToComposer}
                    onAttachThread={(thread) => void handleAttachExternalThread(thread)}
                    onSessionChange={setActiveSession} onPruneMemory={handlePruneWorkspaceMemory}
                    autoCompactThresholdPct={config?.defaults?.autoCompactThresholdPct}
                    autoCompactEnabled={config?.defaults?.autoCompactThread !== false}
                    onOpenRun={(messageId) => { if (activeSession) openTracks({ sessionId: activeSession.id, messageId }); }}
                  />
                </Suspense>
              )}
            </>}
          </WorkbenchPane>
        )}
          </>
        ) : (
          <main className="hub-stage">
            <Suspense fallback={null}>
              {activeView === 'automations' && (
                <LazyAutomationsView
                  workspacePath={wsPath}
                  recentWorkspaces={config?.recentWorkspaces ?? []}
                  minimizeToTray={config?.ui?.minimizeToTray === true}
                  prefillTemplate={schedulePrefill}
                  onConsumePrefill={() => setSchedulePrefill(null)}
                  onOpenSession={(id, messageId) => {
                    void loadSession(id).then(() => {
                      if (messageId) setScrollToMessage({id:messageId,seq:Date.now()});
                    });
                  }}
                  onEnableMinimizeToTray={() => {
                    if (!config) return;
                    const next: AppConfig = {
                      ...config,
                      ui: { ...config.ui, minimizeToTray: true },
                    };
                    void window.agentHub
                      .saveConfig(next)
                      .then((saved) => {
                        applySettingsDefaults(saved);
                        flashToast('已开启关闭窗口时最小化到托盘');
                      })
                      .catch((error: Error) => flashToast('保存失败：{0}', error.message));
                  }}
                  onNotify={flashToast}
                />
              )}
              {activeView === 'extensions' && (
                <LazyExtensionsView
                  workspacePath={wsPath}
                  onRunPluginCommand={(command) => {
                    if (command.mode) handleChangeChatMode(command.mode);
                    if (command.agent) handleSelectAgent(command.agent);
                    handleInsertIntoDraft(command.prompt);
                    setActiveView('chat');
                    flashToast(t(`已载入插件指令：${command.title}`, `Loaded plugin command: ${command.title}`));
                  }}
                  onCreateScheduleFromTemplate={(template) => {
                    setSchedulePrefill(template);
                    setActiveView('automations');
                    flashToast(t(`已载入计划模板：${template.name}`, `Loaded schedule template: ${template.name}`));
                  }}
                />
              )}
              {activeView === 'bots' && config && (
                <LazyBotsView
                  config={config}
                  workspacePath={wsPath}
                  onSaveConfig={async (next) => {
                    const saved = await window.agentHub.saveConfig(next);
                    applySettingsDefaults(saved);
                  }}
                  onPickWorkspace={() => window.agentHub.pickWorkspaceFolder(t('选择项目工作区文件夹', 'Choose a project folder'))}
                />
              )}
            </Suspense>
          </main>
        )}
        </div>
      </div>

      {activeSession && toolSession === activeSession.id && !activeSession.archived && !approvalOpen && (
        <Suspense fallback={null}>
          <DeveloperTools key={activeSession.id+activeSession.workspacePath} session={activeSession} engines={engines}
            onClose={()=>setToolSession('')} onGit={()=>setGitRevision(v=>v+1)}
            onSettings={()=>{setToolSession('');openSettingsTab('engines');}}
            onChat={id=>{setToolSession('');void loadSession(id);}} />
        </Suspense>
      )}
      {commandPaletteOpen && (
        <Suspense fallback={null}>
          <LazyCommandPalette
            open={commandPaletteOpen}
            sessions={sessions}
            activeSessionId={activeSession?.id ?? null}
            activeAgent={activeAgent}
            engines={engines}
            mode={chatMode}
            theme={theme}
            hasRunningInActiveSession={anyRunningInSession}
            onClose={() => setCommandPaletteOpen(false)}
            onSelectSession={(id) => void loadSession(id)}
            onNewSession={() => startChat()}
            onSelectAgent={(agent) => void handleSelectAgent(agent)}
            onChangeMode={handleChangeChatMode}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onOpenSettings={() => openSettingsTab('general')}
            onOpenInspectorTab={(nextTab) => {
              openContextTab(nextTab);
            }}
            onNavigateView={(view) => setActiveView(view)}
            onRefreshAllQuotasAndModels={() => void handleRefreshAllQuotasAndModels()}
            onStopCurrentSession={() => void handleStopCurrentSession()}
            onOpenDiffDrawer={openChanges}
            onOpenSessionSearch={() => setSessionSearchOpen(true)}
            onExportMarkdown={() => void handleExportMarkdown()}
            changedFileCount={changedFileCount}
          />
        </Suspense>
      )}

      {popoutFileTarget && (
        <Suspense fallback={null}>
          <LazyFilePreviewModal
            popout
            target={popoutFileTarget}
            workspacePath={wsPath}
            onTogglePopout={() => {
              const target = popoutFileTarget;
              setPopoutFileTarget(null);
              openFilePreview(target, { forceWorkbench: true });
            }}
            onOpenLightbox={(item) => setLightboxState({ images: [item], initialIndex: 0 })}
            onClose={() => setPopoutFileTarget(null)}
          />
        </Suspense>
      )}

      {lightboxState && (
        <Suspense fallback={null}>
          <LazyImageLightbox
            images={lightboxState.images}
            initialIndex={lightboxState.initialIndex}
            workspacePath={wsPath}
            onClose={() => setLightboxState(null)}
            onOpenInWorkbench={(path) => {
              setLightboxState(null);
              openFilePreview(path, { forceWorkbench: true });
            }}
            onOpenExternal={handleOpenExternalTarget}
            onAddToChat={handleAddFileToChat}
          />
        </Suspense>
      )}

      {workspacePickerOpen && (
        <Suspense fallback={null}>
          <LazyWorkspacePickerPopover
            open={workspacePickerOpen}
            anchorRef={workspaceAnchorRef}
            currentWorkspace={wsPath}
            recentWorkspaces={config?.recentWorkspaces ?? []}
            onClose={() => setWorkspacePickerOpen(false)}
            onSelectWorkspace={handleSelectWorkspace}
            onOpenExistingFolder={handlePickWorkspace}
            onWorkspaceCreated={handleWorkspaceCreated}
          />
        </Suspense>
      )}

      {showSettings && config && (
        <Suspense fallback={null}>
          <LazySettingsCenter
            config={config}
            engines={engines}
            theme={theme}
            workspacePath={wsPath}
            initialTab={settingsInitialTab}
            approvalRules={approvalRules}
            approvalAudit={approvalAudit}
            onRemoveApprovalRule={removeApprovalRule}
            onClearApprovalRules={clearApprovalRules}
            onChangeTheme={(nextTheme) => setTheme(nextTheme)}
            onClose={() => setShowSettings(false)}
            onOpenGettingStarted={() => { setShowSettings(false); setShowGettingStarted(true); }}
            onSave={saveSettings}
            onResetConfig={async () => {
              const fresh = await window.agentHub.resetConfig();
              applySettingsDefaults(fresh);
              setEngines(await window.agentHub.getEngines());
              return fresh;
            }}
            onAutoDetect={detectLocalEngines}
            onProbe={window.agentHub.probeEngine}
            onImported={(id) => { void loadSession(id); }}
            onPickWorkspace={async () => {
              const selected = await window.agentHub.pickWorkspaceFolder();
              if (selected) setConfig(await window.agentHub.getConfig());
              return selected;
            }}
            onOpenIntegration={(view) => {
              setShowSettings(false);
              setActiveView(view);
            }}
            onRefreshAllQuotasAndModels={handleRefreshAllQuotasAndModels}
          />
        </Suspense>
      )}

      {showGettingStarted && config && (
        <Suspense fallback={null}>
          <LazyGettingStarted defaultWorkspace={config.defaultWorkspace} activeWorkspace={activeSession?.workspacePath}
            codex={config.engines.codex}
            onSaveCodexMode={async (localSessionMode) => {
              const current = await window.agentHub.getConfig();
              if (current.engines.codex.connectionMode !== 'local') {
                throw new Error(t('接入方式已更改，请在「引擎与账户」确认。', 'Connection mode changed. Review Engines & accounts.'));
              }
              await saveSettings({ ...current, engines: { ...current.engines, codex: { ...current.engines.codex, localSessionMode } } }, current);
            }}
            onDetect={detectLocalEngines} onProbe={window.agentHub.probeEngine}
            onPickWorkspace={() => window.agentHub.pickDirectory({ defaultPath: wsPath, title: t('选择项目工作区文件夹', 'Choose a project folder') })}
            onClose={closeGettingStarted} onFinish={finishGettingStarted} />
        </Suspense>
      )}

      {bootstrapError && (
        <div className="app-toast" role="alert">
          <span>{t('加载 Tape 工作台失败', 'Could not load the Tape workbench')}. {bootstrapError}</span>
          <button type="button" className="pill-btn" onClick={() => {
            setBootstrapError('');
            setBootstrapAttempt((attempt) => attempt + 1);
          }}>{t('重试', 'Retry')}</button>
        </div>
      )}

      {toast && !bootstrapError && (
        <div className="app-toast" role="status" aria-live="polite" aria-atomic="true">
          {ui(toast.key, ...toast.values)}
        </div>
      )}
    </div>
  );
}
