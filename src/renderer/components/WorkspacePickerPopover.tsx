import { useUiCopy } from "../utils/locale";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, Folder, FolderOpen, FolderPlus, X } from 'lucide-react';
import { useOverlayLayer } from '../utils/overlay-stack';

export interface WorkspacePickerPopoverProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  currentWorkspace: string;
  recentWorkspaces: string[];
  onClose: () => void;
  onSelectWorkspace: (workspacePath: string) => void | Promise<void>;
  onOpenExistingFolder: () => void | Promise<void>;
  onWorkspaceCreated: (workspacePath: string) => void | Promise<void>;
}

const VIEWPORT_MARGIN = 8;
const ANCHOR_GAP = 6;
const INVALID_FOLDER_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
const RESERVED_FOLDER_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function normalizeWorkspaceKey(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, '');
  return /^[A-Za-z]:/.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function folderNameOf(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return path;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

function parentDirectoryOf(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (index < 0) return '';
  if (index === 0) return trimmed.slice(0, 1);
  const parent = trimmed.slice(0, index);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

function joinPath(parent: string, name: string): string {
  const base = parent.trim().replace(/[\\/]+$/, '');
  const separator = parent.includes('\\')
    ? '\\'
    : parent.includes('/')
      ? '/'
      : /^[A-Za-z]:/.test(parent)
        ? '\\'
        : '/';
  if (!base) return `${separator}${name}`;
  return `${base}${separator}${name}`;
}

function validateFolderName(raw: string): string | undefined {
  const name = raw.trim();
  if (!name) return '请输入新文件夹名称。';
  if (name === '.' || name === '..') return '文件夹名称不能是 . 或 ..。';
  if (name.includes('..')) return '文件夹名称不能包含连续的两个句点（..）。';
  if (INVALID_FOLDER_CHARS.test(name)) {
    return '文件夹名称不能包含 < > : " / \\ | ? * 或控制字符。';
  }
  if (/[. ]$/.test(name)) return '文件夹名称不能以空格或句点结尾。';
  if (RESERVED_FOLDER_NAME.test(name)) return '该名称是 Windows 保留名称，请换一个。';
  if (name.length > 120) return '文件夹名称过长（最多 120 个字符）。';
  return undefined;
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  if (typeof cause === 'string' && cause.trim()) return cause;
  return fallback;
}

function defaultParentDirectory(currentWorkspace: string): string {
  return parentDirectoryOf(currentWorkspace) || currentWorkspace;
}

/**
 * Codex-style workspace picker. Anchored under the caller's trigger, rendered in
 * a portal so it can clamp inside the viewport, and split into recent
 * workspaces plus inline create/open actions.
 */
export function WorkspacePickerPopover({
  open,
  anchorRef,
  currentWorkspace,
  recentWorkspaces,
  onClose,
  onSelectWorkspace,
  onOpenExistingFolder,
  onWorkspaceCreated,
}: WorkspacePickerPopoverProps) {
  const ui = useUiCopy();
  const popoverRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [showCreate, setShowCreate] = useState(false);
  const [parentDir, setParentDir] = useState(() => defaultParentDirectory(currentWorkspace));
  const [folderName, setFolderName] = useState('');
  const [initGit, setInitGit] = useState(true);
  const [creating, setCreating] = useState(false);
  const [pickingParent, setPickingParent] = useState(false);
  const [openingExisting, setOpeningExisting] = useState(false);
  const [switchingPath, setSwitchingPath] = useState<string>();
  const [generalError, setGeneralError] = useState<string>();
  const [formError, setFormError] = useState<string>();

  const busy = creating || pickingParent || openingExisting || Boolean(switchingPath);
  const currentKey = normalizeWorkspaceKey(currentWorkspace);
  const trimmedName = folderName.trim();
  const nameError = validateFolderName(folderName);
  const previewPath = trimmedName
    ? joinPath(parentDir, trimmedName)
    : parentDir
      ? joinPath(parentDir, '…')
      : '';

  const workspaceOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: string[] = [];
    for (const candidate of [currentWorkspace, ...recentWorkspaces]) {
      const trimmed = candidate.trim();
      if (!trimmed) continue;
      const key = normalizeWorkspaceKey(trimmed);
      if (seen.has(key)) continue;
      seen.add(key);
      options.push(trimmed);
    }
    return options;
  }, [currentWorkspace, recentWorkspaces]);

  useOverlayLayer(open, 90, onClose, popoverRef);

  useEffect(() => {
    if (!open) {
      setShowCreate(false);
      setFormError(undefined);
      return;
    }
    setShowCreate(false);
    setFolderName('');
    setParentDir(defaultParentDirectory(currentWorkspace));
    setInitGit(true);
    setGeneralError(undefined);
    setFormError(undefined);
    setSwitchingPath(undefined);
    setOpeningExisting(false);
    setPickingParent(false);
  }, [open, currentWorkspace]);

  useLayoutEffect(() => {
    if (!open) return;
    const firstControl = showCreate
      ? nameInputRef.current
      : popoverRef.current?.querySelector<HTMLButtonElement>('.ws-popover-close');
    firstControl?.focus({ preventScroll: true });
  }, [open, showCreate]);

  // Anchor the portal right below the trigger, then clamp/flip inside the viewport.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const node = popoverRef.current;
    const anchor = anchorRef.current;
    if (!node || !anchor) return undefined;

    const reposition = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
      const width = node.offsetWidth;
      const height = node.offsetHeight;
      const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN);
      const left = Math.min(Math.max(anchorRect.left, VIEWPORT_MARGIN), maxLeft);

      let top = anchorRect.bottom + ANCHOR_GAP;
      if (top + height > viewportHeight - VIEWPORT_MARGIN) {
        const above = anchorRect.top - ANCHOR_GAP - height;
        top =
          above >= VIEWPORT_MARGIN
            ? above
            : Math.max(VIEWPORT_MARGIN, viewportHeight - height - VIEWPORT_MARGIN);
      }

      node.style.left = `${Math.round(left)}px`;
      node.style.top = `${Math.round(top)}px`;
    };

    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reposition) : undefined;
    observer?.observe(node);

    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
      observer?.disconnect();
    };
  }, [open, anchorRef, showCreate, workspaceOptions.length]);

  useEffect(() => {
    if (!open) return undefined;
    const handleOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', handleOutside, true);
    return () => document.removeEventListener('pointerdown', handleOutside, true);
  }, [open, anchorRef, onClose]);

  async function handleSelectWorkspace(path: string) {
    if (busy) return;
    if (normalizeWorkspaceKey(path) === currentKey) {
      onClose();
      return;
    }
    setGeneralError(undefined);
    setSwitchingPath(path);
    try {
      await onSelectWorkspace(path);
      onClose();
    } catch (cause) {
      setGeneralError(errorMessage(cause, '切换工作区失败，请重试。'));
    } finally {
      setSwitchingPath(undefined);
    }
  }

  async function handleOpenExisting() {
    if (busy) return;
    setGeneralError(undefined);
    setOpeningExisting(true);
    try {
      await onOpenExistingFolder();
      onClose();
    } catch (cause) {
      setGeneralError(errorMessage(cause, '打开文件夹失败，请重试。'));
    } finally {
      setOpeningExisting(false);
    }
  }

  function openCreateForm() {
    if (busy) return;
    setShowCreate(true);
    setFormError(undefined);
    setGeneralError(undefined);
    setParentDir((current) => current || defaultParentDirectory(currentWorkspace));
    setFolderName('');
    setInitGit(true);
  }

  async function handlePickParent() {
    if (creating || pickingParent) return;
    setPickingParent(true);
    setFormError(undefined);
    try {
      const picked = await window.agentHub.pickDirectory({
        title: '选择新工作区父目录',
        defaultPath: parentDir || defaultParentDirectory(currentWorkspace),
      });
      if (picked) {
        setParentDir(picked);
        setFormError(undefined);
      }
    } catch (cause) {
      setFormError(errorMessage(cause, '选择父目录失败，请重试。'));
    } finally {
      setPickingParent(false);
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    const validation = validateFolderName(folderName);
    if (validation) {
      setFormError(validation);
      return;
    }
    if (!parentDir.trim()) {
      setFormError('请选择父目录。');
      return;
    }

    setCreating(true);
    setFormError(undefined);
    setGeneralError(undefined);
    try {
      const result = await window.agentHub.createWorkspaceFolder({
        parentDir: parentDir.trim(),
        folderName: trimmedName,
        initGit,
      });
      if (!result.ok) {
        setFormError(result.error || '创建工作区失败，请检查父目录权限后重试。');
        return;
      }
      if (!result.path) {
        setFormError('工作区已创建，但没有返回可用路径。');
        return;
      }
      try {
        await onWorkspaceCreated(result.path);
        onClose();
      } catch (cause) {
        setFormError(
          errorMessage(cause, '工作区已创建，但切换进入失败，请手动选择该目录。'),
        );
      }
    } catch (cause) {
      setFormError(errorMessage(cause, '创建工作区失败，请重试。'));
    } finally {
      setCreating(false);
    }
  }

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={popoverRef}
      className="ws-popover"
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      tabIndex={-1}
      style={{ position: 'fixed' }}
    >
      <header className="ws-popover-header">
        <div>
          <h2 id={titleId} className="ws-popover-title">
            {ui("切换工作区")}{' '}</h2>
          <p className="ws-popover-subtitle">{ui("对话、审批与文件操作都会绑定到所选目录。")}</p>
        </div>
        <button
          className="ws-popover-close"
          type="button"
          aria-label={ui("关闭工作区选择")}
          title={ui("关闭")}
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      <section className="ws-popover-section" aria-label={ui("最近工作区")}>
        <div className="ws-popover-section-head">
          <span>{ui("最近工作区")}</span>
          <span>{workspaceOptions.length}</span>
        </div>
        {workspaceOptions.length > 0 ? (
          <ul className="ws-popover-workspace-list">
            {workspaceOptions.map((path) => {
              const isCurrent = normalizeWorkspaceKey(path) === currentKey;
              const isSwitching = switchingPath === path;
              return (
                <li key={path}>
                  <button
                    className={`ws-popover-workspace${isCurrent ? ' is-current' : ''}`}
                    type="button"
                    title={path}
                    aria-current={isCurrent ? 'true' : undefined}
                    disabled={busy}
                    onClick={() => void handleSelectWorkspace(path)}
                  >
                    <span className="ws-popover-workspace-icon" aria-hidden="true">
                      <Folder size={15} />
                    </span>
                    <span className="ws-popover-workspace-text">
                      <span className="ws-popover-workspace-name">{folderNameOf(path)}</span>
                      <span className="ws-popover-workspace-path">{path}</span>
                    </span>
                    {isCurrent ? (
                      <span className="ws-popover-workspace-check" aria-label={ui("当前工作区")}>
                        <Check size={14} aria-hidden="true" />
                      </span>
                    ) : isSwitching ? (
                      <span className="ws-popover-working" role="status">
                        {ui("切换中…")}{' '}</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="ws-popover-empty">{ui("还没有最近使用的工作区。")}</p>
        )}
      </section>

      <section className="ws-popover-section" aria-label={ui("工作区快捷操作")}>
        <div className="ws-popover-section-head">
          <span>{ui("快捷操作")}</span>
        </div>

        {!showCreate ? (
          <div className="ws-popover-actions">
            <button
              className="ws-popover-action"
              type="button"
              disabled={busy}
              onClick={() => void handleOpenExisting()}
            >
              <span className="ws-popover-action-icon" aria-hidden="true">
                <FolderOpen size={16} />
              </span>
              <span className="ws-popover-action-text">
                <strong>{openingExisting ? '正在打开…' : '打开已有文件夹…'}</strong>
                <small>{ui("从磁盘选择现有项目")}</small>
              </span>
            </button>
            <button
              className="ws-popover-action"
              type="button"
              disabled={busy}
              onClick={openCreateForm}
            >
              <span className="ws-popover-action-icon" aria-hidden="true">
                <FolderPlus size={16} />
              </span>
              <span className="ws-popover-action-text">
                <strong>{ui("新建工作区…")}</strong>
                <small>{ui("创建目录并可选 git init")}</small>
              </span>
            </button>
          </div>
        ) : (
          <form className="ws-popover-create" onSubmit={(event) => void handleCreate(event)}>
            <div className="ws-popover-create-head">
              <button
                className="ws-popover-back"
                type="button"
                disabled={creating || pickingParent}
                onClick={() => {
                  setShowCreate(false);
                  setFormError(undefined);
                }}
              >
                <ArrowLeft size={12} aria-hidden="true" /> {ui("返回")}{' '}</button>
              <span>{ui("新建工作区")}</span>
            </div>

            <div className="ws-popover-field">
              <span>{ui("父目录")}</span>
              <span className="ws-popover-parent-row">
                <input
                  className="field-input ws-popover-input"
                  type="text"
                  value={parentDir}
                  readOnly
                  disabled={creating || pickingParent}
                  aria-label={ui("新工作区父目录")}
                  title={parentDir}
                />
                <button
                  className="pill-btn ws-popover-pick"
                  type="button"
                  disabled={creating || pickingParent}
                  onClick={() => void handlePickParent()}
                >
                  {pickingParent ? '选择中…' : '选择…'}
                </button>
              </span>
            </div>

            <label className="ws-popover-field">
              <span>{ui("新文件夹名")}</span>
              <input
                ref={nameInputRef}
                className="field-input ws-popover-input"
                type="text"
                value={folderName}
                placeholder={ui("例如 my-new-project")}
                disabled={creating}
                aria-invalid={Boolean(folderName && nameError)}
                onChange={(event) => {
                  setFolderName(event.target.value);
                  setFormError(undefined);
                }}
              />
            </label>

            <p className="ws-popover-path-preview" aria-live="polite">
              <Folder size={12} aria-hidden="true" />
              <code>{previewPath || '选择父目录并输入文件夹名'}</code>
            </p>

            {formError || (folderName.length > 0 && nameError) ? (
              <p className="ws-popover-error" role="alert">
                {formError || nameError}
              </p>
            ) : null}

            <label className="ws-popover-check">
              <input
                className="settings-checkbox"
                type="checkbox"
                checked={initGit}
                disabled={creating}
                onChange={(event) => setInitGit(event.target.checked)}
              />
              <span>
                {ui("初始化 Git 仓库（")}<code>git init</code>）
              </span>
            </label>

            <button
              className="ws-popover-create-btn pill-btn"
              type="submit"
              disabled={
                creating || pickingParent || Boolean(nameError) || !parentDir.trim()
              }
            >
              {creating ? '创建中…' : '创建并进入'}
            </button>
          </form>
        )}

        {generalError ? (
          <p className="ws-popover-error" role="alert">
            {generalError}
          </p>
        ) : null}
      </section>
    </div>,
    document.body,
  );
}
