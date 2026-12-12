import { useLocale, useUiCopy } from '../utils/locale';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  GitBranch,
  GitCommit,
  RefreshCw,
  RotateCcw,
  PanelTop,
  Search,
  X,
  WrapText,
} from 'lucide-react';
import type {
  FileDiffResult,
  GitChangedFile,
  GitDiffScope,
  GitFileStatusKind,
  WorkspaceGitStatusSnapshot,
} from '../../shared/types';

export interface DiffReviewDrawerProps {
  requestedFile?: { path: string; workspacePath: string };
  embedded?: boolean;
  open: boolean;
  workspacePath: string;
  onClose: () => void;
  onChangedCount?: (count: number) => void;
  sessionId?: string;
  onComment?: (text:string)=>void;
  onAttachDiff?: (diff: FileDiffResult) => void;
}

const DRAWER_TITLE_ID = 'diff-review-drawer-title';

const EMPTY_FILES: GitChangedFile[] = [];

type DiffLineKind = 'add' | 'del' | 'hunk' | 'meta' | 'ctx';

const DIFF_LINE_CLASS: Record<DiffLineKind, string> = {
  add: 'diff-line diff-line-add',
  del: 'diff-line diff-line-del',
  hunk: 'diff-line diff-line-hunk',
  meta: 'diff-line diff-line-meta',
  ctx: 'diff-line diff-line-ctx',
};

const STATUS_META: Record<GitFileStatusKind, { letter: string; label: string }> = {
  modified: { letter: 'M', label: '已修改' },
  added: { letter: 'A', label: '新增' },
  deleted: { letter: 'D', label: '已删除' },
  renamed: { letter: 'R', label: '重命名' },
  untracked: { letter: '?', label: '未跟踪' },
};

interface RevertFeedback {
  kind: 'ok' | 'error';
  text: string;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '未知错误';
}

function splitFilePath(path: string): { dir: string; name: string } {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (index < 0) return { dir: '', name: path };
  return { dir: path.slice(0, index), name: path.slice(index + 1) };
}

/**
 * Unified-diff lines are classified in precedence order so file headers
 * (`--- a/...` / `+++ b/...`) are never mistaken for removed/added content.
 */
function classifyDiffLine(line: string): DiffLineKind {
  if (/^(---|\+\+\+)(\s|$)/.test(line)) return 'meta';
  if (line.startsWith('@@')) return 'hunk';
  if (
    line.startsWith('diff ') ||
    line.startsWith('index ') ||
    line.startsWith('new file mode') ||
    line.startsWith('deleted file mode') ||
    line.startsWith('old mode') ||
    line.startsWith('new mode') ||
    line.startsWith('similarity index') ||
    line.startsWith('rename from') ||
    line.startsWith('rename to') ||
    line.startsWith('copy from') ||
    line.startsWith('copy to') ||
    line.startsWith('Binary files') ||
    line.startsWith('\\')
  ) {
    return 'meta';
  }
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'ctx';
}

function readDiffLines(patch: string) {
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  return patch.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').map((text) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      return { text, kind: 'hunk' as const };
    }
    if (text.startsWith('diff ') || text.startsWith('@@')) inHunk = false;
    if (!inHunk || text.startsWith('\\')) return { text, kind: classifyDiffLine(text) };
    if (text.startsWith('+')) return { text, kind: 'add' as const, newNumber: newLine++ };
    if (text.startsWith('-')) return { text, kind: 'del' as const, oldNumber: oldLine++ };
    if (text.startsWith(' ')) return { text, kind: 'ctx' as const, oldNumber: oldLine++, newNumber: newLine++ };
    inHunk = false;
    return { text, kind: classifyDiffLine(text) };
  });
}

export const DiffReviewDrawer: React.FC<DiffReviewDrawerProps> = ({
  embedded = false,
  open,
  workspacePath,
  requestedFile,
  onClose,
  onChangedCount,
  onAttachDiff, sessionId, onComment,
}) => {
  const ui = useUiCopy();
  const { t } = useLocale();
  const [snapshot, setSnapshot] = useState<WorkspaceGitStatusSnapshot | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [loadedDiff, setDiff] = useState<{ key: string; result: FileDiffResult } | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [confirmingPath, setConfirmingPath] = useState<{ workspacePath: string; path: string } | null>(null);
  const [deleteUntrackedChecked, setDeleteUntrackedChecked] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [revertFeedback, setRevertFeedback] = useState<RevertFeedback | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [scope, setScope] = useState<GitDiffScope>('all');
  const [wrapLines, setWrapLines] = useState(true);
  const [filesVisible, setFilesVisible] = useState(true);
  const [hunkIndex, setHunkIndex] = useState(-1);

  const drawerRef = useRef<HTMLElement | null>(null);
  const diffScrollRef = useRef<HTMLDivElement | null>(null);
  const onChangedCountRef = useRef(onChangedCount);

  useEffect(() => {
    onChangedCountRef.current = onChangedCount;
  }, [onChangedCount]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setStatusError(null);
    setDiffError(null);
    setConfirmingPath(null);
    setDeleteUntrackedChecked(false);
    setRevertFeedback(null);
    setScope('all');
  }, [open, workspacePath]);

  useEffect(() => {
    if (!open || embedded) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose, embedded]);

  useEffect(() => {
    if (!open || embedded) return;
    drawerRef.current?.focus({ preventScroll: true });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open, embedded]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStatusLoading(true);
    setStatusError(null);

    void window.agentHub
      .getGitStatus(workspacePath)
      .then((next) => {
        if (cancelled) return;
        setSnapshot(next);
        onChangedCountRef.current?.(next.files.length);
        setSelectedPath((previous) => {
          if (previous && next.files.some((file) => file.path === previous)) {
            return previous;
          }
          return next.files[0]?.path ?? null;
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setStatusError(describeError(error));
      })
      .finally(() => {
        if (!cancelled) setStatusLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, workspacePath, refreshToken]);

  const activeSnapshot =
    snapshot && snapshot.workspacePath === workspacePath ? snapshot : null;
  const diffRequest = requestedFile?.workspacePath === workspacePath ? requestedFile : undefined;
  const lastDiffRequest = useRef<typeof diffRequest>(undefined);
  useEffect(() => {
    if (!diffRequest || !activeSnapshot || lastDiffRequest.current === diffRequest) return;
    lastDiffRequest.current = diffRequest;
    setScope('all');
    setSelectedPath(activeSnapshot.files.find((file) => file.path === diffRequest.path)?.path ?? null);
    setQuery('');
  }, [activeSnapshot, diffRequest]);
  const files = activeSnapshot ? activeSnapshot.files : EMPTY_FILES;
  const scopedFiles = useMemo(() => files.filter((file) => scope === 'all' ||
    (scope === 'staged' ? file.staged : file.unstaged ?? !file.staged)), [files, scope]);

  const selectedFile = useMemo(
    () => selectedPath === null && diffRequest && scope === 'all' && !files.some((file) => file.path === diffRequest.path)
      ? null : scopedFiles.find((file) => file.path === selectedPath) ?? scopedFiles[0] ?? null,
    [diffRequest, files, scope, scopedFiles, selectedPath],
  );
  const selectedFilePath = selectedFile?.path ?? null;
  const diffKey = JSON.stringify([workspacePath, selectedFilePath, scope, refreshToken]);
  const diff = loadedDiff?.key === diffKey ? loadedDiff.result : null;

  useEffect(() => {
    if (!open || !selectedFilePath) {
      setDiff(null);
      setDiffLoading(false);
      setDiffError(null);
      return;
    }

    let cancelled = false;
    setDiffLoading(true);
    setDiffError(null);
    setDiff(null);
    setHunkIndex(-1);
    diffScrollRef.current?.scrollTo(0, 0);

    void window.agentHub
      .getFileDiff(workspacePath, selectedFilePath, scope)
      .then((next) => {
        if (!cancelled) setDiff({ key: diffKey, result: next });
      })
      .catch((error: unknown) => {
        if (!cancelled) setDiffError(describeError(error));
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [diffKey, open, scope, selectedFilePath, workspacePath]);

  const filteredFiles = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return scopedFiles;
    return scopedFiles.filter((file) => file.path.toLowerCase().includes(needle));
  }, [scopedFiles, query]);

  const diffLines = useMemo(() => {
    return diff?.diff ? readDiffLines(diff.diff) : [];
  }, [diff?.diff]);
  const hunkCount = diffLines.filter((line) => line.kind === 'hunk').length;
  const [comment,setComment]=useState<{line:string; snippet:string; note:string}>();
  useEffect(()=>setComment(undefined),[diffKey]);
  const selectedHunk = hunkIndex < 0 && hunkCount===1 ? 0 : hunkIndex;
  const canPatch = sessionId && diff?.status==='modified' && !diff.truncated && !diff.binary && hunkCount>0 &&
    !(scope==='all' && selectedFile?.staged && selectedFile.unstaged);
  const fromIndex = scope==='staged' || (scope==='all' && selectedFile?.staged);
  const patch = async (action:'stage'|'unstage'|'discard')=>{
    if(!canPatch || !sessionId || reverting || selectedHunk<0) return;
    if(action==='discard' && !window.confirm(t('永久丢弃所选改动块？','Permanently discard the selected hunk?')+'\n'+diff.path+' · #'+(selectedHunk+1)))return;
    setReverting(true);
    try {
      await window.agentHub.desktop(sessionId,workspacePath,{kind:'hunk',action,index:selectedHunk,path:diff.path,diff:diff.diff});
      setRevertFeedback({kind:'ok',text:t('已更新所选改动块','Hunk updated')});
      setRefreshToken(v=>v+1);
    } catch(e){setRevertFeedback({kind:'error',text:String(e)});}
    finally{setReverting(false);}
  };
  const handleHunk = (index: number) => {
    const scroll = diffScrollRef.current;
    const hunk = scroll?.querySelectorAll<HTMLElement>('.diff-line-hunk')[index];
    if (!scroll || !hunk) return;
    scroll.scrollTop += hunk.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    setHunkIndex(index);
  };

  const handleCopyDiff = async () => {
    if (!diff?.diff) return;
    try {
      await navigator.clipboard.writeText(diff.diff);
      setRevertFeedback({ kind: 'ok', text: t('已复制当前差异', 'Current diff copied') });
    } catch {
      setRevertFeedback({ kind: 'error', text: t('无法写入剪贴板', 'Could not write to the clipboard') });
    }
  };

  const handleScopeChange = (next: GitDiffScope) => {
    setScope(next);
    setConfirmingPath(null);
    setDeleteUntrackedChecked(false);
    setRevertFeedback(null);
  };

  const totalAdditions =
    activeSnapshot?.totalAdditions ??
    files.reduce((sum, file) => sum + (file.additions || 0), 0);
  const totalDeletions =
    activeSnapshot?.totalDeletions ??
    files.reduce((sum, file) => sum + (file.deletions || 0), 0);
  const headLabel = activeSnapshot?.headSha
    ? activeSnapshot.headSha.slice(0, 7)
    : '—';
  const branchLabel = activeSnapshot?.branch?.trim() || 'detached HEAD';
  const selectedStatus = selectedFile ? STATUS_META[selectedFile.status] : null;
  const isUntracked = selectedFile?.status === 'untracked';
  const confirming = confirmingPath?.workspacePath === workspacePath && confirmingPath.path === selectedFile?.path;
  const canConfirmRevert =
    confirming && !reverting && (!isUntracked || deleteUntrackedChecked);
  const scopeOptions = [
    { value: 'all', label: t('全部', 'All'), title: t('相对最近提交的净改动', 'Net changes against the last commit') },
    { value: 'staged', label: t('已暂存', 'Staged'), title: t('准备提交的改动', 'Changes prepared for commit') },
    { value: 'unstaged', label: t('未暂存', 'Unstaged'), title: t('尚未暂存的改动和新文件', 'Unstaged changes and new files') },
  ] as const;

  const handleSelectFile = (path: string) => {
    if (selectedPath === path) return;
    setSelectedPath(path);
    setDiff(null);
    setDiffError(null);
    setConfirmingPath(null);
    setDeleteUntrackedChecked(false);
    setRevertFeedback(null);
  };

  const handleAskRevert = () => {
    if (!selectedFile || reverting) return;
    setRevertFeedback(null);
    setDeleteUntrackedChecked(false);
    setConfirmingPath({ workspacePath, path: selectedFile.path });
  };

  const handleCancelRevert = () => {
    if (reverting) return;
    setConfirmingPath(null);
    setDeleteUntrackedChecked(false);
  };

  const handleConfirmRevert = async () => {
    if (!selectedFile || !canConfirmRevert) return;

    const isDeletingUntracked = selectedFile.status === 'untracked';
    setReverting(true);
    setRevertFeedback(null);

    try {
      const result = await window.agentHub.revertWorkspaceFile(
        workspacePath,
        selectedFile.path,
        { allowDeleteUntracked: isDeletingUntracked ? deleteUntrackedChecked : false },
      );

      if (result.ok) {
        setRevertFeedback({
          kind: 'ok',
          text: isDeletingUntracked
            ? `已永久删除未跟踪文件：${result.path}`
            : `已回退到 HEAD：${result.path}`,
        });
        setConfirmingPath(null);
      } else {
        setRevertFeedback({
          kind: 'error',
          text: result.error?.trim() || `回退失败：${result.path}`,
        });
      }
    } catch (error: unknown) {
      setRevertFeedback({
        kind: 'error',
        text: `回退失败：${describeError(error)}`,
      });
    } finally {
      setReverting(false);
      setRefreshToken((previous) => previous + 1);
    }
  };

  if (!open) return null;

  return (
    <div
      className={embedded ? 'workbench-diff' : 'diff-drawer-backdrop'}
      onClick={(event) => {
        if (!embedded && event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="diff-drawer-panel"
        role={embedded ? 'region' : 'dialog'}
        aria-modal={embedded ? undefined : true}
        aria-labelledby={DRAWER_TITLE_ID}
        tabIndex={-1}
        ref={drawerRef}
      >
        <header className="diff-drawer-header">
          <div className="diff-drawer-head-top">
            <div className="diff-drawer-heading">
              <h2 className="diff-drawer-title" id={DRAWER_TITLE_ID}>
                {t('Git 变更', 'Git changes')}</h2>
            </div>
            <div className="diff-drawer-head-actions">
              <button type="button" className="diff-drawer-icon-button" onClick={() => setFilesVisible((visible) => !visible)}
                aria-pressed={filesVisible} title={t('显示或隐藏文件列表', 'Show or hide file list')}
                aria-label={t('文件列表', 'File list')}>
                <PanelTop size={15} />
              </button>
              <button
                type="button"
                className="diff-drawer-icon-button"
                onClick={() => setRefreshToken((previous) => previous + 1)}
                disabled={statusLoading}
                aria-label={ui("刷新 Git 状态")}
                title={ui("刷新 Git 状态")}
              >
                <RefreshCw
                  size={15}
                  className={statusLoading ? 'diff-drawer-spin' : undefined}
                />
              </button>
              {!embedded && <button
                type="button"
                className="diff-drawer-icon-button"
                onClick={onClose}
                aria-label={ui("关闭 Diff 审阅抽屉")}
                title={ui("关闭（Esc）")}
              >
                <X size={16} />
              </button>}
            </div>
          </div>
          {activeSnapshot?.isGitRepo && <div className="diff-drawer-scopes" role="group" aria-label={t('变更范围', 'Diff scope')}>
            {scopeOptions.map((item) => <button key={item.value} type="button" title={item.title} aria-pressed={item.value === scope}
              onClick={() => handleScopeChange(item.value)}>{item.label}</button>)}
          </div>}
        </header>

        {revertFeedback && (
          <div className={`diff-drawer-feedback diff-drawer-feedback--${revertFeedback.kind}`}
            role={revertFeedback.kind === 'error' ? 'alert' : 'status'}>
            {revertFeedback.kind === 'ok' ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
            <span>{revertFeedback.text}</span>
          </div>
        )}
        <div className={`diff-drawer-body${filesVisible ? '' : ' is-files-hidden'}`}>
          <aside className="diff-drawer-sidebar" hidden={!filesVisible} aria-label={ui("变更文件列表")}>
            <div className="diff-drawer-repo-meta">
              {activeSnapshot?.isGitRepo && (
                <>
                  <span
                    className="diff-drawer-badge diff-drawer-badge--branch"
                    title={ui("当前分支")}
                  >
                    <GitBranch size={12} />
                    <span>{branchLabel}</span>
                  </span>
                  <span
                    className="diff-drawer-badge diff-drawer-badge--head"
                    title={
                      activeSnapshot.headSha ? `HEAD ${activeSnapshot.headSha}` : 'HEAD'
                    }
                  >
                    <GitCommit size={12} />
                    <span>{headLabel === '—' ? 'HEAD —' : `HEAD ${headLabel}`}</span>
                  </span>
                </>
              )}
            </div>

            <div className="diff-drawer-search">
              <Search size={13} />
              <input
                type="search"
                className="diff-drawer-search-input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={ui("搜索文件路径")}
                aria-label={ui("搜索变更文件")}
              />
              {query && (
                <button
                  type="button"
                  className="diff-drawer-search-clear"
                  onClick={() => setQuery('')}
                  aria-label={ui("清除搜索")}
                  title={ui("清除搜索")}
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <div className="diff-drawer-summary" title={scope === 'all'
              ? t('文件数量及暂存和未暂存的合计行数', 'File count and combined staged and unstaged line totals') : undefined}>
              <span className="diff-drawer-summary-count">
                {scopedFiles.length} {ui("个文件")}</span>
              {scope === 'all' && <>
              <span className="diff-drawer-summary-stat diff-drawer-summary-stat--add">
                +{totalAdditions}
              </span>
              <span className="diff-drawer-summary-sep">/</span>
              <span className="diff-drawer-summary-stat diff-drawer-summary-stat--del">
                -{totalDeletions}
              </span>
              </>}
            </div>

            {activeSnapshot?.error && (
              <div className="diff-drawer-sidebar-warning">
                <AlertTriangle size={12} />
                <span>{activeSnapshot.error}</span>
              </div>
            )}

            <div className="diff-drawer-file-list">
              {filteredFiles.map((file) => {
                const meta = STATUS_META[file.status];
                const parts = splitFilePath(file.path);
                const isActive = file.path === selectedPath;
                return (
                  <button
                    key={file.path}
                    type="button"
                    className={`diff-drawer-file-item${
                      isActive ? ' diff-drawer-file-item--active' : ''
                    }`}
                    onClick={() => handleSelectFile(file.path)}
                    aria-pressed={isActive}
                    title={file.path}
                  >
                    <span className="diff-drawer-file-main">
                      <span className="diff-drawer-file-name">{parts.name}</span>
                      {parts.dir && (
                        <span className="diff-drawer-file-dir">{parts.dir}</span>
                      )}
                    </span>
                    <span className="diff-drawer-file-meta">
                      <span
                        className={`diff-drawer-file-status diff-drawer-file-status--${file.status}`}
                        title={meta.label}
                        aria-label={meta.label}
                      >
                        {meta.letter}
                      </span>
                      {file.staged && (
                        <span className="diff-drawer-staged">{ui("已暂存")}</span>
                      )}
                      {file.binary ? (
                        <span className="diff-drawer-file-nums">{ui("二进制")}</span>
                      ) : (
                        <span className="diff-drawer-file-nums">
                          <span className="diff-drawer-file-add">
                            +{file.additions}
                          </span>
                          <span className="diff-drawer-file-del">
                            -{file.deletions}
                          </span>
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            {filteredFiles.length === 0 && (
              <p className="diff-drawer-empty">
                {scopedFiles.length === 0
                  ? t('此范围没有变更文件', 'No changed files in this scope')
                  : t('没有匹配该搜索的文件', 'No files match the search')}
              </p>
            )}
          </aside>

          <main className="diff-drawer-main">
            {statusError ? (
              <div className="diff-drawer-error">
                <AlertTriangle size={14} />
                <span>{ui("读取 Git 状态失败：")}{statusError}</span>
              </div>
            ) : statusLoading && !activeSnapshot ? (
              <div className="diff-drawer-placeholder">{ui("正在读取 Git 状态…")}</div>
            ) : !activeSnapshot ? (
              <div className="diff-drawer-placeholder">{ui("正在读取 Git 状态…")}</div>
            ) : !activeSnapshot.isGitRepo ? (
              <div className="diff-drawer-notice">
                <AlertTriangle size={18} />
                <div>
                  <p className="diff-drawer-notice-title">{ui("当前工作区不是 Git 仓库")}</p>
                  <p className="diff-drawer-notice-text">
                    {activeSnapshot.error ||
                      'Diff 审阅与单文件回退仅在 Git 工作区可用，请先初始化仓库或切换工作区。'}
                  </p>
                </div>
              </div>
            ) : activeSnapshot.clean && files.length === 0 ? (
              <div className="diff-drawer-notice">
                <CheckCircle2 size={18} />
                <div>
                  <p className="diff-drawer-notice-title">{ui("工作区是干净的")}</p>
                  <p className="diff-drawer-notice-text">
                    {ui("没有未提交的改动，无需审阅或回退。")}{' '}</p>
                </div>
              </div>
            ) : !selectedFile ? (
              <div className="diff-drawer-placeholder">
                {diffRequest && !files.some((file) => file.path === diffRequest.path)
                  ? ui("这次编辑的文件已没有当前 Git 差异。")
                  : t('此范围没有变更', 'No changes in this scope')}</div>
            ) : (
              <>
                <div className="diff-drawer-diff-head">
                  <div className="diff-drawer-diff-identity">
                    <span className="diff-drawer-diff-name">
                      {splitFilePath(selectedFile.path).name}
                    </span>
                    <span className="diff-drawer-diff-path" title={selectedFile.path}>
                      {selectedFile.path}
                    </span>
                    {selectedStatus && (
                      <span
                        className={`diff-drawer-file-status diff-drawer-file-status--${selectedFile.status}`}
                        title={ui(selectedStatus.label)}
                      >
                        {selectedStatus.letter} {ui(selectedStatus.label)}
                      </span>
                    )}
                    {selectedFile.staged && (
                      <span className="diff-drawer-staged">{ui("已暂存")}</span>
                    )}
                  </div>
                  <div className="diff-drawer-diff-actions">
                    {diff?.diff && !diff.error && !diff.binary && (
                      <button type="button" className="diff-drawer-icon-button" onClick={() => void handleCopyDiff()}
                        title={t('复制当前差异', 'Copy current diff')} aria-label={t('复制当前差异', 'Copy current diff')}>
                        <Copy size={14} />
                      </button>
                    )}
                    {onAttachDiff && diff?.diff && !diff.error && !diffLoading && (
                      <button type="button" className="diff-drawer-icon-button" onClick={() => onAttachDiff(diff)} title={ui("引用 Git 变更")} aria-label={ui("引用 Git 变更")}>
                        <FileText size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="diff-drawer-revert-button"
                      onClick={handleAskRevert}
                      disabled={reverting}
                    >
                      <RotateCcw size={13} />
                      <span>{t('回退文件', 'Revert file')}</span>
                    </button>
                  </div>
                </div>

                {confirming && (
                  <div className="diff-drawer-confirm" role="alert">
                    <div className="diff-drawer-confirm-icon">
                      <AlertTriangle size={16} />
                    </div>
                    <div className="diff-drawer-confirm-body">
                      <p className="diff-drawer-confirm-title">{ui("确认回退此文件？")}</p>
                      <p className="diff-drawer-confirm-hint">
                        {ui("目标文件：")}{' '}<code className="diff-drawer-confirm-path">
                          {selectedFile.path}
                        </code>
                      </p>
                      <p className="diff-drawer-confirm-hint">
                        {isUntracked
                          ? t('回退会永久删除此未跟踪文件。', 'Reverting permanently deletes this untracked file.')
                          : t('此操作会丢弃该文件已暂存和未暂存的全部改动。', 'This discards all staged and unstaged changes to the file.')}
                      </p>
                      {isUntracked && (
                        <label className="diff-drawer-confirm-check">
                          <input
                            type="checkbox"
                            className="diff-drawer-confirm-checkbox"
                            checked={deleteUntrackedChecked}
                            onChange={(event) =>
                              setDeleteUntrackedChecked(event.target.checked)
                            }
                            disabled={reverting}
                          />
                          <span>{ui("确认永久删除这个未跟踪的新文件")}</span>
                        </label>
                      )}
                    </div>
                    <div className="diff-drawer-confirm-actions">
                      <button
                        type="button"
                        className="diff-drawer-button diff-drawer-button--ghost"
                        onClick={handleCancelRevert}
                        disabled={reverting}
                      >
                        {ui("取消")}{' '}</button>
                      <button
                        type="button"
                        className="diff-drawer-button diff-drawer-button--danger"
                        onClick={() => void handleConfirmRevert()}
                        disabled={!canConfirmRevert}
                      >
                        {reverting ? '正在回退…' : '确认回退'}
                      </button>
                    </div>
                  </div>
                )}

                {diffLines.length > 0 && !diff?.binary && <div className="diff-drawer-navigation">
                  <button type="button" className="diff-drawer-icon-button" onClick={() => handleHunk(hunkIndex - 1)}
                    disabled={hunkIndex <= 0} title={t('上一处变更', 'Previous change')} aria-label={t('上一处变更', 'Previous change')}><ChevronUp size={14} /></button>
                  <button type="button" className="diff-drawer-icon-button" onClick={() => handleHunk(hunkIndex + 1)}
                    disabled={hunkIndex + 1 >= hunkCount} title={t('下一处变更', 'Next change')} aria-label={t('下一处变更', 'Next change')}><ChevronDown size={14} /></button>
                  <span>{hunkIndex < 0 ? hunkCount : `${hunkIndex + 1} / ${hunkCount}`} {t('处变更', 'hunks')}</span>
                  <button type="button" className="diff-drawer-icon-button diff-wrap-button" aria-pressed={wrapLines}
                    onClick={() => setWrapLines((wrap) => !wrap)} title={t('自动换行', 'Wrap lines')} aria-label={t('自动换行', 'Wrap lines')}><WrapText size={15} /></button>
                </div>}
                {canPatch && <div className="hunk-actions">
                  <span>{selectedHunk<0?t('用箭头选择改动块','Select with arrows'):'#'+(selectedHunk+1)}</span>
                  <button type="button" disabled={selectedHunk<0||reverting} onClick={()=>void patch(fromIndex?'unstage':'stage')}>
                    {fromIndex?t('取消暂存','Unstage hunk'):t('暂存此块','Stage hunk')}</button>
                  {!fromIndex && <button type="button" disabled={selectedHunk<0||reverting} onClick={()=>void patch('discard')}>{t('丢弃此块','Discard hunk')}</button>}
                </div>}
                {comment && <div className="hunk-actions"><span>{comment.line}</span>
                  <input autoFocus placeholder={t('写下修改要求','Describe the change')} value={comment.note} maxLength={4000}
                    onChange={e=>setComment({...comment,note:e.target.value})}/>
                  <button type="button" disabled={!comment.note.trim()} onClick={()=>{
                    onComment?.([selectedFile.path+' · '+comment.line,'> '+comment.snippet.slice(0,300),comment.note.trim()].join('\n'));
                    setComment(undefined);
                  }}>{t('加入草稿','Add to draft')}</button>
                  <button type="button" onClick={()=>setComment(undefined)}>{t('取消','Cancel')}</button>
                </div>}
                <div ref={diffScrollRef} className="diff-drawer-diff-scroll">
                  {diffLoading ? (
                    <div className="diff-drawer-placeholder">{ui("正在加载 diff…")}</div>
                  ) : diffError ? (
                    <div className="diff-drawer-error">
                      <AlertTriangle size={14} />
                      <span>{ui("读取 diff 失败：")}{diffError}</span>
                    </div>
                  ) : diff?.error ? (
                    <div className="diff-drawer-error">
                      <AlertTriangle size={14} />
                      <span>{ui("读取 diff 失败：")}{diff.error}</span>
                    </div>
                  ) : diff?.binary ? (
                    <div className="diff-drawer-placeholder">
                      {ui("这是二进制文件，无法显示文本 diff。")}{' '}</div>
                  ) : !diff ? (
                    <div className="diff-drawer-placeholder">{ui("正在加载 diff…")}</div>
                  ) : diffLines.length === 0 ? (
                    <div className="diff-drawer-placeholder">
                      {scope === 'all' && selectedFile.staged && selectedFile.unstaged
                        ? t('相对最近提交没有净改动。可分别查看暂存和未暂存的差异。',
                          'There are no net changes against the last commit. View the staged and unstaged diffs separately.')
                        : ui("没有可显示的文本差异（可能仅权限或文件模式发生变化）。")}</div>
                  ) : (
                    <>
                      {diff.truncated && (
                        <div className="diff-drawer-feedback diff-drawer-feedback--warning">
                          <AlertTriangle size={13} />
                          <span>{ui("diff 过大，已截断显示。")}</span>
                        </div>
                      )}
                      <div className={`diff-drawer-diff-lines${wrapLines ? ' is-wrapped' : ''}`}>
                        {diffLines.map((line, index) => (
                          <div className={DIFF_LINE_CLASS[line.kind]} key={index}>
                            {([line.oldNumber,line.newNumber] as const).map((number,side)=>{
                              const label=side?t('新行 ','New line ')+number:t('旧行 ','Old line ')+number;
                              return number===undefined || !onComment ? <span key={side} className="diff-line-number" data-line={number}/> :
                                <button key={side} type="button" className="diff-line-number" data-line={number}
                                  aria-label={t('评论 ','Comment on ')+label} title={t('点击行号评论','Click to comment')}
                                  onClick={()=>setComment({line:label,snippet:line.text,note:''})}/>;
                            })}
                            <span className="diff-line-text">{line.text || '\u00a0'}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
          </main>
        </div>
      </section>
    </div>
  );
};
