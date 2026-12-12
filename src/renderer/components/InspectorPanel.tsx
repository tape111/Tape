import { RefreshDetails, ResetClock } from './RefreshDetails';
import { expiredQuota, quotaWindow } from '../../shared/quota-display';
import { AGENT_LABELS as AGENT_LABEL } from '../../shared/agents';
import { useUiCopy, useLocale } from "../utils/locale";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  Eraser,
  History,
  Link2,
  ListChecks,
  Minimize2,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AgentId,
  ApprovalAuditEntry,
  ApprovalRequest,
  ApprovalRule,
  ChatSession,
  EngineStatusSnapshot,
  ExternalAgentThread,
  ExternalDiscoverySnapshot,
  ExternalTaskItem,
  JobRecordSummary,
  MemoryCategory,
  RunRecord,
  UserPreferencesSnapshot,
  WorkspaceMemoryEntry,
  WorkspaceMemorySnapshot,
} from '../../shared/types';
import { computeCacheHitStats, computeWindowUsage, type CacheHitStats } from '../../shared/model-windows';
import { AgentIcon } from './AgentIcon';

/** Display labels: `anti` always renders as Antigravity; `AgentId` stays internal. */


const MEMORY_CATEGORY_LABEL: Record<MemoryCategory, string> = {
  convention: '约定',
  command: '命令',
  constraint: '约束',
  architecture: '架构',
  preference: '偏好',
  note: '备注',
};

export type AuxTab =
  | 'context'
  | 'memory'
  | 'tasks'
  | 'usage'
  | 'jobs';

const INSPECTOR_SEGMENTS = [
  ['memory', '记忆', '全局个人习惯与项目规范'],
  ['context', '上下文', '窗口占用、固定背景与审批规则'],
  ['tasks', '外部', '外部会话与任务板'],
  ['usage', '用量', '引擎用量、配额与后台任务'],
] as const;

type TaskFilter = 'doing' | 'blocked' | 'all';
type ThreadFilter = 'all' | AgentId;
type WorkspaceScope = 'current' | 'all';

export interface InspectorApprovalProps {
  pendingApprovals?: ApprovalRequest[];
  approvalRules?: ApprovalRule[];
  approvalAudit?: ApprovalAuditEntry[];
  onOpenApprovalModal?: () => void;
  onRemoveApprovalRule?: (ruleId: string) => Promise<void>;
  onClearApprovalRules?: () => Promise<void>;
}

export interface InspectorPanelProps extends InspectorApprovalProps {
  standalone?: boolean;
  open?: boolean;
  onClose?: () => void;
  width?: number;
  onChangeWidth?: (width: number) => void;
  session: ChatSession | null;
  engines: EngineStatusSnapshot[];
  jobs: JobRecordSummary[];
  discovery: ExternalDiscoverySnapshot | null;
  tab: AuxTab;
  onTabChange: (tab: AuxTab) => void;
  onRefreshJobs: () => void;
  onRefreshAllQuotasAndModels: () => void;
  onRefreshDiscovery: () => void;
  onResetEngineSession: (agent: AgentId) => void;
  onImportTask: (task: ExternalTaskItem, asLead: boolean) => void;
  onAttachThread: (thread: ExternalAgentThread) => void;
  onSessionChange?: (session: ChatSession) => void;
  /** Optional: parent-owned pruning pass for oversized / repetitive memory entries. */
  onPruneMemory?: () => Promise<void> | void;
  autoCompactThresholdPct?: number;
  /** Whether automatic thread compaction is enabled; hides the hint when off. */
  autoCompactEnabled?: boolean;
  onOpenRun?: (messageId: string) => void;
}

function parsePercent(raw?: string): number | null {
  if (!raw) return null;
  const match = raw.match(/(\d+(?:\.\d+)?)\s*%/);
  return match ? Math.max(0, Math.min(100, Number(match[1]))) : null;
}

function quotaTone(pct: number | null, warnAt: number, dangerAt: number): '' | 'warn' | 'danger' {
  if (pct === null) return '';
  if (pct <= dangerAt) return 'danger';
  if (pct <= warnAt) return 'warn';
  return '';
}

function formatResetAt(raw?: string): string {
  if (!raw) return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function compactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

const CacheHitBadge: React.FC<{ stats: CacheHitStats }> = ({ stats }) => {
  const ui = useUiCopy();
  if (stats.hitRatePct === null || stats.cachedTokens <= 0) return null;
  return (
    <span
      className={`cache-badge cache-badge--${stats.tier}`}
      title={`Prompt Cache 命中：${stats.cachedTokens} / ${stats.inputTokens} tokens (${stats.hitRatePct}%)`}
    >
      <Zap size={10} />
      <span>{stats.hitRatePct}{ui("% 缓存")}</span>
    </span>
  );
};

function relativeTime(iso?: string): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  const date = new Date(ms);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/** Normalizes a workspace path for case-insensitive, slash-agnostic comparison. */
function normalizeWorkspacePath(raw?: string): string {
  if (!raw) return '';
  const slashed = raw.trim().replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
  return slashed.replace(/\/+$/, '');
}

function WorkspaceApprovalRules({ workspace, approvalRules, onRemoveApprovalRule, onClearApprovalRules }:
  Pick<InspectorApprovalProps, 'approvalRules' | 'onRemoveApprovalRule' | 'onClearApprovalRules'> & { workspace: string }) {
  const ui = useUiCopy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rules = workspace ? (approvalRules ?? []).filter((rule) => normalizeWorkspacePath(rule.workspacePath) === workspace) : [];
  if (rules.length === 0) return null;

  async function revoke(action: () => Promise<void>, failureMessage: string) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch {
      setError(failureMessage);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="aux-card aux-block-card ctx-approval-card" aria-busy={busy}>
      <div className="ctx-approval-head">
        <span className="aux-block-title">
          <Shield size={12} aria-hidden="true" />
          <span>{ui("工作区审批规则")}</span>
        </span>
        <span className="aux-chip-muted">{rules.length} {ui("条")}</span>
      </div>
      <ul className="approval-rule-list">
        {rules.map((rule) => (
          <li key={rule.id} className="approval-rule-row">
            <span className="inspector-approval-rule-label">
              {rule.agent && <span className="aux-sublabel">{AGENT_LABEL[rule.agent]} · </span>}
              {rule.label}
            </span>
            {onRemoveApprovalRule && (
              <button type="button" className="ctx-head-action" disabled={busy} aria-label={ui("撤销 {0}", rule.label)}
                onClick={() => void revoke(() => onRemoveApprovalRule(rule.id), '未能撤销规则，请重试。')}>{ui("撤销")}</button>
            )}
          </li>
        ))}
      </ul>
      {onClearApprovalRules && (
        <button type="button" className="action-chip ctx-approval-clear" disabled={busy}
          onClick={() => void revoke(onClearApprovalRules, '未能清空规则，请重试。')}>{ui("清空规则")}</button>
      )}
      {error && <div className="workbench-run-error" role="alert">{error}</div>}
    </section>
  );
}

/**
 * Only excludes threads that explicitly belong to another workspace.
 * Threads without cwd (Codex/Antigravity often omit it) are kept, otherwise the
 * "current workspace" default would hide the sessions users want to reuse.
 */
function isInWorkspace(threadCwd: string | undefined, workspacePath: string | undefined): boolean {
  const target = normalizeWorkspacePath(workspacePath);
  if (!target) return true;
  const cwd = normalizeWorkspacePath(threadCwd);
  if (!cwd) return true;
  return cwd === target;
}

function workspaceShortName(raw?: string): string {
  if (!raw) return '未标注';
  const parts = raw.trim().replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : raw.trim();
}

function threadUpdatedRank(thread: ExternalAgentThread): number {
  if (!thread.updatedAt) return 0;
  const ms = Date.parse(thread.updatedAt);
  return Number.isNaN(ms) ? 0 : ms;
}

const UUID_TITLE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_TITLE_RE = /^[0-9a-f]{16,}$/i;
const SYMBOL_ONLY_TITLE_RE = /^[\s\p{P}\p{S}]+$/u;
const GENERIC_TITLE_RE =
  /^(?:untitled|new chat|new conversation|new session|new thread|session|conversation|chat|thread)[\s\p{P}\d]*$/iu;
const GENERIC_TITLE_CN_RE = /^(?:无标题|未命名|新会话|新对话|新聊天|新建会话|新建对话|空白会话)[\s\p{P}\d]*$/u;

/** Drops blank, placeholder, raw-id and symbol-only thread titles. */
function isMeaningfulThread(thread: ExternalAgentThread): boolean {
  const title = (thread.title ?? '').trim();
  if (!title) return false;
  if (title === thread.id.trim()) return false;
  if (title.length <= 1) return false;
  if (UUID_TITLE_RE.test(title) || HEX_TITLE_RE.test(title)) return false;
  if (SYMBOL_ONLY_TITLE_RE.test(title)) return false;
  if (GENERIC_TITLE_RE.test(title) || GENERIC_TITLE_CN_RE.test(title)) return false;
  return true;
}

function taskStatusLabel(status: string): string {
  if (status === 'doing') return '进行中';
  if (status === 'blocked') return '阻塞';
  if (status === 'done') return '完成';
  return status || '待办';
}

function jobStatusLabel(status: JobRecordSummary['status']): string {
  if (status === 'queued') return '排队中';
  if (status === 'running') return '运行中';
  if (status === 'completed') return '已完成';
  if (status === 'failed') return '失败';
  if (status === 'canceled') return '已取消';
  if (status === 'rate_limited') return '限流';
  return status;
}

function externalRuleLabel(source: 'agents_md' | 'claude_md'): string {
  return source === 'agents_md' ? 'AGENTS.md' : 'CLAUDE.md';
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  standalone = false,
  open = true,
  onClose,
  width,
  onChangeWidth,
  session,
  engines,
  jobs,
  discovery,
  tab,
  onTabChange,
  onRefreshJobs,
  onRefreshAllQuotasAndModels,
  onRefreshDiscovery,
  onImportTask,
  onAttachThread,
  onSessionChange,
  onPruneMemory,
  autoCompactThresholdPct = 80,
  autoCompactEnabled = true,
  onOpenRun,
  pendingApprovals,
  approvalRules,
  onOpenApprovalModal,
  onRemoveApprovalRule,
  onClearApprovalRules,
}) => {
  const ui = useUiCopy();
  const { t } = useLocale();
  const drawer = useRef<HTMLElement>(null);
  const resize = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [localWidth, setLocalWidth] = useState<number>();
  const drawerWidth = onChangeWidth ? width ?? localWidth ?? 400 : localWidth ?? width ?? 400;
  const drawerMin = Math.min(280, window.innerWidth);
  const drawerMax = Math.max(drawerMin, Math.floor(window.innerWidth * 0.7));
  const changeDrawerWidth = (next: number) => {
    const size = Math.round(Math.min(drawerMax, Math.max(drawerMin, next)));
    setLocalWidth(size);
    onChangeWidth?.(size);
  };
  const group = tab === 'tasks' ? 'external' : tab === 'context' || tab === 'memory' ? 'context' : 'operations';
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [runError, setRunError] = useState('');
  const sessionId = session?.id;
  useEffect(() => {
    if (!open || (tab !== 'usage' && tab !== 'jobs') || !sessionId) return;
    let active = true;
    setRunError('');
    void window.agentHub.listRuns(sessionId, 30).then((records) => {
      if (active) setRuns(records);
    }).catch((error: unknown) => { if (active) setRunError((error as Error).message); });
    return () => { active = false; };
  }, [open, tab, sessionId, jobs]);
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('doing');
  const [threadFilter, setThreadFilter] = useState<ThreadFilter>('all');
  const [workspaceScope, setWorkspaceScope] = useState<WorkspaceScope>('all');
  const [threadKeyword, setThreadKeyword] = useState('');
  const [tasksOpen, setTasksOpen] = useState(false);

  // Memory: global personal preferences and workspace project conventions.
  const [workspaceMemory, setWorkspaceMemory] = useState<WorkspaceMemorySnapshot | null>(null);
  const [userPreferences, setUserPreferences] = useState<UserPreferencesSnapshot | null>(null);
  const [newDecisionText, setNewDecisionText] = useState('');
  const [newMemoryText, setNewMemoryText] = useState('');
  const [newMemoryCategory, setNewMemoryCategory] = useState<MemoryCategory>('convention');
  const [newPreferenceText, setNewPreferenceText] = useState('');
  const [bootstrappingMemory, setBootstrappingMemory] = useState(false);
  const [memoryBootstrapNote, setMemoryBootstrapNote] = useState('');
  const [compactingAgent, setCompactingAgent] = useState<AgentId | null>(null);
  const [compactNotices, setCompactNotices] = useState<Partial<Record<AgentId, string>>>({});
  const [externalRulesOpen, setExternalRulesOpen] = useState(false);
  const [pruningMemory, setPruningMemory] = useState(false);
  const [memoryPruneNote, setMemoryPruneNote] = useState('');

  // Pinned context is edited locally, saved explicitly, then re-synced from the session prop.
  const [pinnedDraft, setPinnedDraft] = useState('');
  const [pinnedSaving, setPinnedSaving] = useState(false);
  const [pinnedSaved, setPinnedSaved] = useState(false);
  const pinnedSavedTimer = useRef<number | null>(null);

  const workspacePath = session?.workspacePath ?? '';

  const refreshContextData = async () => {
    try {
      setUserPreferences(await window.agentHub.getUserPreferences());
    } catch {
      // ignore preference loading errors
    }
    if (!workspacePath) return;
    try {
      setWorkspaceMemory(await window.agentHub.getWorkspaceMemory(workspacePath));
    } catch {
      // ignore discovery errors
    }
  };

  useEffect(() => {
    if (!open || (tab !== 'context' && tab !== 'memory')) return;
    void refreshContextData();
  }, [open, tab, workspacePath]);

  useEffect(() => {
    setMemoryBootstrapNote('');
    setMemoryPruneNote('');
    setExternalRulesOpen(false);
  }, [workspacePath]);

  useEffect(() => {
    setCompactNotices({});
  }, [session?.id]);

  useEffect(() => {
    setPinnedDraft(session?.pinnedContext ?? '');
  }, [session?.id, session?.pinnedContext]);

  useEffect(() => {
    setPinnedSaved(false);
    if (pinnedSavedTimer.current !== null) {
      window.clearTimeout(pinnedSavedTimer.current);
      pinnedSavedTimer.current = null;
    }
  }, [session?.id]);

  useEffect(
    () => () => {
      if (pinnedSavedTimer.current !== null) window.clearTimeout(pinnedSavedTimer.current);
    },
    [],
  );

  const handleSavePinnedContext = async () => {
    if (!session || pinnedSaving) return;
    if (pinnedDraft === (session.pinnedContext ?? '')) return;
    setPinnedSaving(true);
    try {
      const updated = await window.agentHub.setPinnedContext(session.id, pinnedDraft);
      onSessionChange?.(updated);
      setPinnedSaved(true);
      if (pinnedSavedTimer.current !== null) window.clearTimeout(pinnedSavedTimer.current);
      pinnedSavedTimer.current = window.setTimeout(() => {
        pinnedSavedTimer.current = null;
        setPinnedSaved(false);
      }, 1800);
    } finally {
      setPinnedSaving(false);
    }
  };

  const handleAddDecision = async () => {
    if (!session || !newDecisionText.trim()) return;
    const updated = await window.agentHub.updateSessionBlackboard(session.id, {
      addDecision: newDecisionText.trim(),
    });
    setNewDecisionText('');
    onSessionChange?.(updated);
  };

  const handleToggleDecision = async (id: string) => {
    if (!session) return;
    const updated = await window.agentHub.updateSessionBlackboard(session.id, {
      toggleDecisionId: id,
    });
    onSessionChange?.(updated);
  };

  const handleRemoveDecision = async (id: string) => {
    if (!session) return;
    const updated = await window.agentHub.updateSessionBlackboard(session.id, {
      removeDecisionId: id,
    });
    onSessionChange?.(updated);
  };

  const handleAddMemoryEntry = async () => {
    if (!workspacePath || !newMemoryText.trim()) return;
    const next = await window.agentHub.saveWorkspaceMemoryEntry(workspacePath, {
      text: newMemoryText.trim(),
      category: newMemoryCategory,
      enabled: true,
    });
    setWorkspaceMemory(next);
    setNewMemoryText('');
  };

  const handleAddPreference = async () => {
    if (!newPreferenceText.trim()) return;
    const next = await window.agentHub.saveUserPreference({
      text: newPreferenceText.trim(),
      category: 'preference',
    });
    setUserPreferences(next);
    setNewPreferenceText('');
  };

  const handleTogglePreference = async (entry: WorkspaceMemoryEntry) => {
    const next = await window.agentHub.saveUserPreference({
      id: entry.id,
      text: entry.text,
      enabled: !entry.enabled,
      category: entry.category ?? 'preference',
    });
    setUserPreferences(next);
  };

  const handleDeletePreference = async (id: string) => {
    setUserPreferences(await window.agentHub.deleteUserPreference(id));
  };

  const handleToggleMemoryEntry = async (id: string, text: string, enabled: boolean, category?: MemoryCategory) => {
    if (!workspacePath) return;
    const next = await window.agentHub.saveWorkspaceMemoryEntry(workspacePath, {
      id,
      text,
      enabled,
      category,
    });
    setWorkspaceMemory(next);
  };

  const handleDeleteMemoryEntry = async (id: string) => {
    if (!workspacePath) return;
    const next = await window.agentHub.deleteWorkspaceMemoryEntry(workspacePath, id);
    setWorkspaceMemory(next);
  };

  const handleToggleExternalMemory = async (source: 'agents_md' | 'claude_md', enabled: boolean) => {
    if (!workspacePath) return;
    const next = await window.agentHub.toggleExternalMemorySource(workspacePath, source, enabled);
    setWorkspaceMemory(next);
  };

  const handleBootstrapWorkspaceMemory = async () => {
    if (!workspacePath || bootstrappingMemory) return;
    setBootstrappingMemory(true);
    setMemoryBootstrapNote('');
    try {
      const result = await window.agentHub.bootstrapWorkspaceMemory(workspacePath);
      setWorkspaceMemory(result.memory);
      setMemoryBootstrapNote(
        result.addedCount > 0
          ? `已从仓库提炼 ${result.addedCount} 条项目知识`
          : '当前项目知识已覆盖，无新增条目',
      );
    } catch {
      setMemoryBootstrapNote('扫描失败，请稍后重试');
    } finally {
      setBootstrappingMemory(false);
    }
  };

  const handlePruneMemory = async () => {
    const prune = onPruneMemory;
    if (!prune || pruningMemory) return;
    setPruningMemory(true);
    setMemoryPruneNote('');
    try {
      await prune();
      await refreshContextData();
      setMemoryPruneNote('已清理冗余条目');
    } catch {
      setMemoryPruneNote('清理失败，请稍后重试');
    } finally {
      setPruningMemory(false);
    }
  };

  const handleCompactEngineThread = async (agent: AgentId) => {
    if (!session || compactingAgent) return;
    setCompactingAgent(agent);
    setCompactNotices((prev) => ({ ...prev, [agent]: '' }));
    try {
      const result = await window.agentHub.compactEngineThread(session.id, agent);
      onSessionChange?.(result.session);
      setCompactNotices((prev) => ({ ...prev, [agent]: '已压缩，续聊已接续' }));
    } catch {
      setCompactNotices((prev) => ({ ...prev, [agent]: '压缩失败，请稍后重试' }));
    } finally {
      setCompactingAgent(null);
    }
  };

  const pinnedDirty = pinnedDraft !== (session?.pinnedContext ?? '');

  /** The latest completed assistant reply for each engine actually in use. */
  const engineThreadCards = useMemo(() => {
    const messages = session?.messages ?? [];
    return (['anti', 'codex', 'dsh'] as AgentId[]).map((agent) => {
      const sid = session?.engineSessions?.[agent];
      const completed = messages.filter(
        (message) => message.role === 'assistant' && message.agent === agent && message.status === 'completed',
      );
      const boundReply = sid
        ? completed.slice().reverse().find((message) => message.engineSessionId === sid)
        : undefined;
      const latest = boundReply ?? completed[completed.length - 1];
      return { agent, sid, latest };
    }).filter((card) => Boolean(card.sid));
  }, [session]);

  const taskCounts = discovery?.taskCounts ?? { total: 0, doing: 0, blocked: 0, done: 0 };

  const allTasks = useMemo<ExternalTaskItem[]>(() => discovery?.tasks ?? [], [discovery]);
  const allThreads = useMemo<ExternalAgentThread[]>(() => discovery?.threads ?? [], [discovery]);
  const normalizedWorkspace = normalizeWorkspacePath(session?.workspacePath);

  const meaningfulThreads = useMemo(
    () =>
      allThreads
        .filter(isMeaningfulThread)
        .sort((a, b) => threadUpdatedRank(b) - threadUpdatedRank(a)),
    [allThreads],
  );


  const otherWorkspaceCount = useMemo(() => {
    if (!normalizedWorkspace) return 0;
    return meaningfulThreads.filter((thread) => {
      const cwd = normalizeWorkspacePath(thread.cwd);
      return cwd !== '' && cwd !== normalizedWorkspace;
    }).length;
  }, [meaningfulThreads, normalizedWorkspace]);

  const visibleThreads = useMemo(() => {
    const keyword = threadKeyword.trim().toLowerCase();
    return meaningfulThreads
      .filter((thread) => {
        if (threadFilter !== 'all' && thread.agent !== threadFilter) return false;
        if (workspaceScope === 'current' && !isInWorkspace(thread.cwd, session?.workspacePath)) return false;
        if (keyword) {
          const haystack = `${thread.title}\n${thread.cwd ?? ''}\n${thread.model ?? ''}`.toLowerCase();
          if (!haystack.includes(keyword)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        // Float exact current-workspace threads to the top, then sort by recency.
        if (normalizedWorkspace) {
          const aExact = normalizeWorkspacePath(a.cwd) === normalizedWorkspace ? 1 : 0;
          const bExact = normalizeWorkspacePath(b.cwd) === normalizedWorkspace ? 1 : 0;
          if (aExact !== bExact) return bExact - aExact;
        }
        return threadUpdatedRank(b) - threadUpdatedRank(a);
      });
  }, [meaningfulThreads, threadFilter, workspaceScope, threadKeyword, session?.workspacePath, normalizedWorkspace]);

  const visibleTasks = useMemo(() => {
    if (taskFilter === 'doing') return allTasks.filter((task) => task.status === 'doing');
    if (taskFilter === 'blocked') return allTasks.filter((task) => task.status === 'blocked');
    return allTasks;
  }, [allTasks, taskFilter]);


  const boundEngineCount = engineThreadCards.length;
  const blackboard = session?.blackboard;
  const decisions = blackboard?.decisions ?? [];
  const modifiedFiles = blackboard?.modifiedFiles ?? [];
  const modifiedFileCount = modifiedFiles.length;
  const currentTopic = blackboard?.currentTask?.trim() || blackboard?.goal?.trim() || '未设置';
  const memoryEntries = workspaceMemory?.entries ?? [];
  const externalFiles = workspaceMemory?.externalFiles ?? [];
  const preferenceEntries = userPreferences?.entries ?? [];
  const enabledPreferenceCount = preferenceEntries.filter((entry) => entry.enabled).length;
  const memoryChars = memoryEntries.reduce((sum, entry) => sum + entry.text.length, 0);

  return (
    <aside ref={drawer} className={`aux-pane${standalone ? ' inspector-standalone' : ' inspector-embedded'}`} aria-label={ui("辅助")} inert={!open || undefined} data-open={open}
      style={standalone ? { '--aux-width': `${drawerWidth}px` } as React.CSSProperties : undefined}>
      {standalone && <div className="inspector-resizer workbench-resizer" role="separator" tabIndex={0}
        aria-label={ui("调整辅助宽度")} aria-orientation="vertical" aria-valuemin={drawerMin} aria-valuemax={drawerMax}
        aria-valuenow={Math.max(drawerMin, Math.min(drawerMax, drawerWidth))}
        style={{ inset: '0 auto 0 -4px', width: 8, cursor: 'col-resize' }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          resize.current = { pointerId: event.pointerId, x: event.clientX,
            width: drawer.current?.getBoundingClientRect().width ?? drawerWidth };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = resize.current;
          if (start?.pointerId === event.pointerId) changeDrawerWidth(start.width + start.x - event.clientX);
        }}
        onLostPointerCapture={(event) => { if (resize.current?.pointerId === event.pointerId) resize.current = null; }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const currentWidth = drawer.current?.getBoundingClientRect().width ?? drawerWidth;
          changeDrawerWidth(currentWidth + (event.key === 'ArrowLeft' ? 24 : -24));
        }} />}
      <div className="inspector-seg-tabs" role="tablist" aria-label={ui("辅助内容")}>
        {INSPECTOR_SEGMENTS.map(([value, label, hint]) => <button key={value} type="button" role="tab"
          className={`inspector-seg-tab${tab === value ? ' is-active' : ''}`} aria-selected={tab === value}
          title={hint} onClick={() => {
            onTabChange(value);
            if (value === 'usage') onRefreshJobs();
          }}>{label}</button>)}
        {standalone && onClose && <button type="button" className="workbench-hide inspector-close inspector-seg-close"
          title={ui("关闭辅助")} aria-label={ui("关闭辅助")} onClick={onClose}><X size={14} /></button>}
      </div>

      <div className="aux-body">
        {group === 'external' && (
          <>
            <div className="inspector-toolbar">
              <span className="inspector-toolbar-meta">
                {visibleThreads.length} {ui("个会话")}{allTasks.length > 0 ? ` · ${allTasks.length} 个任务` : ''}
              </span>
              <button
                className="chrome-icon-btn aux-refresh"
                onClick={onRefreshDiscovery}
                title={ui("重新扫描外部会话与任务板")}
                aria-label={ui("重新扫描外部会话与任务板")}
              >
                <RefreshCw size={11} />
              </button>
            </div>

            <div className="filter-pills">
              {(
                [
                  ['current', '当前工作区'],
                  ['all', '全部工作区'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  className={`filter-pill ${workspaceScope === value ? 'active' : ''}`}
                  onClick={() => setWorkspaceScope(value)}
                  aria-pressed={workspaceScope === value}
                  title={
                    value === 'current'
                      ? '只显示属于当前工作区的会话；未标注工作区的会话仍会保留'
                      : '显示全部工作区的会话'
                  }
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="filter-pills">
              {(
                [
                  ['all', '全部'],
                  ['anti', AGENT_LABEL.anti],
                  ['codex', AGENT_LABEL.codex],
                  ['dsh', AGENT_LABEL.dsh],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  className={`filter-pill ${threadFilter === value ? 'active' : ''}`}
                  onClick={() => setThreadFilter(value)}
                  aria-pressed={threadFilter === value}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="ext-thread-search">
              <Search size={11} />
              <input
                className="ext-thread-search-input"
                type="text"
                value={threadKeyword}
                onChange={(event) => setThreadKeyword(event.target.value)}
                placeholder={ui("搜索标题、工作区或模型…")}
                aria-label={ui("搜索外部会话")}
                spellCheck={false}
              />
              {threadKeyword && (
                <button
                  className="ext-search-clear"
                  onClick={() => setThreadKeyword('')}
                  aria-label={ui("清除搜索关键词")}
                  title={ui("清除关键词")}
                >
                  <X size={10} />
                </button>
              )}
            </div>

            <div className="ext-thread-list">
              {visibleThreads.length === 0 ? (
                <div className="ext-thread-empty">
                  {meaningfulThreads.length === 0 ? (
                    <>
                      <span>{ui("暂无外部会话")}</span>
                    </>
                  ) : (
                    <>
                      <span>{ui("没有匹配的会话")}</span>
                      {workspaceScope === 'current' && otherWorkspaceCount > 0 && (
                        <button className="filter-pill" onClick={() => setWorkspaceScope('all')}>
                          {ui("查看全部工作区 ·")}{' '}{otherWorkspaceCount}
                        </button>
                      )}
                      {(threadFilter !== 'all' || threadKeyword.trim().length > 0) && (
                        <button
                          className="filter-pill"
                          onClick={() => {
                            setThreadFilter('all');
                            setThreadKeyword('');
                          }}
                        >
                          {ui("清除筛选")}{' '}</button>
                      )}
                    </>
                  )}
                </div>
              ) : (
                visibleThreads.map((thread) => {
                  const imported = session?.externalImports?.[`${thread.agent}:${thread.id}`]?.status === 'completed';
                  const agentLabel = AGENT_LABEL[thread.agent];
                  const importLabel = ui('复制到 Tape');
                  return (
                    <div
                      className={`ext-thread-card${imported ? ' is-bound' : ''}`}
                      key={`${thread.agent}-${thread.id}`}
                    >
                      <div className="ext-thread-card-head">
                        <span className={`thread-agent-icon ${thread.agent}`}>
                          <AgentIcon agent={thread.agent} size={13} />
                        </span>
                        <div className="ext-thread-title-block">
                          <div className="thread-title-line">
                            <span
                              className={`thread-agent-name ${thread.agent}`}
                              style={{ textTransform: 'none' }}
                            >
                              {agentLabel}
                            </span>
                            <span className="ext-thread-title" title={thread.title}>
                              {thread.title}
                            </span>
                          </div>
                          <div className="ext-thread-meta">
                            <span
                              className="ext-thread-workspace"
                              title={thread.cwd ?? ui('该会话未标注工作区')}
                            >
                              {workspaceShortName(thread.cwd)}
                            </span>
                            <span>{relativeTime(thread.updatedAt)}</span>
                            {thread.model && (
                              <span className="thread-model" title={thread.model}>
                                {thread.model}
                              </span>
                            )}
                            {thread.totalTokens !== undefined && (
                              <span className="ext-thread-tokens">
                                {compactTokens(thread.totalTokens)} tok
                              </span>
                            )}
                          </div>
                        </div>
                        {imported && (
                          <span className="bound-badge">
                            <Check size={10} />
                            <span>{ui("已导入")}</span>
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="ext-attach-btn ext-native-import-btn"
                        onClick={() => onAttachThread(thread)}
                        aria-label={`${importLabel} · ${agentLabel} · ${thread.title}`}
                        title={ui('复制到 Tape 中的独立会话')}
                      >
                        <Link2 size={11} />
                        <span>{importLabel}</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

          </>
        )}
        {group === 'external' && allTasks.length > 0 && (
              <div className={`task-board-fold${tasksOpen ? ' open' : ''}`}>
                <button
                  className="task-board-toggle"
                  onClick={() => setTasksOpen((open) => !open)}
                  aria-expanded={tasksOpen}
                  title={ui(tasksOpen ? '收起任务板' : '展开任务板')}
                >
                  {tasksOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <ListChecks size={12} />
                  <span className="task-board-toggle-label">{ui("任务板 ·")}{' '}{allTasks.length}</span>
                  <span className="task-board-inline-meta">
                    {ui("进行中")}{' '}{taskCounts.doing} {ui("· 阻塞")}{' '}{taskCounts.blocked}
                  </span>
                </button>

                {tasksOpen && (
                  <div className="task-board-body">
                    <div className="task-board-meta">
                      <span>
                        {ui("完成")}{' '}{taskCounts.done} {ui("· 共")}{' '}{taskCounts.total}
                      </span>
                      <span
                        className="taskboard-path"
                        title={discovery?.taskboardPath ?? '未发现 collab/taskboard.jsonl'}
                      >
                        {discovery?.taskboardPath ? 'collab/taskboard.jsonl' : '未发现任务板'}
                      </span>
                    </div>

                    <div className="filter-pills">
                      {(
                        [
                          ['doing', '进行中'],
                          ['blocked', '阻塞'],
                          ['all', '全部'],
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          className={`filter-pill ${taskFilter === value ? 'active' : ''}`}
                          onClick={() => setTaskFilter(value)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="task-list">
                      {visibleTasks.length === 0 ? (
                        <div className="aux-empty">{ui("暂无匹配任务")}</div>
                      ) : (
                        visibleTasks.map((task) => (
                          <div className={`task-card status-${task.status}`} key={task.id}>
                            <div className="task-card-head">
                              <span className={`task-status-dot ${task.status}`} />
                              <span className="task-id">{task.id}</span>
                              <span className="task-owner">{task.owner || '未指派'}</span>
                              <span className={`task-status-pill ${task.status}`}>
                                {taskStatusLabel(task.status)}
                              </span>
                            </div>
                            <div className="task-card-title">{task.title}</div>
                            {(task.note || task.acceptance) && (
                              <div className="task-card-note">
                                {task.note && <span>{task.note}</span>}
                                {task.acceptance && (
                                  <span className="task-acceptance">{ui("验收：")}{task.acceptance}</span>
                                )}
                              </div>
                            )}
                            <div className="task-card-foot">
                              <span className="task-artifacts">
                                {task.artifacts && task.artifacts.length > 0
                                  ? `${task.artifacts.length} 个文件`
                                  : '无附件'}
                              </span>
                              <div className="task-card-actions">
                                <button className="micro-btn lead" onClick={() => onImportTask(task, true)}>
                                  <Sparkles size={10} />
                                  <span>{ui("交给统筹")}</span>
                                </button>
                                <button className="micro-btn" onClick={() => onImportTask(task, false)}>
                                  <Plus size={10} />
                                  <span>{ui("填入输入")}</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
        )}

        {group === 'operations' && tab === 'usage' && (
          <>
            <div className="inspector-toolbar">
              <span className="inspector-toolbar-meta">{ui("引擎配额与模型")}</span>
              <button
                className="chrome-icon-btn aux-refresh"
                onClick={onRefreshAllQuotasAndModels}
                title={ui("刷新配额、余额与模型")}
                aria-label={ui("刷新配额、余额与模型")}
              >
                <RefreshCw size={11} />
              </button>
            </div>

            {engines.map((eng) => {
              const tokenCount = (n: number) => eng.todayCalls > 0 && eng.todayUnreportedCalls === eng.todayCalls ? '—' : n.toLocaleString();
              const todayCache = computeCacheHitStats({
                inputTokens: eng.todayInputTokens,
                cachedInputTokens: eng.todayCachedTokens,
              });
              return (
              <div className="aux-card" key={eng.agent}>
                <div className="quota-engine-head">
                  <span className={`engine-id ${eng.agent}`}>
                    <AgentIcon agent={eng.agent} size={13} />
                    <span>{AGENT_LABEL[eng.agent]}</span>
                  </span>
                  <div className="quota-pills">
                    {eng.planLabel && <span className="plan-pill">{eng.planLabel}</span>}
                  </div>
                </div>

                <RefreshDetails engine={eng} />
                {eng.balanceText && (
                  <div className="balance-line">
                    <span>{ui("余额")}</span>
                    <strong>{eng.balanceText}</strong>
                  </div>
                )}

                <div className="aux-kv-grid">
                  <div>
                    {ui("今日调用")}{' '}<span className="aux-val">{eng.todayCalls}</span>
                    {!!eng.todayUnreportedCalls && <small> · {ui('用量未上报 {0} 次', eng.todayUnreportedCalls)}</small>}
                  </div>
                  <div>
                    {ui("输入")}{' '}<span className="aux-val">{tokenCount(eng.todayInputTokens)}</span>
                  </div>
                  <div>
                    {ui("缓存")}{' '}<span className="aux-val">{tokenCount(eng.todayCachedTokens)}</span>
                    <CacheHitBadge stats={todayCache} />
                  </div>
                  <div>
                    {ui("输出")}{' '}<span className="aux-val">{tokenCount(eng.todayOutputTokens)}</span>
                  </div>
                  <div>
                    {ui("运行中")}{' '}<span className="aux-val">{eng.activeJobs}</span>
                  </div>
                </div>

                {eng.quotaLines && eng.quotaLines.length > 0 && (
                  <div className="quota-list">
                    {eng.quotaLines.map((quota, idx) => {
                      const expired = expiredQuota(quota);
                      const pct = expired ? null : parsePercent(quota.remaining);
                      const tone = quotaTone(pct, eng.agent === 'codex' ? 25 : 20, eng.agent === 'codex' ? 12 : 10);
                      return (
                        <div className="quota-row" key={`${eng.agent}-${idx}`}>
                          <div className="quota-row-head">
                            <span>
                              {quota.group.replace(' Models', '')} · {quotaWindow(quota.window) || quota.window}
                            </span>
                            <strong>{expired ? t('待刷新','Due') : quota.remaining}</strong>
                          </div>
                          <div className="quota-mini-track">
                            <div
                              className={`quota-fill ${eng.agent} ${tone}`}
                              style={{ width: `${pct ?? 0}%` }}
                            />
                          </div>
                          {!expired && Number.isFinite(Date.parse(quota.resetAt)) && (
                            <div className="quota-reset">{ui("重置")}{' '}{formatResetAt(quota.resetAt)} · <ResetClock at={quota.resetAt} /></div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {eng.quotaNote && <div className="quota-note">{eng.quotaNote}</div>}

                {eng.lastError && (
                  <div className="quota-error">
                    <span>{ui("最近错误")}</span>
                    <span>{eng.lastError}</span>
                  </div>
                )}
              </div>
              );
            })}
          </>
        )}

        {group === 'operations' && tab === 'usage' && (
          <details className="workbench-inspector-fold" open>
            <summary><History size={13} /> {ui("运行历史")}</summary>
            {runError ? <div className="aux-empty" role="status">{runError}</div> :
              !runs ? <div className="aux-empty">{sessionId ? '正在读取运行记录…' : '当前没有会话'}</div> :
              runs.length === 0 ? <div className="aux-empty">{ui("暂无运行记录")}</div> : runs.map((run) => (
                <div className="workbench-run-row" key={run.runId}>
                  <span><strong>{run.kind === 'lead' ? ui("统筹") : run.kind === 'council' ? ui("议会") : ui("直聊")}</strong> · {AGENT_LABEL[run.primaryAgent]}</span>
                  <span>{jobStatusLabel(run.status)} · {new Date(run.createdAt).toLocaleString()}</span>
                  {run.round && <span>{ui("第")}{' '}{run.round}{run.maxRounds ? `/${run.maxRounds}` : ''} {ui("轮 ·")}{' '}{run.trackCount} {ui("轨")}</span>}
                  {run.error && <span className="workbench-run-error">{run.error}</span>}
                  {run.kind !== 'direct' && onOpenRun && <button type="button" onClick={() => onOpenRun(run.messageId)}>{ui("打开主轨")}</button>}
                </div>
              ))}
          </details>
        )}

        <Localized>{(t) => {
          const statusLabel = (status: JobRecordSummary['status']) => t(jobStatusLabel(status), ({
            queued: 'Queued', running: 'Running', completed: 'Completed', failed: 'Failed',
            canceled: 'Canceled', rate_limited: 'Rate limited',
          } as Record<string, string>)[status] ?? status);
          return <>
        {group === 'operations' && tab === 'usage' && (
          <details className="workbench-inspector-fold">
            <summary>{t("后台任务", "Background jobs")} · {jobs.length}</summary>
            {jobs.length === 0 ? (
              <div className="aux-empty">{t("暂无作业记录", "No job records")}</div>
            ) : (
              jobs.slice(0, 10).map((job) => (
                <div className="workbench-run-row" key={job.jobId}>
                  <span><strong>{AGENT_LABEL[job.agent]}</strong> · {job.label || t('运行任务', 'Job')}</span>
                  <span>{statusLabel(job.status)} · {new Date(job.createdAt).toLocaleString()}</span>
                  {job.error && <span className="workbench-run-error">{job.error}</span>}
                </div>
              ))
            )}
          </details>
        )}

        {group === 'operations' && tab === 'jobs' && <details className="workbench-inspector-fold" open>
          <summary>{t("后台任务", "Background jobs")}</summary>
          {jobs.length === 0 ? (
            <div className="aux-empty">{t("暂无作业记录", "No job records")}</div>
          ) : (
            jobs.map((job) => (
              <div className="aux-card" key={job.jobId}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className={`engine-id ${job.agent}`} style={{ fontSize: 11.5 }}>
                    <AgentIcon agent={job.agent} size={12} />
                    <span>{AGENT_LABEL[job.agent]}</span>
                  </span>
                  <span className={`engine-state-text ${job.status}`}>{statusLabel(job.status)}</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-primary)', wordBreak: 'break-word' }}>
                  {job.label || t('运行任务', 'Job')}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                  {new Date(job.createdAt).toLocaleTimeString()}{job.exitCode !== undefined ? t(` · 退出码 ${job.exitCode}`, ` · Exit code ${job.exitCode}`) : ''}
                </div>
                {job.error && (
                  <div style={{ fontSize: 11, color: 'var(--danger)', wordBreak: 'break-word' }}>{job.error}</div>
                )}
              </div>
            ))
          )}
        </details>}
          </>;
        }}</Localized>

        {group === 'context' && tab === 'context' && (
          <div className="ctx-stack ctx-clean-stack">
            {Boolean(pendingApprovals?.length) && (
              <button type="button" className="pill-btn inspector-approval-pending" disabled={!onOpenApprovalModal}
                style={{ alignSelf: 'flex-start', maxWidth: '100%', whiteSpace: 'normal', textAlign: 'left' }}
                onClick={onOpenApprovalModal}>
                <ShieldAlert size={13} aria-hidden="true" /> {ui("待审批")}{' '}{pendingApprovals?.length}
              </button>
            )}
            <div className="inspector-toolbar">
              <span className="inspector-toolbar-meta">
                {boundEngineCount} {ui("个活跃引擎 ·")}{' '}{decisions.length} {ui("条固定决策")}{' '}</span>
              <button
                className="chrome-icon-btn aux-refresh"
                onClick={() => void refreshContextData()}
                title={ui("刷新上下文")}
                aria-label={ui("刷新上下文")}
              >
                <RefreshCw size={11} />
              </button>
            </div>

            {/* Clean context: window occupancy, pinned background, goal & decisions, approval rules */}
            <section className="ctx-clean-section">
              <div className="ctx-clean-head">
                <span className="ctx-clean-title">{ui("上下文窗口")}</span>
                <span className="ctx-clean-sub">{ui("占用过高时一键压缩")}</span>
              </div>
              {engineThreadCards.length === 0 ? (
                <div className="aux-empty-inline">{ui("当前会话尚无引擎上下文")}</div>
              ) : (
                engineThreadCards.map(({ agent, sid, latest }) => {
                  const windowUsage = computeWindowUsage(latest?.usage, agent, latest?.model);
                  const windowPct = windowUsage.usedPct;
                  const windowLimit = windowUsage.limitTokens;
                  return (
                    <div className={`ctx-engine-usage ctx-engine-usage--${agent}`} key={agent}>
                      <div className="ctx-engine-usage-head">
                        <span className={`engine-id ${agent}`}>
                          <AgentIcon agent={agent} size={13} />
                          <span>{AGENT_LABEL[agent]}</span>
                        </span>
                        <button
                          type="button"
                          className="action-chip ctx-compress-btn"
                          onClick={() => void handleCompactEngineThread(agent)}
                          disabled={!sid || compactingAgent !== null}
                          title={ui("压缩当前引擎上下文并继续续聊")}
                        >
                          <Minimize2 size={10} />
                          <span>{compactingAgent === agent ? '压缩中…' : '压缩上下文'}</span>
                        </button>
                      </div>
                      {windowPct !== null && windowLimit !== null ? (
                        <>
                          <div className="ctx-usage-line">
                            <span className="ctx-usage-pct">{windowPct}%</span>
                            <span className="ctx-usage-tokens">
                              {compactTokens(windowUsage.inputTokens ?? 0)} / {compactTokens(windowLimit)}
                            </span>
                          </div>
                          <div
                            className="window-meter ctx-window-meter"
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={windowPct}
                            aria-label={ui("{0} 上下文窗口占用", AGENT_LABEL[agent])}
                          >
                            <div
                              className={`window-meter-fill status-${windowUsage.status}`}
                              style={{ width: `${windowPct}%` }}
                            />
                          </div>
                          {autoCompactEnabled && (
                            <span className="ctx-auto-note">
                              {ui("自动压缩已开启 ·")}{' '}{autoCompactThresholdPct}{ui("% 阈值")}{' '}</span>
                          )}
                        </>
                      ) : (
                        <div className="aux-empty-inline">{ui("暂无窗口占用数据")}</div>
                      )}
                      {compactNotices[agent] && (
                        <div className="thread-compact-note" role="status">
                          {compactNotices[agent]}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </section>

            <section className="ctx-clean-section">
              <div className="ctx-clean-head">
                <span className="ctx-clean-title">
                  <Pin size={12} />
                  <span>{ui("会话固定背景")}</span>
                </span>
                {pinnedDirty && <span className="aux-pinned-dirty">{ui("未保存")}</span>}
              </div>
              <textarea
                className="aux-pinned-textarea"
                rows={3}
                value={pinnedDraft}
                onChange={(event) => setPinnedDraft(event.target.value)}
                placeholder={ui("记录各引擎共享的背景、术语与约束")}
                aria-label={ui("会话固定背景")}
                spellCheck={false}
                disabled={!session}
              />
              <div className="aux-pinned-foot">
                <span className="aux-pinned-count">
                  {pinnedDraft.length.toLocaleString()} {ui("字符")}{' '}</span>
                <div className="aux-pinned-actions">
                  {pinnedSaved && !pinnedDirty && <span className="aux-pinned-saved">{ui("已保存")}</span>}
                  <button
                    type="button"
                    className="action-chip"
                    disabled={!session || !pinnedDirty || pinnedSaving}
                    onClick={() => void handleSavePinnedContext()}
                  >
                    <Check size={11} />
                    <span>{pinnedSaving ? '保存中…' : ui("保存")}</span>
                  </button>
                </div>
              </div>
            </section>

            <section className="ctx-clean-section">
              <div className="ctx-clean-head">
                <span className="ctx-clean-title">
                  <BookMarked size={12} />
                  <span>{ui("会话目标与关键决策")}</span>
                </span>
                <span className="ctx-clean-count">{decisions.length} {ui("条固定")}</span>
              </div>

              <div className="ctx-bb-topic">
                <span className="ctx-bb-label">{ui("当前主题")}</span>
                <span className="ctx-bb-value">{currentTopic}</span>
              </div>

              <div className="aux-inline-form">
                <input
                  className="aux-mini-input"
                  value={newDecisionText}
                  onChange={(e) => setNewDecisionText(e.target.value)}
                  placeholder={ui("添加硬约束或关键决策…")}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleAddDecision();
                  }}
                />
                <button
                  type="button"
                  className="action-chip"
                  onClick={() => void handleAddDecision()}
                  disabled={!newDecisionText.trim()}
                >
                  <Plus size={11} />
                  <span>{ui("钉住")}</span>
                </button>
              </div>

              {decisions.length > 0 ? (
                <div className="aux-mem-list">
                  {decisions.map((dec) => (
                    <div key={dec.id} className={`aux-mem-row${dec.pinned ? '' : ' is-disabled'}`}>
                      <button
                        type="button"
                        className={`aux-mem-check${dec.pinned ? ' is-on' : ''}`}
                        onClick={() => void handleToggleDecision(dec.id)}
                        title={dec.pinned ? '点击取消钉住' : '点击钉住为硬约束'}
                      >
                        <Pin size={10} />
                      </button>
                      <span className="aux-mem-text">{dec.text}</span>
                      <button
                        type="button"
                        className="aux-mem-del"
                        onClick={() => void handleRemoveDecision(dec.id)}
                        title={ui("移除决策")}
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="aux-empty-inline">{ui("暂无固定决策")}</div>
              )}

              <div className="ctx-bb-files">
                <div className="ctx-bb-files-head">
                  <span className="ctx-bb-label">{ui("改动文件")}</span>
                  <span className="ctx-clean-count">{modifiedFileCount}</span>
                </div>
                {modifiedFiles.length > 0 ? (
                  <ul className="ctx-bb-file-list">
                    {modifiedFiles.map((file) => (
                      <li key={file} className="ctx-bb-file" title={file}>
                        {file}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="aux-empty-inline">{ui("暂无改动文件")}</div>
                )}
              </div>
            </section>
          </div>
        )}

        {group === 'context' && tab === 'memory' && (
          <div className="ctx-stack inspector-memory-page">
            <div className="inspector-toolbar">
              <span className="inspector-toolbar-meta">
                {preferenceEntries.length} {ui("条个人习惯 ·")}{' '}{memoryEntries.length} {ui("条项目规范 ·")}{' '}{memoryChars.toLocaleString()} {ui("字")}{' '}</span>
              <button
                className="chrome-icon-btn aux-refresh"
                onClick={() => void refreshContextData()}
                title={ui("刷新个人习惯与项目规范")}
                aria-label={ui("刷新记忆")}
              >
                <RefreshCw size={11} />
              </button>
            </div>

            {/* Tier 1 · Global personal preferences (all workspaces) */}
            <section className="memory-tier-section is-global">
              <header className="memory-tier-head">
                <div className="memory-tier-heading">
                  <span className="memory-tier-title">
                    <Sparkles size={12} />
                    <span>{ui("全局个人习惯")}</span>
                  </span>
                  <span className="memory-tier-subtitle">{ui("跨所有工作区生效 · ~/.tape/user-preferences.md")}</span>
                </div>
                <span className="memory-tier-count">{enabledPreferenceCount}/{preferenceEntries.length}</span>
              </header>

              <div className="aux-inline-form memory-tier-add">
                <input
                  className="aux-mini-input"
                  value={newPreferenceText}
                  onChange={(e) => setNewPreferenceText(e.target.value)}
                  placeholder={ui("添加一条个人习惯，如：回答保持简洁…")}
                  aria-label={ui("添加个人习惯")}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleAddPreference();
                  }}
                />
                <button
                  type="button"
                  className="action-chip"
                  onClick={() => void handleAddPreference()}
                  disabled={!newPreferenceText.trim()}
                >
                  <Plus size={11} />
                  <span>{ui("添加")}</span>
                </button>
              </div>

              {preferenceEntries.length > 0 ? (
                <div className="aux-mem-list">
                  {preferenceEntries.map((entry) => (
                    <div key={entry.id} className={`aux-mem-row${entry.enabled ? '' : ' is-disabled'}`}>
                      <button
                        type="button"
                        className={`aux-mem-check${entry.enabled ? ' is-on' : ''}`}
                        onClick={() => void handleTogglePreference(entry)}
                        title={entry.enabled ? '点击停用该习惯' : '点击启用该习惯'}
                      >
                        <Check size={10} />
                      </button>
                      <span className="aux-mem-text">{entry.text}</span>
                      <button
                        type="button"
                        className="aux-mem-del"
                        onClick={() => void handleDeletePreference(entry.id)}
                        title={ui("删除该习惯")}
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="aux-empty-inline">{ui("暂无个人习惯")}</div>
              )}
            </section>

            {/* Tier 2 · Workspace project conventions (current workspace only) */}
            <section className="memory-tier-section is-workspace">
              <header className="memory-tier-head">
                <div className="memory-tier-heading">
                  <span className="memory-tier-title">
                    <BookMarked size={12} />
                    <span>{ui("当前项目规范")}</span>
                  </span>
                  <span className="memory-tier-subtitle">{ui("仅当前工作区生效 · .tape/memory.md")}</span>
                </div>
                <div className="memory-tier-actions">
                  {onPruneMemory && (
                    <button
                      type="button"
                      className="action-chip ctx-prune-btn"
                      disabled={!workspacePath || pruningMemory}
                      onClick={() => void handlePruneMemory()}
                      title={ui("精简超长、重复或任务流水账条目")}
                    >
                      {pruningMemory ? (
                        <RefreshCw size={10} className="spin" />
                      ) : (
                        <Eraser size={10} />
                      )}
                      <span>{pruningMemory ? '精简中…' : '精简'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="action-chip"
                    disabled={!workspacePath || bootstrappingMemory}
                    onClick={() => void handleBootstrapWorkspaceMemory()}
                    title={ui("扫描当前仓库并提炼可复用的项目规范")}
                  >
                    <Sparkles size={10} />
                    <span>{bootstrappingMemory ? '扫描中…' : '扫描仓库'}</span>
                  </button>
                </div>
              </header>

              {memoryBootstrapNote && (
                <div className="memory-bootstrap-note" role="status">
                  {memoryBootstrapNote}
                </div>
              )}
              {memoryPruneNote && (
                <div className="memory-bootstrap-note" role="status">
                  {memoryPruneNote}
                </div>
              )}

              <div className="aux-inline-form">
                <select
                  className="aux-mini-select"
                  value={newMemoryCategory}
                  onChange={(e) => setNewMemoryCategory(e.target.value as MemoryCategory)}
                  aria-label={ui("记忆分类")}
                >
                  <option value="convention">{ui("约定")}</option>
                  <option value="command">{ui("命令")}</option>
                  <option value="constraint">{ui("约束")}</option>
                  <option value="architecture">{ui("架构")}</option>
                  <option value="preference">{ui("偏好")}</option>
                  <option value="note">{ui("备注")}</option>
                </select>
                <input
                  className="aux-mini-input"
                  value={newMemoryText}
                  onChange={(e) => setNewMemoryText(e.target.value)}
                  placeholder={ui("写入项目规范或常用命令…")}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleAddMemoryEntry();
                  }}
                />
                <button
                  type="button"
                  className="action-chip"
                  onClick={() => void handleAddMemoryEntry()}
                  disabled={!newMemoryText.trim()}
                >
                  <Plus size={11} />
                  <span>{ui("添加")}</span>
                </button>
              </div>

              {memoryEntries.length > 0 ? (
                <div className="aux-mem-list">
                  {memoryEntries.map((entry) => (
                    <div
                      key={entry.id}
                      className={`aux-mem-row${entry.enabled ? '' : ' is-disabled'}${
                        entry.text.length > 280 ? ' is-long' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className={`aux-mem-check${entry.enabled ? ' is-on' : ''}`}
                        onClick={() =>
                          void handleToggleMemoryEntry(
                            entry.id,
                            entry.text,
                            !entry.enabled,
                            entry.category,
                          )
                        }
                        title={entry.enabled ? '点击停用该条规范' : '点击启用该条规范'}
                      >
                        <Check size={10} />
                      </button>
                      <span className={`mem-cat-tag mem-cat-${entry.category ?? 'note'}`}>
                        {MEMORY_CATEGORY_LABEL[entry.category ?? 'note']}
                      </span>
                      <span className="aux-mem-text">{entry.text}</span>
                      <button
                        type="button"
                        className="aux-mem-del"
                        onClick={() => void handleDeleteMemoryEntry(entry.id)}
                        title={ui("删除该条项目规范")}
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="aux-empty-inline">
                  {ui("暂无项目规范，可手动添加或扫描仓库生成")}{' '}</div>
              )}

              <Localized>{(t) => externalFiles.length > 0 ? (
                <div className={`ctx-ext-rules memory-tier-external${externalRulesOpen ? ' is-open' : ''}`}>
                  <button
                    type="button"
                    className="ctx-ext-rules-head"
                    onClick={() => setExternalRulesOpen((open) => !open)}
                    aria-expanded={externalRulesOpen}
                  >
                    <span className="ctx-ext-rules-title">{t('外部只读规则', 'External read-only rules')}</span>
                    <span className="ctx-ext-rules-meta">
                      {externalFiles.map((ext) => (
                        <span key={ext.source} className={`ctx-rule-chip${ext.enabled ? ' is-on' : ''}`}>
                          <span className="ctx-rule-dot" />
                          {externalRuleLabel(ext.source)} · {ext.chars.toLocaleString()} {t('字', 'characters')} ·{' '}
                          {ext.enabled ? t('开', 'On') : t('关', 'Off')}
                        </span>
                      ))}
                    </span>
                    <ChevronDown size={11} className="ctx-ext-rules-chevron" />
                  </button>
                  <div className="ctx-sub-body" aria-hidden={!externalRulesOpen}>
                    <div className="ctx-sub-body-inner">
                      {externalFiles.map((ext) => (
                        <label key={ext.source} className="aux-ext-mem-row" title={ext.path}>
                          <input type="checkbox" checked={ext.enabled}
                            aria-label={t(`启用 ${externalRuleLabel(ext.source)}`, `Enable ${externalRuleLabel(ext.source)}`)}
                            onChange={(e) => void handleToggleExternalMemory(ext.source, e.target.checked)} />
                          <span>{externalRuleLabel(ext.source)}</span>
                          <span className="aux-chip-muted">{ext.chars.toLocaleString()} {t('字', 'characters')}</span>
                          <span className={`ctx-rule-state${ext.enabled ? ' is-on' : ''}`}>
                            {ext.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled')}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="aux-sublabel">{t('未发现 AGENTS.md / CLAUDE.md 外部只读规则', 'No AGENTS.md or CLAUDE.md rules found')}</div>
              )}</Localized>
            </section>
          </div>
        )}

        {group === 'context' && tab === 'context' && (
          <WorkspaceApprovalRules key={normalizedWorkspace} workspace={normalizedWorkspace} approvalRules={approvalRules}
            onRemoveApprovalRule={onRemoveApprovalRule} onClearApprovalRules={onClearApprovalRules} />
        )}
      </div>
    </aside>
  );
};

import { Localized } from '../utils/locale';
