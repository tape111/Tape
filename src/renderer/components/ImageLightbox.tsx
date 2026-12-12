import { useUiCopy } from "../utils/locale";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Layers,
  MessageSquarePlus,
  PanelRight,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useOverlayLayer } from '../utils/overlay-stack';

export type LightboxImageItem = {
  src?: string;
  path?: string;
  name: string;
};

export interface ImageLightboxProps {
  images: LightboxImageItem[];
  initialIndex?: number;
  workspacePath?: string;
  onClose: () => void;
  onOpenInWorkbench?: (path: string) => void;
  onOpenExternal?: (path: string, mode: 'open' | 'reveal') => void;
  onAddToChat?: (path: string) => void;
}

type LightboxBackground = 'checker' | 'dark' | 'light';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;
const ZOOM_STEP = 0.25;
const DRAG_THRESHOLD_PX = 2;
const BACKGROUND_ORDER: LightboxBackground[] = ['checker', 'dark', 'light'];
const BACKGROUND_LABEL: Record<LightboxBackground, string> = {
  checker: '透明',
  dark: '深色',
  light: '浅色',
};

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function clampIndex(value: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, value));
}

function roundZoom(value: number): number {
  return Math.round(value * 100) / 100;
}

export function ImageLightbox({
  images,
  initialIndex,
  workspacePath,
  onClose,
  onOpenInWorkbench,
  onOpenExternal,
  onAddToChat,
}: ImageLightboxProps) {
  const ui = useUiCopy();
  const hasImages = images.length > 0;
  const [index, setIndex] = useState(() => clampIndex(initialIndex ?? 0, images.length));
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0);
  const [background, setBackground] = useState<LightboxBackground>('checker');
  const [isPanning, setIsPanning] = useState(false);
  const [natural, setNatural] = useState<{ src: string; width: number; height: number } | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [, bumpAssetRevision] = useState(0);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
  } | null>(null);
  // Data URLs are cached for the lifetime of the lightbox so flipping between
  // images never re-reads the same file from disk.
  const cacheRef = useRef<Map<string, string>>(new Map());
  const errorRef = useRef<Map<string, string>>(new Map());
  const requestsRef = useRef<Map<string, Promise<void>>>(new Map());

  useOverlayLayer(hasImages, 150, onClose, dialogRef);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  useEffect(() => {
    setIndex((current) => (initialIndex === undefined ? current : clampIndex(initialIndex, images.length)));
  }, [initialIndex, images.length]);

  const current = images[index];
  const currentPath = current?.path;
  const currentSrc = current?.src;
  const assetKey = currentPath || currentSrc || null;
  const cachedSrc = assetKey ? cacheRef.current.get(assetKey) : undefined;
  const loadError = assetKey ? errorRef.current.get(assetKey) : undefined;
  const displaySrc = currentSrc || cachedSrc;

  useEffect(() => {
    if (!currentPath || currentSrc) return;
    if (cacheRef.current.has(currentPath) || errorRef.current.has(currentPath)) return;
    let cancelled = false;
    let request = requestsRef.current.get(currentPath);
    if (!request) {
      request = window.agentHub
        .readFilePreview(currentPath, { workspacePath })
        .then((res) => {
          if (res.ok && res.dataUrl) {
            cacheRef.current.set(currentPath, res.dataUrl);
          } else {
            errorRef.current.set(currentPath, res.error || '无法加载该图片。');
          }
        })
        .catch((err: unknown) => {
          errorRef.current.set(
            currentPath,
            err instanceof Error && err.message ? err.message : '无法加载该图片。',
          );
        })
        .finally(() => {
          requestsRef.current.delete(currentPath);
        });
      requestsRef.current.set(currentPath, request);
    }
    void request.then(() => {
      if (!cancelled) bumpAssetRevision((value) => value + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [currentPath, currentSrc, workspacePath]);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setRotation(0);
  }, [index]);

  const naturalSize = natural && natural.src === displaySrc ? natural : null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const update = () => {
      setCanvasSize({ width: canvas.clientWidth, height: canvas.clientHeight });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [hasImages]);

  const fitScale = useMemo(() => {
    if (!naturalSize || canvasSize.width <= 0 || canvasSize.height <= 0) return 1;
    if (naturalSize.width <= 0 || naturalSize.height <= 0) return 1;
    return Math.min(
      canvasSize.width / naturalSize.width,
      canvasSize.height / naturalSize.height,
      1,
    );
  }, [naturalSize, canvasSize]);

  const goTo = (nextIndex: number) => {
    setIndex(clampIndex(nextIndex, images.length));
  };

  const goPrev = () => goTo(index - 1);
  const goNext = () => goTo(index + 1);

  const stepZoom = (direction: 1 | -1) => {
    setZoom((value) => clampZoom(roundZoom(value + direction * ZOOM_STEP)));
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const toggleFitActualSize = () => {
    const actualSizeZoom = clampZoom(1 / (fitScale > 0 ? fitScale : 1));
    setZoom((value) => (Math.abs(value - 1) < 0.01 ? actualSizeZoom : 1));
    setPan({ x: 0, y: 0 });
  };

  const rotateClockwise = () => {
    setRotation((value) => (value + 90) % 360);
  };

  const cycleBackground = () => {
    setBackground((value) => {
      const next = BACKGROUND_ORDER[(BACKGROUND_ORDER.indexOf(value) + 1) % BACKGROUND_ORDER.length];
      return next ?? 'checker';
    });
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const previousZoom = zoomRef.current;
      const nextZoom = clampZoom(previousZoom * Math.exp(-event.deltaY * 0.0015));
      if (nextZoom === previousZoom) return;
      // Keep the image point under the cursor anchored while zooming.
      const rect = canvas.getBoundingClientRect();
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
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);
  }, [hasImages]);

  useEffect(() => {
    if (!hasImages) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      switch (event.key) {
        case 'ArrowLeft':
          event.preventDefault();
          goTo(index - 1);
          break;
        case 'ArrowRight':
          event.preventDefault();
          goTo(index + 1);
          break;
        case '+':
        case '=':
          event.preventDefault();
          stepZoom(1);
          break;
        case '-':
        case '_':
          event.preventDefault();
          stepZoom(-1);
          break;
        case '0':
          event.preventDefault();
          resetView();
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasImages, index, images.length]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('button, a, input, textarea, select, [contenteditable="true"]')
    ) {
      return;
    }
    event.preventDefault();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
      moved: false,
    };
    setIsPanning(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail when the pointer is already gone.
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    setPan({ x: drag.startPanX + deltaX, y: drag.startPanY + deltaY });
  };

  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setIsPanning(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // The capture may already have been released by the browser.
    }
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLElement && event.target.closest('button')) return;
    event.preventDefault();
    toggleFitActualSize();
  };

  if (!hasImages) return null;

  const imageFailed = Boolean(displaySrc) && failedSrc === displaySrc;
  const showImage = Boolean(displaySrc) && !imageFailed;
  const zoomPercent = Math.max(1, Math.round(zoom * fitScale * 100));
  const hasPath = Boolean(currentPath);
  const openPath = currentPath;

  const canvasBackgroundStyle: CSSProperties =
    background === 'checker'
      ? {
          backgroundColor: '#1c1f26',
          backgroundImage:
            'linear-gradient(45deg, rgba(255,255,255,0.06) 25%, transparent 25%),' +
            'linear-gradient(-45deg, rgba(255,255,255,0.06) 25%, transparent 25%),' +
            'linear-gradient(45deg, transparent 75%, rgba(255,255,255,0.06) 75%),' +
            'linear-gradient(-45deg, transparent 75%, rgba(255,255,255,0.06) 75%)',
          backgroundSize: '20px 20px',
          backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0',
        }
      : { background: background === 'dark' ? '#0d0e11' : '#f5f5f7' };

  const stateStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 10,
    maxWidth: 460,
    padding: '14px 18px',
    borderRadius: 10,
    background: 'rgba(12, 14, 20, 0.72)',
    color: '#e8eaf0',
    fontSize: 13,
    lineHeight: 1.5,
  };

  return createPortal(
    <div
      className="image-lightbox-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1500,
        display: 'grid',
        placeItems: 'center',
        padding: 'clamp(10px, 2vw, 24px)',
        background: 'rgba(4, 6, 10, 0.82)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <div
        className="image-lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={current ? `图片预览：${current.name}` : '图片预览'}
        tabIndex={-1}
        ref={dialogRef}
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: 'min(1280px, 96vw)',
          height: 'min(92vh, 960px)',
          minWidth: 0,
          minHeight: 0,
          overflow: 'hidden',
          borderRadius: 14,
          border: '1px solid var(--border-subtle, rgba(255,255,255,0.14))',
          background: 'var(--bg-surface, #1b1e24)',
          boxShadow: '0 32px 90px rgba(0, 0, 0, 0.55)',
          outline: 'none',
        }}
      >
        <header
          className="image-lightbox-head"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 14px',
            borderBottom: '1px solid var(--border-hairline, rgba(255, 255, 255, 0.12))',
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          <div
            className="image-lightbox-heading"
            style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, flex: '1 1 220px' }}
          >
            <span
              className="image-lightbox-name"
              title={current?.name}
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontSize: 13.5,
                fontWeight: 600,
                color: 'var(--text-primary, #e8eaf0)',
              }}
            >
              {current?.name || '图片预览'}
            </span>
            <span
              className="image-lightbox-counter"
              style={{
                flexShrink: 0,
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontSize: 11,
                color: 'var(--text-muted, #8b93a7)',
              }}
            >
              {index + 1} / {images.length}
            </span>
            <span
              className="image-lightbox-zoom"
              style={{
                flexShrink: 0,
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                fontSize: 11,
                color: 'var(--anti, #9ecbff)',
              }}
            >
              {zoomPercent}%
            </span>
          </div>
          <div
            className="image-lightbox-actions"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}
          >
            <button
              type="button"
              className="image-lightbox-btn"
              onClick={() => stepZoom(-1)}
              title={ui("缩小（-）")}
              aria-label={ui("缩小")}
            >
              <ZoomOut size={14} />
              <span className="image-lightbox-btn-label">{ui("缩小")}</span>
            </button>
            <button
              type="button"
              className="image-lightbox-btn"
              onClick={resetView}
              title={ui("重置为自适应大小（0）")}
              aria-label={ui("重置缩放")}
            >
              <span className="image-lightbox-btn-text">{ui("重置")}</span>
            </button>
            <button
              type="button"
              className="image-lightbox-btn"
              onClick={() => stepZoom(1)}
              title={ui("放大（+）")}
              aria-label={ui("放大")}
            >
              <ZoomIn size={14} />
              <span className="image-lightbox-btn-label">{ui("放大")}</span>
            </button>
            <button
              type="button"
              className="image-lightbox-btn"
              onClick={rotateClockwise}
              title={`顺时针旋转 90°（当前 ${rotation}°）`}
              aria-label={ui("顺时针旋转 90 度")}
            >
              <RotateCw size={14} />
              <span className="image-lightbox-btn-label">{ui("旋转")}</span>
            </button>
            <button
              type="button"
              className="image-lightbox-btn"
              onClick={cycleBackground}
              title={`背景：${BACKGROUND_LABEL[background]}（点击切换）`}
              aria-label={`背景：${BACKGROUND_LABEL[background]}，点击切换`}
            >
              <Layers size={14} />
              <span className="image-lightbox-btn-label">{ui("背景 ·")}{' '}{BACKGROUND_LABEL[background]}</span>
            </button>
            {hasPath && openPath && onOpenInWorkbench && (
              <button
                type="button"
                className="image-lightbox-btn"
                onClick={() => onOpenInWorkbench(openPath)}
                title={ui("放进侧边工作台")}
                aria-label={ui("放进侧边工作台")}
              >
                <PanelRight size={14} />
                <span className="image-lightbox-btn-label">{ui("侧边工作台")}</span>
              </button>
            )}
            {hasPath && openPath && onAddToChat && (
              <button
                type="button"
                className="image-lightbox-btn"
                onClick={() => onAddToChat(openPath)}
                title={ui("加入当前对话")}
                aria-label={ui("加入当前对话")}
              >
                <MessageSquarePlus size={14} />
                <span className="image-lightbox-btn-label">{ui("加入对话")}</span>
              </button>
            )}
            {hasPath && openPath && onOpenExternal && (
              <button
                type="button"
                className="image-lightbox-btn"
                onClick={() => onOpenExternal(openPath, 'open')}
                title={ui("用系统默认应用外部打开")}
                aria-label={ui("外部打开")}
              >
                <ExternalLink size={14} />
                <span className="image-lightbox-btn-label">{ui("外部打开")}</span>
              </button>
            )}
            <button
              type="button"
              className="image-lightbox-btn image-lightbox-btn--close"
              onClick={onClose}
              title={ui("关闭（Esc）")}
              aria-label={ui("关闭图片预览")}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        <div className="image-lightbox-stage" style={{ position: 'relative', display: 'flex', flex: 1, minHeight: 0 }}>
          <div
            className={`image-lightbox-canvas is-${background}`}
            ref={canvasRef}
            style={{
              position: 'relative',
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
              touchAction: 'none',
              cursor: isPanning ? 'grabbing' : 'grab',
              ...canvasBackgroundStyle,
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onLostPointerCapture={() => {
              dragRef.current = null;
              setIsPanning(false);
            }}
            onDoubleClick={handleDoubleClick}
            title={ui("滚轮缩放 · 拖拽平移 · 双击切换 100% / 自适应")}
          >
            {showImage && displaySrc ? (
              <img
                className="image-lightbox-image"
                src={displaySrc}
                alt={current?.name || ui("图片")}
                draggable={false}
                onLoad={(event) => {
                  const image = event.currentTarget;
                  if (displaySrc && image.naturalWidth > 0 && image.naturalHeight > 0) {
                    setNatural({ src: displaySrc, width: image.naturalWidth, height: image.naturalHeight });
                  }
                }}
                onError={() => {
                  if (displaySrc) setFailedSrc(displaySrc);
                }}
                style={{
                  maxWidth: '100%',
                  maxHeight: '100%',
                  objectFit: 'contain',
                  transformOrigin: 'center center',
                  transform: `translate(${pan.x}px, ${pan.y}px) rotate(${rotation}deg) scale(${zoom})`,
                  transition: isPanning ? 'none' : 'transform 120ms ease-out',
                  userSelect: 'none',
                  pointerEvents: 'none',
                }}
              />
            ) : imageFailed || loadError ? (
              <div className="image-lightbox-state is-error" role="alert" style={stateStyle}>
                <AlertTriangle size={20} />
                <div>
                  <strong>{ui("无法加载该图片")}</strong>
                  <p>{loadError || '图片数据加载失败，可能已被移动或删除。'}</p>
                  {openPath && onOpenExternal && (
                    <button
                      type="button"
                      className="image-lightbox-btn"
                      onClick={() => onOpenExternal(openPath, 'open')}
                    >
                      <ExternalLink size={13} />
                      <span>{ui("外部打开")}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : openPath ? (
              <div className="image-lightbox-state" role="status" style={stateStyle}>
                {ui("正在加载图片…")}{' '}</div>
            ) : (
              <div className="image-lightbox-state" style={stateStyle}>
                {ui("该图片没有可用的预览数据。")}{' '}</div>
            )}
          </div>

          {images.length > 1 && (
            <>
              <button
                type="button"
                className="image-lightbox-nav is-prev"
                onClick={goPrev}
                disabled={index <= 0}
                title={ui("上一张（←）")}
                aria-label={ui("上一张")}
                style={{ position: 'absolute', top: '50%', left: 12, transform: 'translateY(-50%)', zIndex: 2 }}
              >
                <ChevronLeft size={22} />
              </button>
              <button
                type="button"
                className="image-lightbox-nav is-next"
                onClick={goNext}
                disabled={index >= images.length - 1}
                title={ui("下一张（→）")}
                aria-label={ui("下一张")}
                style={{ position: 'absolute', top: '50%', right: 12, transform: 'translateY(-50%)', zIndex: 2 }}
              >
                <ChevronRight size={22} />
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
