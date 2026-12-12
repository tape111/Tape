import { displayedWorker } from '../../shared/provider-notice';
import { useUiCopy } from "../utils/locale";
import { AGENT_IDS, isAgentId, selectableAgents } from '../../shared/agents';
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowUpRight, BookMarked, Check, ChevronDown, ChevronRight, Copy, ExternalLink, Eye, File, Folder,
  FolderOpen, FolderSearch, GitCompare, Grid2X2, Layers, Maximize2, MessageSquarePlus, Minimize2,
  PanelRightOpen, Pin, RotateCcw, Rows2, Columns2, Scale, SlidersHorizontal, Square, X,
} from 'lucide-react';
import type {
  AgentId, ChatMessage, ChatSession, EngineStatusSnapshot, FilePreviewEntry, LeadSubtask, ModelEffortMetadata, TaskWorkerRoute, ToolEventItem,
} from '../../shared/types';
import { markdownUrlTransform } from '../utils/markdown';
import { useOverlayLayer } from '../utils/overlay-stack';
import { runtimeTitle } from '../utils/runtime-label';
import { AGENT_META, AgentIcon } from './AgentIcon';
import { TaskSignal, trackSignal, resultLabel, queueLabel, trackCounts } from './TaskSignal';
import type { ApprovalRequest } from '../../shared/types';
import { ContextMenu, type ContextMenuGroup, type ContextMenuItem } from './ContextMenu';
import { buildMarkdownComponents } from './ChatTimeline';
export type WorkbenchPaneLayout = 'single' | 'split-h' | 'split-v' | 'grid-2x2';
export type TracksLayout = 'single' | 'stack' | 'columns' | 'grid-2x2';
export type WorkbenchTrackKind = 'subtask' | 'council' | 'main';

interface WorkbenchTabBase { id: string; title: string; pinned?: boolean }
type TracksTab = WorkbenchTabBase & { kind: 'tracks'; sessionId: string; messageId?: string; activeSubTrackId?: string };
type TrackTab = WorkbenchTabBase & { kind: 'track'; target: string; messageId?: string; trackKind?: WorkbenchTrackKind };

export type WorkbenchTab = TracksTab | TrackTab
  | (WorkbenchTabBase & { kind: 'files' | 'changes' | 'context' })
  | (WorkbenchTabBase & { kind: 'file' | 'council'; target: string });

const TAB_ICONS = {
  files: FolderOpen, file: File, track: ChevronRight, tracks: Layers, council: Scale, changes: GitCompare,
  context: BookMarked,
};

const WIDTH = { key: 'tape.workbenchWidth', min: 360, initial: 560 };
const PANE_LAYOUT_KEY = 'tape.workbenchPaneLayout';
const TRACKS_LAYOUT_KEY = 'tape.tracksLayout';
const WORKBENCH_TAB_MIME = 'application/x-tape-workbench-tab';
const WORKBENCH_FILE_MIME = 'application/x-tape-file-path';
const EFFORT_LABEL: Record<string, string> = {
  minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大',
};
const PANE_LAYOUTS = [
  ['single', '单窗', Square], ['split-h', '左右分屏', Columns2], ['split-v', '上下分屏', Rows2],
  ['grid-2x2', '四角 2×2', Grid2X2],
] as const;
const TRACKS_LAYOUTS = [
  ['single', '单轨', Square], ['stack', '上下排开', Rows2], ['columns', '左右对照', Columns2],
  ['grid-2x2', '多格轨道', Grid2X2],
] as const;
const EMPTY_ACTION_STYLE: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 24, padding: '2px 7px',
  border: '1px solid var(--border-hairline)', borderRadius: 6, background: 'var(--bg-elevated)',
  color: 'var(--text-secondary)', fontSize: 10.5, cursor: 'pointer',
};
const EMPTY_TAB_STYLE: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 3, maxWidth: '100%', minHeight: 21, padding: '1px 5px',
  border: '1px solid var(--border-hairline)', borderRadius: 5, background: 'var(--bg-inset)',
  color: 'var(--text-secondary)', fontSize: 10, cursor: 'pointer',
};
const MASTER_BUTTON_STYLE: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none', minHeight: 24, padding: '2px 7px',
  border: '1px solid var(--border-hairline)', borderRadius: 6, background: 'var(--bg-elevated)',
  color: 'var(--text-secondary)', fontSize: 10.5, cursor: 'pointer',
};
const DENSE_ICON_BUTTON_STYLE: React.CSSProperties = {
  display: 'inline-grid', placeItems: 'center', flex: 'none', width: 20, height: 20, padding: 0, marginInline: 0,
};

function readPreference(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage disabled */ }
}

function transferTypes(dataTransfer: DataTransfer): string[] {
  return Array.from(dataTransfer.types);
}

function normalizeDroppedPath(raw: string): string {
  let value = raw.trim().replace(/^['"]|['"]$/g, '');
  if (!value) return '';
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      value = decodeURIComponent(url.pathname);
      if (/^\/[a-zA-Z]:/.test(value)) value = value.slice(1);
    } catch { return ''; }
  }
  return value.trim();
}

function looksLikeFilePath(value: string): boolean {
  return /^(?:file:\/\/|[a-zA-Z]:[\\/]|\\\\|\/|\.{1,2}[\\/])/i.test(value)
    || /[\\/]/.test(value)
    || (/^[^\s<>"|?*]+$/.test(value) && /\.[a-zA-Z0-9]{1,12}$/.test(value));
}

function droppedPaths(dataTransfer: DataTransfer): string[] {
  const candidates: string[] = [];
  const custom = dataTransfer.getData(WORKBENCH_FILE_MIME).trim();
  if (custom) candidates.push(...custom.split(/\r?\n/));
  const plain = dataTransfer.getData('text/plain').trim();
  if (plain && looksLikeFilePath(plain)) candidates.push(...plain.split(/\r?\n/));
  for (const file of Array.from(dataTransfer.files)) {
    const filePath = (file as File & { path?: string }).path;
    if (filePath) candidates.push(filePath);
  }
  const seen = new Set<string>();
  return candidates.map(normalizeDroppedPath).filter((path) => {
    if (!path || seen.has(path)) return false;
    seen.add(path);
    return true;
  });
}

function sameFilePath(left: string, right: string): boolean {
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase();
  return normalize(left) === normalize(right);
}

function effortLabel(value?: string): string {
  const raw = value?.trim();
  if (!raw) return '';
  return EFFORT_LABEL[raw.toLowerCase()] ?? raw;
}

let tracksPreference: { layout: TracksLayout } = {
  layout: TRACKS_LAYOUTS.find(([layout]) => layout === readPreference(TRACKS_LAYOUT_KEY))?.[0] ?? 'stack',
};
const trackLayoutListeners = new Set<() => void>();

export function setTracksLayout(layout: TracksLayout) {
  tracksPreference = { layout };
  savePreference(TRACKS_LAYOUT_KEY, layout);
  trackLayoutListeners.forEach((listener) => listener());
}

function subscribeTracksLayout(listener: () => void) {
  trackLayoutListeners.add(listener);
  return () => { trackLayoutListeners.delete(listener); };
}

function LayoutMenuButton<T extends string>({ label, options, value, onChange, className }: {
  label: string;
  options: readonly (readonly [T, string, typeof Square])[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const ui = useUiCopy();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = options.find(([layout]) => layout === value);
  const currentTitle = ui(current?.[1] ?? '');
  const CurrentIcon = current?.[2] ?? Square;
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  useOverlayLayer(open, 60, () => close(true));

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && wrapRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const dismiss = () => setOpen(false);
    window.addEventListener('pointerdown', dismissOutside, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('pointerdown', dismissOutside, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  return <div ref={wrapRef} className={`wb-layout-menu-wrap${className ? ` ${className}` : ''}`}>
    <button ref={triggerRef} type="button" className="wb-layout-trigger" aria-haspopup="menu"
      aria-expanded={open} aria-label={`${label} · ${currentTitle}`}
      title={`${label} · ${currentTitle}`} onClick={() => setOpen((next) => !next)}>
      <CurrentIcon size={13} aria-hidden="true" />
      <ChevronDown size={10} aria-hidden="true" className="wb-layout-chevron" />
    </button>
    {open && <div ref={menuRef} className="wb-layout-menu" role="menu" aria-label={label}
      onKeyDown={(event) => {
        if (event.key === 'Tab') { setOpen(false); return; }
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        if (!items.length) return;
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        let next = -1;
        if (event.key === 'ArrowDown') next = (index + 1) % items.length;
        else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = items.length - 1;
        if (next >= 0) {
          event.preventDefault();
          items[next].focus();
        }
      }}>
      {options.map(([layout, title, Icon]) => <button key={layout} type="button" role="menuitemradio"
        aria-checked={value === layout} className={`wb-layout-menu-item${value === layout ? ' is-active' : ''}`}
        onClick={() => { onChange(layout); close(true); }}>
        <Icon size={13} aria-hidden="true" />
        <span className="wb-layout-menu-label">{ui(title)}</span>
        <span className="wb-layout-menu-check" aria-hidden="true">
          {value === layout ? <Check size={12} /> : null}
        </span>
      </button>)}
    </div>}
  </div>;
}

function SplitHandle({ axis, ratio, onChange }: {
  axis: 'columns' | 'rows'; ratio: number; onChange: (ratio: number) => void;
}) {
  const ui = useUiCopy();
  const vertical = axis === 'columns';
  const adjust = (value: number) => onChange(Math.min(0.8, Math.max(0.2, value)));
  return <div className={`workbench-splitter is-${axis}`} role="separator"
    aria-label={vertical ? ui("调整左右窗格比例") : ui("调整上下窗格比例")} aria-orientation={vertical ? 'vertical' : 'horizontal'}
    aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round(ratio * 100)} tabIndex={0}
    style={{ position: 'absolute', zIndex: 3, touchAction: 'none',
      ...(vertical ? { left: `calc(${ratio * 100}% - 4px)`, top: 0, bottom: 0, width: 8, cursor: 'col-resize' }
        : { top: `calc(${ratio * 100}% - 4px)`, left: 0, right: 0, height: 8, cursor: 'row-resize' }) }}
    onPointerDown={(event) => {
      if (event.button === 0 && event.isPrimary) {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }
    }}
    onPointerMove={(event) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
      if (bounds) adjust(vertical ? (event.clientX - bounds.left) / bounds.width : (event.clientY - bounds.top) / bounds.height);
    }}
    onDoubleClick={() => onChange(0.5)}
    onKeyDown={(event) => {
      const [back, forward] = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
      if (event.key !== back && event.key !== forward) return;
      event.preventDefault();
      adjust(ratio + (event.key === forward ? 0.05 : -0.05));
    }} />;
}

function assignPanes(previous: (string | undefined)[], ids: string[], activeId: string, count: number) {
  const slots = Array.from({ length: count }, (_, index) => {
    const id = previous[index];
    return id && ids.includes(id) ? id : undefined;
  });
  if (ids.includes(activeId) && !slots.includes(activeId)) {
    const empty = slots.indexOf(undefined);
    const oldest = slots.reduce((index, id, slot) => ids.indexOf(id ?? '') > ids.indexOf(slots[index] ?? '') ? slot : index, 0);
    slots[empty >= 0 ? empty : oldest] = activeId;
  }
  for (let index = 0; index < slots.length; index += 1) {
    slots[index] ??= ids.find((candidate) => !slots.includes(candidate));
  }
  return slots;
}

interface TrackActions {
  approvals?: readonly ApprovalRequest[];
  onOpenFile?: (path: string) => void;
  onRetryLeadSubtask?: (messageId: string, subtaskId: string, routing?: TaskWorkerRoute) => void;
  onRetryCouncilEntry?: (messageId: string, entryId: string, mode: 'original' | 'current') => void;
  onCancelJob?: (jobId: string) => void;
  onCancelLeadRun?: (messageId: string) => void;
  onCancelCouncilRun?: (messageId: string) => void;
}

export interface WorkbenchPaneProps extends TrackActions {
  tabs: WorkbenchTab[];
  activeId: string;
  open?: boolean;
  session?: ChatSession | null;
  /** Move the source to the target's previous index within the same pin group. */
  onReorderTabs?: (fromId: string, toId: string) => void;
  onCloseOtherTabs?: (tabId: string) => void;
  onCloseTabsToRight?: (tabId: string) => void;
  onTogglePinTab?: (tabId: string) => void;
  onDetachSubTrack?: (messageId: string, trackId: string, trackKind: WorkbenchTrackKind, title: string) => void;
  onSelectSubTrack?: (tabId: string, messageId: string, trackId?: string) => void;
  /** Fill an empty split pane from the shell without hunting through the file tree first. */
  onQuickOpenFiles?: () => void;
  onQuickOpenTracks?: () => void;
  onQuickOpenChanges?: () => void;
  onQuickOpenContext?: () => void;
  onSelect: (id: string) => void;
  onCloseTab: (id: string) => void;
  onHide: () => void;
  children: (tab: WorkbenchTab, selected: boolean) => React.ReactNode;
}

export function WorkbenchPane({
  tabs, activeId, open = true, session, onReorderTabs, onCloseOtherTabs,
  onCloseTabsToRight, onTogglePinTab, onDetachSubTrack, onSelectSubTrack, onSelect, onCloseTab, onHide, children,
  onQuickOpenFiles, onQuickOpenTracks, onQuickOpenChanges, onQuickOpenContext,
  onOpenFile, onRetryLeadSubtask, onRetryCouncilEntry, onCancelJob, onCancelLeadRun, onCancelCouncilRun, approvals,
}: WorkbenchPaneProps) {
  const ui = useUiCopy();
  const [width, setWidth] = useState(() => {
    const saved = Number(readPreference(WIDTH.key));
    return saved >= WIDTH.min && Number.isFinite(saved) ? saved : WIDTH.initial;
  });
  const [paneLayout, setPaneLayout] = useState<WorkbenchPaneLayout>(() =>
    PANE_LAYOUTS.find(([layout]) => layout === readPreference(PANE_LAYOUT_KEY))?.[0] ?? 'single');
  const [recentTabs, setRecentTabs] = useState<string[]>([]);
  const [paneSlots, setPaneSlots] = useState<(string | undefined)[]>([]);
  const [maximized, setMaximized] = useState(false);
  const [columnRatio, setColumnRatio] = useState(0.5);
  const [rowRatio, setRowRatio] = useState(0.5);
  const [dropTarget, setDropTarget] = useState<string>();
  const [dropSlot, setDropSlot] = useState<number>();
  const [pendingFileDrop, setPendingFileDrop] = useState<{ slot: number; path: string }>();
  const [pendingQuickOpen, setPendingQuickOpen] = useState<{
    slot: number;
    kind: 'files' | 'tracks' | 'changes' | 'context';
    sessionId?: string;
  }>();
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const drag = useRef<{ pointerId: number; start: number; size: number } | null>(null);
  const draggedTab = useRef<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const menuRef = useRef<HTMLDivElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  const orderedTabs = [...tabs.filter((tab) => tab.pinned), ...tabs.filter((tab) => !tab.pinned)];
  const tabIds = [...new Set([activeId, ...recentTabs, ...tabs.map((tab) => tab.id)])]
    .filter((id) => tabs.some((tab) => tab.id === id));
  const multiple = paneLayout !== 'single';
  const count = paneLayout === 'grid-2x2' ? 4 : multiple ? 2 : 1;
  const slots = assignPanes(paneSlots, tabIds, activeId, count);

  useLayoutEffect(() => {
    const strip = tabStripRef.current;
    const active = buttons.current.get(activeId)?.closest('.workbench-tab');
    if (!open || !strip || !active) return;
    const bounds = strip.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
    if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
  }, [activeId, open, tabs.length, width]);
  const columns = !maximized && (paneLayout === 'split-h' || paneLayout === 'grid-2x2');
  const rows = !maximized && (paneLayout === 'split-v' || paneLayout === 'grid-2x2');
  const maxWidth = () => Math.max(WIDTH.min, Math.floor(window.innerWidth * 0.78));
  const menuTab = open ? orderedTabs.find((tab) => tab.id === menu?.id) : undefined;
  const actions = { onOpenFile, onRetryLeadSubtask, onRetryCouncilEntry, onCancelJob, onCancelLeadRun, onCancelCouncilRun, approvals };

  function adjustSize(next: number) {
    const value = Math.min(maxWidth(), Math.max(WIDTH.min, Math.round(next)));
    setWidth(value);
    savePreference(WIDTH.key, String(value));
  }

  useLayoutEffect(() => {
    if (tabIds.some((id, index) => id !== recentTabs[index]) || tabIds.length !== recentTabs.length) setRecentTabs(tabIds);
    if (slots.some((id, index) => id !== paneSlots[index]) || slots.length !== paneSlots.length) setPaneSlots(slots);
  });

  function changePaneLayout(layout: WorkbenchPaneLayout) {
    if (layout === paneLayout) return;
    setPaneLayout(layout);
    setPaneSlots([]);
    setMaximized(false);
    savePreference(PANE_LAYOUT_KEY, layout);
  }

  function closeMenu(restoreFocus: boolean) {
    if (restoreFocus && menu) buttons.current.get(menu.id)?.focus({ preventScroll: true });
    setMenu(undefined);
  }

  useOverlayLayer(Boolean(menuTab), 50, () => closeMenu(true));
  useEffect(() => {
    if (!menu || !menuTab) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const dismissOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(undefined);
    };
    const dismiss = () => setMenu(undefined);
    window.addEventListener('pointerdown', dismissOutside);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('pointerdown', dismissOutside);
      window.removeEventListener('resize', dismiss);
    };
  }, [menu, menuTab]);

  const clearTabDrag = () => {
    draggedTab.current = null;
    setDropTarget(undefined);
    setDropSlot(undefined);
  };

  function placeTabInSlot(slot: number, tabId: string) {
    const target = Math.min(Math.max(0, slot), count - 1);
    setPaneSlots((previous) => {
      const next = assignPanes(previous, tabIds, activeId, count);
      const oldSlot = next.indexOf(tabId);
      if (oldSlot >= 0) next[oldSlot] = next[target];
      next[target] = tabId;
      return next;
    });
    onSelect(tabId);
  }

  function findQuickTab(kind: 'files' | 'tracks' | 'changes' | 'context', sessionId?: string): WorkbenchTab | undefined {
    if (kind === 'tracks') {
      return tabs.find((tab) => tab.kind === 'tracks' && (!sessionId || tab.sessionId === sessionId));
    }
    return tabs.find((tab) => tab.kind === kind);
  }

  function quickOpenInSlot(slot: number, kind: 'files' | 'tracks' | 'changes' | 'context') {
    const sessionId = kind === 'tracks' ? session?.id : undefined;
    const existing = findQuickTab(kind, sessionId);
    if (existing) {
      placeTabInSlot(slot, existing.id);
      return;
    }
    const action = kind === 'files' ? onQuickOpenFiles
      : kind === 'tracks' ? onQuickOpenTracks
        : kind === 'changes' ? onQuickOpenChanges
          : onQuickOpenContext;
    if (!action) return;
    setPendingQuickOpen({ slot, kind, sessionId });
    action();
  }

  useLayoutEffect(() => {
    if (!pendingFileDrop) return;
    const target = tabs.find((tab) => tab.kind === 'file' && sameFilePath(tab.target, pendingFileDrop.path));
    if (!target) return;
    placeTabInSlot(pendingFileDrop.slot, target.id);
    setPendingFileDrop(undefined);
  }, [pendingFileDrop, tabs]);

  useLayoutEffect(() => {
    if (!pendingQuickOpen) return;
    const target = findQuickTab(pendingQuickOpen.kind, pendingQuickOpen.sessionId);
    if (!target) return;
    placeTabInSlot(pendingQuickOpen.slot, target.id);
    setPendingQuickOpen(undefined);
  }, [pendingQuickOpen, tabs, session?.id]);

  useEffect(() => {
    if (!pendingFileDrop && !pendingQuickOpen) return;
    const timer = window.setTimeout(() => {
      setPendingFileDrop(undefined);
      setPendingQuickOpen(undefined);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [pendingFileDrop, pendingQuickOpen]);

  function acceptSlotDrag(event: React.DragEvent<HTMLDivElement>): boolean {
    if (!multiple || maximized) return false;
    const types = transferTypes(event.dataTransfer);
    if ((types.includes('Files') || types.includes(WORKBENCH_FILE_MIME)) && !types.includes(WORKBENCH_TAB_MIME)) {
      draggedTab.current = null;
    }
    return Boolean(draggedTab.current)
      || types.includes(WORKBENCH_TAB_MIME)
      || types.includes(WORKBENCH_FILE_MIME)
      || types.includes('Files')
      || types.includes('text/plain');
  }

  function finishSlotDrop(event: React.DragEvent<HTMLDivElement>, slot: number): boolean {
    event.preventDefault();
    const dataTransfer = event.dataTransfer;
    const hasTabType = transferTypes(dataTransfer).includes(WORKBENCH_TAB_MIME);
    const source = dataTransfer.getData(WORKBENCH_TAB_MIME) || (hasTabType ? draggedTab.current : null);
    if (source && tabIds.includes(source)) {
      const next = [...slots];
      const oldSlot = next.indexOf(source);
      if (oldSlot >= 0) next[oldSlot] = next[slot];
      next[slot] = source;
      setPaneSlots(next);
      onSelect(source);
      clearTabDrag();
      return true;
    }
    const path = droppedPaths(dataTransfer)[0];
    if (path && onOpenFile) {
      onOpenFile(path);
      setPendingFileDrop({ slot, path });
    }
    clearTabDrag();
    return Boolean(path && onOpenFile);
  }

  function slotProps(slot: number): React.HTMLAttributes<HTMLDivElement> {
    return {
      onDragOver: (event) => {
        if (!acceptSlotDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = draggedTab.current ? 'move' : 'copy';
        setDropSlot((current) => current === slot ? current : slot);
      },
      onDragLeave: (event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropSlot((current) => current === slot ? undefined : current);
      },
      onDrop: (event) => {
        if (!multiple || maximized) return;
        event.stopPropagation();
        finishSlotDrop(event, slot);
      },
    };
  }

  function position(slot: number): React.CSSProperties {
    return { gridRow: rows ? Math.floor(slot / (columns ? 2 : 1)) + 1 : 1, gridColumn: columns ? slot % 2 + 1 : 1,
      outline: dropSlot === slot ? '2px solid var(--accent-primary)' : undefined, outlineOffset: -2 };
  }

  const ratioTemplate = (ratio: number) => `minmax(0, ${ratio}fr) minmax(0, ${1 - ratio}fr)`;

  return (
    <aside ref={paneRef} className="workbench-pane" aria-label={ui("工作台")} inert={!open || undefined} data-open={open} style={{
      '--workbench-width': `${width}px`,
    } as React.CSSProperties}>
      <div
        className="workbench-resizer" role="separator" aria-orientation="vertical" aria-label={ui("调整工作台宽度")}
        aria-valuemin={WIDTH.min} aria-valuemax={maxWidth()} aria-valuenow={Math.min(width, maxWidth())} tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          drag.current = { pointerId: event.pointerId, start: event.clientX,
            size: paneRef.current?.getBoundingClientRect().width ?? width };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (current?.pointerId === event.pointerId) adjustSize(current.size + current.start - event.clientX);
        }}
        onLostPointerCapture={(event) => { if (event.pointerId === drag.current?.pointerId) drag.current = null; }}
        onDoubleClick={() => {
          setWidth(WIDTH.initial);
          savePreference(WIDTH.key, String(WIDTH.initial));
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const currentSize = paneRef.current?.getBoundingClientRect().width ?? width;
          adjustSize(currentSize + (event.key === 'ArrowLeft' ? 24 : -24));
        }}
      />
      <header className="workbench-head">
        <div ref={tabStripRef} className="workbench-tabs" role="tablist" aria-label={ui("工作台标签页")}>
          {orderedTabs.map((tab, index) => {
            const Icon = TAB_ICONS[tab.kind];
            const selected = tab.id === activeId;
            const sourceIndex = orderedTabs.findIndex((entry) => entry.id === draggedTab.current);
            const insertSide = dropTarget === tab.id && sourceIndex >= 0 ? (sourceIndex < index ? 'after' : 'before') : '';
            const openMenu = (x: number, y: number) => setMenu({ id: tab.id, x, y });
            const canDrop = () => {
              const source = orderedTabs.find((entry) => entry.id === draggedTab.current);
              return Boolean(source && source.id !== tab.id && Boolean(source.pinned) === Boolean(tab.pinned));
            };
            return (
              <div key={tab.id}
                className={`workbench-tab${selected ? ' is-active' : ''}${tab.pinned ? ' is-pinned' : ''}${insertSide ? ` is-insert-${insertSide}` : ''}`}
                draggable={multiple || Boolean(onReorderTabs)}
                onDragStart={(event) => {
                  draggedTab.current = tab.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData(WORKBENCH_TAB_MIME, tab.id);
                  event.dataTransfer.setData('text/plain', tab.id);
                  closeMenu(false);
                }}
                onDragOver={(event) => {
                  if (!canDrop()) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setDropTarget(tab.id);
                }}
                onDragLeave={(event) => {
                  if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                  setDropTarget((current) => current === tab.id ? undefined : current);
                }}
                onDrop={(event) => {
                  if (!canDrop() || !draggedTab.current) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onReorderTabs?.(draggedTab.current, tab.id);
                  clearTabDrag();
                }}
                onDragEnd={clearTabDrag}
                onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
                onAuxClick={(event) => {
                  if (event.button !== 1 || tab.pinned) return;
                  event.preventDefault();
                  onCloseTab(tab.id);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  openMenu(event.clientX, event.clientY);
                }}>
                <button
                  type="button" role="tab" id={`workbench-tab-${encodeURIComponent(tab.id)}`}
                  draggable={false}
                  aria-selected={selected} aria-haspopup="menu" aria-expanded={menu?.id === tab.id}
                  aria-controls={`workbench-panel-${encodeURIComponent(tab.id)}`} tabIndex={selected ? 0 : -1}
                  title={ui(tab.title)} ref={(element) => {
                    if (element) buttons.current.set(tab.id, element);
                    else buttons.current.delete(tab.id);
                  }}
                  onClick={() => onSelect(tab.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                      event.preventDefault();
                      const bounds = event.currentTarget.getBoundingClientRect();
                      openMenu(bounds.left, bounds.bottom);
                      return;
                    }
                    const next = tabKeyboardIndex(event.key, index, orderedTabs.length);
                    if (next < 0) return;
                    event.preventDefault();
                    onSelect(orderedTabs[next].id);
                    buttons.current.get(orderedTabs[next].id)?.focus();
                  }}
                >
                  {tab.pinned ? <Pin size={12} aria-label={ui("已固定")} /> : <Icon size={13} aria-hidden="true" />}
                  <span>{ui(tab.title)}</span>
                </button>
                {!tab.pinned && <button type="button" className="workbench-tab-close" draggable={false} title={ui("关闭 {0}", tab.title)} aria-label={ui("关闭 {0}", tab.title)} onClick={() => onCloseTab(tab.id)}>
                  <X size={12} aria-hidden="true" />
                </button>}
              </div>
            );
          })}
        </div>
        <LayoutMenuButton label={ui("工作台窗格排布")} options={PANE_LAYOUTS} value={paneLayout} onChange={changePaneLayout} />
        <button type="button" className="workbench-hide" title={ui("收起工作台")} aria-label={ui("收起工作台")} onClick={onHide}>
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      <div className={`workbench-panes layout-${paneLayout}${maximized ? ' is-maximized' : ''}`}
        style={{ display: 'grid', position: 'relative', flex: '1 1 0', minHeight: 0, minWidth: 0,
          gridTemplateColumns: columns ? ratioTemplate(columnRatio) : 'minmax(0, 1fr)',
          gridTemplateRows: rows ? ratioTemplate(rowRatio) : 'minmax(0, 1fr)' }}>
        {orderedTabs.map((tab) => {
          const selected = tab.id === activeId;
          const slot = slots.indexOf(tab.id);
          const visible = maximized ? selected : slot >= 0;
          const renderTracks = tab.kind === 'tracks' || (tab.kind === 'track' && tab.trackKind !== undefined);
          return <div key={tab.id} className={`workbench-panel workbench-pane-slot${selected ? ' is-focused' : ''}${dropSlot === slot && slot >= 0 ? ' is-drop-target' : ''}`}
            role="tabpanel" hidden={!visible} id={`workbench-panel-${encodeURIComponent(tab.id)}`}
            aria-labelledby={`workbench-tab-${encodeURIComponent(tab.id)}`}
            style={{ ...position(slot), display: visible ? undefined : 'none',
              borderInlineStart: visible && columns && slot % 2 ? '1px solid var(--border-hairline)' : undefined,
              borderBlockStart: visible && rows && slot >= (columns ? 2 : 1) ? '1px solid var(--border-hairline)' : undefined }}
            onPointerDownCapture={() => { if (!selected) onSelect(tab.id); }} onFocus={() => { if (!selected) onSelect(tab.id); }}
            {...slotProps(slot)}>
            {multiple && visible && <div className="workbench-pane-slot-head"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingInline: 6, minWidth: 0,
                color: selected ? 'var(--text-primary)' : 'var(--text-muted)', background: selected ? 'var(--bg-active)' : undefined }}>
              <span className="workbench-pane-slot-title" title={tab.title}
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11 }}>{tab.title}</span>
              <button type="button" className="workbench-hide workbench-pane-maximize" aria-pressed={maximized}
                title={maximized ? ui("恢复多窗") : ui("最大化窗格")} aria-label={maximized ? ui("恢复多窗") : ui("最大化窗格")}
                onClick={() => { if (!selected) onSelect(tab.id); setMaximized(!maximized); }}>
                {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
            </div>}
            {renderTracks ? <TracksView key={session?.id} tab={tab} session={session} active={open && visible} actions={actions}
              onDetachSubTrack={onDetachSubTrack} onSelectSubTrack={onSelectSubTrack} />
              : children(tab, selected)}
          </div>;
        })}
        {!maximized && slots.map((id, slot) => {
          if (id) return null;
          const otherTabs = orderedTabs;
          return <div key={slot} {...slotProps(slot)}
            className={`workbench-pane-slot workbench-pane-empty${dropSlot === slot ? ' is-drop-target' : ''}`}
            role="group" aria-label={ui("空闲窗格")}
            style={{ ...position(slot), display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12,
              border: multiple ? '1px solid var(--border-hairline)' : undefined }}>
            <div className="workbench-pane-empty-card" style={{ display: 'grid', justifyItems: 'start', gap: 7,
              width: 'min(100%, 292px)', padding: '14px 14px 12px', border: '1px solid var(--border-subtle)',
              borderRadius: 10, background: 'var(--bg-surface)', boxShadow: 'var(--shadow-card)' }}>
              <span className="workbench-pane-empty-icon" aria-hidden="true"
                style={{ display: 'inline-grid', placeItems: 'center', width: 26, height: 26, borderRadius: 8,
                  color: 'var(--accent-primary)', background: 'var(--bg-active)' }}>
                <Layers size={14} />
              </span>
              <strong className="workbench-pane-empty-title" style={{ fontSize: 13, color: 'var(--text-primary)' }}>{ui("空闲窗格")}</strong>
              <p className="workbench-pane-empty-hint" style={{ margin: 0, color: 'var(--text-muted)', fontSize: 11.5, lineHeight: 1.55 }}>
                {ui("把上方标签页拖到这里分屏对照，或直接打开：")}{' '}</p>
              <div className="workbench-pane-empty-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                <button type="button" className="workbench-pane-empty-action" disabled={!onQuickOpenFiles}
                  style={EMPTY_ACTION_STYLE} onClick={() => quickOpenInSlot(slot, 'files')} title={ui("打开工作区文件")}>
                  <FolderOpen size={12} aria-hidden="true" />{ui("浏览文件")}{' '}</button>
                <button type="button" className="workbench-pane-empty-action" disabled={!onQuickOpenTracks || !session}
                  style={EMPTY_ACTION_STYLE} onClick={() => quickOpenInSlot(slot, 'tracks')} title={ui("打开多轨运行")}>
                  <Layers size={12} aria-hidden="true" />{ui("多轨运行")}{' '}</button>
                <button type="button" className="workbench-pane-empty-action" disabled={!onQuickOpenChanges}
                  style={EMPTY_ACTION_STYLE} onClick={() => quickOpenInSlot(slot, 'changes')} title={ui("打开变更审阅")}>
                  <GitCompare size={12} aria-hidden="true" />{ui("变更审阅")}{' '}</button>
                <button type="button" className="workbench-pane-empty-action" disabled={!onQuickOpenContext}
                  style={EMPTY_ACTION_STYLE} onClick={() => quickOpenInSlot(slot, 'context')} title={ui("打开总览（记忆、上下文、定时任务、扩展与用量）")}>
                  <BookMarked size={12} aria-hidden="true" />{ui("总览")}{' '}</button>
              </div>
              {otherTabs.length > 0 && <div className="workbench-pane-empty-tabs"
                style={{ display: 'grid', gap: 3, width: '100%', paddingTop: 6, borderTop: '1px solid var(--border-hairline)' }}>
                <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>{ui("已打开")}</span>
                <div className="workbench-pane-empty-tab-list" style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {otherTabs.slice(0, 6).map((tab) => {
                    const Icon = TAB_ICONS[tab.kind];
                    return <button key={tab.id} type="button" className="workbench-pane-empty-tab"
                      style={EMPTY_TAB_STYLE} title={ui("放入此窗格 · {0}", tab.title)} onClick={() => placeTabInSlot(slot, tab.id)}>
                      <Icon size={11} aria-hidden="true" /><span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tab.title}</span>
                    </button>;
                  })}
                </div>
              </div>}
              {dropSlot === slot && <span className="workbench-pane-empty-drop" role="status"
                style={{ color: 'var(--accent-primary)', fontSize: 10.5 }}>{ui("松手放入此窗格")}</span>}
            </div>
          </div>;
        })}
        {columns && <SplitHandle axis="columns" ratio={columnRatio} onChange={setColumnRatio} />}
        {rows && <SplitHandle axis="rows" ratio={rowRatio} onChange={setRowRatio} />}
      </div>
      {menu && menuTab && createPortal(<div ref={menuRef} className="workbench-tab-menu" role="menu" aria-label={ui("{0}标签操作", menuTab.title)}
        style={{ left: Math.max(0, Math.min(menu.x, window.innerWidth - 160)), top: Math.max(0, Math.min(menu.y, window.innerHeight - 134)) }}
        onKeyDown={(event) => {
          if (event.key === 'Tab') { closeMenu(true); return; }
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
          if (!items.length) return;
          const key = event.key === 'ArrowUp' ? 'ArrowLeft' : event.key === 'ArrowDown' ? 'ArrowRight' : event.key;
          const next = tabKeyboardIndex(key, items.indexOf(document.activeElement as HTMLButtonElement), items.length);
          if (next >= 0) { event.preventDefault(); items[next].focus(); }
        }}>
        {([
          [menuTab.pinned ? '取消固定' : '固定', onTogglePinTab, false],
          ['关闭', onCloseTab, Boolean(menuTab.pinned)],
          ['关闭其他', onCloseOtherTabs, !orderedTabs.some((tab) => tab.id !== menuTab.id && !tab.pinned)],
          ['关闭右侧', onCloseTabsToRight, !orderedTabs.slice(orderedTabs.indexOf(menuTab) + 1).some((tab) => !tab.pinned)],
        ] as const).map(([label, action, disabled]) => <button key={label} type="button" role="menuitem" className="workbench-tab-menu-item"
          style={{ textAlign: 'left', padding: '5px 9px' }} disabled={!action || disabled} onClick={() => { closeMenu(label !== '关闭'); action?.(menuTab.id); }}>
          {label}
        </button>)}
      </div>, paneRef.current?.closest('.app-body') ?? document.body)}
    </aside>
  );
}

function tabKeyboardIndex(key: string, index: number, length: number): number {
  if (key === 'ArrowLeft') return (index + length - 1) % length;
  if (key === 'ArrowRight') return (index + 1) % length;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  return -1;
}

const STATUS_LABEL = {
  queued: '排队中', running: '运行中', completed: '已完成', failed: '失败', canceled: '已停止', rate_limited: '已限流',
};
const TOOL_STATUS_LABEL = { running: '执行中', done: '已完成', error: '异常' };
type TrackContent = Pick<LeadSubtask,
  'status' | 'text' | 'thinking' | 'blocks' | 'toolEvents' | 'error' | 'failureKind' | 'dependsOn' | 'access' | 'outcome' | 'queueReason'
> & ModelEffortMetadata;

export interface WorkbenchTrack extends TrackContent {
  id: string;
  messageId: string;
  kind: WorkbenchTrackKind;
  agent: AgentId;
  title: string;
  jobId?: string;
  writeScopes?: string[];
  round?: number;
  attempts?: LeadSubtask['attempts'];
}

function messageTracks(message: ChatMessage, sessionAgent: AgentId): WorkbenchTrack[] {
  const tracks: WorkbenchTrack[] = [{
    ...message, messageId: message.id, kind: 'main', agent: message.councilChair ?? message.agent ?? sessionAgent,
    title: message.mode === 'council' ? '议会主席' : message.mode === 'lead' ? '统筹主轨' : '主轨',
    status: message.status ?? 'completed',
  }];
  for (const subtask of message.subtasks ?? []) {
    tracks.push({ ...displayedWorker(subtask), kind: 'subtask', messageId: message.id, title: subtask.title.trim() || '子任务' });
  }
  for (const entry of message.councilEntries ?? []) {
    tracks.push({ ...entry, kind: 'council', messageId: message.id, title: `第 ${entry.round} 轮${entry.phase === 'propose' ? '提案' : '质询'}` });
  }
  return tracks;
}

function isMultiTake(message: ChatMessage): boolean {
  return message.role === 'assistant' && (message.mode === 'lead' || message.mode === 'council'
    || Boolean(message.subtasks?.length || message.councilEntries?.length));
}

function MiniReel({ status }: { status: LeadSubtask['status'] }) {
  const ui = useUiCopy();
  const spinning = status === 'running';
  const done = status === 'completed';
  const failed = status === 'failed' || status === 'rate_limited';
  return <span className={`wb-mini-reel status-${status}${spinning ? ' is-spinning' : ''}${done ? ' is-complete' : ''}${failed ? ' is-failed' : ''}`}
    aria-hidden="true" title={spinning ? ui("磁带录制中") : status === 'queued' ? ui("等待前置") : undefined}
    style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flex: 'none', color: spinning ? 'var(--accent-primary)' : 'var(--text-muted)' }}>
    <svg viewBox="0 0 30 18" width="28" height="17" role="presentation" focusable="false" style={{ display: 'block' }}>
      <rect x="0.8" y="1.2" width="28.4" height="15.6" rx="3.4" fill="none"
        stroke="currentColor" strokeWidth="1" opacity=".55" />
      <g className={`wb-reel-wheel wb-reel-wheel--left${spinning ? ' is-spinning' : ''}`}
        style={{ transformOrigin: '9px 9px' }}>
        <circle cx="9" cy="9" r="3.5" fill="none" stroke="currentColor" strokeWidth="1" opacity=".8" />
        <path d="M9 5.9V12.1 M6.9 7.1L11.1 10.9 M11.1 7.1L6.9 10.9"
          stroke="currentColor" strokeWidth=".55" strokeLinecap="round" opacity=".85" />
        <circle cx="9" cy="9" r="1" fill="currentColor" opacity=".85" />
      </g>
      <g className={`wb-reel-wheel wb-reel-wheel--right${spinning ? ' is-spinning' : ''}`}
        style={{ transformOrigin: '21px 9px' }}>
        <circle cx="21" cy="9" r="3.5" fill="none" stroke="currentColor" strokeWidth="1" opacity=".8" />
        <path d="M21 5.9V12.1 M18.9 7.1L23.1 10.9 M23.1 7.1L18.9 10.9"
          stroke="currentColor" strokeWidth=".55" strokeLinecap="round" opacity=".85" />
        <circle cx="21" cy="9" r="1" fill="currentColor" opacity=".85" />
      </g>
      <path d="M12.5 9h5" stroke="currentColor" strokeWidth=".8" opacity=".55" />
    </svg>
    {status === 'queued' && <span className="wb-mini-reel-wait"
      style={{ color: 'var(--text-muted)', fontSize: 8.5, lineHeight: 1, whiteSpace: 'nowrap' }}>{ui("等待")}</span>}
    {done && <span className="wb-mini-reel-dot is-complete"
      style={{ width: 5, height: 5, borderRadius: '50%', background: '#3fb950', boxShadow: '0 0 5px rgba(63,185,80,.45)' }} />}
    {failed && <span className="wb-mini-reel-dot is-failed"
      style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--danger)', boxShadow: '0 0 5px color-mix(in srgb, var(--danger) 45%, transparent)' }} />}
  </span>;
}

function TrackProgressLine({ running }: { running: boolean }) {
  if (!running) return null;
  return <span className="wb-tape-progress" aria-hidden="true"
    style={{ position: 'absolute', inset: '0 0 auto', height: 1, overflow: 'hidden', pointerEvents: 'none' }}>
    <span className="wb-tape-progress-bar" style={{ display: 'block', width: '38%', height: '100%',
      background: 'linear-gradient(90deg, transparent, var(--accent-primary), transparent)',
      animation: 'tape-flow 2.4s cubic-bezier(0.4, 0, 0.2, 1) infinite' }} />
  </span>;
}

function TracksView({ tab, session, active, actions, onDetachSubTrack, onSelectSubTrack }: {
  tab: TracksTab | TrackTab; session?: ChatSession | null; active: boolean; actions: TrackActions;
  onDetachSubTrack?: WorkbenchPaneProps['onDetachSubTrack'];
  onSelectSubTrack?: WorkbenchPaneProps['onSelectSubTrack'];
}) {
  const ui = useUiCopy();
  const groupId = useId();
  const subtabList = useRef<HTMLDivElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  const preference = useSyncExternalStore(subscribeTracksLayout, () => tracksPreference);
  const layout = tab.kind === 'tracks' ? preference.layout : 'single';
  const [localSelection, setLocalSelection] = useState<{ messageId: string; trackId?: string }>();
  const [roundSelection, setRoundSelection] = useState<{ messageId: string; round: number }>();
  const [focus, setFocus] = useState<{ trackId: string; preference: typeof tracksPreference }>();
  const [masterDrawerOpen, setMasterDrawerOpen] = useState(false);
  const takeId = onSelectSubTrack ? tab.messageId : localSelection?.messageId ?? tab.messageId;
  const subTrackId = tab.kind === 'tracks'
    ? onSelectSubTrack || !localSelection ? tab.activeSubTrackId : localSelection.trackId : undefined;
  const selectTrack = (messageId: string, trackId?: string) => {
    if (onSelectSubTrack) onSelectSubTrack(tab.id, messageId, trackId);
    else setLocalSelection({ messageId, trackId });
  };
  const available = session && (tab.kind === 'track' || tab.sessionId === session.id) ? session : null;
  const takes = useMemo(() => available?.messages.filter(isMultiTake) ?? [], [available]);
  const message = tab.kind === 'tracks'
    ? takes.find((take) => take.id === takeId) ?? takes.at(-1)
    : available?.messages.find((take) => take.role === 'assistant' && (tab.messageId
      ? take.id === tab.messageId
      : take.id === tab.target || take.subtasks?.some((entry) => entry.id === tab.target) || take.councilEntries?.some((entry) => entry.id === tab.target)));

  useLayoutEffect(() => {
    const list = subtabList.current;
    const selected = list?.querySelector('[aria-selected="true"]');
    if (!active || !list || !selected) return;
    const outer = list.getBoundingClientRect();
    const inner = selected.getBoundingClientRect();
    if (inner.right > outer.right) list.scrollLeft += inner.right - outer.right;
    else if (inner.left < outer.left) list.scrollLeft -= outer.left - inner.left;
  }, [active, layout, message?.id, message?.subtasks?.length, message?.councilEntries?.length, subTrackId]);

  useLayoutEffect(() => {
    const panel = cards.current;
    const selected = panel?.querySelector('.wb-track-card.is-selected:not([hidden])');
    if (!active || layout === 'single' || !panel || !selected) return;
    const outer = panel.getBoundingClientRect();
    const inner = selected.getBoundingClientRect();
    if (inner.right > outer.right) panel.scrollLeft += inner.right - outer.right;
    else if (inner.left < outer.left) panel.scrollLeft -= outer.left - inner.left;
    if (inner.bottom > outer.bottom) panel.scrollTop += inner.bottom - outer.bottom;
    else if (inner.top < outer.top) panel.scrollTop -= outer.top - inner.top;
  }, [active, preference, layout, message?.id, subTrackId]);

  useEffect(() => {
    if (focus && (focus.preference !== preference || (focus.trackId !== subTrackId && focus.trackId !== message?.id))) {
      setFocus(undefined);
    }
  }, [focus, preference, message?.id, subTrackId]);

  if (!message || !available) return <div className="wb-track-empty" role="status" style={{ padding: 12 }}>{ui("暂无可显示的运行轨道")}</div>;
  const tracks = messageTracks(message, available.activeAgent);
  const track = tab.kind === 'track'
    ? tracks.find((item) => item.id === tab.target && (!tab.trackKind || item.kind === tab.trackKind))
    : tracks.find((item) => item.id === subTrackId) ?? tracks[0];
  if (!track) return <div className="wb-track-empty" role="status" style={{ padding: 12 }}>{ui("该运行轨道已不可用")}</div>;

  const multi = layout !== 'single';
  const rounds = [...new Set(tracks.flatMap((item) => item.round === undefined ? [] : [item.round]))].sort((a, b) => a - b);
  const round = track.round ?? (roundSelection?.messageId === message.id ? roundSelection.round : undefined)
    ?? rounds.at(-1);
  const roundTracks = tracks.filter((item) => item.round === undefined || item.round === round);
  const matchesChild = (item: WorkbenchTrack, approval: ApprovalRequest) =>
    approval.taskId === item.id || Boolean(item.jobId && approval.jobId === item.jobId);
  const isWaiting = (item: WorkbenchTrack) => actions.approvals?.some((approval) =>
    approval.sessionId === session?.id && (item.kind === 'main'
      ? approval.messageId === item.messageId
        && !tracks.some((child) => child.kind !== 'main' && matchesChild(child, approval))
      : matchesChild(item, approval)));
  const shownTrackTitle = (item: WorkbenchTrack) => item.kind === 'main' ? ui(item.title) : item.title;
  const master = roundTracks.find((item) => item.kind === 'main') ?? tracks.find((item) => item.kind === 'main');
  const subTracks = roundTracks.filter((item) => item.kind !== 'main');
  const subCompleted = subTracks.filter((item) => item.status === 'completed').length;
  const subRunning = subTracks.filter((item) => item.status === 'running').length;
  const progressPct = subTracks.length ? Math.round((subCompleted / subTracks.length) * 100) : 0;
  const masterLabel = message.mode === 'council' ? '议会主轨' : '主轨';
  const masterFocused = Boolean(multi && master && focus?.trackId === master.id && focus.preference === preference);
  const masterToolBlocks = (master?.blocks ?? []).filter((block) => Boolean(block.tool)).map((block) => block.tool!);
  const masterTools: ToolEventItem[] = masterToolBlocks.length ? masterToolBlocks : (master?.toolEvents ?? []);
  const masterLatestTool = [...masterTools].reverse().find((tool) => (tool.status ?? 'done') === 'running') ?? masterTools.at(-1);
  const masterDetailLine = masterLatestTool?.detail
    ? masterLatestTool.detail.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''
    : '';
  const masterFirstTextLine = ((master?.text ?? '').trim() || (master?.blocks ?? [])
    .filter((block) => block.type === 'text' && block.text?.trim())
    .map((block) => block.text ?? '').join('\n'))
    .split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  const masterSummary = masterLatestTool
    ? `${masterLatestTool.label}${masterDetailLine ? ` · ${masterDetailLine}` : ''}`
    : masterFirstTextLine ?? '等待主轨输出';
  const selectedTrackIndex = tracks.indexOf(track);
  const focused = multi && focus?.trackId === track.id && focus.preference === preference;
  const showGrid = multi && !focused;
  const visibleGridTracks: WorkbenchTrack[] = showGrid && subTracks.length > 0
    ? subTracks
    : [track];
  const gridCount = visibleGridTracks.length;
  const expandedGrid = showGrid && layout === 'grid-2x2' && gridCount > 4;
  const gridStyle: React.CSSProperties = { display: 'grid', gap: expandedGrid ? 7 : 4, padding: expandedGrid ? 7 : 4 };
  if (showGrid && layout === 'columns') {
    gridStyle.gridAutoFlow = 'column';
    gridStyle.gridAutoColumns = gridCount > 4 ? 'minmax(min(140px, 100%), 1fr)' : 'minmax(0, 1fr)';
    gridStyle.gridTemplateRows = 'minmax(0, 1fr)';
  } else if (showGrid && layout === 'grid-2x2') {
    if (!expandedGrid) gridStyle.gridTemplateColumns = gridCount <= 1 ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))';
    gridStyle.gridTemplateRows = gridCount <= 2
      ? 'minmax(0, 1fr)'
      : gridCount === 3 ? 'repeat(2, minmax(0, 1fr))' : undefined;
    if (!expandedGrid) gridStyle.gridAutoRows = 'minmax(0, 1fr)';
  } else {
    gridStyle.gridTemplateColumns = 'minmax(0, 1fr)';
    gridStyle.gridAutoRows = showGrid && gridCount > 4 ? 'minmax(120px, 1fr)' : 'minmax(0, 1fr)';
  }

  function renderTrack(item: WorkbenchTrack, index: number) {
    const { kind, id, messageId, jobId } = item;
    const detach = tab.kind === 'tracks' && onDetachSubTrack
      ? () => onDetachSubTrack(messageId, id, kind, item.title) : undefined;
    let stop: TrackDetailViewProps['onStop'];
    if (kind === 'main' && message?.mode === 'lead' && actions.onCancelLeadRun) stop = () => actions.onCancelLeadRun?.(messageId);
    else if (kind === 'main' && message?.mode === 'council' && actions.onCancelCouncilRun) stop = () => actions.onCancelCouncilRun?.(messageId);
    else if (jobId && actions.onCancelJob) stop = () => actions.onCancelJob?.(jobId);
    let retry: TrackDetailViewProps['onRetry'];
    if (kind === 'subtask' && actions.onRetryLeadSubtask) retry = () => actions.onRetryLeadSubtask?.(messageId, id);
    else if (kind === 'council' && actions.onRetryCouncilEntry) retry = (mode) => actions.onRetryCouncilEntry?.(messageId, id, mode);
    const trackNo = kind === 'main' ? undefined
      : roundTracks.filter((entry) => entry.kind !== 'main').findIndex((entry) => entry.id === id) + 1;
    const spanLastCell = showGrid && layout === 'grid-2x2' && gridCount === 3 && index === 2;
    return <div key={id} className={`wb-track-card${kind === 'main' ? ' is-main' : ' is-sub wb-subtrack-card'} agent-${item.agent} status-${item.status}${track?.id === id ? ' is-selected' : ''}`}
      data-track-no={trackNo} style={{ minWidth: 0, minHeight: 0, overflow: 'hidden', position: 'relative',
        gridColumn: spanLastCell ? '1 / -1' : undefined,
        border: multi ? `1px solid var(${track?.id === id ? '--border-subtle' : '--border-hairline'})` : undefined,
        borderInlineStart: `2px solid ${AGENT_META[item.agent].colorVar}` }}>
      <TrackDetailView track={item} trackNo={trackNo} active={active} onOpenFile={actions.onOpenFile} onStop={stop}
        waitingForApproval={isWaiting(item)}
        onRetry={retry} onRetryWithRouting={kind === 'subtask' && actions.onRetryLeadSubtask
          ? (routing) => actions.onRetryLeadSubtask?.(messageId, id, routing) : undefined}
        onDetach={detach} focused={focused} compact={showGrid || kind !== 'main'} onToggleFocus={multi ? () => {
          setMasterDrawerOpen(false);
          setFocus(focused ? undefined : { trackId: id, preference });
          selectTrack(messageId, id);
        } : undefined} />
    </div>;
  }

  const selectedIndex = selectedTrackIndex;
  return <div className={`wb-tracks layout-${layout}${focused ? ' is-focused' : ''}`}>
    {tab.kind === 'tracks' && <div className="wb-subtabs-bar">
      {!multi && <div className="wb-subtabs" ref={subtabList} role="tablist" aria-label={ui("运行轨道")}>
        {tracks.map((item, index) => <button key={item.id} type="button" role="tab" id={`${groupId}-tab-${index}`}
          aria-selected={item.id === track.id} aria-controls={`${groupId}-detail`} tabIndex={item.id === track.id ? 0 : -1}
          className={`wb-subtab${item.id === track.id ? ' is-active' : ''} status-${item.status}`} title={`${item.title} · ${ui(resultLabel(item.outcome, STATUS_LABEL[item.status]))}`}
          aria-label={`${item.title} · ${AGENT_META[item.agent].short} · ${ui(resultLabel(item.outcome, STATUS_LABEL[item.status]))}`}
          onClick={() => selectTrack(message.id, item.id)}
          onKeyDown={(event) => {
            const next = tabKeyboardIndex(event.key, index, tracks.length);
            if (next < 0) return;
            event.preventDefault();
            selectTrack(message.id, tracks[next].id);
            document.getElementById(`${groupId}-tab-${next}`)?.focus();
          }}>
          <TaskSignal agent={item.agent} state={trackSignal(item.status, isWaiting(item), item.outcome)} />
          {index === 0 ? shownTrackTitle(item) : AGENT_META[item.agent].short}
        </button>)}
      </div>}
      {takes.length > 1 && <select className="wb-take-select" aria-label={ui("切换运行记录")} value={message.id}
        onChange={(event) => { setFocus(undefined); setMasterDrawerOpen(false); setRoundSelection(undefined); selectTrack(event.target.value); }}>
        {takes.map((take, index) => <option key={take.id} value={take.id}>{ui("运行")}{' '}{index + 1} · {take.mode === 'council' ? ui("议会") : ui("统筹")}</option>)}
      </select>}
      {multi && rounds.length > 1 && <select className="wb-take-select wb-track-round-select" aria-label={ui("切换运行轮次")} value={round}
        onChange={(event) => {
          setFocus(undefined);
          setMasterDrawerOpen(false);
          setRoundSelection({ messageId: message.id, round: Number(event.target.value) });
          selectTrack(message.id, message.id);
        }}>
        {rounds.map((value) => <option key={value} value={value}>{ui("第")}{' '}{value} {ui("轮")}</option>)}
      </select>}
      <LayoutMenuButton className="wb-tracks-layout-menu" label={ui("磁带轨排布")} options={TRACKS_LAYOUTS} value={layout}
        onChange={(next) => { setFocus(undefined); setMasterDrawerOpen(false); setTracksLayout(next); }} />
    </div>}
    {tab.kind === 'tracks' && master && <>
      <div className={`wb-master-banner${masterFocused ? ' is-focused' : ''}${master.status === 'running' ? ' is-live' : ''}`}
        role="region" aria-label={ui(masterLabel)}
        style={{ display: 'flex', flex: 'none', alignItems: 'center', flexWrap: 'wrap', gap: '5px 8px', margin: '6px 8px 0',
          padding: '6px 9px', border: '1px solid var(--border-subtle)', borderRadius: 8,
          background: 'linear-gradient(90deg, color-mix(in srgb, var(--bg-active) 72%, transparent), var(--bg-surface) 72%)' }}>
        <span className="wb-master-reel" aria-hidden="true" style={{ display: 'inline-grid', placeItems: 'center', width: 24, height: 24,
          borderRadius: 6, color: AGENT_META[master.agent].colorVar, background: 'var(--bg-elevated)' }}>
          <AgentIcon agent={master.agent} size={14} animated={trackSignal(master.status, isWaiting(master)) === 'running'} />
        </span>
        <span className="wb-master-role" style={{ fontSize: 12, fontWeight: 650, color: 'var(--text-primary)',
          whiteSpace: 'nowrap' }}>{ui(masterLabel)}</span>
        <TaskSignal agent={master.agent} state={trackSignal(master.status, isWaiting(master))} showLabel />
        <span className="wb-master-model" title={runtimeTitle(master)}>
          {[AGENT_META[master.agent].short, master.model].filter(Boolean).join(' · ')}
        </span>
        <span className="wb-master-progress-wrap" style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 150px', minWidth: 120 }}>
          <span className="wb-master-progress" role="progressbar" aria-label={ui("并行子轨完成进度")} aria-valuemin={0}
            aria-valuemax={Math.max(1, subTracks.length)} aria-valuenow={subCompleted}
            style={{ position: 'relative', display: 'block', flex: 1, height: 2, overflow: 'hidden', borderRadius: 999,
              background: 'var(--border-hairline)' }}>
            <span className="wb-master-progress-fill" style={{ display: 'block', width: `${progressPct}%`, height: '100%',
              borderRadius: 'inherit', background: 'var(--accent-primary)', transition: 'width 220ms var(--ease-out)' }} />
          </span>
          <span className="wb-master-count" style={{ color: 'var(--text-muted)', fontSize: 10 }}>
            {ui("第")}{' '}{round ?? 1} {ui("轮 ·")}{' '}{message.mode === 'lead' && subTracks.length ? (() => {
              const taskIds = new Set(subTracks.map((item) => item.id));
              const tasks = (message.subtasks ?? []).filter((task) => taskIds.has(task.id)).map(displayedWorker);
              const approval = subTracks.filter((item) => item.status === 'running' && isWaiting(item)).length;
              const reasons = tasks.flatMap((task) => {
                const reason = task.error ? ui(task.error) : task.queueReason && queueLabel(task.queueReason, ui);
                return reason ? [`${task.title}：${reason}`] : [];
              });
              const counts = [
                [subRunning - approval, ui('运行中')], [approval, ui('待审批')], [subTracks.filter(item => item.status === 'queued').length, ui('排队中')],
                ...trackCounts(tasks, ui),
              ] as const;
              const summary = counts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`).join(' · ');
              return <span role="status" title={reasons.join('\n')}>{summary || ui(STATUS_LABEL[master.status])}</span>;
            })() : <>
              {subTracks.length ? ui("{0}/{1} 完成", subCompleted, subTracks.length) : master.status === 'running' ? ui('等待派发') : ui(STATUS_LABEL[master.status])}{subRunning ? ui(" · {0} 运行", subRunning) : ''}
            </>}
          </span>
        </span>
        <div className="wb-master-actions" style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none', marginInlineStart: 'auto' }}>
          {showGrid && subTracks.length > 0 && <button type="button" className="wb-master-expand" aria-pressed={masterDrawerOpen}
            aria-expanded={masterDrawerOpen} aria-controls={`${groupId}-master-drawer`}
            title={masterDrawerOpen ? ui("收起主轨内联预览") : ui("展开主轨内联预览")}
            onClick={() => setMasterDrawerOpen((open) => !open)} style={MASTER_BUTTON_STYLE}>
            {masterDrawerOpen ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
            {masterDrawerOpen ? ui("收起主轨") : ui("展开主轨")}
          </button>}
          <button type="button" className="wb-master-focus" aria-pressed={masterFocused}
            title={masterFocused ? ui("恢复多格") : ui("聚焦主轨")} aria-label={masterFocused ? ui("恢复多格") : ui("聚焦主轨")}
            onClick={() => {
              setMasterDrawerOpen(false);
              if (!multi) { selectTrack(message.id, master.id); return; }
              setFocus(masterFocused ? undefined : { trackId: master.id, preference });
              selectTrack(message.id, master.id);
            }}
            style={{ ...MASTER_BUTTON_STYLE, color: masterFocused ? 'var(--accent-primary)' : 'var(--text-secondary)' }}>
            {masterFocused ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
            {masterFocused ? ui("恢复多格") : ui("聚焦主轨")}
          </button>
        </div>
        <span className="wb-master-summary" title={masterSummary}
          style={{ flex: '1 1 100%', display: 'flex', alignItems: 'center', gap: 5, minWidth: 0,
            paddingInlineStart: 1, color: 'var(--text-secondary)', fontSize: 10.5, whiteSpace: 'nowrap' }}>
          <span className="wb-master-summary-label" style={{ flex: 'none', color: 'var(--text-muted)', fontSize: 9.5,
            letterSpacing: '.04em' }}>{ui("当前")}</span>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{masterSummary}</span>
        </span>
      </div>
      {masterDrawerOpen && showGrid && subTracks.length > 0 && <MasterTrackPreview key={master.id} id={`${groupId}-master-drawer`}
        track={master} role={ui(masterLabel)} round={round} onOpenFile={actions.onOpenFile} />}
    </>}
    <div ref={cards} className={`wb-track-panel wb-track-grid layout-${showGrid ? layout : 'single'}${expandedGrid ? ' is-expanded-grid' : ''}`} id={`${groupId}-detail`}
      role={tab.kind === 'tracks' && !multi ? 'tabpanel' : undefined} style={gridStyle}
      aria-labelledby={tab.kind === 'tracks' && !multi ? `${groupId}-tab-${selectedIndex}` : undefined}>
      {visibleGridTracks.map((item, index) => renderTrack(item, index))}
    </div>
  </div>;
}

export interface TrackDetailViewProps {
  waitingForApproval?: boolean;
  track: WorkbenchTrack;
  trackNo?: number;
  active?: boolean;
  onOpenFile?: TrackActions['onOpenFile'];
  onStop?: () => void;
  onRetry?: (mode: 'original' | 'current') => void;
  onRetryWithRouting?: (routing: TaskWorkerRoute) => void;
  onDetach?: () => void;
  focused?: boolean;
  compact?: boolean;
  onToggleFocus?: () => void;
}

const TrackMarkdown = React.memo(function TrackMarkdown({ text, onOpenFile }: { text: string; onOpenFile?: TrackActions['onOpenFile'] }) {
  const components = useMemo(() => onOpenFile ? buildMarkdownComponents(onOpenFile) : undefined, [onOpenFile]);
  return <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={markdownUrlTransform} components={components}>{text}</ReactMarkdown>;
});

type TrackFlowItem =
  | { kind: 'thinking'; id: string; text: string; live: boolean }
  | { kind: 'tool'; id: string; tool: ToolEventItem; completed: boolean }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'empty'; id: string };

function buildTrackFlow(value: TrackContent, active: boolean, running: boolean): TrackFlowItem[] {
  const blocks = value.blocks ?? [];
  const items: TrackFlowItem[] = [];
  if (!blocks.some((block) => block.type === 'thinking') && value.thinking?.trim()) {
    items.push({ kind: 'thinking', id: 'legacy-thinking', text: value.thinking ?? '', live: active && running });
  }
  if (!blocks.some((block) => block.type === 'tool') && value.toolEvents?.length) {
    for (const tool of value.toolEvents ?? []) {
      items.push({ kind: 'tool', id: tool.id, tool, completed: (tool.status ?? 'done') !== 'running' });
    }
  }
  for (const block of blocks) {
    if (block.type === 'thinking' && block.text?.trim()) {
      items.push({ kind: 'thinking', id: block.id, text: block.text ?? '',
        live: active && running && blocks.at(-1)?.id === block.id });
      continue;
    }
    if (block.tool) {
      items.push({ kind: 'tool', id: block.id, tool: block.tool,
        completed: (block.tool.status ?? 'done') !== 'running' });
      continue;
    }
    if (block.type === 'text' && block.text?.trim()) {
      items.push({ kind: 'text', id: block.id, text: block.text ?? '' });
    }
  }
  if (!blocks.some((block) => block.type === 'text' && block.text?.trim())) {
    items.push(value.text.trim()
      ? { kind: 'text', id: 'legacy-output', text: value.text }
      : { kind: 'empty', id: 'legacy-empty' });
  }
  return items;
}

function TrackFlowItemView({ item, running, onOpenFile }: {
  item: TrackFlowItem; running: boolean; onOpenFile?: TrackActions['onOpenFile'];
}) {
  const ui = useUiCopy();
  if (item.kind === 'thinking') {
    return <details className="wb-track-thinking">
      <summary style={{ cursor: 'pointer' }}>{item.live ? ui("思考进行中") : ui("思考过程")}</summary>
      <div className="wb-track-flow-text" style={{ whiteSpace: 'pre-wrap', paddingBlock: 5 }}>{item.text}</div>
    </details>;
  }
  if (item.kind === 'tool') {
    return <ol className="wb-track-timeline" aria-label={ui("工具时间线")} style={{ listStyle: 'none', margin: '2px 0', padding: 0 }}>
      <TrackToolEvent tool={item.tool} onOpenFile={onOpenFile} />
    </ol>;
  }
  if (item.kind === 'text') {
    return <div className="wb-track-output markdown-body"
      style={{ marginTop: 10, paddingTop: 9, borderTop: '1px solid var(--border-hairline)',
        color: 'var(--text-primary)', fontSize: 13, lineHeight: 1.65 }}>
      <TrackMarkdown text={item.text} onOpenFile={onOpenFile} />
    </div>;
  }
  return <div className="wb-track-output markdown-body"
    style={{ marginTop: 10, paddingTop: 9, borderTop: '1px solid var(--border-hairline)',
      color: 'var(--text-primary)', fontSize: 13, lineHeight: 1.65 }}>
    <p className="wb-track-empty">{running ? ui("等待输出…") : ui("暂无输出")}</p>
  </div>;
}

function MasterTrackPreview({ id, track, role, round, onOpenFile }: {
  id?: string; track: WorkbenchTrack; role: string; round?: number; onOpenFile?: TrackActions['onOpenFile'];
}) {
  const ui = useUiCopy();
  const scrollRef = useRef<HTMLDivElement>(null);
  const items = buildTrackFlow(track, false, track.status === 'running');
  const signature = `${track.text.length}:${track.thinking?.length ?? 0}:${track.blocks?.length ?? 0}:${track.toolEvents?.length ?? 0}`;
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [track.id, signature]);
  return <div className="wb-master-drawer" id={id} role="region" aria-label={ui("主轨内联预览")}
    style={{ flex: 'none', display: 'flex', flexDirection: 'column', maxHeight: 'min(36vh, 280px)',
      margin: '4px 8px 0', border: '1px solid var(--border-subtle)', borderRadius: 8,
      background: 'var(--bg-surface)', overflow: 'hidden' }}>
    <div className="wb-master-drawer-head"
      style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, flex: 'none',
        padding: '4px 8px', borderBottom: '1px solid var(--border-hairline)', color: 'var(--text-muted)', fontSize: 10 }}>
      <AgentIcon agent={track.agent} size={12} animated={track.status === 'running'} />
      <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{role}</span>
      <span>{ui("第")}{' '}{round ?? 1} {ui("轮")}</span>
      <span className={`status-${track.status}`}
        style={{ color: track.status === 'failed' || track.status === 'rate_limited' ? 'var(--danger)' : undefined }}>
        {ui(resultLabel(track.outcome, STATUS_LABEL[track.status]))}
      </span>
      <span style={{ marginInlineStart: 'auto' }}>{ui("主轨内联预览 · 步骤与正文")}</span>
    </div>
    <div ref={scrollRef} className="wb-master-drawer-scroll"
      style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain',
        padding: '4px 9px 8px', color: 'var(--text-secondary)', fontSize: 12 }}>
      {items.map((item) => <TrackFlowItemView key={`${item.kind}-${item.id}`} item={item}
        running={track.status === 'running'} onOpenFile={onOpenFile} />)}
    </div>
  </div>;
}

export function TrackDetailView({ track, active = true, onOpenFile, onStop, onRetry, onRetryWithRouting, onDetach, focused, compact = false, onToggleFocus, waitingForApproval }: TrackDetailViewProps) {
  const ui = useUiCopy();
  const [attemptNo, setAttemptNo] = useState<number>();
  const attempt = track.attempts?.find((item) => item.attemptNo === attemptNo);
  const displayedAgent = attempt?.agent ?? track.agent;
  const value = attempt ?? track;
  const blocks = value.blocks ?? [];
  const state = trackSignal(value.status, !attempt && waitingForApproval, value.outcome);
  const running = state === 'running';
  const canStop = value.status === 'running' || value.status === 'queued';
  const runtime = [value.model, ui(effortLabel(value.effort))].filter(Boolean).join(' · ');
  const canRetry = !attempt && (value.status === 'failed' || value.status === 'canceled' || value.status === 'rate_limited');
  const [retryRouting, setRetryRouting] = useState<TaskWorkerRoute>();
  const [retryEngines, setRetryEngines] = useState<EngineStatusSnapshot[]>([]);
  const retryChoices = retryEngines.length ? selectableAgents(retryEngines, track.agent) : AGENT_IDS;
  const retryModels = retryEngines.find((engine) => engine.agent === retryRouting?.agent)?.models ?? [];
  const retryModelList = useId();
  const files = [...new Set(track.writeScopes?.filter(Boolean))];
  const isMain = track.kind === 'main';
  const displayTitle = isMain ? ui(track.title) : track.title;
  const hasDependency = Boolean(track.dependsOn?.length);
  const dependencyLabel = hasDependency ? (value.status === 'queued' ? '等待前置' : '承接前置') : '';
  const scrollRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);
  const smoothJumpRef = useRef(false);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const flowItems = useMemo(() => buildTrackFlow(value, active, running), [value, active, running]);
  const lastFlowTextIndex = flowItems.reduce((last, item, index) => item.kind === 'text' ? index : last, -1);
  const completedToolIndexes = flowItems.reduce<number[]>((indexes, item, index) => {
    if (item.kind === 'tool' && item.completed) indexes.push(index);
    return indexes;
  }, []);
  const foldHistory = compact && !historyExpanded && completedToolIndexes.length > 4;
  const foldBoundary = foldHistory ? completedToolIndexes[completedToolIndexes.length - 4] : -1;
  const isFoldedItem = (item: TrackFlowItem, index: number): boolean => {
    if (!foldHistory) return false;
    if (item.kind === 'text') return index !== lastFlowTextIndex;
    if (item.kind === 'tool') return item.completed && index < foldBoundary;
    if (item.kind === 'thinking') return index < foldBoundary;
    return false;
  };
  const hiddenActionCount = foldHistory
    ? flowItems.reduce((count, item, index) => count + (item.kind !== 'text' && isFoldedItem(item, index) ? 1 : 0), 0)
    : 0;
  const visibleFlowItems = flowItems.filter((item, index) => !isFoldedItem(item, index));
  const flowSignature = [
    attempt?.attemptNo ?? '',
    value.text.length,
    value.thinking?.length ?? 0,
    (value.toolEvents ?? []).map((tool) =>
      `${tool.id}:${tool.detail?.length ?? 0}:${tool.status ?? ''}:${tool.filePaths?.length ?? 0}`).join(','),
    blocks.map((block) =>
      `${block.id}:${block.text?.length ?? 0}:${block.tool?.label.length ?? 0}:${block.tool?.detail?.length ?? 0}:${block.tool?.status ?? ''}`).join(','),
  ].join('#');

  useEffect(() => {
    pinnedToBottomRef.current = true;
    smoothJumpRef.current = false;
    setShowJumpBottom(false);
    setHistoryExpanded(false);
    setScopeOpen(false);
    setAttemptNo(undefined);
  }, [track.id]);

  useLayoutEffect(() => {
    if (!active || !pinnedToBottomRef.current) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [active, flowSignature]);

  useEffect(() => {
    const element = scrollRef.current;
    const flow = flowRef.current;
    if (!active || !element || !flow || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinnedToBottomRef.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(flow);
    observer.observe(element);
    return () => observer.disconnect();
  }, [active, track.id]);

  const handleTrackScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 36;
    if (smoothJumpRef.current) {
      if (atBottom) {
        smoothJumpRef.current = false;
        pinnedToBottomRef.current = true;
        setShowJumpBottom(false);
      }
      return;
    }
    pinnedToBottomRef.current = atBottom;
    setShowJumpBottom(!atBottom);
  };

  const jumpToBottom = () => {
    const element = scrollRef.current;
    if (!element) return;
    pinnedToBottomRef.current = true;
    smoothJumpRef.current = true;
    setShowJumpBottom(false);
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
  };

  const renderActions = (dense: boolean) => (
    <div className="wb-track-actions" style={dense
      ? { flex: 'none', display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'nowrap' }
      : { marginInlineStart: 'auto', display: 'flex', alignItems: 'center' }}>
      {!!track.attempts?.length && <select className="wb-track-attempt-select" aria-label={ui("选择历史尝试")}
        value={attempt?.attemptNo ?? ''} style={dense ? { maxWidth: 70, padding: '1px 3px', fontSize: 9.5 } : undefined}
        onChange={(event) => setAttemptNo(event.target.value ? Number(event.target.value) : undefined)}>
        <option value="">{ui("当前尝试")}</option>
        {track.attempts.map((item) => <option key={item.attemptNo} value={item.attemptNo}>{ui("第")}{' '}{item.attemptNo} {ui("次 ·")}{' '}{ui(resultLabel(item.outcome, STATUS_LABEL[item.status]))}</option>)}
      </select>}
      {canRetry && onRetry && <button type="button" className="workbench-hide wb-track-action"
        style={dense ? DENSE_ICON_BUTTON_STYLE : undefined}
        title={track.kind === 'council' ? ui("按原上下文重试") : ui("重试此轨")}
        aria-label={track.kind === 'council' ? ui("按原上下文重试") : ui("重试此轨")}
        onClick={() => onRetry('original')}><RotateCcw size={13} aria-hidden="true" /></button>}
      {canRetry && onRetryWithRouting && <button type="button" className="workbench-hide wb-track-action"
        style={dense ? DENSE_ICON_BUTTON_STYLE : undefined} aria-expanded={Boolean(retryRouting)}
        title={ui("单独配置并重试")} aria-label={ui("单独配置并重试")} onClick={() => {
          setRetryRouting((current) => current ? undefined : { agent: track.agent, model: track.requestedModel ?? track.model });
          void window.agentHub.getEngines().then((items) => { if (Array.isArray(items)) setRetryEngines(items); }).catch(() => {});
        }}><SlidersHorizontal size={13} aria-hidden="true" /></button>}
      {canRetry && onRetry && track.kind === 'council' && <button type="button" className="wb-track-action"
        style={dense ? { flex: 'none', minHeight: 20, padding: '0 4px', fontSize: 9 } : undefined}
        onClick={() => onRetry('current')}>{dense ? ui("当前") : ui("按当前上下文重试")}</button>}
      {canStop && onStop && <button type="button" className="workbench-hide wb-track-action"
        style={dense ? DENSE_ICON_BUTTON_STYLE : undefined}
        title={ui("停止此轨")} aria-label={ui("停止此轨")} onClick={onStop}><Square size={12} aria-hidden="true" /></button>}
      {onDetach && <button type="button" className="workbench-hide wb-track-action"
        style={dense ? DENSE_ICON_BUTTON_STYLE : undefined}
        title={ui("拆出为独立标签")} aria-label={ui("拆出为独立标签")} onClick={onDetach}><ArrowUpRight size={14} aria-hidden="true" /></button>}
      {onToggleFocus && <button type="button" className="workbench-hide wb-track-focus" aria-pressed={focused}
        style={dense ? DENSE_ICON_BUTTON_STYLE : undefined}
        title={focused ? ui("恢复多格") : ui("聚焦放大")} aria-label={focused ? ui("恢复多格") : ui("聚焦放大")} onClick={onToggleFocus}>
        {focused ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
      </button>}
    </div>
  );

  return <section className={`wb-track-detail agent-${displayedAgent} status-${value.status}${isMain ? ' is-main' : ' is-sub'}`}
    aria-label={displayTitle}
    style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', position: 'relative',
      padding: compact ? '6px 8px' : undefined }}>
    <TrackProgressLine running={running} />
    <span className="wb-track-ribbon" aria-hidden="true"
      style={{ position: 'absolute', inset: '0 auto 0 0', width: 2, background: AGENT_META[displayedAgent].colorVar, opacity: 0.8 }} />
    <header className={`wb-track-head${compact ? ' is-compact' : ''}`}
      title={compact && onToggleFocus ? ui("双击聚焦 / 恢复多格") : undefined}
      onDoubleClick={compact && onToggleFocus ? (event: React.MouseEvent<HTMLElement>) => {
        const target = event.target;
        if (target instanceof Element && target.closest('button, select, a, input, summary')) return;
        onToggleFocus?.();
      } : undefined}
      style={compact
        ? { display: 'flex', alignItems: 'center', flexWrap: 'nowrap', gap: 4, flex: 'none', minHeight: 24 }
        : { display: 'flex', alignItems: 'flex-start', flexWrap: 'wrap', gap: '6px 8px', flex: 'none' }}>
      {!compact && (isMain
        ? <span className="wb-mini-reel is-master" aria-hidden="true" style={{ color: AGENT_META[track.agent].colorVar }}>
          <AgentIcon agent={track.agent} size={14} animated={running} />
        </span>
        : <MiniReel status={value.status} />)}
      {compact ? <>
        <span style={{ display: 'inline-flex', flex: 'none', color: AGENT_META[displayedAgent].colorVar }}>
          <AgentIcon agent={displayedAgent} size={13} animated={running} />
        </span>
        <strong className="wb-track-title" title={displayTitle} style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden',
          textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)', fontSize: 12, lineHeight: 1.3 }}>
          {displayTitle}
        </strong>
        {renderActions(true)}
      </> : <>
        <div className="wb-track-head-main" style={{ display: 'grid', gap: 2, flex: '1 1 190px', minWidth: 0 }}>
          <div className="wb-track-eyebrow" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '3px 7px', minWidth: 0 }}>
            <span className="wb-track-engine" title={AGENT_META[displayedAgent].short} style={{ color: AGENT_META[displayedAgent].colorVar }}>
              <AgentIcon agent={displayedAgent} size={12} animated={running} /><span className="wb-track-engine-name">{AGENT_META[displayedAgent].short}</span>
            </span>
            <TaskSignal agent={displayedAgent} state={state} showLabel />
            {hasDependency && <span className={`wb-track-dep${value.status === 'queued' ? ' is-waiting' : ''}`}
              title={track.dependsOn?.join('、')}
              style={{ padding: '0 5px', borderRadius: 999, border: '1px solid var(--border-hairline)',
                color: value.status === 'queued' ? 'var(--warn)' : 'var(--text-muted)', fontSize: 9.5, lineHeight: '15px' }}>
              {ui(dependencyLabel)} · {track.dependsOn?.length}
            </span>}
            {track.access && <span className={`wb-track-access is-${track.access}`}
              style={{ padding: '0 4px', border: '1px solid var(--border-hairline)', borderRadius: 4, fontSize: 9.5,
                lineHeight: '15px', color: track.access === 'write' ? 'var(--text-secondary)' : 'var(--text-muted)' }}>
              {track.access === 'write' ? ui("可写") : ui("只读")}
            </span>}
            {runtime && <span className="wb-track-runtime" title={runtimeTitle(value)} style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{runtime}</span>}
          </div>
          <strong className="wb-track-title" style={{ color: 'var(--text-primary)', fontSize: 13, lineHeight: 1.35 }}>{displayTitle}</strong>
        </div>
        {renderActions(false)}
      </>}
    </header>
    {compact && <div className="wb-track-compact-model" title={runtimeTitle(value)}>
      <span className="wb-track-provider-model">
        <span>{AGENT_META[displayedAgent].short}</span>
        {runtime && <span>{runtime}</span>}
      </span>
      <TaskSignal agent={displayedAgent} state={state} showLabel />
    </div>}
    {!attempt && track.status === 'queued' && track.queueReason && <div className="wb-track-queue">{queueLabel(track.queueReason, ui)}</div>}
    {canRetry && retryRouting && onRetryWithRouting && <form className="wb-track-retry-route" onSubmit={(event) => {
      event.preventDefault();
      onRetryWithRouting({ ...retryRouting, model: retryRouting.model?.trim() || undefined });
      setRetryRouting(undefined);
    }}>
      <label>{ui("子任务引擎")}<select className="field-input" value={retryRouting.agent} onChange={(event) => {
        const agent = event.target.value;
        if (isAgentId(agent)) setRetryRouting({ agent });
      }}>{retryChoices.map((agent) => <option key={agent} value={agent}>{AGENT_META[agent].name}</option>)}</select></label>
      <label>{ui("子任务模型")}<input className="field-input" list={retryModelList} value={retryRouting.model ?? ''} maxLength={160}
        placeholder={ui("默认模型")} onChange={(event) => setRetryRouting({ ...retryRouting, model: event.target.value })} /></label>
      <datalist id={retryModelList}>{retryModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</datalist>
      {(retryRouting.agent === 'codex' || retryRouting.agent === 'anti') && <label>{ui("思考强度")}
        <select className="field-input" value={retryRouting.effort ?? ''} onChange={(event) =>
          setRetryRouting({ ...retryRouting, effort: event.target.value as TaskWorkerRoute['effort'] || undefined })}>
          <option value="">{ui("默认强度")}</option>
          <option value="low">{ui("低")}</option><option value="medium">{ui("中")}</option>
          <option value="high">{ui("高")}</option><option value="xhigh">{ui("极高")}</option>
          {retryRouting.agent === 'anti' && <option value="max">{ui("最大")}</option>}
        </select></label>}
      <button type="submit" className="pill-btn">{ui("重试")}</button>
    </form>}
    {files.length > 0 && (compact ? (
      <div className="wb-scope-wrap" style={{ flex: 'none', marginTop: 3 }}>
        <button type="button" className="wb-scope-pill" aria-expanded={scopeOpen}
          title={files.join('\n')} onClick={() => setScopeOpen((open) => !open)}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%', minHeight: 19,
            padding: '0 7px', border: '1px solid var(--border-hairline)', borderRadius: 999,
            background: 'var(--bg-inset)', color: 'var(--text-muted)', fontSize: 9.5, cursor: 'pointer' }}>
          {ui("写作用域 ·")}{' '}{files.length} {ui("文件")}{' '}<span aria-hidden="true" style={{ flex: 'none' }}>{scopeOpen ? '▾' : '▸'}</span>
        </button>
        {scopeOpen && <div className="wb-scope-popover" role="group" aria-label={ui("写作用域文件")}
          style={{ display: 'grid', gap: 1, maxHeight: 96, overflow: 'auto', marginTop: 3, padding: 4,
            border: '1px solid var(--border-subtle)', borderRadius: 7, background: 'var(--bg-elevated)',
            boxShadow: 'var(--shadow-popover)' }}>
          {files.map((path) => <div className="wb-scope-file" key={path} style={{ display: 'flex', minWidth: 0, padding: '1px 3px' }}>
            <TrackFileLink path={path} onOpenFile={onOpenFile} />
          </div>)}
        </div>}
      </div>
    ) : (
      <div className="wb-track-meta"
        style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 6px', color: 'var(--text-muted)', fontSize: 11, marginTop: 5, flex: 'none' }}>
        <span className="wb-track-meta-label" style={{ color: 'var(--text-muted)' }}>{ui("写作用域")}</span>
        <span className="wb-track-scopes" style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {files.map((path) => <span className="wb-track-scope-chip" key={path} style={{ display: 'inline-flex', alignItems: 'center',
            maxWidth: '100%', padding: '1px 6px', border: '1px solid var(--border-hairline)', borderRadius: 999,
            background: 'var(--bg-inset)', fontSize: 10.5 }}>
            <TrackFileLink path={path} onOpenFile={onOpenFile} />
          </span>)}
        </span>
      </div>
    ))}
    {(value.error || value.failureKind) && <p className="wb-track-error workbench-run-error" style={{ flex: 'none' }}>{(value.error && ui(value.error)) || (value.failureKind === 'approval_blocked' ? ui("审批被拦截") : STATUS_LABEL[value.status])}</p>}
    <div ref={scrollRef} className="wb-track-scroll" onScroll={handleTrackScroll}
      onWheel={() => { smoothJumpRef.current = false; }}
      onPointerDown={() => { smoothJumpRef.current = false; }}
      style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain' }}>
      <div ref={flowRef} className="wb-track-flow" style={{ marginTop: compact ? 5 : 8, color: 'var(--text-secondary)', fontSize: 12 }}>
        {hiddenActionCount > 0 && <button type="button" className="wb-track-folded"
          onClick={() => setHistoryExpanded(true)}
          style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', margin: '2px 0 5px', padding: '3px 6px',
            border: '1px dashed var(--border-subtle)', borderRadius: 6, background: 'transparent',
            color: 'var(--text-muted)', fontSize: 10.5, cursor: 'pointer', textAlign: 'start' }}>
          <ChevronRight size={11} aria-hidden="true" />
          {ui("已折叠较早的")}{' '}{hiddenActionCount} {ui("项动作（点击展开）")}{' '}</button>}
        {visibleFlowItems.map((item) => <TrackFlowItemView key={`${item.kind}-${item.id}`} item={item}
          running={running} onOpenFile={onOpenFile} />)}
      </div>
    </div>
    {active && showJumpBottom && <button type="button" className="wb-scroll-bottom-btn" title={ui("回到底部")} aria-label={ui("回到底部")}
      onClick={jumpToBottom}
      style={{ position: 'absolute', insetInlineEnd: 12, bottom: 10, zIndex: 3, display: 'inline-flex',
        alignItems: 'center', gap: 3, minHeight: 22, padding: '2px 7px', border: '1px solid var(--border-subtle)',
        borderRadius: 999, background: 'var(--bg-elevated)', color: 'var(--text-secondary)', fontSize: 10,
        boxShadow: 'var(--shadow-popover)', cursor: 'pointer' }}>
      {ui("↓ 回到底部")}{' '}</button>}
  </section>;
}

function TrackFileLink({ path, onOpenFile }: { path: string; onOpenFile?: TrackActions['onOpenFile'] }) {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  return onOpenFile
    ? <button type="button" className="workbench-path-link" onClick={() => onOpenFile(path)} title={path}>{name}</button>
    : <span title={path}>{name}</span>;
}

function TrackToolEvent({ tool, onOpenFile }: { tool: ToolEventItem; onOpenFile?: TrackActions['onOpenFile'] }) {
  const ui = useUiCopy();
  const status = tool.status ?? 'done';
  const label = <><span className="wb-track-tool-label">{tool.label}</span> · <span className="wb-track-tool-status">{ui(TOOL_STATUS_LABEL[status])}</span></>;
  return <li className={`wb-track-event status-${status}`} style={{ padding: '2px 0 2px 8px', borderInlineStart: '1px solid var(--border-subtle)' }}>
    {tool.detail || tool.filePaths?.length || tool.exitCode !== undefined ? <details>
      <summary style={{ cursor: 'pointer' }}>{label}</summary>
      {tool.detail && <div className="wb-track-flow-text" style={{ whiteSpace: 'pre-wrap' }}>{tool.detail}</div>}
      {tool.exitCode !== undefined && <div>{ui("退出码")}{' '}{tool.exitCode}</div>}
      {tool.filePaths?.map((path) => <div key={path}><TrackFileLink path={path} onOpenFile={onOpenFile} /></div>)}
    </details> : label}
  </li>;
}

function relativePathFromRoot(root: string, target: string): string {
  const normalizedRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedTarget = target.replace(/\\/g, '/');
  if (!normalizedRoot) return normalizedTarget;
  if (normalizedTarget.toLowerCase() === normalizedRoot.toLowerCase()) return '';
  if (normalizedTarget.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)) {
    return normalizedTarget.slice(normalizedRoot.length + 1);
  }
  return normalizedTarget;
}

function FileTree({ path, expanded, onToggle, onOpen, root = false, rootPath, onContextRequest }: {
  path: string; expanded: ReadonlySet<string>; onToggle: (path: string) => void; onOpen: (path: string) => void;
  root?: boolean; rootPath?: string;
  onContextRequest?: (event: React.MouseEvent<HTMLElement>, path: string, isDir: boolean) => void;
}) {
  const ui = useUiCopy();
  const [entries, setEntries] = useState<FilePreviewEntry[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    setEntries(null);
    setError('');
    void window.agentHub.readFilePreview(path).then((result) => {
      if (!live) return;
      if (result.ok && result.kind === 'directory') setEntries(result.entries ?? []);
      else setError(result.error || '无法打开目录');
    }).catch((reason: unknown) => { if (live) setError((reason as Error).message); });
    return () => { live = false; };
  }, [path, revision]);

  if (error) return <div className="workbench-tree-state" role="status">{error} <button onClick={() => setRevision((n) => n + 1)}>{ui("重试")}</button></div>;
  if (!entries) return <div className="workbench-tree-state" role="status">{ui("正在读取目录…")}</div>;
  if (!entries.length) return <div className="workbench-tree-state">{ui("目录为空")}</div>;
  return <ul className={`workbench-tree${root ? ' is-root' : ''}`}>
    {entries.map((entry) => {
      const open = entry.isDir && expanded.has(entry.path);
      const Icon = entry.isDir ? (open ? FolderOpen : Folder) : File;
      const Caret = open ? ChevronDown : ChevronRight;
      return <li key={entry.path}>
        <button type="button" title={entry.path} aria-expanded={entry.isDir ? open : undefined}
          onClick={() => entry.isDir ? onToggle(entry.path) : onOpen(entry.path)}
          onContextMenu={(event: React.MouseEvent<HTMLButtonElement>) => {
            if (!onContextRequest) return;
            event.preventDefault();
            event.stopPropagation();
            onContextRequest(event, entry.path, entry.isDir);
          }}>
          <span className="workbench-tree-caret">{entry.isDir && <Caret size={12} aria-hidden="true" />}</span>
          <Icon size={14} aria-hidden="true" /><span>{entry.name}</span>
        </button>
        {open && <FileTree path={entry.path} expanded={expanded} onToggle={onToggle} onOpen={onOpen}
          rootPath={rootPath ?? path} onContextRequest={onContextRequest} />}
      </li>;
    })}
  </ul>;
}

export interface WorkspaceExplorerProps {
  path: string;
  onOpen: (path: string) => void;
  expanded: ReadonlySet<string>;
  onToggle: (path: string) => void;
  /** Optional host actions; the explorer stays usable when they are omitted. */
  onOpenPopout?: (path: string) => void;
  onAddToChat?: (path: string) => void;
  onOpenExternal?: (path: string, mode: 'open' | 'reveal') => void;
}

export function WorkspaceExplorer({
  path, onOpen, expanded, onToggle, onOpenPopout, onAddToChat, onOpenExternal,
}: WorkspaceExplorerProps) {
  const ui = useUiCopy();
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const [contextMenu, setContextMenu] = useState<{ path: string; isDir: boolean; x: number; y: number }>();
  const [copyNotice, setCopyNotice] = useState('');
  const noticeTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
  }, []);

  const showNotice = (message: string) => {
    setCopyNotice(message);
    if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setCopyNotice(''), 1800);
  };

  const copyPath = (value: string) => {
    if (!value) { showNotice('路径为空'); return; }
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') { showNotice('剪贴板不可用'); return; }
    void clipboard.writeText(value)
      .then(() => showNotice('已复制路径'))
      .catch(() => showNotice('复制失败'));
  };

  const openExternal = (target: string, mode: 'open' | 'reveal') => {
    if (onOpenExternal) { onOpenExternal(target, mode); return; }
    void window.agentHub.openExternalTarget(target, mode, { workspacePath: path })
      .then((result) => { if (!result.ok) showNotice(result.error || '无法打开目标'); })
      .catch((reason: unknown) => showNotice((reason as Error).message));
  };

  const requestContext = (event: React.MouseEvent<HTMLElement>, target: string, isDir: boolean) => {
    setContextMenu({ path: target, isDir, x: event.clientX, y: event.clientY });
  };

  const groups: ContextMenuGroup[] = [];
  if (contextMenu) {
    const target = contextMenu.path;
    const relativeRaw = relativePathFromRoot(path, target);
    const relative = (path.includes('\\') ? relativeRaw.replace(/\//g, '\\') : relativeRaw) || '.';
    if (contextMenu.isDir) {
      const isOpen = expanded.has(target);
      const items: ContextMenuItem[] = [
        { id: 'toggle', label: isOpen ? '收起目录' : '展开目录',
          icon: isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />,
          onSelect: () => onToggle(target) },
        ...(onAddToChat ? [{ id: 'add-chat', label: '加入当前对话草稿', icon: <MessageSquarePlus size={13} />,
          onSelect: () => onAddToChat?.(target) }] : []),
        { id: 'copy-abs', label: '复制路径', icon: <Copy size={13} />, onSelect: () => copyPath(target) },
        { id: 'copy-rel', label: '复制相对路径', icon: <Copy size={13} />, onSelect: () => copyPath(relative) },
        { id: 'reveal', label: '在资源管理器中显示', icon: <FolderSearch size={13} />,
          onSelect: () => openExternal(target, 'reveal') },
        { id: 'open', label: '外部打开', icon: <ExternalLink size={13} />,
          onSelect: () => openExternal(target, 'open') },
      ];
      groups.push({ items });
    } else {
      const items: ContextMenuItem[] = [
        { id: 'preview', label: '侧边预览', icon: <Eye size={13} />, onSelect: () => onOpen(target) },
        ...(onOpenPopout ? [{ id: 'popout', label: '弹出大窗预览', icon: <PanelRightOpen size={13} />,
          onSelect: () => onOpenPopout?.(target) }] : []),
        ...(onAddToChat ? [{ id: 'add-chat', label: '加入当前对话草稿', icon: <MessageSquarePlus size={13} />,
          onSelect: () => onAddToChat?.(target) }] : []),
        { id: 'copy-abs', label: '复制绝对路径', icon: <Copy size={13} />, onSelect: () => copyPath(target) },
        { id: 'copy-rel', label: '复制相对路径', icon: <Copy size={13} />, onSelect: () => copyPath(relative) },
        { id: 'reveal', label: '在资源管理器中显示', icon: <FolderSearch size={13} />,
          onSelect: () => openExternal(target, 'reveal') },
        { id: 'open', label: '外部打开', icon: <ExternalLink size={13} />,
          onSelect: () => openExternal(target, 'open') },
      ];
      groups.push({ items });
    }
  }

  return <div className="workbench-explorer">
    <div className="workbench-breadcrumb" title={path}
      onContextMenu={path ? (event: React.MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        requestContext(event, path, true);
      } : undefined}>
      <FolderOpen size={15} aria-hidden="true" /><span>{name}</span>
    </div>
    {copyNotice && <span className="workbench-tree-copy-note" role="status"
      style={{ display: 'block', padding: '2px 8px 0', color: 'var(--accent-primary)', fontSize: 10.5 }}>{copyNotice}</span>}
    {path ? <FileTree path={path} expanded={expanded} onToggle={onToggle} onOpen={onOpen} root
      rootPath={path} onContextRequest={requestContext} />
      : <div className="workbench-tree-state">{ui("请先选择工作区。")}</div>}
    <ContextMenu open={Boolean(contextMenu)} x={contextMenu?.x ?? 0} y={contextMenu?.y ?? 0}
      groups={groups} ariaLabel="文件操作" onClose={() => setContextMenu(undefined)} />
  </div>;
}
