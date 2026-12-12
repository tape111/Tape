import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { splitFileTarget } from '../shared/file-target';
import type { FilePreviewEntry, FilePreviewKind, FilePreviewResult } from '../shared/types';

const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8 * 1024;
const MAX_DIR_ENTRIES = 120;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

const CODE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.css',
  '.scss',
  '.less',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.cmd',
  '.bat',
  '.yml',
  '.yaml',
  '.toml',
  '.xml',
  '.sql',
  '.graphql',
  '.vue',
  '.svelte',
]);

export interface ParsedFileTarget {
  path: string;
  lineStart?: number;
  lineEnd?: number;
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function resolveLocalPath(path: string, workspacePath?: string): string {
  const local = path.replace(/^\/(?=[a-zA-Z]:[\\/])/, '');
  return isAbsolute(local) ? resolve(local) : resolve(workspacePath?.trim() || '.', local);
}

/**
 * Parses a Markdown href or raw filesystem path into a normalized local path
 * plus optional 1-based line range (`#L10-L25`, `#L10`, `:10-25`, `:10`).
 */
export function parseFileTarget(
  rawTarget: string,
  workspacePath?: string,
): ParsedFileTarget | null {
  if (typeof rawTarget !== 'string') return null;
  const target = rawTarget.trim();
  if (!target || /^(?:https?:\/\/|mailto:)/i.test(target)) return null;

  let lineStart: number | undefined;
  let lineEnd: number | undefined;

  const { path, lineFragment: hashMatch } = splitFileTarget(target);
  if (hashMatch) {
    if (!/^file:\/\//i.test(target)) {
      // A native filename can itself end in #L12. An explicit file URL uses #L12 as an anchor.
      const literalPath = resolveLocalPath(target, workspacePath);
      if (existsSync(literalPath)) return { path: literalPath };
    }
    lineStart = Math.max(1, Number(hashMatch[1]));
    if (hashMatch[2]) lineEnd = Math.max(lineStart, Number(hashMatch[2]));
  }

  let cleaned = safeDecodeUri(path.replace(/^file:\/\//i, ''));

  // Strip trailing :line or :line-end (avoid eating Windows drive C:)
  const colonMatch = cleaned.match(/:(\d+)(?:-(\d+))?$/);
  if (colonMatch && colonMatch.index !== undefined && colonMatch.index > 1) {
    if (lineStart === undefined) {
      lineStart = Math.max(1, Number(colonMatch[1]));
      if (colonMatch[2]) lineEnd = Math.max(lineStart, Number(colonMatch[2]));
    }
    cleaned = cleaned.slice(0, colonMatch.index);
  }

  cleaned = cleaned.trim();
  if (!cleaned) return null;

  return {
    path: resolveLocalPath(cleaned, workspacePath),
    ...(lineStart !== undefined ? { lineStart } : {}),
    ...(lineEnd !== undefined ? { lineEnd } : {}),
  };
}

function readBoundedBuffer(filePath: string, maxBytes: number): {
  buffer: Buffer;
  sizeBytes: number;
  truncated: boolean;
} {
  const fd = openSync(filePath, 'r');
  try {
    const stat = fstatSync(fd);
    const sizeBytes = stat.size;
    const toRead = Math.min(sizeBytes, maxBytes);
    const buffer = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const read = readSync(fd, buffer, offset, toRead - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    return {
      buffer: offset === toRead ? buffer : buffer.subarray(0, offset),
      sizeBytes,
      truncated: sizeBytes > maxBytes,
    };
  } finally {
    closeSync(fd);
  }
}

function hasBinaryBytes(buf: Buffer): boolean {
  const limit = Math.min(buf.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function isWorkspaceChild(root: string, target: string): boolean {
  const child = relative(root, target);
  return Boolean(child) && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep);
}

function parseWorkspaceImageTarget(rawTarget: string, workspacePath?: string): ParsedFileTarget | null {
  if (!workspacePath || !isAbsolute(workspacePath)) return null;
  const source = rawTarget.trim();
  if (/^(?:[\\/]{2}|file:\/\/[^/])/i.test(source)) return null;
  const parsed = parseFileTarget(splitFileTarget(source).path, workspacePath);
  if (!parsed || !isWorkspaceChild(workspacePath, parsed.path) ||
      !Object.hasOwn(IMAGE_MIME_BY_EXT, extname(parsed.path).toLowerCase())) return null;
  try {
    const root = realpathSync.native(workspacePath);
    const path = realpathSync.native(parsed.path);
    return isWorkspaceChild(root, path) && Object.hasOwn(IMAGE_MIME_BY_EXT, extname(path).toLowerCase()) &&
      statSync(path).isFile() ? { path } : null;
  } catch {
    return null;
  }
}

export function readFilePreview(
  rawTarget: string,
  opts?: { workspacePath?: string; workspaceImageOnly?: boolean },
): FilePreviewResult {
  const parsed = opts?.workspaceImageOnly === true
    ? parseWorkspaceImageTarget(rawTarget, opts.workspacePath)
    : parseFileTarget(rawTarget, opts?.workspacePath);
  if (!parsed) {
    return {
      ok: false,
      path: rawTarget,
      name: rawTarget,
      ext: '',
      kind: 'missing',
      error: '无法解析目标文件路径。',
    };
  }

  const targetPath = parsed.path;
  const name = basename(targetPath) || targetPath;
  const ext = extname(targetPath).toLowerCase();

  if (!existsSync(targetPath)) {
    return {
      ok: false,
      path: targetPath,
      name,
      ext,
      kind: 'missing',
      lineStart: parsed.lineStart,
      lineEnd: parsed.lineEnd,
      error: '文件或目录不存在（可能已被移动或删除）。',
    };
  }

  try {
    const stat = statSync(targetPath);

    if (stat.isDirectory()) {
      const rawEntries = readdirSync(targetPath, { withFileTypes: true });
      const entries: FilePreviewEntry[] = rawEntries
        .map((entry) => ({
          name: entry.name,
          isDir: entry.isDirectory(),
          path: join(targetPath, entry.name),
        }))
        .sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        })
        .slice(0, MAX_DIR_ENTRIES);

      return {
        ok: true,
        path: targetPath,
        name,
        ext: '',
        kind: 'directory',
        entries,
        truncated: rawEntries.length > MAX_DIR_ENTRIES,
      };
    }

    const sizeBytes = stat.size;

    // Raster images -> base64 dataUrl
    const imageMime = IMAGE_MIME_BY_EXT[ext];
    if (imageMime) {
      if (sizeBytes > MAX_IMAGE_BYTES) {
        return {
          ok: false,
          path: targetPath,
          name,
          ext,
          kind: 'image',
          sizeBytes,
          error: '图片超过 15 MB 预览上限，请使用外部应用打开查看。',
        };
      }
      const raw = readFileSync(targetPath);
      return {
        ok: true,
        path: targetPath,
        name,
        ext,
        kind: 'image',
        sizeBytes,
        dataUrl: `data:${imageMime};base64,${raw.toString('base64')}`,
      };
    }

    // SVG -> both visual dataUrl and text source
    if (ext === '.svg') {
      const { buffer, truncated } = readBoundedBuffer(targetPath, MAX_TEXT_BYTES);
      const content = buffer.toString('utf8');
      const fullBuf = sizeBytes <= MAX_IMAGE_BYTES ? readFileSync(targetPath) : buffer;
      return {
        ok: true,
        path: targetPath,
        name,
        ext,
        kind: 'svg',
        sizeBytes,
        content,
        dataUrl: `data:image/svg+xml;base64,${fullBuf.toString('base64')}`,
        truncated,
        lineStart: parsed.lineStart,
        lineEnd: parsed.lineEnd,
      };
    }

    // Text / HTML / Markdown / Code / Binary fallback
    const { buffer, truncated } = readBoundedBuffer(targetPath, MAX_TEXT_BYTES);
    if (hasBinaryBytes(buffer)) {
      return {
        ok: true,
        path: targetPath,
        name,
        ext,
        kind: 'binary',
        sizeBytes,
      };
    }

    const content = buffer.toString('utf8');
    let kind: FilePreviewKind = 'text';
    if (ext === '.html' || ext === '.htm') kind = 'html';
    else if (ext === '.md' || ext === '.mdx') kind = 'markdown';
    else if (CODE_EXTS.has(ext)) kind = 'code';

    return {
      ok: true,
      path: targetPath,
      name,
      ext,
      kind,
      sizeBytes,
      content,
      truncated,
      lineStart: parsed.lineStart,
      lineEnd: parsed.lineEnd,
    };
  } catch (error) {
    return {
      ok: false,
      path: targetPath,
      name,
      ext,
      kind: 'missing',
      error: `读取文件失败：${(error as Error).message}`,
    };
  }
}
