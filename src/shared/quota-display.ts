import type { EngineStatusSnapshot, QuotaLine } from './types';

export function quotaWindow(raw: string) {
  if (/weekly/i.test(raw)) return '7d';
  if (/five[ -]hour/i.test(raw)) return '5h';
  const compact = raw.match(/\b(\d+)\s*(days?|hours?|minutes?|[dhm])\b/i);
  return compact ? compact[1] + compact[2][0].toLowerCase() : '';
}

export function expiredQuota(line: QuotaLine, now = Date.now()) {
  return Date.parse(line.resetAt) <= now;
}

export function mainQuota(engine: EngineStatusSnapshot, now = Date.now()) {
  const lines = engine.quotaLines?.filter(q => !expiredQuota(q, now)) ?? [];
  const group = engine.agent === 'anti' ? /gemini/i : /^codex$/i;
  const preferred = lines.filter(q => group.test(q.group));
  const pool = preferred.length ? preferred : lines;
  const remaining = (line: QuotaLine) => /^\d+(?:\.\d+)?%$/.test(line.remaining) ? parseFloat(line.remaining) : Infinity;
  return pool.length ? pool.reduce((a, b) => remaining(a) <= remaining(b) ? a : b) : undefined;
}

export function countdown(iso: string, now = Date.now(), short = false) {
  const seconds = Math.ceil((Date.parse(iso) - now) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const pair = (first: string, rest: number, unit: string) => first + (!short && rest ? ' ' + rest + unit : '');
  if (days) return pair(days + 'd', hours % 24, 'h');
  if (hours) return pair(hours + 'h', minutes % 60, 'm');
  if (minutes) return pair(minutes + 'm', seconds % 60, 's');
  return seconds + 's';
}

export function nextRefreshDeadline(engines: EngineStatusSnapshot[], lastHandled: number) {
  let next = Infinity;
  for (const engine of engines) {
    if (engine.enabled === false) continue;
    for (const raw of [engine.rateLimitUntil, ...(engine.quotaLines ?? []).map(q => q.resetAt)]) {
      const ms = Date.parse(raw ?? '');
      if (ms > lastHandled) next = Math.min(ms, next);
    }
  }
  return next;
}

// A quota failure is scoped to the attempted route. Only permit explicit recovery
// on a different Anti model when the client reports spare capacity for its group.
export function hasAlternateQuota(engine: EngineStatusSnapshot, model?: string, previous?: string) {
  if (!model || model === previous || engine.agent !== 'anti' ||
      engine.quotaRefresh?.stale || engine.quotaRefresh?.source !== 'native') return false;
  const route = engine.models?.find(m => m.id === model);
  if (!route) return false;
  const name = route.id + ' ' + route.label;
  const group = /gemini/i.test(name) ? /gemini/i : /claude|gpt/i.test(name) ? /claude|gpt/i : undefined;
  if (!group) return false;
  const windows = engine.quotaLines?.filter(line => group.test(line.group));
  return !!windows?.length && windows.every(line => !expiredQuota(line) &&
    /^\d+(?:\.\d+)?%$/.test(line.remaining) && parseFloat(line.remaining)>0);
}
