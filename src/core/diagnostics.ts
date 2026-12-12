import type { AppConfig } from '../shared/types';
import { sanitizeConfigForDiagnostics } from './config-store';
import { readLogTail, readRecentLogLines, redactText } from './log';

export interface DiagnosticsBundleInput {
  runtimeInfo: unknown;
  config: AppConfig;
  engines: unknown;
  recentJobs: unknown;
  recentRuns: unknown;
  approvalAudit: unknown;
  logDir: string;
  crashLogPath?: string;
}

function takeRecent(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-limit);
}

function isSensitiveDiagnosticKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/-/g, '_');
  if (
    /(?:^|_)(?:authorization|api_?key|access_?key|private_?key|secret_?key|access_?token|refresh_?token|token|password_?hash|password|secret)(?:_|$)/.test(
      normalized,
    )
  ) {
    return true;
  }
  return /(?:authorization|token|api_?key|access_?key|private_?key|secret_?key|password_?hash|password|secret)$/.test(
    normalized,
  );
}

/**
 * Redacts every string (including object keys) at any depth. It runs both before
 * serialization (to handle cycles) and on the parsed JSON tree afterwards, so
 * escaping can never let a redacted value break the document's structure.
 */
function redactDiagnosticsValue(value: unknown, stack: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) {
    if (stack.has(value)) return '[Circular]';
    stack.add(value);
    const out = value.map((entry) => redactDiagnosticsValue(entry, stack));
    stack.delete(value);
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    if (stack.has(value)) return '[Circular]';
    stack.add(value);
    const out = Object.create(null) as Record<string, unknown>;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const redactedKey = redactText(key);
      if (isSensitiveDiagnosticKey(key)) {
        const alreadyMarked =
          typeof entry === 'boolean' ||
          entry === '***CONFIGURED***' ||
          entry === '***REDACTED***' ||
          entry === '' ||
          entry === null ||
          entry === undefined;
        out[redactedKey] = alreadyMarked ? entry : '***REDACTED***';
      } else {
        out[redactedKey] = redactDiagnosticsValue(entry, stack);
      }
    }
    stack.delete(value);
    return out;
  }
  return value;
}

function readCrashLogTail(crashLogPath: string | undefined, maxLines: number): string {
  if (!crashLogPath) return '';
  try {
    const lines = readLogTail(crashLogPath, 128 * 1024).replace(/\r\n?/g, '\n').split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines.slice(-maxLines).join('\n');
  } catch {
    return '';
  }
}

export function buildDiagnosticsBundle(input: DiagnosticsBundleInput): {
  generatedAt: string;
  jsonText: string;
} {
  const generatedAt = new Date().toISOString();
  const bundle = {
    generatedAt,
    runtimeInfo: input.runtimeInfo ?? null,
    config: sanitizeConfigForDiagnostics(input.config),
    engines: input.engines ?? [],
    recentRuns: takeRecent(input.recentRuns, 30),
    recentJobs: takeRecent(input.recentJobs, 30),
    approvalAudit: takeRecent(input.approvalAudit, 50),
    recentLogs: readRecentLogLines(input.logDir, 400),
    crashLogTail: readCrashLogTail(input.crashLogPath, 120),
  };
  const preRedacted = redactDiagnosticsValue(bundle, new WeakSet<object>()) as typeof bundle;
  const serialized = JSON.stringify(preRedacted, null, 2);
  // Second pass runs after serialization, once JSON escaping has been resolved,
  // so quotes/newlines inside values cannot swallow JSON structure. Re-serialize
  // the redacted tree to guarantee the exported document stays valid JSON.
  const parsed = JSON.parse(serialized) as unknown;
  const postRedacted = redactDiagnosticsValue(parsed, new WeakSet<object>());
  const jsonText = JSON.stringify(postRedacted, null, 2);
  return { generatedAt, jsonText };
}
