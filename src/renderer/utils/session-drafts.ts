import { AGENT_IDS } from '../../shared/agents';
import type {
  AgentId,
  ComposerAttachment,
  SessionReferenceRef,
  WorkspaceFileEntry,
} from '../../shared/types';

export interface SessionDraftReply {
  messageId: string;
  author: string;
  agent?: AgentId;
  excerpt: string;
}

export interface SessionDraftHandoff {
  agent: AgentId;
  label: string;
  context: string;
}

export interface SessionDraft {
  text: string;
  attachedFiles: WorkspaceFileEntry[];
  referencedSessions: SessionReferenceRef[];
  attachments: ComposerAttachment[];
  replyTo?: SessionDraftReply;
  handoff?: SessionDraftHandoff;
  updatedAt: number;
}

export const EMPTY_SESSION_DRAFT: SessionDraft = {
  text: '',
  attachedFiles: [],
  referencedSessions: [],
  attachments: [],
  updatedAt: 0,
};

export const SESSION_DRAFTS_STORAGE_KEY = 'tape.sessionDrafts.v1';

/** Keep localStorage comfortably below the usual 5 MB origin quota. */
const MAX_STORED_SESSIONS = 50;
const MAX_PREVIEW_LENGTH = 28;


const ATTACHMENT_KINDS: readonly ComposerAttachment['kind'][] = [
  'image',
  'file',
  'folder',
  'git-diff',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && (AGENT_IDS as readonly string[]).includes(value);
}

function isAttachmentKind(value: unknown): value is ComposerAttachment['kind'] {
  return typeof value === 'string' && (ATTACHMENT_KINDS as readonly string[]).includes(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseWorkspaceFile(raw: unknown): WorkspaceFileEntry | null {
  if (!isRecord(raw)) return null;
  const path = nonEmptyString(raw.path);
  const name = nonEmptyString(raw.name);
  if (path === null || name === null) return null;
  return { path, name, isDir: raw.isDir === true };
}

function parseSessionReference(raw: unknown): SessionReferenceRef | null {
  if (!isRecord(raw)) return null;
  const sessionId = nonEmptyString(raw.sessionId);
  const title = nonEmptyString(raw.title);
  if (sessionId === null || title === null) return null;
  const workspacePath = optionalString(raw.workspacePath);
  return workspacePath === undefined ? { sessionId, title } : { sessionId, title, workspacePath };
}

function parseAttachment(raw: unknown): ComposerAttachment | null {
  if (!isRecord(raw)) return null;
  const id = nonEmptyString(raw.id);
  const name = nonEmptyString(raw.name);
  const path = nonEmptyString(raw.path);
  const kind = raw.kind;
  if (id === null || name === null || path === null || !isAttachmentKind(kind)) return null;

  const attachment: ComposerAttachment = { id, kind, name, path };
  const mimeType = optionalString(raw.mimeType);
  const sizeBytes = optionalFiniteNumber(raw.sizeBytes);
  const previewDataUrl = optionalString(raw.previewDataUrl);
  const excerpt = optionalString(raw.excerpt);
  if (mimeType !== undefined) attachment.mimeType = mimeType;
  if (sizeBytes !== undefined) attachment.sizeBytes = sizeBytes;
  if (previewDataUrl !== undefined) attachment.previewDataUrl = previewDataUrl;
  if (excerpt !== undefined) attachment.excerpt = excerpt;
  return attachment;
}

function parseReply(raw: unknown): SessionDraftReply | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) return null;
  const messageId = nonEmptyString(raw.messageId);
  const author = nonEmptyString(raw.author);
  const excerpt = nonEmptyString(raw.excerpt);
  if (messageId === null || author === null || excerpt === null) return null;

  const reply: SessionDraftReply = { messageId, author, excerpt };
  const agent = raw.agent;
  if (isAgentId(agent)) reply.agent = agent;
  return reply;
}

/** Parse one unknown array field; `null` means the field exists but is not an array. */
function parseArray<T>(value: unknown, parseItem: (item: unknown) => T | null): T[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const items: T[] = [];
  for (const item of value) {
    const parsed = parseItem(item);
    if (parsed) items.push(parsed);
  }
  return items;
}

function parseDraft(raw: unknown): SessionDraft | null {
  if (!isRecord(raw)) return null;

  if (raw.text !== undefined && typeof raw.text !== 'string') return null;
  const text = typeof raw.text === 'string' ? raw.text : '';

  const attachedFiles = parseArray(raw.attachedFiles, parseWorkspaceFile);
  const referencedSessions = parseArray(raw.referencedSessions, parseSessionReference);
  const attachments = parseArray(raw.attachments, parseAttachment);
  if (attachedFiles === null || referencedSessions === null || attachments === null) return null;

  const replyTo = parseReply(raw.replyTo);
  if (replyTo === null) return null;
  const handoff = raw.handoff;

  let updatedAt = 0;
  if (raw.updatedAt !== undefined) {
    updatedAt = optionalFiniteNumber(raw.updatedAt) ?? -1;
    if (updatedAt < 0) return null;
  }

  return {
    text,
    attachedFiles,
    referencedSessions,
    attachments,
    ...(replyTo ? { replyTo } : {}),
    ...(isRecord(handoff) && isAgentId(handoff.agent) && typeof handoff.label === 'string' &&
      typeof handoff.context === 'string' ? { handoff: { agent: handoff.agent, label: handoff.label, context: handoff.context } } : {}),
    updatedAt,
  };
}

/** Strip the heavy base64 preview while keeping everything the composer needs. */
function compactAttachment(attachment: ComposerAttachment): ComposerAttachment {
  const compact: ComposerAttachment = {
    id: attachment.id,
    kind: attachment.kind,
    name: attachment.name,
    path: attachment.path,
  };
  if (typeof attachment.mimeType === 'string') compact.mimeType = attachment.mimeType;
  if (typeof attachment.sizeBytes === 'number' && Number.isFinite(attachment.sizeBytes)) {
    compact.sizeBytes = attachment.sizeBytes;
  }
  if (typeof attachment.excerpt === 'string') compact.excerpt = attachment.excerpt;
  return compact;
}

function compactDraft(draft: SessionDraft): SessionDraft {
  const text = typeof draft.text === 'string' ? draft.text : '';
  const attachedFiles = Array.isArray(draft.attachedFiles)
    ? draft.attachedFiles.map((file) => ({ path: file.path, name: file.name, isDir: file.isDir }))
    : [];
  const referencedSessions = Array.isArray(draft.referencedSessions)
    ? draft.referencedSessions.map((reference) => {
        const compact: SessionReferenceRef = {
          sessionId: reference.sessionId,
          title: reference.title,
        };
        if (typeof reference.workspacePath === 'string') compact.workspacePath = reference.workspacePath;
        return compact;
      })
    : [];
  const attachments = Array.isArray(draft.attachments)
    ? draft.attachments.map(compactAttachment)
    : [];
  const updatedAt =
    typeof draft.updatedAt === 'number' && Number.isFinite(draft.updatedAt) ? draft.updatedAt : 0;

  return {
    text,
    attachedFiles,
    referencedSessions,
    attachments,
    ...(draft.replyTo ? { replyTo: { ...draft.replyTo } } : {}),
    ...(draft.handoff ? { handoff: { ...draft.handoff } } : {}),
    updatedAt,
  };
}

export function hasMeaningfulDraft(draft?: SessionDraft | null): boolean {
  if (!draft) return false;
  return (
    (typeof draft.text === 'string' ? draft.text.trim().length : 0) > 0 ||
    (Array.isArray(draft.attachedFiles) && draft.attachedFiles.length > 0) ||
    (Array.isArray(draft.referencedSessions) && draft.referencedSessions.length > 0) ||
    (Array.isArray(draft.attachments) && draft.attachments.length > 0) || Boolean(draft.handoff)
  );
}

export function draftPreviewText(draft?: SessionDraft | null, maxLen = MAX_PREVIEW_LENGTH): string {
  if (!draft) return '';

  const limit = Number.isFinite(maxLen)
    ? Math.max(0, Math.floor(maxLen))
    : MAX_PREVIEW_LENGTH;
  const text = typeof draft.text === 'string' ? draft.text.replace(/\s+/g, ' ').trim() : '';
  if (text) {
    if (text.length <= limit) return text;
    if (limit <= 0) return '';
    return `${text.slice(0, limit - 1).trimEnd()}…`;
  }

  const fileCount = Array.isArray(draft.attachedFiles) ? draft.attachedFiles.length : 0;
  const attachmentCount = Array.isArray(draft.attachments) ? draft.attachments.length : 0;
  const totalAttachments = fileCount + attachmentCount;
  if (totalAttachments > 0) return `[附件 x${totalAttachments}]`;
  if (draft.handoff) return `交 ${draft.handoff.agent} ${draft.handoff.label}`;

  return '';
}

export function loadSessionDrafts(): Record<string, SessionDraft> {
  if (typeof window === 'undefined') return {};
  try {
    const stored = window.localStorage.getItem(SESSION_DRAFTS_STORAGE_KEY);
    if (!stored) return {};

    const parsed: unknown = JSON.parse(stored);
    if (!isRecord(parsed)) return {};

    const drafts: Array<readonly [string, SessionDraft]> = [];
    for (const [sessionId, value] of Object.entries(parsed)) {
      if (!sessionId.trim()) continue;
      const draft = parseDraft(value);
      if (draft) drafts.push([sessionId, draft]);
    }
    return Object.fromEntries(drafts) as Record<string, SessionDraft>;
  } catch {
    return {};
  }
}

export function saveSessionDrafts(drafts: Record<string, SessionDraft>): void {
  if (typeof window === 'undefined') return;
  try {
    const source: Record<string, SessionDraft> = drafts ?? {};
    const latest = Object.entries(source)
      .filter(([sessionId, draft]) => Boolean(sessionId.trim()) && hasMeaningfulDraft(draft))
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_STORED_SESSIONS)
      .map(([sessionId, draft]) => [sessionId, compactDraft(draft)] as const);

    const compact = Object.fromEntries(latest) as Record<string, SessionDraft>;
    window.localStorage.setItem(SESSION_DRAFTS_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Storage can be unavailable (private mode, quota exceeded); drafts simply
    // stay in memory and the app keeps working.
  }
}

export function sanitizeDraftKey(sessionId?: string | null): string {
  return sessionId?.trim() || '__global__';
}
