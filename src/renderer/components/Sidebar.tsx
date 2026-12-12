import { expiredQuota, mainQuota, quotaWindow } from '../../shared/quota-display';
import { RefreshDetails, ResetClock } from './RefreshDetails';
import { AGENT_LABELS as AGENT_LABEL } from '../../shared/agents';
import { Localized, useLocale, useUiCopy } from '../utils/locale';
import { computeCacheHitStats } from '../../shared/model-windows';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Archive,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  MessageSquare,
  Moon,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AgentId, EngineStatusSnapshot, JobRecordSummary, SessionSummary } from '../../shared/types';
import { AGENT_META, AgentIcon } from './AgentIcon';
import { engineSignal, TaskSignal } from './TaskSignal';
import { buildSessionDeepLink } from '../utils/deep-links';
import { useOverlayLayer } from '../utils/overlay-stack';
import { ContextMenu, type ContextMenuGroup } from './ContextMenu';

type UnreadState = 'completed' | 'failed';

type DragPosition = 'before' | 'after';

interface MenuItem {
  label: string;
  icon: LucideIcon;
  action?: () => void;
  danger?: boolean;
  /** Restore focus to the `⋯` anchor after the item runs (default true). */
  restoreFocus?: boolean;
}

interface SidebarProps {
  jobs?: readonly JobRecordSummary[];
  sessions: SessionSummary[];
  activeSessionId: string | null;
  activeAgent: AgentId;
  engines: EngineStatusSnapshot[];
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onDuplicateSession?: (sessionId: string) => void;
  onRenameSession?: (sessionId: string, newTitle: string) => void;
  onCopySessionMarkdown?: (sessionId: string) => void;
  /** Create a new session scoped to a workspace (falls back to onNewSession). */
  onNewSessionInWorkspace?: (workspacePath: string) => void;
  /** Reference another session inside the active composer. */
  onReferenceSession?: (sessionId: string) => void;
  /** Copy a `tape://session/<id>` deep link, with a built-in clipboard fallback. */
  onCopySessionDeepLink?: (sessionId: string, link: string) => void;
  /** Download the session transcript as a `.md` file. */
  onExportSessionMarkdown?: (sessionId: string) => void;
  /** Reveal the session workspace in the OS file manager. */
  onOpenWorkspaceFolder?: (workspacePath: string) => void;
  /** Clear the engine continuation thread / cached context for a session. */
  onResetSessionContext?: (sessionId: string) => void;
  /** Persist a drag-and-drop reorder. Receives the complete, ordered session id list. */
  onReorderSessions?: (orderedIds: string[]) => void;
  onSelectAgent: (agent: AgentId) => void;
  onRefreshAllQuotasAndModels: () => void;
  /** ISO timestamp of the last successful quota/model refresh. */
  lastQuotaRefreshedAt?: string | null;
  /** True while a quota/model refresh is in flight. */
  refreshingQuotas?: boolean;
  unreadStates?: Record<string, UnreadState>;
  pendingApprovalSessionCounts?: ReadonlyMap<string, number>;
  /** Lightweight per-session composer draft summaries used by the sidebar badge. */
  sessionDrafts?: Record<string, { text?: string; preview?: string; attachmentCount?: number }>;
  onTogglePin?: (id: string, pinned: boolean) => void;
  onToggleArchive?: (id: string, archived: boolean) => void;
  onOpenCommandPalette?: () => void;
  theme?: 'dark' | 'light';
  onToggleTheme?: () => void;
  onOpenSettings?: () => void;
  /** Hide the legacy settings/theme footer (e.g. when a nav rail owns them). */
  hideFooter?: boolean;
  /** Preferred handler for the quota popover's engine settings action. */
  onOpenEngineSettings?: () => void;
  /** Controlled sidebar width in px. Renders the resizer only while expanded. */
  width?: number;
  collapsed?: boolean;
  onChangeWidth?: (nextWidth: number) => void;
  /** Restore the default 256px width (resizer double-click). */
  onResetWidth?: () => void;
  onToggleCollapse?: () => void;
}

export const SIDEBAR_DEFAULT_WIDTH = 256;
export const SIDEBAR_MIN_WIDTH = 210;
export const SIDEBAR_MAX_WIDTH = 380;

/** Workspace paths the user has explicitly collapsed (persisted across launches). */
const COLLAPSED_WORKSPACES_STORAGE_KEY = 'tape.collapsedWorkspaces';

function readCollapsedWorkspaces(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(COLLAPSED_WORKSPACES_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed.filter((value): value is string => typeof value === 'string' && value.length > 0),
      ),
    ];
  } catch {
    // Corrupt JSON / disabled storage: fall back to an all-expanded sidebar.
    return [];
  }
}

const clampWidth = (value: number) =>
  Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(value)));

/** Display labels: `anti` always renders as Antigravity; `AgentId` stays internal. */


function folderBasename(p: string): string {
  const clean = p.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean || '默认工作区';
}

function relativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function compactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(value));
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

function cacheHitRate(eng: EngineStatusSnapshot): number | null {
  return computeCacheHitStats({
    inputTokens: eng.todayInputTokens, cachedInputTokens: eng.todayCachedTokens,
  }).hitRatePct;
}

function engineHealthClass(eng: EngineStatusSnapshot): string {
  if (eng.state === 'error') return 'is-danger';
  if (eng.state === 'rate_limited') return 'is-warn';
  if (eng.state === 'running') return 'is-running';
  if (eng.state === 'unconfigured') return 'is-muted';
  return 'is-idle';
}

function engineStateLabel(eng: EngineStatusSnapshot): string {
  if (eng.state === 'running') {
    return eng.queuedJobs > 0 ? `${eng.activeJobs}+${eng.queuedJobs}` : '运行中';
  }
  if (eng.state === 'rate_limited') return '限流';
  if (eng.state === 'unconfigured') return '未配置';
  if (eng.state === 'error') return '异常';
  return '空闲';
}

export const Sidebar: React.FC<SidebarProps> = ({
  sessions,
  activeSessionId,
  engines,
  onNewSession,
  onSelectSession,
  onDeleteSession,
  onDuplicateSession,
  onRenameSession,
  onCopySessionMarkdown,
  onNewSessionInWorkspace,
  onReferenceSession,
  onCopySessionDeepLink,
  onExportSessionMarkdown,
  onOpenWorkspaceFolder,
  onResetSessionContext,
  onReorderSessions,
  onRefreshAllQuotasAndModels,
  lastQuotaRefreshedAt = null,
  refreshingQuotas = false,
  unreadStates,
  jobs,
  pendingApprovalSessionCounts,
  sessionDrafts,
  onTogglePin,
  onToggleArchive,
  theme = 'dark',
  onToggleTheme,
  onOpenSettings,
  hideFooter = false,
  onOpenEngineSettings,
  width,
  collapsed = false,
  onChangeWidth,
  onResetWidth,
}) => {
  const ui = useUiCopy();
  const { t } = useLocale();
  const displayTitle = React.useCallback((s: SessionSummary) =>
    !s.messageCount && s.title === '新会话' ? t('新会话', 'New chat') : s.title || ui('未命名会话'),
  [t, ui]);
  const liveJobs = useMemo(() => {
    const bySession = new Map<string, JobRecordSummary>();
    for (const job of jobs ?? []) {
      if (job.status !== 'running' && job.status !== 'queued') continue;
      const previous = bySession.get(job.sessionId);
      if (!previous || (previous.status === 'queued' && job.status === 'running')) bySession.set(job.sessionId, job);
    }
    return bySession;
  }, [jobs]);
  const [query, setQuery] = useState('');
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<string[]>(readCollapsedWorkspaces);
  const [pinnedExpanded, setPinnedExpanded] = useState(true);
  const [filterRunningOnly, setFilterRunningOnly] = useState(false);
  const [workspaceMenu, setWorkspaceMenu] = useState<{
    workspacePath: string;
    x: number;
    y: number;
  } | null>(null);
  const [menu, setMenu] = useState<{ sessionId: string; anchor: HTMLButtonElement } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    sessionId: string;
    x: number;
    y: number;
  } | null>(null);
  const [rename, setRename] = useState<{ sessionId: string; title: string } | null>(null);
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);
  const [quotaDetail, setQuotaDetail] = useState<{ agent: AgentId; anchor: HTMLButtonElement } | null>(null);
  const [resizing, setResizing] = useState(false);
  const [draggedSessionId, setDraggedSessionId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<{ id: string; position: DragPosition } | null>(null);
  const resizeDragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const draggedSessionIdRef = useRef<string | null>(null);
  /** Set on dragstart so the synthetic click that can follow a drop never switches sessions. */
  const suppressClickRef = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const renameAnchorRef = useRef<HTMLButtonElement | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const quotaDetailRef = useRef<HTMLDivElement>(null);

  const currentWidth = () =>
    width ?? sidebarRef.current?.getBoundingClientRect().width ?? SIDEBAR_DEFAULT_WIDTH;

  useEffect(() => {
    if (!resizing) return;
    document.body.classList.add('sidebar-resizing');
    return () => document.body.classList.remove('sidebar-resizing');
  }, [resizing]);

  useEffect(() => () => document.body.classList.remove('sidebar-resizing'), []);

  // Persist explicit workspace collapse choices. Search auto-expansion is a
  // render-time override and never writes here, so saved state stays intact.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        COLLAPSED_WORKSPACES_STORAGE_KEY,
        JSON.stringify(collapsedWorkspaces),
      );
    } catch {
      // Storage disabled / quota exceeded: keep collapse state in memory only.
    }
  }, [collapsedWorkspaces]);

  const beginResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    resizeDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: currentWidth(),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.classList.add('sidebar-resizing');
    setResizing(true);
  };

  const moveResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    onChangeWidth?.(clampWidth(drag.startWidth + event.clientX - drag.startX));
  };

  const endResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag) return;
    resizeDragRef.current = null;
    setResizing(false);
    document.body.classList.remove('sidebar-resizing');
    if (event.currentTarget.hasPointerCapture(drag.pointerId)) {
      event.currentTarget.releasePointerCapture(drag.pointerId);
    }
  };

  const nudgeWidth = (delta: number) => {
    if (!onChangeWidth) return;
    onChangeWidth(clampWidth(currentWidth() + delta));
  };

  const closeMenu = (restoreFocus = false) => {
    setMenu(null);
    if (restoreFocus) menu?.anchor.focus({ preventScroll: true });
  };
  useOverlayLayer(Boolean(menu), 65, () => closeMenu(true));

  const closeQuotaDetail = (restoreFocus = false) => {
    const anchor = quotaDetail?.anchor;
    setQuotaDetail(null);
    if (restoreFocus) anchor?.focus({ preventScroll: true });
  };
  useOverlayLayer(Boolean(quotaDetail), 68, () => closeQuotaDetail(true));

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!menu || !element) return;
    const position = () => {
      const anchor = menu.anchor.getBoundingClientRect();
      const gap = 6;
      const menuWidth = element.offsetWidth;
      const height = element.offsetHeight;
      element.style.left = `${Math.max(gap, Math.min(anchor.right - menuWidth, window.innerWidth - menuWidth - gap))}px`;
      element.style.top = `${Math.max(gap, anchor.bottom + gap + height <= window.innerHeight ? anchor.bottom + gap : anchor.top - height - gap)}px`;
    };
    position();
    element.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const closeFromOutside = (event: Event) => {
      if (event.target instanceof Node && (menuRef.current?.contains(event.target) || menu.anchor.contains(event.target))) return;
      setMenu(null);
    };
    document.addEventListener('pointerdown', closeFromOutside, true);
    document.addEventListener('focusin', closeFromOutside);
    sidebarRef.current?.addEventListener('scroll', closeFromOutside, true);
    const sidebar = sidebarRef.current;
    return () => {
      document.removeEventListener('pointerdown', closeFromOutside, true);
      document.removeEventListener('focusin', closeFromOutside);
      sidebar?.removeEventListener('scroll', closeFromOutside, true);
    };
  }, [menu]);

  useLayoutEffect(() => {
    const element = quotaDetailRef.current;
    if (!quotaDetail || !element) return;
    const position = () => {
      const anchor = quotaDetail.anchor.getBoundingClientRect();
      const gap = 8;
      const width = element.offsetWidth;
      const left = Math.max(gap, Math.min(anchor.left, window.innerWidth - width - gap));
      // Anchor by `bottom` so a taller refreshed payload grows upward instead of
      // creeping over the dock; clamp so it never escapes the viewport.
      const bottom = Math.max(gap, window.innerHeight - anchor.top + gap);
      element.style.left = `${left}px`;
      element.style.top = 'auto';
      element.style.maxBlockSize = Math.min(610, Math.max(130,window.innerHeight - bottom - gap)) + 'px';
      element.style.bottom = Math.min(bottom,window.innerHeight - element.offsetHeight - gap) + 'px';
      element.style.visibility = 'visible';
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [quotaDetail]);

  useEffect(() => {
    if (!quotaDetail) return;
    const closeFromOutside = (event: Event) => {
      if (
        event.target instanceof Node &&
        (quotaDetailRef.current?.contains(event.target) || quotaDetail.anchor.contains(event.target))
      ) {
        return;
      }
      setQuotaDetail(null);
    };
    document.addEventListener('pointerdown', closeFromOutside, true);
    return () => document.removeEventListener('pointerdown', closeFromOutside, true);
  }, [quotaDetail]);

  useEffect(() => {
    if (quotaDetail && !engines.some((eng) => eng.agent === quotaDetail.agent)) {
      setQuotaDetail(null);
    }
  }, [engines, quotaDetail]);

  useEffect(() => {
    if (collapsed) setQuotaDetail(null);
  }, [collapsed]);

  const renamingSessionId = rename?.sessionId;
  useLayoutEffect(() => {
    if (!renamingSessionId) return;
    renameRef.current?.focus({ preventScroll: true });
    renameRef.current?.select();
  }, [renamingSessionId]);

  const search = query.trim().toLowerCase();
  const isSearching = search.length > 0;

  const { pinned, grouped, archived } = useMemo(() => {
    const pinnedItems: SessionSummary[] = [];
    const activeItems: SessionSummary[] = [];
    const archivedItems: SessionSummary[] = [];

    for (const s of sessions) {
      if (filterRunningOnly && !s.hasRunning && !pendingApprovalSessionCounts?.has(s.id)) continue;
      if (search) {
        const title = displayTitle(s).toLowerCase();
        const workspace = (s.workspacePath || '').toLowerCase();
        if (!title.includes(search) && !workspace.includes(search)) continue;
      }
      if (s.archived) archivedItems.push(s);
      else if (s.pinned) pinnedItems.push(s);
      else activeItems.push(s);
    }

    const map = new Map<string, SessionSummary[]>();
    for (const s of activeItems) {
      const key = s.workspacePath || '默认工作区';
      const arr = map.get(key) ?? [];
      arr.push(s);
      map.set(key, arr);
    }

    return {
      pinned: pinnedItems,
      grouped: [...map.entries()],
      archived: archivedItems,
    };
  }, [sessions, search, filterRunningOnly, pendingApprovalSessionCounts, displayTitle]);

  /**
   * Full drag order, independent of the search filter: pinned first, then normal
   * sessions grouped by workspace (same grouping the sidebar renders).
   */
  const reorderOrder = useMemo(() => {
    const pinnedIds: string[] = [];
    const activeByWorkspace = new Map<string, string[]>();
    for (const session of sessions) {
      if (session.archived) continue;
      if (session.pinned) {
        pinnedIds.push(session.id);
        continue;
      }
      const key = session.workspacePath || '默认工作区';
      const ids = activeByWorkspace.get(key) ?? [];
      ids.push(session.id);
      activeByWorkspace.set(key, ids);
    }
    return [...pinnedIds, ...[...activeByWorkspace.values()].flat()];
  }, [sessions]);

  /** All project buckets, ignoring the active search/filter (used by collapse-all). */
  const allWorkspacePaths = useMemo(() => {
    const paths = new Set<string>();
    for (const session of sessions) {
      if (session.archived || session.pinned) continue;
      paths.add(session.workspacePath || '默认工作区');
    }
    return [...paths];
  }, [sessions]);

  const pinnedOpen = isSearching || pinnedExpanded;
  // Search temporarily reveals matching groups without touching the saved list.
  const isWorkspaceCollapsed = (workspacePath: string) =>
    !isSearching && collapsedWorkspaces.includes(workspacePath);
  const hasExpandedWorkspace = allWorkspacePaths.some(
    (path) => !isWorkspaceCollapsed(path),
  );

  const toggleWorkspace = (workspacePath: string) => {
    setCollapsedWorkspaces((current) =>
      current.includes(workspacePath)
        ? current.filter((path) => path !== workspacePath)
        : [...current, workspacePath],
    );
  };

  const collapseOtherWorkspaces = (keepPath: string) => {
    setCollapsedWorkspaces((current) => {
      const next = new Set(current);
      for (const path of allWorkspacePaths) {
        if (path === keepPath) next.delete(path);
        else next.add(path);
      }
      return [...next];
    });
  };

  const expandAllWorkspaces = () => {
    setCollapsedWorkspaces([]);
  };

  const toggleAllWorkspaces = () => {
    setCollapsedWorkspaces((current) =>
      hasExpandedWorkspace
        ? [...new Set([...current, ...allWorkspacePaths])]
        : [],
    );
  };

  const openWorkspaceMenuAt = (workspacePath: string, x: number, y: number) => {
    setMenu(null);
    setContextMenu(null);
    setWorkspaceMenu({ workspacePath, x, y });
  };

  const openWorkspaceMenuFromButton = (
    event: React.MouseEvent<HTMLButtonElement>,
    workspacePath: string,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    openWorkspaceMenuAt(workspacePath, Math.round(rect.right), Math.round(rect.bottom + 4));
  };

  const archivedOpen = isSearching || archivedExpanded;
  const hasAnyResult = pinned.length > 0 || grouped.length > 0 || archived.length > 0;
  const menuSession = menu && sessions.find((session) => session.id === menu.sessionId);
  const contextMenuSession = contextMenu
    ? sessions.find((session) => session.id === contextMenu.sessionId)
    : undefined;
  const quotaEngine = quotaDetail
    ? engines.find((eng) => eng.agent === quotaDetail.agent)
    : undefined;
  const quotaCacheRate =
    quotaEngine && quotaEngine.agent === 'dsh' ? cacheHitRate(quotaEngine) : null;

  useEffect(() => {
    if (menu && (!menuSession || !menu.anchor.isConnected)) setMenu(null);
  }, [menu, menuSession, search, archivedOpen]);

  useEffect(() => {
    if (contextMenu && !contextMenuSession) setContextMenu(null);
  }, [contextMenu, contextMenuSession]);

  useEffect(() => {
    if (!workspaceMenu) return;
    if (!grouped.some(([workspacePath]) => workspacePath === workspaceMenu.workspacePath)) {
      setWorkspaceMenu(null);
    }
  }, [workspaceMenu, grouped]);

  const clearDragState = () => {
    draggedSessionIdRef.current = null;
    setDraggedSessionId(null);
    setDragOver(null);
  };

  const resolveDropPosition = (event: React.DragEvent<HTMLElement>): DragPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  const reorderSessions = (dragId: string, targetId: string, position: DragPosition) => {
    if (!onReorderSessions || dragId === targetId) return;
    const pinnedIds = sessions
      .filter((session) => !session.archived && session.pinned)
      .map((session) => session.id);
    const ordered = reorderOrder;
    if (!ordered.includes(dragId) || !ordered.includes(targetId)) return;

    const targetPinned = pinnedIds.includes(targetId);
    const dragPinned = pinnedIds.includes(dragId);
    const next = ordered.filter((id) => id !== dragId);
    const targetIndex = next.indexOf(targetId);
    if (targetIndex < 0) return;
    next.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, dragId);

    // A session crossing the pinned boundary must have its pin flag changed too,
    // otherwise the next render would snap it back into its old section.
    if (dragPinned !== targetPinned) onTogglePin?.(dragId, targetPinned);

    // Archived rows are not reorderable; keep them stable at the end of the id list.
    const remainingIds = sessions
      .filter((session) => !next.includes(session.id))
      .map((session) => session.id);
    onReorderSessions([...next, ...remainingIds]);
  };

  const handleThreadDragStart = (event: React.DragEvent<HTMLDivElement>, session: SessionSummary) => {
    if (!onReorderSessions) {
      event.preventDefault();
      return;
    }
    const target = event.target as HTMLElement | null;
    // Dragging must never start from the `⋯` actions: that button stays a click target.
    if (target?.closest('.thread-actions')) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData('text/plain', session.id);
    event.dataTransfer.setData('application/x-tape-session-id', session.id);
    event.dataTransfer.effectAllowed = 'move';
    draggedSessionIdRef.current = session.id;
    setDraggedSessionId(session.id);
    setDragOver(null);
    suppressClickRef.current = true;
    setMenu(null);
  };

  const handleThreadDragOver = (event: React.DragEvent<HTMLDivElement>, session: SessionSummary) => {
    const dragId = draggedSessionIdRef.current ?? draggedSessionId;
    if (!onReorderSessions || !dragId || dragId === session.id) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const position = resolveDropPosition(event);
    setDragOver((previous) =>
      previous?.id === session.id && previous.position === position ? previous : { id: session.id, position },
    );
  };

  const handleThreadDragLeave = (event: React.DragEvent<HTMLDivElement>, session: SessionSummary) => {
    const related = event.relatedTarget as Node | null;
    if (related && event.currentTarget.contains(related)) return;
    setDragOver((previous) => (previous?.id === session.id ? null : previous));
  };

  const handleThreadDrop = (event: React.DragEvent<HTMLDivElement>, session: SessionSummary) => {
    event.preventDefault();
    event.stopPropagation();
    const dragId =
      event.dataTransfer.getData('application/x-tape-session-id') ||
      event.dataTransfer.getData('text/plain') ||
      draggedSessionIdRef.current ||
      draggedSessionId;
    const position = resolveDropPosition(event);
    clearDragState();
    if (dragId && dragId !== session.id) reorderSessions(dragId, session.id, position);
  };

  const handleThreadDragEnd = () => {
    clearDragState();
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const finishRename = (save: boolean, restoreFocus: boolean) => {
    const title = rename?.title.trim();
    if (save && rename && title) onRenameSession?.(rename.sessionId, title);
    setRename(null);
    const anchor = renameAnchorRef.current;
    renameAnchorRef.current = null;
    if (restoreFocus) requestAnimationFrame(() => anchor?.focus({ preventScroll: true }));
  };

  const buildSessionMenuGroups = (
    session: SessionSummary,
    anchor: HTMLButtonElement | null,
  ): MenuItem[][] => {
    const deepLink = buildSessionDeepLink(session.id);
    const copyDeepLink = () => {
      if (onCopySessionDeepLink) {
        onCopySessionDeepLink(session.id, deepLink);
        return;
      }
      void navigator.clipboard?.writeText(deepLink).catch(() => undefined);
    };

    return [
      [
        {
          label: '重命名',
          icon: Pencil,
          action: onRenameSession
            ? () => {
                renameAnchorRef.current = anchor;
                setRename({ sessionId: session.id, title: session.title || '' });
              }
            : undefined,
          restoreFocus: false,
        },
        {
          label: '复制对话',
          icon: Copy,
          action: onDuplicateSession ? () => onDuplicateSession(session.id) : undefined,
        },
      ],
      [
        {
          label: '作为 @会话 加入当前对话',
          icon: MessageSquare,
          action:
            onReferenceSession && session.id !== activeSessionId
              ? () => onReferenceSession(session.id)
              : undefined,
        },
        {
          label: '复制会话深度链接',
          icon: Link2,
          action: copyDeepLink,
        },
      ],
      [
        {
          label: '复制为 Markdown',
          icon: FileText,
          action: onCopySessionMarkdown ? () => onCopySessionMarkdown(session.id) : undefined,
        },
        {
          label: '导出 Markdown 文件',
          icon: Download,
          action: onExportSessionMarkdown ? () => onExportSessionMarkdown(session.id) : undefined,
        },
      ],
      [
        {
          label: '打开工作区目录',
          icon: FolderOpen,
          action:
            onOpenWorkspaceFolder && session.workspacePath
              ? () => onOpenWorkspaceFolder(session.workspacePath)
              : undefined,
        },
        {
          label: '重置上下文',
          icon: RotateCcw,
          action: onResetSessionContext ? () => onResetSessionContext(session.id) : undefined,
        },
      ],
      [
        {
          label: session.pinned ? '取消置顶' : '置顶',
          icon: Pin,
          action: onTogglePin ? () => onTogglePin(session.id, !session.pinned) : undefined,
        },
        {
          label: session.archived ? '取消归档' : '归档',
          icon: Archive,
          action: onToggleArchive ? () => onToggleArchive(session.id, !session.archived) : undefined,
        },
      ],
      [
        {
          label: '删除',
          icon: Trash2,
          danger: true,
          action: () => onDeleteSession(session.id),
          restoreFocus: false,
        },
      ],
    ];
  };

  const menuGroups: MenuItem[][] =
    menuSession && menu ? buildSessionMenuGroups(menuSession, menu.anchor) : [];

  const buildWorkspaceMenuGroups = (
    workspacePath: string,
    items: SessionSummary[],
  ): ContextMenuGroup[] => {
    const groups: ContextMenuGroup[] = [
      {
        items: [
          {
            id: 'workspace-new',
            label: '在该工作区新建会话',
            icon: <Plus size={13} aria-hidden="true" />,
            onSelect: () => {
              if (onNewSessionInWorkspace) onNewSessionInWorkspace(workspacePath);
              else onNewSession();
            },
          },
        ],
      },
      {
        items: [
          ...(onOpenWorkspaceFolder
            ? [
                {
                  id: 'workspace-open-folder',
                  label: '打开本地文件夹',
                  icon: <FolderOpen size={13} aria-hidden="true" />,
                  onSelect: () => onOpenWorkspaceFolder?.(workspacePath),
                },
              ]
            : []),
          {
            id: 'workspace-collapse-others',
            label: '折叠其他项目',
            icon: <ChevronsDownUp size={13} aria-hidden="true" />,
            onSelect: () => collapseOtherWorkspaces(workspacePath),
          },
          {
            id: 'workspace-expand-all',
            label: '展开全部项目',
            icon: <ChevronsUpDown size={13} aria-hidden="true" />,
            onSelect: expandAllWorkspaces,
          },
        ],
      },
    ];

    if (onToggleArchive && items.length > 0) {
      groups.push({
        items: [
          {
            id: 'workspace-archive-all',
            label: '归档该项目全部会话',
            icon: <Archive size={13} aria-hidden="true" />,
            onSelect: () => {
              for (const item of items) onToggleArchive(item.id, true);
            },
          },
        ],
      });
    }

    return groups;
  };

  const workspaceMenuGroups: ContextMenuGroup[] = workspaceMenu
    ? buildWorkspaceMenuGroups(
        workspaceMenu.workspacePath,
        sessions.filter(
          (session) =>
            !session.archived &&
            (session.workspacePath || '默认工作区') === workspaceMenu.workspacePath,
        ),
      )
    : [];

  const contextMenuGroups: ContextMenuGroup[] = contextMenuSession
    ? buildSessionMenuGroups(contextMenuSession, null)
        .map((group, groupIndex) => ({
          items: group
            .filter((item) => item.action)
            .map((item, itemIndex) => {
              const Icon = item.icon;
              return {
                id: `session-${contextMenuSession.id}-${groupIndex}-${itemIndex}`,
                label: item.label,
                icon: <Icon size={13} aria-hidden="true" />,
                danger: item.danger,
                onSelect: () => item.action?.(),
              };
            }),
        }))
        .filter((group) => group.items.length > 0)
    : [];

  const renderThread = (s: SessionSummary) => {
    const sessionTitle = displayTitle(s);
    const unread = unreadStates?.[s.id];
    const approvalCount = pendingApprovalSessionCounts?.get(s.id) ?? 0;
    const waitingForApproval = approvalCount > 0;
    const liveJob = liveJobs.get(s.id);
    const showUnread = Boolean(unread) && !waitingForApproval && !s.hasRunning && s.id !== activeSessionId;
    const active = s.id === activeSessionId;
    const menuOpen = menu?.sessionId === s.id;
    const renaming = rename?.sessionId === s.id;
    const reorderable = !s.archived && Boolean(onReorderSessions);
    const draft = s.id !== activeSessionId ? sessionDrafts?.[s.id] : undefined;
    const showDraft = Boolean(draft) && !s.hasRunning && !waitingForApproval;
    const draftPreview =
      draft?.preview?.replace(/\s+/g, ' ').trim() ||
      draft?.text?.replace(/\s+/g, ' ').trim() ||
      '';
    const draftBadgeTitle = draft
      ? `草稿：${draftPreview || (draft.attachmentCount ? `[附件 x${draft.attachmentCount}]` : '未发送内容')}`
      : '';
    const dropHint =
      reorderable && dragOver && dragOver.id === s.id && draggedSessionId !== s.id
        ? ` is-drag-${dragOver.position}`
        : '';

    return (
      <div
        key={s.id}
        className={`thread-item ${active ? 'active' : ''}${s.hasRunning ? ' thread-running' : ''}${menuOpen ? ' menu-open' : ''}${draggedSessionId === s.id ? ' is-dragging' : ''}${dropHint}`}
        draggable={!renaming && reorderable}
        onDragStart={reorderable ? (event) => handleThreadDragStart(event, s) : undefined}
        onDragOver={reorderable ? (event) => handleThreadDragOver(event, s) : undefined}
        onDragLeave={reorderable ? (event) => handleThreadDragLeave(event, s) : undefined}
        onDrop={reorderable ? (event) => handleThreadDrop(event, s) : undefined}
        onDragEnd={reorderable ? handleThreadDragEnd : undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (renaming) return;
          setMenu(null);
          setWorkspaceMenu(null);
          setContextMenu({ sessionId: s.id, x: event.clientX, y: event.clientY });
        }}
        onFocus={() => setFocusedThreadId(s.id)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocusedThreadId((id) => id === s.id ? null : id);
        }}
      >
        {renaming ? <input
          ref={renameRef}
          className="thread-title thread-rename-input"
          aria-label={ui("重命名会话")}
          value={rename.title}
          onChange={(event) => setRename({ sessionId: s.id, title: event.target.value })}
          onBlur={() => finishRename(false, false)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter' && !rename.title.trim()) return;
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            finishRename(event.key === 'Enter', true);
          }}
        /> : <button
          type="button"
          className="thread-open"
          style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, textAlign: 'start' }}
          title={`${sessionTitle} · ${relativeTime(s.updatedAt)}`}
          aria-label={ui("打开会话 {0}{1}", sessionTitle, waitingForApproval ? ui("，{0} 项待审批", approvalCount) : s.hasRunning ? ui("，运行中") : '')}
          aria-current={active ? 'true' : undefined}
          onClick={(event) => {
            if (suppressClickRef.current) {
              event.preventDefault();
              return;
            }
            onSelectSession(s.id);
          }}
        >
        <TaskSignal agent={liveJob?.agent ?? s.activeAgent}
          state={waitingForApproval ? 'waiting' : liveJob?.status === 'queued' ? 'queued' : s.hasRunning ? 'running'
            : showUnread ? (unread === 'failed' ? 'failed' : 'unread') : 'idle'} />
        <span className="thread-title">{sessionTitle}</span>
        {waitingForApproval && <span className="thread-approval-badge" aria-hidden="true">
          {ui("待批")} {approvalCount > 99 ? '99+' : approvalCount}
        </span>}
        {showDraft && (
          <span className="thread-draft-dot" title={draftBadgeTitle} aria-label={draftBadgeTitle}>
            <Pencil size={10} aria-hidden="true" />
          </span>
        )}
        </button>}
        <span className="thread-actions" style={renaming ? { display: 'none' } : active || menuOpen || focusedThreadId === s.id ? { display: 'inline-flex' } : undefined}>
          <button
            type="button"
            className="thread-action thread-more"
            draggable={false}
            title={ui("会话操作")}
            aria-label={ui("会话操作：{0}", sessionTitle)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onDragStart={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => {
              if (menuOpen) closeMenu(true);
              else {
                setContextMenu(null);
                setWorkspaceMenu(null);
                setMenu({ sessionId: s.id, anchor: event.currentTarget });
              }
            }}
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>
        </span>
      </div>
    );
  };

  const quotaRefreshedAt =
    lastQuotaRefreshedAt && !Number.isNaN(Date.parse(lastQuotaRefreshedAt))
      ? lastQuotaRefreshedAt
      : null;
  return (
    <aside
      className={`sidebar${collapsed ? ' is-collapsed' : ''}${resizing ? ' is-resizing' : ''}`}
      ref={sidebarRef}
      inert={collapsed || undefined}
      style={!collapsed && width ? { width } : undefined}
      onDragOver={(event) => {
        // Swallow session drags over headers/empty space so the browser never
        // treats the drop as a text drop; only `.thread-item` rows reorder.
        if (!draggedSessionIdRef.current) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }}
      onDrop={(event) => {
        if (!draggedSessionIdRef.current) return;
        event.preventDefault();
        clearDragState();
      }}
    >
        <Localized>
          {(t) => {
            const menuTranslations: Record<string, string> = {
              '重命名': 'Rename',
              '复制对话': 'Duplicate chat',
              '作为 @会话 加入当前对话': 'Mention in current chat',
              '复制会话深度链接': 'Copy chat link',
              '复制为 Markdown': 'Copy as Markdown',
              '导出 Markdown 文件': 'Export Markdown file',
              '打开工作区目录': 'Open workspace folder',
              '重置上下文': 'Reset context',
              '取消置顶': 'Unpin',
              '置顶': 'Pin',
              '取消归档': 'Unarchive',
              '归档': 'Archive',
              '删除': 'Delete',
              '在该工作区新建会话': 'New chat in this workspace',
              '打开本地文件夹': 'Open local folder',
              '折叠其他项目': 'Collapse other projects',
              '展开全部项目': 'Expand all projects',
              '归档该项目全部会话': 'Archive all chats in this project',
            };
            const translateMenuLabel = (label: string) => t(label, menuTranslations[label] ?? label);
            const translateGroups = (groups: ContextMenuGroup[]) => groups.map((group) => ({
              ...group,
              items: group.items.map((item) => ({ ...item, label: translateMenuLabel(item.label) })),
            }));
            return (
              <>
              <ContextMenu
                open={Boolean(contextMenu && contextMenuSession)}
                x={contextMenu?.x ?? 0}
                y={contextMenu?.y ?? 0}
                groups={translateGroups(contextMenuGroups)}
                ariaLabel={
                  contextMenuSession
                    ? t(`会话操作：${contextMenuSession.title || '未命名会话'}`, `Chat actions: ${contextMenuSession.title || 'Untitled chat'}`)
                    : t('会话操作', 'Chat actions')
                }
                onClose={() => setContextMenu(null)}
              />
              <ContextMenu
                open={Boolean(workspaceMenu)}
                x={workspaceMenu?.x ?? 0}
                y={workspaceMenu?.y ?? 0}
                groups={translateGroups(workspaceMenuGroups)}
                ariaLabel={
                  workspaceMenu
                    ? t(`项目操作：${folderBasename(workspaceMenu.workspacePath)}`, `Project actions: ${folderBasename(workspaceMenu.workspacePath)}`)
                    : t('项目操作', 'Project actions')
                }
                onClose={() => setWorkspaceMenu(null)}
              />
              {menu && menuSession && createPortal(<div
                ref={menuRef}
                className="thread-menu"
                role="menu"
                aria-label={t(`会话操作：${menuSession.title}`, `Chat actions: ${menuSession.title}`)}
                style={{ position: 'fixed', zIndex: 65, width: 'min(196px, calc(100vw - 12px))', maxHeight: 'calc(100vh - 12px)', overflow: 'auto', background: 'var(--bg-elevated, var(--bg-panel))', border: '1px solid var(--border-hairline)', borderRadius: 8, padding: 4 }}
                onKeyDown={(event) => {
                  if (event.key === 'Tab') { closeMenu(true); return; }
                  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
                  const index = options.indexOf(document.activeElement as HTMLButtonElement);
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
                  options[next]?.focus();
                }}
              >
                {menuGroups.map((group, groupIndex) => {
                  const items = group.filter((item) => item.action);
                  if (items.length === 0) return null;
                  const showSeparator = menuGroups
                    .slice(0, groupIndex)
                    .some((previous) => previous.some((item) => item.action));
                  return (
                    <React.Fragment key={groupIndex}>
                      {showSeparator && <div role="separator" className="thread-menu-separator" style={{ borderBlockStart: '1px solid var(--border-hairline)', marginBlock: 4 }} />}
                      {items.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.label}
                            type="button"
                            role="menuitem"
                            tabIndex={-1}
                            className={`thread-menu-item${item.danger ? ' is-danger' : ''}`}
                            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', textAlign: 'start', color: item.danger ? 'var(--danger)' : undefined }}
                            onClick={() => {
                              closeMenu(item.restoreFocus !== false);
                              item.action?.();
                            }}
                          >
                            <Icon size={13} aria-hidden="true" />
                            {translateMenuLabel(item.label)}
                          </button>
                        );
                      })}
                    </React.Fragment>
                  );
                })}
              </div>, menu.anchor.closest('.app-body') ?? document.body)}
              <div className="sidebar-top">
                <div className="sidebar-new-row">
                  <button
                    className="new-thread-btn"
                    onClick={onNewSession}
                    title={t("新会话（Ctrl+N）", "New chat (Ctrl+N)")}
                    aria-label={t("新会话", "New chat")}
                  >
                    <span className="new-thread-left">
                      <Plus size={14} />
                      <span>{t("新会话", "New chat")}</span>
                    </span>
                    <span className="kbd-hint">Ctrl+N</span>
                  </button>
                </div>

                <div className="thread-search">
                  <Search size={14} className="thread-search-icon" aria-hidden="true" />
                  <input
                    className="thread-search-input"
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setQuery('');
                    }}
                    placeholder={t("搜索会话或工作区", "Search chats & folders")}
                    aria-label={t("搜索会话或工作区", "Search chats or workspaces")}
                    spellCheck={false}
                  />
                  {query && (
                    <button
                      type="button"
                      className="thread-search-clear"
                      title={t("清空搜索", "Clear search")}
                      aria-label={t("清空搜索", "Clear search")}
                      onClick={() => setQuery('')}
                    >
                      <X size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    className={`sidebar-filter-btn${filterRunningOnly ? ' is-active' : ''}`}
                    title={t("仅看运行中/待审批会话", "Show only running chats or chats awaiting approval")}
                    aria-label={t("仅看运行中/待审批会话", "Show only running chats or chats awaiting approval")}
                    aria-pressed={filterRunningOnly}
                    onClick={() => setFilterRunningOnly((value) => !value)}
                  >
                    <Activity size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sidebar-collapse-all-btn"
                    title={hasExpandedWorkspace ? t('折叠全部项目', 'Collapse all projects') : t('展开全部项目', 'Expand all projects')}
                    aria-label={hasExpandedWorkspace ? t('折叠全部项目', 'Collapse all projects') : t('展开全部项目', 'Expand all projects')}
                    disabled={allWorkspacePaths.length === 0}
                    onClick={toggleAllWorkspaces}
                  >
                    {hasExpandedWorkspace ? (
                      <ChevronsDownUp size={12} aria-hidden="true" />
                    ) : (
                      <ChevronsUpDown size={12} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
              </>
            );
          }}
        </Localized>

      <div className="thread-scroll">
        {!hasAnyResult && (
          <div className="aux-empty">{isSearching ? ui("没有匹配的会话") : ui("暂无会话")}</div>
        )}

        {pinned.length > 0 && (
          <div className="ws-group pinned-group">
            <div
              className={`ws-group-header pinned-group-header${pinnedOpen ? '' : ' is-collapsed'}`}
              title={ui("已置顶")}
              role="button"
              tabIndex={0}
              aria-expanded={pinnedOpen}
              aria-label={ui("已置顶，{0} 个会话{1}", pinned.length, pinnedOpen ? '' : '，已折叠')}
              onClick={() => setPinnedExpanded((value) => !value)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                setPinnedExpanded((value) => !value);
              }}
            >
              {pinnedOpen ? (
                <ChevronDown size={11} aria-hidden="true" />
              ) : (
                <ChevronRight size={11} aria-hidden="true" />
              )}
              <Pin size={12} aria-hidden="true" />
              <span className="ws-group-name">{ui("已置顶")}</span>
              <span className="ws-group-count">{pinned.length}</span>
              {!pinnedOpen && pinned.some((session) => pendingApprovalSessionCounts?.has(session.id)) ? (
                <span
                  className="ws-group-collapsed-dot is-approval"
                  role="img"
                  title={ui("有置顶会话等待审批")}
                  aria-label={ui("有置顶会话等待审批")}
                />
              ) : !pinnedOpen && pinned.some((session) => session.hasRunning) ? (
                <span
                  className="ws-group-collapsed-dot is-running"
                  role="img"
                  title={ui("有置顶会话运行中")}
                  aria-label={ui("有置顶会话运行中")}
                />
              ) : null}
            </div>
            {pinnedOpen && pinned.map(renderThread)}
          </div>
        )}

        {grouped.map(([ws, items]) => {
          const groupCollapsed = isWorkspaceCollapsed(ws);
          const waitingForApproval = items.some((session) =>
            pendingApprovalSessionCounts?.has(session.id),
          );
          const groupHasRunning = items.some((session) => session.hasRunning);
          const workspaceName = folderBasename(ws);

          return (
            <div className="ws-group" key={ws}>
              <div
                className={`ws-group-header${groupCollapsed ? ' is-collapsed' : ''}${workspaceMenu?.workspacePath === ws ? ' menu-open' : ''}`}
                title={ws}
                role="button"
                tabIndex={0}
                aria-expanded={!groupCollapsed}
                aria-label={ui("{0}，{1} 个会话{2}", workspaceName, items.length, groupCollapsed ? '，已折叠' : '')}
                onClick={() => toggleWorkspace(ws)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  toggleWorkspace(ws);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  openWorkspaceMenuAt(ws, event.clientX, event.clientY);
                }}
              >
                {groupCollapsed ? (
                  <ChevronRight size={11} aria-hidden="true" />
                ) : (
                  <ChevronDown size={11} aria-hidden="true" />
                )}
                {groupCollapsed ? (
                  <Folder size={12} aria-hidden="true" />
                ) : (
                  <FolderOpen size={12} aria-hidden="true" />
                )}
                <span className="ws-group-name">{workspaceName}</span>
                <span className="ws-group-count">{items.length}</span>
                {groupCollapsed && waitingForApproval ? (
                  <span
                    className="ws-group-collapsed-dot is-approval"
                    role="img"
                    title={ui("有会话等待审批")}
                    aria-label={ui("有会话等待审批")}
                  />
                ) : groupCollapsed && groupHasRunning ? (
                  <span
                    className="ws-group-collapsed-dot is-running"
                    role="img"
                    title={ui("有会话运行中")}
                    aria-label={ui("有会话运行中")}
                  />
                ) : null}
                <span className="ws-group-actions">
                  <button
                    type="button"
                    className="ws-group-action ws-group-new-btn"
                    title={ui("新建会话")}
                    aria-label={ui("在 {0} 新建会话", workspaceName)}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (onNewSessionInWorkspace) onNewSessionInWorkspace(ws);
                      else onNewSession();
                    }}
                  >
                    <Plus size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="ws-group-action"
                    title={ui("项目操作")}
                    aria-label={ui("项目操作：{0}", workspaceName)}
                    aria-haspopup="menu"
                    aria-expanded={workspaceMenu?.workspacePath === ws}
                    onClick={(event) => {
                      event.stopPropagation();
                      openWorkspaceMenuFromButton(event, ws);
                    }}
                  >
                    <MoreHorizontal size={12} aria-hidden="true" />
                  </button>
                </span>
              </div>
              {!groupCollapsed && items.map(renderThread)}
            </div>
          );
        })}

        {archived.length > 0 && (
          <div className="ws-group archived-section">
            <button
              type="button"
              className="archived-toggle"
              onClick={() => setArchivedExpanded((v) => !v)}
              aria-expanded={archivedOpen}
              title={archivedOpen ? ui("收起已归档会话") : ui("展开已归档会话")}
            >
              {archivedOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <Archive size={11} />
              <span>{ui("已归档 (")}{archived.length})</span>
            </button>
            {archivedOpen && archived.map(renderThread)}
          </div>
        )}
      </div>

      <div className="sub-dock">
        <div className="sub-dock-head">
            <Localized>{(t) => <>
              <span className="sub-dock-title">{t('配额', 'Quotas')}</span>
              {quotaRefreshedAt && (
                <span className="sub-dock-updated"
                  title={t('最近成功获取的额度', 'Latest successful quota read')}>
                  {formatResetAt(quotaRefreshedAt)}
                </span>
              )}
              <button
                type="button"
                className={`engine-refresh${refreshingQuotas ? ' is-spinning' : ''}`}
                title={refreshingQuotas ? t('正在刷新配额与模型…', 'Refreshing quotas and models…') : t('刷新配额与模型', 'Refresh quotas and models')}
                aria-label={t('刷新引擎配额与模型', 'Refresh engine quotas and models')}
                aria-busy={refreshingQuotas || undefined}
                disabled={refreshingQuotas}
                style={{ opacity: 1, flex: 'none' }}
                onClick={onRefreshAllQuotasAndModels}
              >
                <RefreshCw size={11} aria-hidden="true" />
              </button>
            </>}</Localized>
        </div>

        <div className="engine-micro-list">
          {engines.filter((engine) => engine.enabled !== false).map((eng) => {
            const primaryQuota = mainQuota(eng);
            const pct = parsePercent(primaryQuota?.remaining);
            const metricTone = quotaTone(pct, eng.agent === 'anti' ? 20 : 25, eng.agent === 'anti' ? 10 : 12);
            const stateText = ui(engineStateLabel(eng));
            const expired = !!eng.quotaLines?.length && !primaryQuota;
            const value = eng.state === 'unconfigured' ? t('未配置', 'Not set up') :
              primaryQuota ? [quotaWindow(primaryQuota.window), primaryQuota.remaining].filter(Boolean).join(' ') :
              expired ? t('待刷新', 'Due') : eng.agent === 'dsh' && eng.balanceText ? eng.balanceText : '—';
            const metricText = eng.quotaRefresh?.stale && value !== '—' && !expired
              ? t('旧 ', 'Old ') + value : value;
            const resetAt = eng.rateLimitUntil || primaryQuota?.resetAt;
            const quotaText = primaryQuota ? primaryQuota.group + ' · ' + metricText : metricText;
            const tooltipParts: string[] = [AGENT_LABEL[eng.agent]];
            if (eng.planLabel) tooltipParts.push(eng.planLabel);
            if (eng.balanceText) tooltipParts.push(t('余额', 'Balance') + ' ' + eng.balanceText);
            if (resetAt) tooltipParts.push(t('重置', 'Reset') + ' ' + formatResetAt(resetAt));
            if (eng.lastError) tooltipParts.push(eng.lastError);
            if (quotaText) tooltipParts.push(quotaText);
            tooltipParts.push(`${t('状态', 'Status')} ${stateText}`);

            return (
              <button
                key={eng.agent}
                type="button"
                data-agent={eng.agent}
                className={`engine-micro-row engine-quota-card engine-micro-row--${eng.agent}${quotaDetail?.agent === eng.agent ? ' is-open' : ''}`}
                onClick={(event) => {
                  const anchor = event.currentTarget;
                  setQuotaDetail((current) =>
                    current?.agent === eng.agent ? null : { agent: eng.agent, anchor },
                  );
                }}
                title={tooltipParts.join(' · ')}
                aria-haspopup="dialog"
                aria-expanded={quotaDetail?.agent === eng.agent}
                aria-label={ui("{0}，{1}{2}。查看配额详情", AGENT_LABEL[eng.agent], stateText, quotaText ? `，${quotaText}` : '')}
              >
                <span className="engine-quota-top">
                  <span className="quota-engine-mark" style={{color: AGENT_META[eng.agent].colorVar}}>
                    <AgentIcon agent={eng.agent} size={15} />
                    <TaskSignal agent={eng.agent} state={engineSignal(eng)} />
                  </span>
                  <span className="engine-micro-name">{AGENT_LABEL[eng.agent]}</span>
                  <span
                    className={`engine-micro-quota${metricTone ? ` ${metricTone}` : ''}`}
                    title={metricText}
                  >
                    {metricText}
                  </span>
                  {resetAt && Number.isFinite(Date.parse(resetAt)) && (
                    <span
                      className="engine-quota-reset"
                      title={resetAt ? ui("重置 {0}", formatResetAt(resetAt)) : undefined}
                    >
                      {eng.estimatedReset && eng.rateLimitUntil ? '≈' : '↻ '}<ResetClock at={resetAt} short />
                    </span>
                  )}
                </span>
                {pct !== null && eng.state !== 'unconfigured' && (
                  <span className="engine-quota-bar" aria-hidden="true">
                    <span className={`engine-quota-bar-fill${metricTone ? ` is-${metricTone}` : ''}`}
                      style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      {quotaDetail &&
        quotaEngine &&
        createPortal(
          <div
            ref={quotaDetailRef}
            className={`quota-detail-popover quota-detail-popover--${quotaEngine.agent}`}
            role="dialog"
            aria-label={ui("{0} 配额详情", AGENT_META[quotaEngine.agent].name)}
            style={{ left: -9999, top: -9999 }}
          >
            <div className="quota-detail-head">
              <span className="quota-detail-identity">
                <AgentIcon
                  agent={quotaEngine.agent}
                  size={16}
                  animated={quotaEngine.state === 'running'}
                />
                <span className="quota-detail-title">
                  <strong>{AGENT_META[quotaEngine.agent].name}</strong>
                  <span>{ui(AGENT_META[quotaEngine.agent].role)}</span>
                </span>
              </span>
              <span className={`quota-detail-status ${engineHealthClass(quotaEngine)}`}>
                {ui(engineStateLabel(quotaEngine))}
              </span>
              <button
                type="button"
                className="quota-detail-close"
                aria-label={ui("关闭配额详情")}
                onClick={() => closeQuotaDetail(true)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>

            <RefreshDetails engine={quotaEngine} />
            {quotaEngine.lastError && (
              <div className="quota-detail-warning" role="status">
                <ShieldAlert size={12} aria-hidden="true" />
                <span>{quotaEngine.lastError}</span>
              </div>
            )}

            {quotaEngine.agent === 'dsh' ? (
              <>
                <Localized>{(t) => (
                <div className="quota-detail-section">
                  <div className="quota-detail-section-title">{t("今日用量", "Today’s usage")}</div>
                  <div className="quota-detail-kv">
                    <span>{t("余额", "Balance")}</span>
                    <strong>{quotaEngine.balanceText || t('未获取', 'Unavailable')}</strong>
                  </div>
                  <div className="quota-detail-kv">
                    <span>{t("今日调用", "Calls today")}</span>
                    <strong>{quotaEngine.todayCalls.toLocaleString()}</strong>
                  </div>
                  <div className="quota-detail-kv">
                    <span>{t("输入 Tokens", "Input tokens")}</span>
                    <strong>{compactTokens(quotaEngine.todayInputTokens)}</strong>
                  </div>
                  <div className="quota-detail-kv">
                    <span>{t("缓存 Tokens", "Cached tokens")}</span>
                    <strong>{compactTokens(quotaEngine.todayCachedTokens)}</strong>
                  </div>
                  <div className="quota-detail-kv">
                    <span>{t("输出 Tokens", "Output tokens")}</span>
                    <strong>{compactTokens(quotaEngine.todayOutputTokens)}</strong>
                  </div>
                </div>
                )}</Localized>
                <div className="quota-detail-section">
                  <div className="quota-detail-section-line">
                    <span className="quota-detail-section-title">{ui("缓存命中率")}</span>
                    <strong className="quota-detail-rate">
                      {quotaCacheRate !== null ? `${quotaCacheRate}%` : '—'}
                    </strong>
                  </div>
                  <div className="quota-detail-mini-bar">
                    <span
                      className="quota-detail-mini-fill"
                      style={{ width: `${quotaCacheRate ?? 0}%` }}
                    />
                  </div>
                </div>
                {quotaEngine.quotaNote && (
                  <div className="quota-detail-note">{quotaEngine.quotaNote === '显示 Tape 今日用量' ? t('用量仅统计 Tape 今日调用','Usage counts only today’s calls in Tape') : quotaEngine.quotaNote}</div>
                )}
              </>
            ) : (
              <>
                <div className="quota-detail-section">
                  <div className="quota-detail-section-title">{ui("配额窗口")}</div>
                  {quotaEngine.quotaLines && quotaEngine.quotaLines.length > 0 ? (
                    quotaEngine.quotaLines.map((line, index) => {
                      const expired = expiredQuota(line);
                      const linePct = expired ? null : parsePercent(line.remaining);
                      const lineTone = quotaTone(
                        linePct,
                        quotaEngine.agent === 'anti' ? 20 : 25,
                        quotaEngine.agent === 'anti' ? 10 : 12,
                      );
                      return (
                        <div
                          className="quota-detail-line"
                          key={`${line.group}-${line.window}-${index}`}
                        >
                          <div className="quota-detail-line-head">
                            <span className="quota-detail-group">{line.group}</span>
                            <span className="quota-detail-window">{quotaWindow(line.window) || t('剩余', 'Remaining')}</span>
                            <span
                              className={`quota-detail-pct${lineTone ? ` ${lineTone}` : ''}`}
                            >
                              {expired ? t('待刷新','Due') : linePct !== null ? `${Math.round(linePct)}%` : line.remaining}
                            </span>
                          </div>
                          <div className="quota-detail-mini-bar">
                            <span
                              className={`quota-detail-mini-fill${lineTone ? ` is-${lineTone}` : ''}`}
                              style={{ width: `${linePct ?? 0}%` }}
                            />
                          </div>
                          {!expired && Number.isFinite(Date.parse(line.resetAt)) && (
                            <div className="quota-detail-reset">
                              {ui("重置")}{' '}{formatResetAt(line.resetAt)} · <ResetClock at={line.resetAt} />
                            </div>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <div className="quota-detail-empty">{quotaEngine.quotaRefresh?.source === "unsupported" ? t("请在提供商账户查看余额", "Check your provider account for balances") : ui("暂无配额窗口数据")}</div>
                  )}
                </div>
                {quotaEngine.agent === 'codex' &&
                  (quotaEngine.planLabel || quotaEngine.balanceText) && (
                    <div className="quota-detail-section">
                      <div className="quota-detail-section-title">{ui("套餐与余额")}</div>
                      {quotaEngine.planLabel && (
                        <div className="quota-detail-kv">
                          <span>{ui("套餐")}</span>
                          <strong>{quotaEngine.planLabel}</strong>
                        </div>
                      )}
                      {quotaEngine.balanceText && (
                        <div className="quota-detail-kv">
                          <span>{ui("余额")}</span>
                          <strong>{quotaEngine.balanceText}</strong>
                        </div>
                      )}
                    </div>
                  )}
              </>
            )}

            <div className="quota-detail-foot">
              <button
                type="button"
                className="quota-detail-action"
                onClick={onRefreshAllQuotasAndModels}
                disabled={refreshingQuotas}
              >
                <RefreshCw
                  size={12}
                  className={refreshingQuotas ? 'is-spinning' : undefined}
                  aria-hidden="true"
                />
                {refreshingQuotas ? ui("刷新中…") : t('刷新模型与配额','Refresh')}
              </button>
              <button
                type="button"
                className="quota-detail-action quota-detail-action--primary"
                onClick={() => {
                  setQuotaDetail(null);
                  (onOpenEngineSettings ?? onOpenSettings)?.();
                }}
                disabled={!(onOpenEngineSettings || onOpenSettings)}
              >
                <Settings size={12} aria-hidden="true" />
                {ui("引擎设置")}{' '}</button>
            </div>
          </div>,
          sidebarRef.current?.closest('.app-body') ?? document.body,
        )}
      {!hideFooter && (onOpenSettings || onToggleTheme) && (
        <div className="sidebar-footer">
          {onOpenSettings && (
            <button
              type="button"
              className="sidebar-footer-btn"
              onClick={onOpenSettings}
              title={ui("打开 Tape 设置中心")}
            >
              <Settings size={13} />
              <span>{ui("设置")}</span>
            </button>
          )}
          {onToggleTheme && (
            <button
              type="button"
              className="sidebar-footer-icon"
              onClick={onToggleTheme}
              title={theme === 'dark' ? ui("切换到浅色模式") : ui("切换到深色模式")}
              aria-label={theme === 'dark' ? ui("切换到浅色模式") : ui("切换到深色模式")}
            >
              {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
            </button>
          )}
        </div>
      )}
      {!collapsed && (
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={ui("调整侧边栏宽度")}
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={SIDEBAR_MAX_WIDTH}
          aria-valuenow={clampWidth(width ?? SIDEBAR_DEFAULT_WIDTH)}
          title={ui("拖动调整侧边栏宽度（双击恢复默认）")}
          tabIndex={0}
          onPointerDown={beginResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onLostPointerCapture={endResize}
          onDoubleClick={() => onResetWidth?.()}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              nudgeWidth(-16);
            } else if (event.key === 'ArrowRight') {
              event.preventDefault();
              nudgeWidth(16);
            } else if (event.key === 'Home') {
              event.preventDefault();
              onChangeWidth?.(SIDEBAR_MIN_WIDTH);
            } else if (event.key === 'End') {
              event.preventDefault();
              onChangeWidth?.(SIDEBAR_MAX_WIDTH);
            }
          }}
        />
      )}
    </aside>
  );
};
