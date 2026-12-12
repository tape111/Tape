import { execFile } from 'node:child_process';
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type {
  FileDiffResult,
  GitChangedFile,
  GitDiffScope,
  GitFileStatusKind,
  RevertFileResult,
  WorkspaceGitStatusSnapshot,
} from '../shared/types';
import { nowIso } from './fsjson';

const GIT_TIMEOUT_MS = 10000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const MAX_STATUS_FILES = 300;
const MAX_DIFF_BYTES = 64 * 1024;
const BINARY_SNIFF_BYTES = 8 * 1024;

const execFileAsync = promisify(execFile);

interface GitCommandResult {
  stdout: string;
  stderr: string;
}

interface GitRelativePath {
  absolutePath: string;
  relativePath: string;
}

interface PorcelainEntry {
  path: string;
  oldPath?: string;
  indexStatus: string;
  workTreeStatus: string;
}

interface NumstatEntry {
  additions: number;
  deletions: number;
  binary: boolean;
}

interface FileSlice {
  buffer: Buffer;
  bytesRead: number;
  fileSize: number;
  truncated: boolean;
}

function asText(value: string | Buffer): string {
  return typeof value === 'string' ? value : value.toString('utf8');
}

async function runGit(cwd: string, args: string[]): Promise<GitCommandResult> {
  const result = await execFileAsync('git', args, {
    cwd,
    encoding: 'utf8' as const,
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
  });
  return {
    stdout: asText(result.stdout),
    stderr: asText(result.stderr),
  };
}

async function tryGit(cwd: string, args: string[]): Promise<boolean> {
  try {
    await runGit(cwd, args);
    return true;
  } catch {
    return false;
  }
}

async function readGitStdout(cwd: string, args: string[]): Promise<string> {
  try {
    return (await runGit(cwd, args)).stdout;
  } catch {
    return '';
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function workspaceRootOrThrow(workspacePath: string): string {
  if (typeof workspacePath !== 'string' || workspacePath.trim().length === 0) {
    throw new Error('工作区路径不能为空。');
  }
  return resolve(workspacePath.trim());
}

function assertInsideWorkspace(workspaceRoot: string, absolutePath: string): void {
  const rel = relative(workspaceRoot, absolutePath);
  if (
    rel.length === 0 ||
    rel === '..' ||
    rel.startsWith(`..${sep}`) ||
    rel.startsWith('../') ||
    isAbsolute(rel)
  ) {
    throw new Error('路径不能超出工作区范围。');
  }
}

function isParentSegment(segment: string): boolean {
  // Windows ignores trailing dots/spaces, so `.. `, `...` and `.. .` may all
  // resolve like the parent component. Keep the two-dot parent core intact.
  let value = segment;
  while (value.length > 2 && (value.endsWith(' ') || value.endsWith('.'))) {
    value = value.slice(0, -1);
  }
  if (value === '..') return true;
  return value.replace(/ +$/g, '') === '..';
}

function isDotSegment(segment: string): boolean {
  return segment.replace(/ +$/g, '') === '.';
}

function isGitSegment(segment: string): boolean {
  let value = segment;
  while (value.length > 0 && (value.endsWith(' ') || value.endsWith('.'))) {
    value = value.slice(0, -1);
  }
  return value.toLowerCase() === '.git';
}

/**
 * Resolves a renderer-supplied relative path inside the workspace.
 *
 * This is deliberately lexical (matching `resolve(workspacePath)`), rejects
 * absolute/drive-relative paths, any `..` segment, and any `.git` segment, and
 * finally verifies that the resolved path is still under the workspace root.
 */
function resolveWorkspaceRelativePath(workspaceRoot: string, relPath: string): GitRelativePath {
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    throw new Error('路径不能为空。');
  }

  const raw = relPath.trim();
  if (raw.includes('\u0000')) {
    throw new Error('路径不能包含空字符。');
  }
  if (isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || /^[\\/]{2}/.test(raw)) {
    throw new Error('路径必须是工作区内的相对路径。');
  }

  const unified = raw.replace(/\\/g, '/');
  if (unified.startsWith('/')) {
    throw new Error('路径必须是工作区内的相对路径。');
  }
  const rawSegments = unified.split('/');
  if (rawSegments.some((segment) => segment.includes(':'))) {
    throw new Error('路径必须是工作区内的相对路径。');
  }
  if (rawSegments.some((segment) => isParentSegment(segment))) {
    throw new Error('路径不能包含上级目录引用（..）。');
  }
  if (rawSegments.some((segment) => isGitSegment(segment))) {
    throw new Error('路径不能指向 .git 目录。');
  }

  const segments = rawSegments.filter(
    (segment) => segment.length > 0 && !isDotSegment(segment),
  );
  if (segments.length === 0) {
    throw new Error('路径不能为空。');
  }
  if (segments.some((segment) => isGitSegment(segment))) {
    throw new Error('路径不能指向 .git 目录。');
  }

  const relativePath = segments.join('/');
  const absolutePath = resolve(workspaceRoot, ...segments);
  assertInsideWorkspace(workspaceRoot, absolutePath);

  return { absolutePath, relativePath };
}

function emptySnapshot(workspacePath: string, error?: string): WorkspaceGitStatusSnapshot {
  return {
    workspacePath,
    isGitRepo: false,
    clean: true,
    files: [],
    totalAdditions: 0,
    totalDeletions: 0,
    ...(error ? { error } : {}),
    refreshedAt: nowIso(),
  };
}

async function isInsideWorkTree(cwd: string): Promise<boolean> {
  try {
    const { stdout } = await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
    return stdout.trim() === 'true';
  } catch {
    return false;
  }
}

async function hasHeadCommit(cwd: string): Promise<boolean> {
  return tryGit(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']);
}

async function readRepoPrefix(cwd: string): Promise<string> {
  const stdout = await readGitStdout(cwd, ['rev-parse', '--show-prefix']);
  return stdout.replace(/[\r\n]+$/, '').replace(/\\/g, '/');
}

async function readBranch(cwd: string): Promise<string | undefined> {
  try {
    const branch = (await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
    if (branch.length > 0 && branch !== 'HEAD') return branch;
  } catch {
    // Unborn HEAD: fall through to symbolic-ref.
  }

  try {
    const branch = (await runGit(cwd, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim();
    return branch.length > 0 ? branch : undefined;
  } catch {
    return undefined;
  }
}

async function readHeadSha(cwd: string): Promise<string | undefined> {
  try {
    const sha = (await runGit(cwd, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
    return sha.length > 0 ? sha : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parses `git status --porcelain=v1 -z -uall` output. In `-z` mode a rename
 * record is `XY <new-path>\0<old-path>\0`, so the second token is consumed
 * instead of being mistaken for the next record.
 */
function parsePorcelain(stdout: string): PorcelainEntry[] {
  const tokens = stdout.split('\0');
  const entries: PorcelainEntry[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (token.length < 3) continue;

    const indexStatus = token.charAt(0);
    const workTreeStatus = token.charAt(1);
    const path = token.slice(3);
    if (path.length === 0) continue;

    let oldPath: string | undefined;
    if (
      indexStatus === 'R' ||
      indexStatus === 'C' ||
      workTreeStatus === 'R' ||
      workTreeStatus === 'C'
    ) {
      const next = tokens[index + 1];
      if (next !== undefined) {
        oldPath = next;
        index += 1;
      }
    }

    entries.push({ path, oldPath, indexStatus, workTreeStatus });
  }

  return entries;
}

function statusKind(entry: PorcelainEntry): GitFileStatusKind {
  const { indexStatus, workTreeStatus } = entry;
  if (indexStatus === '?' && workTreeStatus === '?') return 'untracked';
  if (indexStatus === 'R' || workTreeStatus === 'R') return 'renamed';
  if (indexStatus === 'C' || workTreeStatus === 'C') return 'added';
  if (indexStatus === 'A' || workTreeStatus === 'A') return 'added';
  if (indexStatus === 'D' || workTreeStatus === 'D') return 'deleted';
  return 'modified';
}

function isStaged(entry: PorcelainEntry): boolean {
  const { indexStatus, workTreeStatus } = entry;
  if (indexStatus === ' ' || indexStatus === '?' || indexStatus === '!') return false;
  if (indexStatus === 'U' || workTreeStatus === 'U') return false;
  if (indexStatus === 'A' && workTreeStatus === 'A') return false;
  if (indexStatus === 'D' && workTreeStatus === 'D') return false;
  return true;
}

function stripRepoPrefix(repoPath: string, prefix: string): string | null {
  if (prefix.length === 0) return repoPath;
  const normalizedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`;
  if (!repoPath.startsWith(normalizedPrefix)) return null;
  const value = repoPath.slice(normalizedPrefix.length);
  return value.length > 0 ? value : null;
}

function numstatDestination(rawPath: string): string {
  const braceMatch = /^(.*)\{([^{}]*) => ([^{}]*)\}(.*)$/.exec(rawPath);
  if (braceMatch) {
    return `${braceMatch[1] ?? ''}${braceMatch[3] ?? ''}${braceMatch[4] ?? ''}`;
  }
  const arrowIndex = rawPath.lastIndexOf(' => ');
  if (arrowIndex >= 0) return rawPath.slice(arrowIndex + 4);
  return rawPath;
}

function parseCount(value: string): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Parses `git diff --numstat`. Rename records use either `old => new` or the
 * brace form `dir/{old => new}.ts`; both the raw display path and the
 * destination path are indexed so the destination can be joined to status.
 */
function parseNumstat(stdout: string): Map<string, NumstatEntry> {
  const entries = new Map<string, NumstatEntry>();

  for (const line of stdout.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const firstTab = line.indexOf('\t');
    if (firstTab < 0) continue;
    const secondTab = line.indexOf('\t', firstTab + 1);
    if (secondTab < 0) continue;

    const additionsRaw = line.slice(0, firstTab);
    const deletionsRaw = line.slice(firstTab + 1, secondTab);
    const rawPath = line.slice(secondTab + 1);
    if (rawPath.length === 0) continue;

    const binary = additionsRaw === '-' && deletionsRaw === '-';
    const entry: NumstatEntry = {
      additions: binary ? 0 : parseCount(additionsRaw),
      deletions: binary ? 0 : parseCount(deletionsRaw),
      binary,
    };
    entries.set(rawPath, entry);

    const destination = numstatDestination(rawPath);
    if (destination !== rawPath) entries.set(destination, entry);
  }

  return entries;
}

function scopeNumstat(source: Map<string, NumstatEntry>, prefix: string): Map<string, NumstatEntry> {
  if (prefix.length === 0) return source;
  const scoped = new Map<string, NumstatEntry>();
  for (const [repoPath, entry] of source) {
    const workspacePath = stripRepoPrefix(repoPath, prefix);
    if (workspacePath) scoped.set(workspacePath, entry);
  }
  return scoped;
}

function compareText(left: string, right: string): number {
  const leftLower = left.toLowerCase();
  const rightLower = right.toLowerCase();
  if (leftLower < rightLower) return -1;
  if (leftLower > rightLower) return 1;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export async function getWorkspaceGitStatus(workspacePath: string): Promise<WorkspaceGitStatusSnapshot> {
  const rawWorkspace = typeof workspacePath === 'string' ? workspacePath.trim() : '';
  if (rawWorkspace.length === 0) {
    return emptySnapshot('', '工作区路径不能为空。');
  }

  const root = resolve(rawWorkspace);
  let directoryExists = false;
  try {
    directoryExists = statSync(root).isDirectory();
  } catch {
    directoryExists = false;
  }
  if (!directoryExists) {
    return emptySnapshot(root, '工作区路径不存在或不是目录。');
  }

  if (!(await isInsideWorkTree(root))) {
    return emptySnapshot(root);
  }

  try {
    const [prefix, branch, headSha, statusOutput, unstagedOutput, stagedOutput] = await Promise.all([
      readRepoPrefix(root),
      readBranch(root),
      readHeadSha(root),
      runGit(root, ['status', '--porcelain=v1', '-z', '-uall']).then((result) => result.stdout),
      readGitStdout(root, [
        '-c',
        'core.quotePath=false',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-relative',
        '--numstat',
      ]),
      readGitStdout(root, [
        '-c',
        'core.quotePath=false',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-relative',
        '--cached',
        '--numstat',
      ]),
    ]);

    const unstagedStats = scopeNumstat(parseNumstat(unstagedOutput), prefix);
    const stagedStats = scopeNumstat(parseNumstat(stagedOutput), prefix);
    const changed = new Map<string, GitChangedFile>();

    for (const entry of parsePorcelain(statusOutput)) {
      const path = stripRepoPrefix(entry.path, prefix);
      if (!path) continue;

      const unstaged = unstagedStats.get(path);
      const staged = stagedStats.get(path);
      const additions = (unstaged?.additions ?? 0) + (staged?.additions ?? 0);
      const deletions = (unstaged?.deletions ?? 0) + (staged?.deletions ?? 0);
      const binary = unstaged?.binary === true || staged?.binary === true;
      const hasUnstaged = entry.workTreeStatus !== ' ';
      const existing = changed.get(path);

      if (existing) {
        existing.additions += additions;
        existing.deletions += deletions;
        existing.staged = existing.staged || isStaged(entry);
        existing.unstaged = existing.unstaged || hasUnstaged;
        if (binary) existing.binary = true;
        continue;
      }

      changed.set(path, {
        path,
        status: statusKind(entry),
        staged: isStaged(entry),
        unstaged: hasUnstaged,
        additions,
        deletions,
        ...(binary ? { binary: true } : {}),
      });
    }

    const files = [...changed.values()].sort((left, right) => compareText(left.path, right.path));
    const totalAdditions = files.reduce((sum, file) => sum + file.additions, 0);
    const totalDeletions = files.reduce((sum, file) => sum + file.deletions, 0);

    return {
      workspacePath: root,
      isGitRepo: true,
      ...(branch ? { branch } : {}),
      ...(headSha ? { headSha } : {}),
      clean: files.length === 0,
      files: files.slice(0, MAX_STATUS_FILES),
      totalAdditions,
      totalDeletions,
      refreshedAt: nowIso(),
    };
  } catch (error) {
    return {
      ...emptySnapshot(root),
      isGitRepo: true,
      error: `读取 Git 状态失败：${errorMessage(error)}`,
    };
  }
}

function readFileSlice(filePath: string, maxBytes: number): FileSlice {
  const descriptor = openSync(filePath, 'r');
  try {
    const stats = fstatSync(descriptor);
    const buffer = Buffer.alloc(maxBytes);
    let bytesRead = 0;
    while (bytesRead < maxBytes) {
      const chunkSize = readSync(
        descriptor,
        buffer,
        bytesRead,
        maxBytes - bytesRead,
        bytesRead,
      );
      if (chunkSize <= 0) break;
      bytesRead += chunkSize;
    }
    return {
      buffer,
      bytesRead,
      fileSize: stats.size,
      truncated: stats.size > bytesRead,
    };
  } finally {
    closeSync(descriptor);
  }
}

function hasBinaryMarker(buffer: Buffer, bytesRead: number): boolean {
  const sniffLength = Math.min(bytesRead, BINARY_SNIFF_BYTES);
  for (let index = 0; index < sniffLength; index += 1) {
    if (buffer[index] === 0) return true;
  }
  return false;
}

function buildUntrackedDiff(relativePath: string, content: string): string {
  const lines = content.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const header = `--- /dev/null\n+++ b/${relativePath}`;
  if (lines.length === 0) return `${header}\n`;
  return `${header}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}\n`;
}

function clipUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return { text, truncated: false };
  return {
    text: buffer.subarray(0, maxBytes).toString('utf8'),
    truncated: true,
  };
}

export async function getFileDiff(workspacePath: string, relPath: string, scope: GitDiffScope = 'all'): Promise<FileDiffResult> {
  const root = workspaceRootOrThrow(workspacePath);
  const target = resolveWorkspaceRelativePath(root, relPath);

  const failure = (status: GitFileStatusKind, error: string): FileDiffResult => ({
    workspacePath: root,
    path: target.relativePath,
    status,
    diff: '',
    truncated: false,
    error,
  });

  let directoryExists = false;
  try {
    directoryExists = statSync(root).isDirectory();
  } catch {
    directoryExists = false;
  }
  if (!directoryExists) return failure('modified', '工作区路径不存在或不是目录。');
  if (!(await isInsideWorkTree(root))) return failure('modified', '当前工作区不是 Git 仓库。');

  const prefix = await readRepoPrefix(root);
  let statusEntry: PorcelainEntry | undefined;
  try {
    const { stdout } = await runGit(root, [
      '--literal-pathspecs',
      'status',
      '--porcelain=v1',
      '-z',
      '-uall',
      '--',
      target.relativePath,
    ]);
    statusEntry = parsePorcelain(stdout).find(
      (entry) => stripRepoPrefix(entry.path, prefix) === target.relativePath,
    );
  } catch (error) {
    return failure('modified', `读取文件状态失败：${errorMessage(error)}`);
  }

  let absoluteExists = false;
  let absoluteIsFile = false;
  try {
    const stats = lstatSync(target.absolutePath);
    absoluteExists = true;
    absoluteIsFile = stats.isFile();
  } catch {
    absoluteExists = false;
  }

  if (absoluteExists && !absoluteIsFile) {
    return failure(statusEntry ? statusKind(statusEntry) : 'modified', '目标路径不是文件。');
  }

  if (!absoluteExists && !statusEntry) {
    return failure('deleted', `文件不存在：${target.relativePath}`);
  }

  if (statusEntry && statusKind(statusEntry) === 'untracked') {
    if (scope === 'staged') return {
      workspacePath: root, path: target.relativePath, status: 'untracked', diff: '', truncated: false,
    };
    let slice: FileSlice;
    try {
      slice = readFileSlice(target.absolutePath, MAX_DIFF_BYTES);
    } catch (error) {
      return failure('untracked', `读取未跟踪文件失败：${errorMessage(error)}`);
    }

    const binary = hasBinaryMarker(slice.buffer, slice.bytesRead);
    if (binary) {
      return {
        workspacePath: root,
        path: target.relativePath,
        status: 'untracked',
        diff: `--- /dev/null\n+++ b/${target.relativePath}\nBinary file (${slice.fileSize} bytes) not shown.\n`,
        truncated: slice.truncated,
        binary: true,
      };
    }

    const content = slice.buffer.toString('utf8', 0, slice.bytesRead);
    return {
      workspacePath: root,
      path: target.relativePath,
      status: 'untracked',
      diff: buildUntrackedDiff(target.relativePath, content),
      truncated: slice.truncated,
    };
  }

  let diff = '';
  try {
    const readDiff = (revisions: string[]) => runGit(root, [
      '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', ...revisions, '--', target.relativePath,
    ]).then((result) => result.stdout);
    if (scope === 'staged') diff = await readDiff(['--cached']);
    else if (scope === 'unstaged') diff = await readDiff([]);
    else if (await hasHeadCommit(root)) diff = await readDiff(['HEAD']);
    else diff = (await Promise.all([readDiff(['--cached']), readDiff([])])).join('');
  } catch (error) {
    return failure(
      statusEntry ? statusKind(statusEntry) : 'modified',
      `读取文件差异失败：${errorMessage(error)}`,
    );
  }

  const clipped = clipUtf8(diff, MAX_DIFF_BYTES);
  const binary = /^Binary files .* differ$/m.test(diff) || diff.includes('GIT binary patch');

  return {
    workspacePath: root,
    path: target.relativePath,
    status: statusEntry ? statusKind(statusEntry) : 'modified',
    diff: clipped.text,
    truncated: clipped.truncated,
    ...(binary ? { binary: true } : {}),
  };
}

async function isTrackedInHead(cwd: string, relativePath: string): Promise<boolean> {
  if (!(await hasHeadCommit(cwd))) return false;
  // `HEAD:<path>` is always repository-root-relative, unlike command
  // pathspecs, which are resolved from the workspace cwd.
  const prefix = await readRepoPrefix(cwd);
  return tryGit(cwd, ['cat-file', '-e', `HEAD:${prefix}${relativePath}`]);
}

async function hasStagedChanges(cwd: string, relativePath: string): Promise<boolean> {
  const stdout = await readGitStdout(cwd, [
    '--literal-pathspecs',
    'diff',
    '--cached',
    '--name-only',
    '-z',
    '--',
    relativePath,
  ]);
  return stdout.length > 0;
}

export async function revertWorkspaceFile(
  workspacePath: string,
  relPath: string,
  opts?: { allowDeleteUntracked?: boolean },
): Promise<RevertFileResult> {
  const root = workspaceRootOrThrow(workspacePath);
  const target = resolveWorkspaceRelativePath(root, relPath);

  const failure = (error: string): RevertFileResult => ({
    ok: false,
    path: target.relativePath,
    error,
  });

  let directoryExists = false;
  try {
    directoryExists = statSync(root).isDirectory();
  } catch {
    directoryExists = false;
  }
  if (!directoryExists) return failure('工作区路径不存在或不是目录。');
  if (!(await isInsideWorkTree(root))) return failure('当前工作区不是 Git 仓库。');

  if (!(await isTrackedInHead(root, target.relativePath))) {
    if (opts?.allowDeleteUntracked !== true) {
      return failure('该文件为未跟踪的新建文件，请勾选确认删除新文件后再回退。');
    }

    if (await hasStagedChanges(root, target.relativePath)) {
      await tryGit(root, ['--literal-pathspecs', 'reset', 'HEAD', '--', target.relativePath]);
    }

    try {
      assertInsideWorkspace(root, target.absolutePath);
      const stats = lstatSync(target.absolutePath);
      if (stats.isDirectory()) {
        return failure('目标路径是目录，无法作为文件删除。');
      }
      unlinkSync(target.absolutePath);
      return { ok: true, path: target.relativePath, action: 'deleted_untracked' };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return failure('文件不存在，无需删除。');
      return failure(`删除未跟踪文件失败：${errorMessage(error)}`);
    }
  }

  const staged = await hasStagedChanges(root, target.relativePath);
  // A no-op for an unstaged file, but guarantees `checkout --` reads HEAD rather
  // than a stale staged blob if detection or a previous reset raced.
  await tryGit(root, ['--literal-pathspecs', 'reset', 'HEAD', '--', target.relativePath]);

  try {
    await runGit(root, ['--literal-pathspecs', 'checkout', '--', target.relativePath]);
  } catch (error) {
    return failure(`回退文件失败：${errorMessage(error)}`);
  }

  return {
    ok: true,
    path: target.relativePath,
    action: staged ? 'unstage_and_checkout' : 'checkout',
  };
}
