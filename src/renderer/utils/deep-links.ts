import { splitFileTarget } from '../../shared/file-target';

export const TAPE_DEEP_LINK_PROTOCOL = 'tape://';

const IMAGE_FILE_EXTENSION = /\.(?:png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i;
const LINE_COLUMN_SUFFIX = /:\d+(?::\d+)?(?:-\d+)?$/;
const TRAILING_LINK_PUNCTUATION = /[.,;:!?)\]}>'"`，。；：！？）】》、]+$/;

/** Decode a percent-encoded segment, falling back to the raw text when malformed. */
function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripLinkWrappers(raw: string): string {
  return raw
    .trim()
    .replace(/^<+/, '')
    .replace(/>+$/, '')
    .trim();
}

function buildTapeDeepLink(path: string): string {
  return `${TAPE_DEEP_LINK_PROTOCOL}${path}`;
}

/** Build the canonical deep link for a session: `tape://session/<id>`. */
export function buildSessionDeepLink(sessionId: string): string {
  return buildTapeDeepLink(`session/${encodeURIComponent(sessionId)}`);
}

/** Build the canonical deep link for one message: `tape://session/<id>/msg/<id>`. */
export function buildMessageDeepLink(sessionId: string, messageId: string): string {
  return buildTapeDeepLink(
    `session/${encodeURIComponent(sessionId)}/msg/${encodeURIComponent(messageId)}`,
  );
}

/**
 * Parse `tape://session/<sessionId>` or `tape://session/<sessionId>/msg/<messageId>`.
 * Surrounding whitespace and angle brackets are tolerated, and each path segment is
 * decoded independently so encoded slashes inside ids survive.
 */
export function parseTapeDeepLink(
  raw: string,
): { sessionId: string; messageId?: string } | null {
  if (typeof raw !== 'string') return null;

  const value = stripLinkWrappers(raw);
  const protocolMatch = /^tape:\/\//i.exec(value);
  if (!protocolMatch) return null;

  const cleanPath = value
    .slice(protocolMatch[0].length)
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  if (!cleanPath) return null;

  const segments = cleanPath.split('/');
  if (segments.length < 2 || segments[0].toLowerCase() !== 'session') return null;

  const sessionId = safeDecodeURIComponent(segments[1]);
  if (!sessionId.trim()) return null;

  if (segments.length === 2) return { sessionId };
  if (segments.length !== 4 || segments[2].toLowerCase() !== 'msg') return null;

  const messageId = safeDecodeURIComponent(segments[3]);
  if (!messageId.trim()) return null;
  return { sessionId, messageId };
}

/**
 * Find the first valid Tape deep link inside free-form text (chat content,
 * Markdown, logs). Sentence punctuation immediately after the link is ignored.
 */
export function extractFirstTapeDeepLink(
  text: string,
): { raw: string; sessionId: string; messageId?: string } | null {
  if (typeof text !== 'string' || !text) return null;

  const pattern = /tape:\/\/[^\s<>"'`]+/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const raw = match[0].replace(TRAILING_LINK_PUNCTUATION, '');
    if (!raw) continue;
    const parsed = parseTapeDeepLink(raw);
    if (!parsed) continue;
    return parsed.messageId === undefined
      ? { raw, sessionId: parsed.sessionId }
      : { raw, sessionId: parsed.sessionId, messageId: parsed.messageId };
  }
  return null;
}

/**
 * Whether a target points at an image file. Line/column suffixes (`:12`, `:12:4`),
 * `#L10` fragments and `?query` strings are stripped before matching the extension.
 */
export function isImageFilePath(rawTarget: string): boolean {
  if (typeof rawTarget !== 'string') return false;

  let target = rawTarget
    .trim()
    .replace(/^[<"'`]+/, '')
    .replace(/[>"'`]+$/, '')
    .trim();
  if (!target) return false;

  target = splitFileTarget(target).path.replace(LINE_COLUMN_SUFFIX, '').trim();
  if (!target) return false;

  return IMAGE_FILE_EXTENSION.test(target);
}
