import { useUiCopy } from "../utils/locale";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { markdownUrlTransform } from '../utils/markdown';
import { useOverlayLayer } from '../utils/overlay-stack';
import { splitFileTarget } from '../../shared/file-target';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Code2,
  Copy,
  Expand,
  ExternalLink,
  Eye,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Maximize2,
  Minimize2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { FilePreviewResult } from '../../shared/types';
import type { AppUiConfig } from '../../shared/types';

type WorkbenchDock = NonNullable<AppUiConfig['workbenchDock']>;

export interface FilePreviewModalProps {
  target: string | null;
  workspacePath?: string;
  onClose: () => void;
  onNavigateTarget?: (nextTarget: string) => void;
  onOpenExplorer?: () => void;
  embedded?: boolean;
  dock?: WorkbenchDock;
  /**
   * The drawer is non-modal, so Esc closes it only when no higher-priority
   * overlay (settings, command palette, diff drawer, track detail, …) is open.
   */
  escDisabled?: boolean;
  /** Render the preview as a centered, modal portal window instead of a drawer. */
  popout?: boolean;
  /** Toggle between the docked drawer and the centered large-window preview. */
  onTogglePopout?: () => void;
  /** Open the full-screen image lightbox with the current image. */
  onOpenLightbox?: (item: { src?: string; path?: string; name: string }) => void;
}

export interface FileWorkbenchViewProps extends Omit<FilePreviewModalProps, 'embedded' | 'escDisabled'> {
  explorer?: React.ReactNode;
}

export function FileWorkbenchView({ explorer, dock = 'right', ...previewProps }: FileWorkbenchViewProps) {
  const horizontal = dock === 'top' || dock === 'bottom';
  const showTree = horizontal && Boolean(explorer);
  return <div className={`file-workbench-view${showTree ? ' is-split' : ''}`} style={{
    display: 'grid', flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden',
    gridTemplateColumns: showTree ? 'minmax(0, clamp(110px, 24%, 260px)) minmax(0, 1fr)' : 'minmax(0, 1fr)',
    gridTemplateRows: 'minmax(0, 1fr)',
  }}>
    {showTree && <div className="file-workbench-tree" style={{ minWidth: 0, minHeight: 0, overflow: 'auto', borderInlineEnd: '1px solid var(--border-hairline)' }}>
      {explorer}
    </div>}
    <div className="file-workbench-preview" style={{ display: 'flex', minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
      <FilePreviewModal {...previewProps} dock={dock} embedded onOpenExplorer={showTree ? undefined : previewProps.onOpenExplorer} />
    </div>
  </div>;
}

type ViewMode = 'preview' | 'source';
type CanvasBg = 'checker' | 'dark' | 'light';

const FILE_PREVIEW_WIDTH_STORAGE_KEY = 'tape.filePreviewWidth';
const FILE_PREVIEW_DEFAULT_WIDTH = 540;
const FILE_PREVIEW_MIN_WIDTH = 360;
const FILE_PREVIEW_MAX_WIDTH = 920;
const FILE_PREVIEW_MAX_VIEWPORT_RATIO = 0.78;
const FILE_PREVIEW_RESIZE_STEP = 24;
const FILE_PREVIEW_MIN_ZOOM = 0.25;
const FILE_PREVIEW_MAX_ZOOM = 5;
const FILE_PREVIEW_ZOOM_STEP = 0.25;

function clampPreviewZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(FILE_PREVIEW_MAX_ZOOM, Math.max(FILE_PREVIEW_MIN_ZOOM, value));
}

function roundPreviewZoom(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFilePreviewMaxWidth(): number {
  if (typeof window === 'undefined') return FILE_PREVIEW_MAX_WIDTH;
  const viewportMax = Math.round(window.innerWidth * FILE_PREVIEW_MAX_VIEWPORT_RATIO);
  return Math.max(FILE_PREVIEW_MIN_WIDTH, Math.min(FILE_PREVIEW_MAX_WIDTH, viewportMax));
}

function clampFilePreviewWidth(width: number): number {
  const max = getFilePreviewMaxWidth();
  const fallback = Math.min(FILE_PREVIEW_DEFAULT_WIDTH, max);
  if (!Number.isFinite(width)) return fallback;
  return Math.round(Math.min(Math.max(width, FILE_PREVIEW_MIN_WIDTH), max));
}

function readStoredFilePreviewWidth(): number {
  if (typeof window === 'undefined') return FILE_PREVIEW_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(FILE_PREVIEW_WIDTH_STORAGE_KEY);
    if (!raw) return clampFilePreviewWidth(FILE_PREVIEW_DEFAULT_WIDTH);
    return clampFilePreviewWidth(Number(raw));
  } catch {
    return clampFilePreviewWidth(FILE_PREVIEW_DEFAULT_WIDTH);
  }
}

function persistFilePreviewWidth(width: number): void {
  try {
    window.localStorage.setItem(FILE_PREVIEW_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // Width persistence is best-effort; a blocked localStorage must not break preview.
  }
}

function fileNameFromTarget(target: string): string {
  const path = splitFileTarget(target).path.replace(/[\\/]+$/, '');
  const name = path.split(/[\\/]/).pop();
  return name || target;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  target,
  workspacePath,
  onClose,
  onNavigateTarget,
  onOpenExplorer,
  embedded = false,
  dock = 'right',
  escDisabled = false,
  popout = false,
  onTogglePopout,
  onOpenLightbox,
}) => {
  const ui = useUiCopy();
  const isPopout = Boolean(popout);
  const horizontal = !isPopout && embedded && (dock === 'top' || dock === 'bottom');
  const [history, setHistory] = useState<string[]>([]);
  const [activeTarget, setActiveTarget] = useState<string | null>(target);
  const [preview, setPreview] = useState<FilePreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('preview');
  const [canvasBg, setCanvasBg] = useState<CanvasBg>('checker');
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useState<number>(() => readStoredFilePreviewWidth());
  const [isResizing, setIsResizing] = useState(false);
  const highlightLineRef = useRef<HTMLDivElement | null>(null);
  const panelWidthRef = useRef(panelWidth);
  const popoutDialogRef = useRef<HTMLDivElement | null>(null);
  const mediaStageRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const mediaPanDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);
  const resizeDragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null>(null);

  useOverlayLayer(Boolean(isPopout && target), 130, onClose, popoutDialogRef);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  useEffect(() => {
    // Directory back/forward already updates activeTarget locally; App mirrors
    // that into the target prop, so only an externally requested file resets
    // the navigation history.
    if (target === activeTarget) return;
    setActiveTarget(target);
    setHistory([]);
    setLoading(Boolean(target));
    setActionError(null);
    setCopiedPath(false);
    setCopiedContent(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [target, activeTarget]);

  useEffect(() => {
    if (!activeTarget) {
      setPreview(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setActionError(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });

    void window.agentHub
      .readFilePreview(activeTarget, { workspacePath })
      .then((res) => {
        if (cancelled) return;
        setPreview(res);
        setViewMode(
          res.kind === 'svg' || res.kind === 'html' || res.kind === 'markdown'
            ? 'preview'
            : 'source',
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPreview({
          ok: false,
          path: activeTarget,
          name: fileNameFromTarget(activeTarget),
          ext: '',
          kind: 'missing',
          error: (err as Error)?.message || '读取文件失败',
        });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTarget, workspacePath]);

  useEffect(() => {
    if (!target || escDisabled || embedded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      const eventTarget = event.target;
      // Never steal Esc from an editor/input that is handling it itself.
      if (
        eventTarget instanceof HTMLElement &&
        eventTarget.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return;
      }
      event.preventDefault();
      // Capture + immediate stop keeps Esc from also closing a background
      // drawer (diff review, settings, track detail, …) on the same keypress.
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [target, onClose, escDisabled, embedded]);

  useEffect(() => {
    if (embedded) return;
    const handleWindowResize = () => {
      setPanelWidth((current) => {
        const next = clampFilePreviewWidth(current);
        panelWidthRef.current = next;
        return next;
      });
    };
    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, [embedded]);

  useEffect(() => {
    if (!isResizing) return;
    document.body.classList.add('file-preview-resizing');
    return () => document.body.classList.remove('file-preview-resizing');
  }, [isResizing]);

  useEffect(() => {
    if (!highlightLineRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      highlightLineRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [preview, viewMode]);

  // Wheel zoom has to be a native non-passive listener: React's synthetic
  // wheel handler is passive, so `preventDefault()` would not stop the page.
  useEffect(() => {
    const stage = mediaStageRef.current;
    if (!stage) return;
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const previousZoom = zoomRef.current;
      const nextZoom = clampPreviewZoom(previousZoom * Math.exp(-event.deltaY * 0.0015));
      if (nextZoom === previousZoom) return;
      // Anchor the point under the cursor so zooming feels natural.
      const rect = stage.getBoundingClientRect();
      const cursorX = event.clientX - (rect.left + rect.width / 2);
      const cursorY = event.clientY - (rect.top + rect.height / 2);
      const ratio = nextZoom / previousZoom;
      const previousPan = panRef.current;
      const nextPan = {
        x: cursorX - (cursorX - previousPan.x) * ratio,
        y: cursorY - (cursorY - previousPan.y) * ratio,
      };
      zoomRef.current = nextZoom;
      panRef.current = nextPan;
      setZoom(nextZoom);
      setPan(nextPan);
    };
    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [preview, viewMode, loading, target, activeTarget]);

  const lines = useMemo(() => {
    if (typeof preview?.content !== 'string') return [] as string[];
    return preview.content.replace(/\r\n/g, '\n').split('\n');
  }, [preview?.content]);

  const markdownComponents = useMemo<Components | undefined>(() => {
    if (!onOpenLightbox) return undefined;
    const openLightbox = onOpenLightbox;
    return {
      img: ({ node, src, alt, title, ...rest }: React.ComponentProps<'img'> & ExtraProps) => {
        const source = typeof src === 'string' ? src : undefined;
        const imageName =
          alt?.trim() ||
          (source && !/^(?:data:|blob:|https?:)/i.test(source) ? fileNameFromTarget(source) : '') ||
          '图片';
        const openImage = () => {
          if (!source) return;
          openLightbox({ src: source, name: imageName });
        };
        return (
          <img
            {...rest}
            src={source}
            alt={alt ?? ''}
            title={title ?? '点击全屏查看'}
            className="file-preview-md-image"
            role="button"
            tabIndex={0}
            style={{ cursor: 'zoom-in', ...rest.style }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openImage();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openImage();
              }
            }}
          />
        );
      },
    };
  }, [onOpenLightbox]);

  if (!target) return null;

  const finishResize = (pointerId?: number) => {
    const drag = resizeDragRef.current;
    if (!drag) return;
    if (pointerId !== undefined && drag.pointerId !== pointerId) return;
    resizeDragRef.current = null;
    setIsResizing(false);
    persistFilePreviewWidth(panelWidthRef.current);
  };

  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    panelWidthRef.current = panelWidth;
    resizeDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: panelWidth,
    };
    setIsResizing(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const next = clampFilePreviewWidth(
      drag.startWidth + (drag.startX - event.clientX),
    );
    panelWidthRef.current = next;
    setPanelWidth(next);
  };

  const handleResizePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    finishResize(event.pointerId);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Capture may already be gone when the pointer leaves the window.
    }
  };

  const handleResizeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = panelWidth + FILE_PREVIEW_RESIZE_STEP;
    else if (event.key === 'ArrowRight') next = panelWidth - FILE_PREVIEW_RESIZE_STEP;
    else if (event.key === 'Home') next = FILE_PREVIEW_MIN_WIDTH;
    else if (event.key === 'End') next = getFilePreviewMaxWidth();
    if (next === null) return;
    event.preventDefault();
    const clamped = clampFilePreviewWidth(next);
    panelWidthRef.current = clamped;
    setPanelWidth(clamped);
    persistFilePreviewWidth(clamped);
  };

  const navigateInside = (nextPath: string) => {
    if (embedded && onNavigateTarget) {
      onNavigateTarget(nextPath);
      return;
    }
    if (activeTarget) setHistory((prev) => [...prev, activeTarget]);
    setLoading(true);
    setActiveTarget(nextPath);
    onNavigateTarget?.(nextPath);
  };

  const navigateBack = () => {
    if (history.length === 0) return;
    const prevTarget = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    setLoading(true);
    setActiveTarget(prevTarget);
    onNavigateTarget?.(prevTarget);
  };

  const handleOpenExternal = async (mode: 'open' | 'reveal') => {
    const pathToOpen = preview?.path || activeTarget;
    if (!pathToOpen) return;
    setActionError(null);
    try {
      const res = await window.agentHub.openExternalTarget(pathToOpen, mode, { workspacePath });
      if (!res.ok) setActionError(res.error || '无法在外部打开此文件');
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const handleCopyPath = () => {
    const p = preview?.path || activeTarget || '';
    if (!p) return;
    void navigator.clipboard.writeText(p).then(() => {
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1600);
    });
  };

  const handleCopyContent = () => {
    if (!preview?.content) return;
    void navigator.clipboard.writeText(preview.content).then(() => {
      setCopiedContent(true);
      window.setTimeout(() => setCopiedContent(false), 1600);
    });
  };

  const resetMediaView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleMediaPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('button, a, input, textarea, select, [contenteditable="true"]')
    ) {
      return;
    }
    event.preventDefault();
    mediaPanDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
    };
    setIsPanning(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleMediaPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = mediaPanDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setPan({
      x: drag.startPanX + (event.clientX - drag.startX),
      y: drag.startPanY + (event.clientY - drag.startY),
    });
  };

  const handleMediaPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = mediaPanDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    mediaPanDragRef.current = null;
    setIsPanning(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Capture may already be gone when the pointer leaves the window.
    }
  };

  // When a parent mirrors in-panel directory navigation back into `target`, a
  // local activeTarget update can briefly run ahead of the prop. Without that
  // mirror the panel still works, so only treat a prop/local mismatch as a
  // pending external switch when the mirror is actually wired up.
  const switchingTarget = Boolean(onNavigateTarget) && target !== activeTarget;
  const isLoading = loading || switchingTarget;
  const headerTarget = switchingTarget ? target : activeTarget || target;
  const canTogglePreviewSource =
    !isLoading &&
    preview?.ok &&
    (preview.kind === 'svg' || preview.kind === 'html' || preview.kind === 'markdown');
  const isVisualMedia =
    !isLoading &&
    preview?.ok &&
    (preview.kind === 'image' || (preview.kind === 'svg' && viewMode === 'preview'));
  const showToolbar = Boolean(canTogglePreviewSource || isVisualMedia);
  const lineStart = preview?.lineStart;
  const lineEnd = preview?.lineEnd ?? preview?.lineStart;
  const headerName = isLoading
    ? fileNameFromTarget(headerTarget)
    : preview?.name || fileNameFromTarget(headerTarget);
  const headerPath = isLoading ? headerTarget : preview?.path || headerTarget;
  const workspaceRoot = workspacePath?.replace(/\\/g, '/').replace(/\/$/, '') ?? '';
  const displayedPath = headerPath?.replace(/\\/g, '/') ?? '';
  const isUnderWorkspace = Boolean(workspaceRoot) && displayedPath.toLowerCase().startsWith(`${workspaceRoot.toLowerCase()}/`);
  const crumbs = isUnderWorkspace ? displayedPath.slice(workspaceRoot.length + 1).split('/').filter(Boolean) : [];

  const KindIcon = isLoading
    ? FileText
    : preview?.kind === 'directory'
      ? Folder
      : preview?.kind === 'image' || preview?.kind === 'svg'
        ? FileImage
        : preview?.kind === 'html'
          ? Globe
          : preview?.kind === 'code'
            ? FileCode2
            : FileText;

  const previewPanel = (
    <aside
      className={`file-preview-drawer${embedded ? ' is-embedded' : ''}${isPopout ? ' is-popout' : ''}${horizontal ? ' is-workbench-horizontal' : ''}${isResizing ? ' is-resizing' : ''}`}
      role="complementary"
      aria-label={isPopout ? ui("文件大窗预览") : '侧边文件预览'}
      style={
        isPopout
          ? { position: 'relative', inset: 'auto', flex: 1, minHeight: 0, width: '100%', maxHeight: '100%', boxShadow: 'none', animation: 'none' }
          : embedded
            ? { position: 'relative', inset: 'auto', flex: 1, minHeight: 0, width: '100%', boxShadow: 'none', animation: 'none' }
            : { width: `${panelWidth}px` }
      }
    >
      {!embedded && !isPopout && <div
        className="file-preview-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={ui("拖拽调整预览面板宽度")}
        aria-valuemin={FILE_PREVIEW_MIN_WIDTH}
        aria-valuemax={getFilePreviewMaxWidth()}
        aria-valuenow={Math.round(panelWidth)}
        tabIndex={0}
        title={ui("拖拽调整预览宽度（← → 也可调整）")}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onLostPointerCapture={() => finishResize()}
        onKeyDown={handleResizeKeyDown}
      />}

      <header className="file-preview-head" style={horizontal ? { padding: '4px 8px', gap: 4, flexWrap: 'wrap' } : undefined}>
        <div className="file-preview-identity">
          {history.length > 0 && (
            <button
              type="button"
              className="file-preview-icon-btn"
              onClick={navigateBack}
              title={ui("返回上一级")}
              aria-label={ui("返回上一级")}
            >
              <ArrowLeft size={14} />
            </button>
          )}
          <span className="file-preview-kind-icon">
            <KindIcon size={15} />
          </span>
          <div className="file-preview-titles">
            <div className="file-preview-name-row">
              <h2 className="file-preview-name" title={headerName}>
                {headerName}
              </h2>
              {!isLoading && lineStart !== undefined && (
                <span className="file-preview-badge">
                  L{lineStart}
                  {lineEnd && lineEnd !== lineStart ? `–L${lineEnd}` : ''}
                </span>
              )}
              {!isLoading && preview?.sizeBytes !== undefined && (
                <span className="file-preview-badge">{formatBytes(preview.sizeBytes)}</span>
              )}
            </div>
            <span className="file-preview-path" title={headerPath}>
              {headerPath}
            </span>
          </div>
        </div>

        <div className="file-preview-actions">
          {horizontal && onOpenExplorer && <button type="button" className="file-preview-btn" title={ui("工作区目录树")} aria-label={ui("工作区目录树")} onClick={onOpenExplorer}>
            <Folder size={13} />
          </button>}
          {!isLoading && preview?.content && (
            <button
              type="button"
              className="file-preview-btn"
              onClick={handleCopyContent}
              title={ui("复制文件内容")}
              aria-label={ui("复制文件内容")}
            >
              {copiedContent ? <Check size={12} /> : <Copy size={12} />}
              <span className="file-preview-btn-label">
                {copiedContent ? ui("已复制") : '复制内容'}
              </span>
            </button>
          )}

          <button
            type="button"
            className="file-preview-btn"
            onClick={handleCopyPath}
            title={ui("复制完整路径")}
            aria-label={ui("复制完整路径")}
            disabled={isLoading}
          >
            {copiedPath ? <Check size={12} /> : <Copy size={12} />}
            <span className="file-preview-btn-label">{copiedPath ? ui("已复制") : ui("复制路径")}</span>
          </button>

          <button
            type="button"
            className="file-preview-btn"
            onClick={() => void handleOpenExternal('reveal')}
            title={ui("在 Windows 资源管理器中定位此文件")}
            aria-label={ui("打开所在目录")}
            disabled={isLoading}
          >
            <FolderOpen size={12} />
            <span className="file-preview-btn-label">{ui("所在目录")}</span>
          </button>

          <button
            type="button"
            className="file-preview-btn file-preview-btn--primary"
            onClick={() => void handleOpenExternal('open')}
            title={ui("用系统默认应用（浏览器 / 图片查看器 / 编辑器）打开")}
            aria-label={ui("外部打开")}
            disabled={isLoading}
          >
            <ExternalLink size={12} />
            <span className="file-preview-btn-label">{ui("外部打开")}</span>
          </button>

          {isPopout && onTogglePopout && (
            <button
              type="button"
              className="file-preview-btn"
              onClick={onTogglePopout}
              title={ui("放回侧边")}
              aria-label={ui("放回侧边")}
            >
              <Minimize2 size={12} />
              <span className="file-preview-btn-label">{ui("放回侧边")}</span>
            </button>
          )}

          {!isPopout && embedded && onTogglePopout && (
            <button
              type="button"
              className="file-preview-btn"
              onClick={onTogglePopout}
              title={ui("弹出大窗预览")}
              aria-label={ui("弹出大窗预览")}
            >
              <Maximize2 size={12} />
              <span className="file-preview-btn-label">{ui("大窗预览")}</span>
            </button>
          )}

          {(!embedded || isPopout) && <button
            type="button"
            className="modal-close-ghost file-preview-close"
            onClick={onClose}
            title={ui("关闭（Esc）")}
            aria-label={ui("关闭文件预览")}
          >
            <X size={15} />
          </button>}
        </div>
      </header>
      {embedded && !horizontal && onOpenExplorer && <nav className="workbench-breadcrumb" aria-label={ui("文件路径")}>
        <button type="button" onClick={onOpenExplorer} title={ui("返回工作区目录树")}>{ui("文件")}</button>
        {crumbs.length > 0 ? crumbs.map((part, index) => <React.Fragment key={index}>
          <span aria-hidden="true">/</span>
          {index < crumbs.length - 1 && onNavigateTarget
            ? <button type="button" title={part} onClick={() => onNavigateTarget(`${workspaceRoot}/${crumbs.slice(0, index + 1).join('/')}`)}>{part}</button>
            : <span title={headerPath}>{part}</span>}
        </React.Fragment>) : <><span aria-hidden="true">/</span><span title={headerPath}>{headerPath}</span></>}
      </nav>}

      {showToolbar && (
        <div className="file-preview-toolbar" role="toolbar" aria-label={ui("预览工具栏")}
          style={horizontal ? { padding: '2px 8px', minHeight: 0, maxHeight: 58, overflow: 'auto' } : undefined}>
          {canTogglePreviewSource && (
            <div className="file-preview-seg" role="group" aria-label={ui("视图切换")}>
              <button
                type="button"
                className={viewMode === 'preview' ? 'is-active' : ''}
                onClick={() => setViewMode('preview')}
              >
                <Eye size={12} />
                <span>{ui("预览")}</span>
              </button>
              <button
                type="button"
                className={viewMode === 'source' ? 'is-active' : ''}
                onClick={() => setViewMode('source')}
              >
                <Code2 size={12} />
                <span>{ui("源码")}</span>
              </button>
            </div>
          )}

          {isVisualMedia && (
            <div className="file-preview-seg" role="group" aria-label={ui("背景与缩放")}>
              <button
                type="button"
                className={canvasBg === 'checker' ? 'is-active' : ''}
                onClick={() => setCanvasBg('checker')}
                title={ui("透明棋盘格背景")}
              >
                {ui("透明")}{' '}</button>
              <button
                type="button"
                className={canvasBg === 'dark' ? 'is-active' : ''}
                onClick={() => setCanvasBg('dark')}
                title={ui("深色背景")}
              >
                {ui("深色")}{' '}</button>
              <button
                type="button"
                className={canvasBg === 'light' ? 'is-active' : ''}
                onClick={() => setCanvasBg('light')}
                title={ui("浅色背景")}
              >
                {ui("浅色")}{' '}</button>
              <button
                type="button"
                onClick={() => setZoom((z) => clampPreviewZoom(roundPreviewZoom(z - FILE_PREVIEW_ZOOM_STEP)))}
                title={ui("缩小")}
                aria-label={ui("缩小")}
              >
                <ZoomOut size={12} />
              </button>
              <button type="button" onClick={resetMediaView} title={ui("重置缩放与平移")}>
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => clampPreviewZoom(roundPreviewZoom(z + FILE_PREVIEW_ZOOM_STEP)))}
                title={ui("放大")}
                aria-label={ui("放大")}
              >
                <ZoomIn size={12} />
              </button>
            </div>
          )}

          {isVisualMedia && onOpenLightbox && preview && (
            <button
              type="button"
              className="file-preview-btn"
              onClick={() => onOpenLightbox({
                src: preview.dataUrl,
                path: preview.path,
                name: preview.name,
              })}
              title={ui("全屏看图")}
              aria-label={ui("全屏看图")}
            >
              <Expand size={12} />
              <span className="file-preview-btn-label">{ui("全屏看图")}</span>
            </button>
          )}
        </div>
      )}

      {actionError && (
        <div className="file-preview-banner is-error">
          <AlertTriangle size={13} />
          <span>{actionError}</span>
        </div>
      )}

      {!isLoading && preview?.truncated && (
        <div className="file-preview-banner">
          <AlertTriangle size={13} />
          <span>{ui("文件较大，内部预览仅显示前 512 KB；点击右上角「外部打开」可查看完整内容。")}</span>
        </div>
      )}

      <div className="file-preview-body" aria-busy={isLoading}>
        {isLoading ? (
          <div className="file-preview-state" role="status">
            {ui("正在加载文件预览…")}{' '}</div>
        ) : !preview || !preview.ok ? (
          <div className="file-preview-state is-error">
            <AlertTriangle size={18} />
            <div>
              <strong>{ui("无法内部预览该文件")}</strong>
              <p>{preview?.error || '文件不存在或无读取权限。'}</p>
            </div>
          </div>
        ) : preview.kind === 'directory' ? (
          <div className="file-preview-dir" style={horizontal ? { padding: '4px 8px', gap: 2 } : undefined}>
            {(preview.entries ?? []).length === 0 ? (
              <div className="file-preview-state">{ui("该目录为空")}</div>
            ) : (
              (preview.entries ?? []).map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  className="file-preview-dir-row"
                  title={entry.path}
                  onClick={() => navigateInside(entry.path)}
                >
                  {entry.isDir ? <Folder size={14} /> : <FileText size={14} />}
                  <span className="file-preview-dir-name">{entry.name}</span>
                </button>
              ))
            )}
          </div>
        ) : preview.kind === 'image' || (preview.kind === 'svg' && viewMode === 'preview') ? (
          <div
            ref={mediaStageRef}
            className={`file-preview-media-stage bg-${canvasBg}`}
            style={{ cursor: isPanning ? 'grabbing' : 'grab', overflow: 'hidden', touchAction: 'none' }}
            onPointerDown={handleMediaPointerDown}
            onPointerMove={handleMediaPointerMove}
            onPointerUp={handleMediaPointerUp}
            onPointerCancel={handleMediaPointerUp}
            onLostPointerCapture={() => {
              mediaPanDragRef.current = null;
              setIsPanning(false);
            }}
            onDoubleClick={resetMediaView}
            title={ui("滚轮缩放 · 拖拽平移 · 双击重置")}
          >
            {preview.dataUrl ? (
              <img
                src={preview.dataUrl}
                alt={preview.name}
                className="file-preview-image"
                draggable={false}
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  transition: isPanning ? 'none' : undefined,
                  userSelect: 'none',
                }}
              />
            ) : (
              <div className="file-preview-state">{ui("图片数据为空")}</div>
            )}
          </div>
        ) : preview.kind === 'html' && viewMode === 'preview' ? (
          <div className="file-preview-html-wrap">
            <iframe
              title={preview.name}
              className="file-preview-iframe"
              sandbox="allow-scripts"
              srcDoc={preview.content ?? ''}
            />
          </div>
        ) : preview.kind === 'markdown' && viewMode === 'preview' ? (
          <div className="file-preview-markdown markdown-body">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              urlTransform={markdownUrlTransform}
              components={markdownComponents}
            >
              {preview.content ?? ''}
            </ReactMarkdown>
          </div>
        ) : preview.kind === 'binary' ? (
          <div className="file-preview-state">
            <FileText size={18} />
            <div>
              <strong>{ui("二进制文件（")}{formatBytes(preview.sizeBytes)}）</strong>
              <p>{ui("暂不支持内部文本预览，请点击右上角「外部打开」或「所在目录」查看。")}</p>
            </div>
          </div>
        ) : (
          <div className="file-preview-code">
            {lines.map((line, idx) => {
              const lineNo = idx + 1;
              const isHighlighted =
                lineStart !== undefined &&
                lineNo >= lineStart &&
                lineNo <= (lineEnd ?? lineStart);
              return (
                <div
                  key={lineNo}
                  ref={lineNo === lineStart ? highlightLineRef : undefined}
                  className={`file-preview-code-line ${isHighlighted ? 'is-highlighted' : ''}`}
                >
                  <span className="file-preview-line-no">{lineNo}</span>
                  <span className="file-preview-line-text">{line.length > 0 ? line : '\u00a0'}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );

  if (!isPopout) return previewPanel;

  return createPortal(
    <div
      className="file-preview-popout-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1450,
        display: 'grid',
        placeItems: 'center',
        padding: 'clamp(12px, 2.5vw, 28px)',
        background: 'rgba(8, 10, 14, 0.58)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <div
        className="file-preview-popout"
        role="dialog"
        aria-modal="true"
        aria-label={ui("文件大窗预览")}
        tabIndex={-1}
        ref={popoutDialogRef}
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: 'min(1180px, 94vw)',
          height: 'min(88vh, 920px)',
          minWidth: 0,
          minHeight: 0,
          overflow: 'hidden',
          borderRadius: 14,
          border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.14))',
          background: 'var(--bg-surface, #1b1e24)',
          boxShadow: '0 32px 90px rgba(0, 0, 0, 0.5)',
          outline: 'none',
        }}
      >
        {previewPanel}
      </div>
    </div>,
    document.body,
  );
};
