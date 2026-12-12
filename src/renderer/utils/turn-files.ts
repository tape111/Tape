import { artifactKind, CODEX_IMAGE_GENERATION, type ArtifactKind } from '../../shared/artifact-kind';
import type { ChatMessage, ToolEventItem } from '../../shared/types';

export interface TurnArtifact {
  target: string;
  kind: ArtifactKind;
  name: string;
  remote?: boolean;
  confirmed: boolean;
}

export interface EditedFile {
  path: string;
  created: boolean;
}

const MAX_LINK_CARDS = 10;
const WEB_LABEL = /网站|网页|在线预览|在线演示|已部署|部署地址|^预览$|^演示$|\b(?:website|web app|live (?:preview|demo|site)|deployed (?:app|site|website)|deployment url)\b/i;
const MARKDOWN_LINK = /!?\[([^\]\r\n]{0,160})\]\(\s*(?:<([^<>\r\n]+)>|((?:[^\s()\\]|\\[() ]|\([^()\r\n]*\))+))(?:\s+"[^"\r\n]*")?\s*\)/g;

export function fileName(target: string): string {
  return target.split(/[\\/]/).at(-1) || target;
}

function previewLink(label: string, href: string): Omit<TurnArtifact, 'confirmed'> | undefined {
  if (/^https?:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      if (url.username || url.password) return;
      const kind = artifactKind(url.pathname);
      const webRoute = !/\.[a-z0-9]+$/i.test(url.pathname) || /\.(?:aspx?|php)$/i.test(url.pathname);
      if (kind === 'website' || (!kind && webRoute && WEB_LABEL.test(label))) {
        return { target: url.href, kind: 'website', name: label.trim() || url.hostname, remote: true };
      }
      if (kind === 'image') return { target: url.href, kind, name: fileName(url.pathname), remote: true };
    } catch {
      // A malformed URL cannot open a preview.
    }
    return;
  }

  const unescaped = href.replace(/\\([() ])/g, '$1');
  let target = unescaped;
  try { target = decodeURI(unescaped); } catch { /* Literal percent signs are valid in file names. */ }
  if (/^(?:\\\\|\/\/)|[\x00-\x1f]/.test(target)) return;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^(?:[a-z]:[\\/]|file:\/\/\/)/i.test(target)) return;
  const kind = artifactKind(target);
  if (kind) return { target, kind, name: fileName(target) };
}

function pathKey(target: string): string {
  const normalized = target.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^file:\/\/\/(?=[a-z]:)/i, '');
  return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function collectTurnFiles(message: ChatMessage, text = message.text, workspacePath?: string) {
  const edits = new Map<string, EditedFile>();
  const artifacts = new Map<string, TurnArtifact>();
  function addArtifact(artifact: TurnArtifact) {
    const root = workspacePath && pathKey(workspacePath).replace(/\/$/, '');
    const path = artifact.remote ? artifact.target : pathKey(artifact.target);
    const key = !artifact.remote && root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
    if (!artifacts.has(key)) artifacts.set(key, artifact);
  }

  for (const entry of message.approvals ?? []) {
    if (entry.decision === 'deny' || !entry.outcome) continue;
    if (entry.kind === 'workspace_write') {
      for (const path of entry.outcome.paths) {
        const key = pathKey(path);
        const created = Boolean(edits.get(key)?.created || entry.outcome.createdPaths?.includes(path));
        edits.set(key, { path, created });
        const kind = artifactKind(path);
        if (kind) addArtifact({ target: path, name: fileName(path), kind, confirmed: true });
      }
    } else if (entry.kind === 'command_exec' && entry.outcome.status === 'applied') {
      for (const path of entry.outcome.artifactPaths ?? []) {
        const kind = artifactKind(path);
        if (kind) addArtifact({ target: path, name: fileName(path), kind, confirmed: true });
      }
    }
  }

  function addGeneratedImages(agent: ChatMessage['agent'], tools?: ToolEventItem[]) {
    if (agent !== 'codex') return;
    for (const tool of tools ?? []) {
      if (tool.label !== CODEX_IMAGE_GENERATION || tool.status !== 'done') continue;
      for (const path of tool.filePaths ?? []) {
        if (artifactKind(path) === 'image') addArtifact({ target: path, name: fileName(path), kind: 'image', confirmed: true });
      }
    }
  }

  if (!message.sourceUntrusted) {
    for (const track of [message, ...(message.subtasks ?? []), ...(message.councilEntries ?? [])]) {
      addGeneratedImages(track.agent, track.toolEvents);
      addGeneratedImages(track.agent, track.blocks?.flatMap((block) => block.tool ? [block.tool] : []));
    }
  }

  // A preview suggestion in the reply requires an explicit link outside code.
  if (!message.sourceUntrusted && (message.status === 'completed' || !message.status)) {
    const prose = text.replace(/^[ \t]*([`~]{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, '')
      .replace(/`+[^`\n]*`+/g, '');
    for (const [, label, angled, bare] of prose.matchAll(MARKDOWN_LINK)) {
      if (artifacts.size >= MAX_LINK_CARDS) break;
      const artifact = previewLink(label, angled ?? bare);
      if (artifact) addArtifact({ ...artifact, confirmed: false });
    }
  }
  return { edits: [...edits.values()], artifacts: [...artifacts.values()].slice(0, MAX_LINK_CARDS) };
}
