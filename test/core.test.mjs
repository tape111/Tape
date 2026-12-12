import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as zlib from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  AgentRunner,
  EngineManager,
  ExternalHistoryReadError,
  JobStore,
  buildCodexSpawnSpec,
  buildCouncilCritiquePrompt,
  buildCouncilProposalPrompt,
  buildCouncilVerdictPrompt,
  buildDshSpawnSpec,
  buildLeadPrompt,
  buildLeadSynthesisPrompt,
  clampCouncilRounds,
  clampLeadDelegations,
  clampLeadRounds,
  createLogger,
  detectRateLimit,
  enrichCodexThreadsWithCwd,
  isBenignCodexConfigWarning,
  normalizeCouncilParticipants,
  parseAgyConversationsOutput,
  parseAgyModelsOutput,
  parseAgyUsageOutput,
  parseAntiJsonEvent,
  parseCodexJsonEvent,
  parseCodexRateLimits,
  parseCouncilStance,
  parseDshJsonEvent,
  parseLeadDispatch,
  readDshExternalSessions,
  readDshUsageSummary,
  readExternalThreadFullHistory,
  readWorkspaceTaskboard,
  redactText,
  writeJsonAtomic,
} from '../dist-electron/core.mjs';

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'agent-hub-test-'));
}

test('writeJsonAtomic retries a short Windows file sharing violation', { skip: process.platform !== 'win32' }, async () => {
  const dir = makeTmpDir();
  const file = join(dir, 'session.json');
  writeFileSync(file, '{"saved":false}', 'utf8');

  const script = [
    '$stream = [IO.File]::Open($env:TAPE_ATOMIC_JSON_TEST, "Open", "Read", "ReadWrite")',
    'try { [Console]::WriteLine("READY"); [Threading.Thread]::Sleep(650) } finally { $stream.Dispose() }',
  ].join('\n');
  const reader = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, TAPE_ATOMIC_JSON_TEST: file },
    windowsHide: true,
  });
  const closed = once(reader, 'close');
  try {
    await Promise.race([
      once(reader.stdout, 'data'),
      closed.then(([code]) => { throw new Error(`The file reader exited before acquiring the lock (${code})`); }),
    ]);
    writeJsonAtomic(file, { saved: true });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { saved: true });
    assert.deepEqual(readdirSync(dir), ['session.json']);
  } finally {
    await closed;
    rmSync(dir, { recursive: true, force: true });
  }
});

async function waitUntil(check, timeoutMs = 8000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('waitUntil timed out');
}

function writeFakeCmd(file, script) {
  writeFileSync(file, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`, 'utf8');
}

const TEST_CODEX_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

/** Writes a minimal real-shaped Codex rollout under an isolated CODEX_HOME. */
function writeCodexRollout(codexHome, threadId, turns, { archived = false, metaId = threadId, instructions } = {}) {
  const dir = archived ? join(codexHome, 'archived_sessions') : join(codexHome, 'sessions', '2026', '01', '01');
  mkdirSync(dir, { recursive: true });
  const lines = [JSON.stringify({ type: 'session_meta', payload: { id: metaId, instructions } })];
  for (const turn of turns) {
    lines.push(
      JSON.stringify({
        type: 'event_msg',
        timestamp: turn.createdAt ?? '2026-01-01T00:00:00.000Z',
        payload: {
          type: turn.role === 'user' ? 'user_message' : 'agent_message',
          message: turn.text,
        },
      }),
    );
  }
  const file = join(dir, `rollout-2026-01-01T00-00-00-${threadId}.jsonl`);
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

test('Codex import requires an exact identity and can read an archived rollout without changing it', async () => {
  const codexHomeOverride = makeTmpDir();
  try {
    const turn = { role: 'user', text: 'Archived conversation' };
    const archived = writeCodexRollout(codexHomeOverride, TEST_CODEX_ID, [turn], {
      archived: true, instructions: 'a'.repeat(28 * 1024),
    });
    const active = writeCodexRollout(codexHomeOverride, TEST_CODEX_ID, [{ role: 'user', text: 'Different conversation' }], {
      metaId: 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    });
    const before = [readFileSync(archived), readFileSync(active)];
    await assert.rejects(readExternalThreadFullHistory('codex', TEST_CODEX_ID.slice(0, 8), { codexHomeOverride }), { code: 'invalid' });
    const result = await readExternalThreadFullHistory('codex', TEST_CODEX_ID.toUpperCase(), { codexHomeOverride });
    assert.deepEqual(result.map(({ role, text }) => ({ role, text })), [turn]);
    assert.deepEqual([readFileSync(archived), readFileSync(active)], before);
  } finally {
    rmSync(codexHomeOverride, { recursive: true, force: true });
  }
});

test('Codex imports compressed archives and verifies their native session identity', {
  skip: typeof zlib.zstdCompressSync !== 'function' || typeof zlib.createZstdDecompress !== 'function',
}, async (t) => {
  const codexHomeOverride = makeTmpDir();
  t.after(() => rmSync(codexHomeOverride, { recursive: true, force: true }));
  const turn = { role: 'assistant', text: 'Compressed reply' };
  const original = writeCodexRollout(codexHomeOverride, TEST_CODEX_ID, [turn], { archived: true });
  const compressed = original + '.zst';
  const data = readFileSync(original);
  writeFileSync(compressed, zlib.zstdCompressSync(data));
  rmSync(original);
  const indexed = [{ agent: 'codex', id: TEST_CODEX_ID, title: 'Archived chat' }];
  assert.equal(enrichCodexThreadsWithCwd(indexed, codexHomeOverride)[0].archived, true);
  const result = await readExternalThreadFullHistory('codex', TEST_CODEX_ID, { codexHomeOverride });
  assert.deepEqual(result.map(({ role, text }) => ({ role, text })), [turn]);
  writeFileSync(compressed, zlib.zstdCompressSync(data.toString('utf8')
    .replace(TEST_CODEX_ID, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')));
  await assert.rejects(readExternalThreadFullHistory('codex', TEST_CODEX_ID, { codexHomeOverride }), { code: 'invalid' });
});

test('Antigravity history imports planner replies with their timestamp and excludes thinking-only records', async (t) => {
  const geminiRootOverride = makeTmpDir();
  t.after(() => rmSync(geminiRootOverride, { recursive: true, force: true }));
  const folder = join(geminiRootOverride, 'antigravity', 'brain', TEST_CODEX_ID, '.system_generated', 'logs');
  mkdirSync(folder, { recursive: true });
  const created_at = '2026-01-01T00:00:00.000Z';
  writeFileSync(join(folder, 'transcript.jsonl'), [
    { type: 'USER_INPUT', content: '<USER_REQUEST>question</USER_REQUEST>', created_at },
    { type: 'PLANNER_RESPONSE', thinking: 'private thoughts', created_at },
    { type: 'PLANNER_RESPONSE', content: 'answer', thinking: 'more private thoughts', created_at },
  ].map(row => JSON.stringify(row)).join('\n'));
  const turns = await readExternalThreadFullHistory('anti', TEST_CODEX_ID, { geminiRootOverride });
  assert.deepEqual(turns, [
    { role: 'user', text: 'question', createdAt: created_at },
    { role: 'assistant', text: 'answer', createdAt: created_at },
  ]);
});

async function withCodexHome(codexHome, fn) {
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
}

function dshEvent(type, seq, data, extra = {}) {
  return {
    type,
    seq,
    time: Date.parse('2026-01-01T00:00:00.000Z') + seq * 1000,
    data,
    ...extra,
  };
}

function dshUser(seq, text, sourceKind = 'user', extra = {}) {
  return dshEvent(
    'user/message',
    seq,
    { role: 'user', content: [{ type: 'text', text }], source: { kind: sourceKind } },
    extra,
  );
}

function dshAssistant(seq, text, extra = {}) {
  return dshEvent(
    'assistant/message',
    seq,
    {
      turn: 0,
      step: seq,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
      stream: [],
    },
    extra,
  );
}

/** Writes a v4 native log under a temp DSH_HOME, either plain or multi-frame zstd. */
function writeDshNativeLog(dshHome, threadId, events, options = {}) {
  const dir = join(dshHome, 'sessions', '--D-Project_file--', threadId);
  mkdirSync(dir, { recursive: true });
  const header = {
    type: 'session',
    version: 4,
    id: threadId,
    createdAt: Date.parse('2026-01-01T00:00:00.000Z'),
  };
  const lines = [JSON.stringify(header), ...events.map((event) => JSON.stringify(event))];
  const body = Buffer.from(`${lines.join('\n')}\n`, 'utf8');
  if (options.zstd) {
    const splitAt = Math.max(1, Math.floor(lines.length / 2));
    const first = Buffer.from(`${lines.slice(0, splitAt).join('\n')}\n`, 'utf8');
    const second = Buffer.from(`${lines.slice(splitAt).join('\n')}\n`, 'utf8');
    const frames = [first, second].filter((frame) => frame.length > 0);
    writeFileSync(
      join(dir, 'session.v4.jsonl.zstd'),
      Buffer.concat(frames.map((frame) => zlib.zstdCompressSync(frame))),
    );
  } else {
    writeFileSync(join(dir, 'session.v4.jsonl'), body);
  }
}

test('redactText masks tokens and API keys', () => {
  const input = 'Authorization: Bearer secretToken1234567890 key=sk-abcdefghijklmno12345';
  const out = redactText(input);
  assert.ok(!out.includes('secretToken1234567890'));
  assert.ok(!out.includes('sk-abcdefghijklmno12345'));
  assert.ok(out.includes('REDACTED'));
});

test('rate-limit detector and benign codex warning filter', () => {
  assert.ok(detectRateLimit('HTTP 429 Too Many Requests'));
  assert.ok(detectRateLimit('RESOURCE_EXHAUSTED: quota exceeded'));
  assert.equal(detectRateLimit('Normal compilation error in foo.ts'), null);
  assert.equal(
    isBenignCodexConfigWarning('Codex is ignoring 1 unrecognized configuration setting.'),
    true,
  );
  assert.equal(
    isBenignCodexConfigWarning(
      'Model metadata for `gpt-6.2-astra` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.',
    ),
    true,
  );
  assert.equal(isBenignCodexConfigWarning('failed to refresh available models: offline'), true);
  assert.equal(isBenignCodexConfigWarning('Authentication failed'), false);
});

test('parseAgyUsageOutput parses TSV quota lines', () => {
  const sample = [
    'Gemini Models\tWeekly Limit Remaining\t87%\t2026-12-15T08:46:53Z',
    'Gemini Models\tFive Hour Limit Remaining\t49%\t2026-12-08T13:46:53Z',
  ].join('\n');
  const parsed = parseAgyUsageOutput(sample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].group, 'Gemini Models');
  assert.equal(parsed[0].remaining, '87%');
  assert.equal(parsed[1].window, 'Five Hour Limit Remaining');
});

test('parseAgyModelsOutput parses TSV model rows and ignores progress lines', () => {
  const sample = [
    'Fetching available models...',
    'gemini-3-pro\tGemini 3 Pro',
    'claude-sonnet-4.5\tClaude Sonnet 4.5',
    'gemini-3-pro\tGemini 3 Pro (duplicate id)',
    '',
  ].join('\n');
  const models = parseAgyModelsOutput(sample);
  assert.equal(models.length, 2);
  assert.deepEqual(models[0], { id: 'gemini-3-pro', label: 'Gemini 3 Pro' });
  assert.deepEqual(models[1], { id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5' });
});

test('parseAgyConversationsOutput parses the real CLI table format', () => {
  const sample = [
    '5600a66f-cb2a-486c-874d-d69aa0d2ff67  512.0 KB  2026-12-08 18:09  idle    Investigate parser regression',
    '11111111-1111-4111-8111-111111111111  1.2 MB  2026-12-07 08:00  running  Fix the thing with spaces',
    'not a conversation row',
  ].join('\n');
  const threads = parseAgyConversationsOutput(sample);
  assert.equal(threads.length, 2);
  assert.equal(threads[0].agent, 'anti');
  assert.equal(threads[0].id, '5600a66f-cb2a-486c-874d-d69aa0d2ff67');
  assert.equal(threads[0].title, 'Investigate parser regression');
  assert.equal(threads[0].status, 'idle');
  assert.equal(threads[0].updatedAt, '2026-12-08T18:09:00');
  assert.equal(threads[1].title, 'Fix the thing with spaces');
  assert.equal(threads[1].status, 'running');
});

test('parseAntiJsonEvent captures conversation_id, text_delta, usage, and result', () => {
  const dir = makeTmpDir();
  try {
    const store = new JobStore(dir);
    const meta = store.create({
      agent: 'anti',
      sessionId: 's1',
      messageId: 'm1',
      label: 'test',
      cwd: dir,
      argsDigest: 'd',
    });
    const state = {
      engineSessionId: null,
      finalText: null,
      streamedText: '',
      thinkingText: '',
      errorText: null,
      rateLimited: false,
      rateLimitReason: null,
    };
    const deltas = [];
    let boundId = '';
    let gotUsage = null;
    const hooks = {
      onSessionBound: (id) => {
        boundId = id;
      },
      onTextDelta: (d) => deltas.push(d),
      onTextReplace: (t) => deltas.push(`[R:${t}]`),
      onThinkingDelta: () => {},
      onToolEvent: () => {},
      onUsage: (u) => {
        gotUsage = u;
      },
    };

    parseAntiJsonEvent(
      { event: 'init', conversation_id: '5600a66f-cb2a-486c-874d-d69aa0d2ff67' },
      meta.jobId,
      state,
      store,
      hooks,
    );
    parseAntiJsonEvent(
      {
        event: 'step_update',
        step_update: {
          conversation_id: '5600a66f-cb2a-486c-874d-d69aa0d2ff67',
          step_type: 'agent_response',
          text_delta: 'HELLO-',
        },
      },
      meta.jobId,
      state,
      store,
      hooks,
    );
    parseAntiJsonEvent(
      {
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: 'HELLO-WORLD',
          usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 50, total_tokens: 120 },
        },
      },
      meta.jobId,
      state,
      store,
      hooks,
    );

    assert.equal(boundId, '5600a66f-cb2a-486c-874d-d69aa0d2ff67');
    assert.deepEqual(deltas, ['HELLO-']);
    assert.equal(state.finalText, 'HELLO-WORLD');
    assert.equal(gotUsage.inputTokens, 100);
    assert.equal(gotUsage.cachedInputTokens, 50);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex uses the requested sandbox for new and resumed turns', () => {
  // Isolate sandbox selection from the default-on workspace-write network flag.
  const config = { exePath: process.execPath, autoDiscover: false, defaultSandbox: 'read-only', allowNetworkAccess: false };
  const cwd = process.cwd();
  const jobsDir = join(cwd, 'jobs');
  const threadId = '00000000-0000-0000-0000-000000000001';
  const payload = { cwd, label: 'Codex sandbox selection', prompt: 'Continue', engineSessionId: threadId };

  const fresh = buildCodexSpawnSpec(config, { ...payload, engineSessionId: null, sandbox: 'workspace-write' }, jobsDir, 'fresh');
  assert.deepEqual(fresh.args.slice(0, 8), [
    'exec', '--sandbox', 'workspace-write', '-C', cwd, '-c', 'sandbox_workspace_write.network_access=false', '--json',
  ]);

  for (const requested of ['workspace-write', 'read-only', undefined]) {
    const turn = buildCodexSpawnSpec(config, { ...payload, sandbox: requested, model: 'test-model' }, jobsDir, 'resume');
    assert.deepEqual(turn.args, [
      'exec', '--sandbox', requested ?? config.defaultSandbox, '-C', cwd,
      ...(requested === 'workspace-write' ? ['-c', 'sandbox_workspace_write.network_access=false'] : []),
      'resume', '--json', '--skip-git-repo-check', '-o', turn.outFile, '-m', 'test-model', threadId, '-',
    ]);
    assert.equal(turn.stdin, payload.prompt);
  }
});

test('parseCodexJsonEvent ignores benign config warning and extracts thread_id + message + usage', () => {
  const dir = makeTmpDir();
  try {
    const store = new JobStore(dir);
    const meta = store.create({
      agent: 'codex',
      sessionId: 's1',
      messageId: 'm1',
      label: 'test',
      cwd: dir,
      argsDigest: 'd',
    });
    const state = {
      engineSessionId: null,
      finalText: null,
      streamedText: '',
      thinkingText: '',
      errorText: null,
      rateLimited: false,
      rateLimitReason: null,
    };
    let text = '';
    const hooks = {
      onSessionBound: () => {},
      onTextReplace: (t) => {
        text = t;
      },
      onThinkingDelta: () => {},
      onToolEvent: () => {},
      onUsage: () => {},
    };

    parseCodexJsonEvent(
      { type: 'thread.started', thread_id: '01a25519-9ac8-77e2-a060-f424cd2dac84' },
      meta.jobId,
      state,
      store,
      hooks,
    );
    parseCodexJsonEvent(
      {
        type: 'item.completed',
        item: { type: 'error', message: 'Codex is ignoring 1 unrecognized configuration setting.' },
      },
      meta.jobId,
      state,
      store,
      hooks,
    );
    parseCodexJsonEvent(
      { type: 'item.completed', item: { type: 'agent_message', text: 'CODEX-OK' } },
      meta.jobId,
      state,
      store,
      hooks,
    );
    parseCodexJsonEvent(
      { type: 'turn.completed', usage: { input_tokens: 500, cached_input_tokens: 200, output_tokens: 10 } },
      meta.jobId,
      state,
      store,
      hooks,
    );

    assert.equal(state.errorText, null);
    assert.equal(state.engineSessionId, '01a25519-9ac8-77e2-a060-f424cd2dac84');
    assert.equal(text, 'CODEX-OK');
    assert.equal(state.usage.cachedInputTokens, 200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex model-metadata notice never fails a completed turn', () => {
  const dir = makeTmpDir();
  try {
    const store = new JobStore(dir);
    const meta = store.create({
      agent: 'codex',
      sessionId: 's1',
      messageId: 'm1',
      label: 'test',
      cwd: dir,
      argsDigest: 'd',
    });
    const state = {
      engineSessionId: null,
      finalText: null,
      streamedText: '',
      thinkingText: '',
      errorText: null,
      rateLimited: false,
      rateLimitReason: null,
    };
    const hooks = {
      onSessionBound: () => {},
      onTextReplace: () => {},
      onThinkingDelta: () => {},
      onToolEvent: () => {},
      onUsage: () => {},
    };

    parseCodexJsonEvent(
      {
        type: 'item.completed',
        item: {
          type: 'error',
          message:
            'Model metadata for `gpt-6.2-astra` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.',
        },
      },
      meta.jobId,
      state,
      store,
      hooks,
    );
    const modelSwitchNotice = 'This session was recorded with model `gpt-6.2-astra` but is resuming with `gpt-6.2-sol`. Consider switching back to `gpt-6.2-astra` as it may affect Codex performance.';
    parseCodexJsonEvent(
      { type: 'item.completed', item: { type: 'error', message: modelSwitchNotice } },
      meta.jobId,
      state,
      store,
      hooks,
    );
    assert.equal(state.errorText, null);

    parseCodexJsonEvent(
      { type: 'item.completed', item: { type: 'agent_message', text: 'CODEX-METADATA-OK' } },
      meta.jobId,
      state,
      store,
      hooks,
    );
    // A benign top-level warning must not be carried into the final state either.
    parseCodexJsonEvent(
      { type: 'error', message: 'failed to refresh available models: temporary network error' },
      meta.jobId,
      state,
      store,
      hooks,
    );
    assert.equal(state.errorText, null);

    // A completed event cannot clear a genuine error.
    state.errorText = 'fatal protocol error';
    parseCodexJsonEvent(
      { type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 4 } },
      meta.jobId,
      state,
      store,
      hooks,
    );
    assert.equal(state.errorText, 'fatal protocol error');
    assert.equal(state.finalText, 'CODEX-METADATA-OK');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseCodexRateLimits converts real Codex quota schema', () => {
  const snapshot = parseCodexRateLimits({
    primary: { used_percent: 87, window_minutes: 10080, resets_at: 1796890418 },
    secondary: { used_percent: 51, window_minutes: 300, resets_at: 1796890418 },
    credits: { has_credits: false, unlimited: false, balance: '0' },
    plan_type: 'prolite',
  });

  assert.equal(snapshot.quotaLines.length, 2);
  assert.equal(snapshot.quotaLines[0].remaining, '13%');
  assert.equal(snapshot.quotaLines[0].window, 'Weekly Limit Remaining');
  assert.equal(snapshot.quotaLines[0].resetAt, new Date(1796890418 * 1000).toISOString());
  assert.equal(snapshot.quotaLines[1].remaining, '49%');
  assert.equal(snapshot.quotaLines[1].window, 'Five Hour Limit Remaining');
  assert.equal(snapshot.planLabel, 'prolite');
  assert.equal(snapshot.balanceText, '订阅套餐 (无额外余额)');

  assert.equal(
    parseCodexRateLimits({ credits: { has_credits: false, unlimited: true, balance: '0' } }).balanceText,
    'Unlimited',
  );
  assert.equal(
    parseCodexRateLimits({ credits: { has_credits: true, unlimited: false, balance: '12.5' } }).balanceText,
    '$12.5',
  );
  assert.equal(
    parseCodexRateLimits({ primary: { used_percent: 150, window_minutes: 720 } }).quotaLines[0].remaining,
    '0%',
  );
});

test('parseDshJsonEvent captures sessionId, thinking, text, usage, and final', () => {
  const dir = makeTmpDir();
  try {
    const store = new JobStore(dir);
    const meta = store.create({
      agent: 'dsh',
      sessionId: 's1',
      messageId: 'm1',
      label: 'test',
      cwd: dir,
      argsDigest: 'd',
    });
    const state = {
      engineSessionId: null,
      finalText: null,
      streamedText: '',
      thinkingText: '',
      errorText: null,
      rateLimited: false,
      rateLimitReason: null,
    };
    const hooks = {
      onSessionBound: () => {},
      onTextDelta: () => {},
      onTextReplace: () => {},
      onThinkingDelta: () => {},
      onToolEvent: () => {},
      onUsage: () => {},
    };
    parseDshJsonEvent({ type: 'session', sessionId: 'session-abc-123' }, meta.jobId, state, store, hooks);
    parseDshJsonEvent({ type: 'thinking', text: 'plan' }, meta.jobId, state, store, hooks);
    parseDshJsonEvent({ type: 'text', text: 'DSH-OK' }, meta.jobId, state, store, hooks);
    parseDshJsonEvent(
      { type: 'status', phase: 'step_end', usage: { inputTokens: 900, outputTokens: 12, cacheReadTokens: 100 } },
      meta.jobId,
      state,
      store,
      hooks,
    );
    parseDshJsonEvent({ type: 'final', sessionId: 'session-abc-123', text: 'DSH-OK' }, meta.jobId, state, store, hooks);

    assert.equal(state.engineSessionId, 'session-abc-123');
    assert.equal(state.thinkingText, 'plan');
    assert.equal(state.finalText, 'DSH-OK');
    assert.equal(state.usage.inputTokens, 900);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentRunner handles trailing partial JSON line, queuing, and cancellation', async () => {
  const dir = makeTmpDir();
  try {
    const store = new JobStore(join(dir, 'jobs'));
    const logger = createLogger('test');
    const fakeScript = join(dir, 'fake-cli.mjs');
    writeFileSync(
      fakeScript,
      `
const mode = process.argv[2];
if (mode === 'fast') {
  process.stdout.write(JSON.stringify({ type: 'text', text: 'LINE1' }) + '\\n');
  // Deliberately omit trailing newline to test flush on close
  process.stdout.write(JSON.stringify({ type: 'final', text: 'DONE-FAST' }));
} else if (mode === 'slow') {
  process.stdout.write(JSON.stringify({ type: 'text', text: 'STARTED' }) + '\\n');
  setTimeout(() => process.exit(0), 10000);
}
`,
      'utf8',
    );

    const runner = new AgentRunner({
      agent: 'dsh',
      store,
      logger,
      maxConcurrent: 1,
      maxRuntimeMs: 10_000,
      callbacks: {
        prepare: ({ payload }) => ({
          command: process.execPath,
          args: [fakeScript, payload.mode],
          cwd: dir,
        }),
        onJsonEvent: ({ event, state }) => {
          if (event.type === 'text') state.streamedText += String(event.text);
          if (event.type === 'final') state.finalText = String(event.text);
        },
      },
    });

    const j1 = runner.submit({ sessionId: 's1', messageId: 'm1', cwd: dir, label: 'fast', mode: 'fast' });
    const done1 = await store.wait(j1.jobId, 5000);
    assert.equal(done1.status, 'completed');
    assert.equal(store.readFinal(j1.jobId).text, 'DONE-FAST');

    // Submit 2 slow jobs with concurrency=1; cancel queued job2 and running job1
    const slow1 = runner.submit({ sessionId: 's1', messageId: 'm2', cwd: dir, label: 'slow1', mode: 'slow' });
    const slow2 = runner.submit({ sessionId: 's1', messageId: 'm3', cwd: dir, label: 'slow2', mode: 'slow' });
    const cancelQueued = runner.cancel(slow2.jobId);
    assert.equal(cancelQueued.canceled, true);
    assert.equal(cancelQueued.status, 'canceled');

    const cancelRunning = runner.cancel(slow1.jobId);
    assert.equal(cancelRunning.canceled, true);
    const doneSlow1 = await store.wait(slow1.jobId, 5000);
    assert.equal(doneSlow1.status, 'canceled');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentRunner classifies native quota failures without adapter-specific parsers', async () => {
  const dir = makeTmpDir();
  try {
    const store = new JobStore(join(dir, 'jobs'));
    const noop = () => {};
    const runner = new AgentRunner({
      agent: 'opencode', store, logger: createLogger('test'), maxConcurrent: 1, maxRuntimeMs: 5000,
      callbacks: {
        prepare: ({ payload }) => ({
          command: process.execPath,
          args: ['-e', `process.stdout.write(${JSON.stringify(`${payload.error}\n`)}); process.stdin.resume();`],
          cwd: dir,
          nativeTurn: (io) => ({ start: noop, receive: (line) => io.finish(line), close: noop, steer: async () => {} }),
        }),
        onJsonEvent: noop,
      },
    });
    for (const [error, status] of [
      ['429 quota exceeded', 'rate_limited'],
      ['HTTP 429 Too Many Requests; Retry-After: 30', 'rate_limited'],
      ['Internal error: Free usage limit reached. Connect a provider to keep going.', 'rate_limited'],
      ['Compilation failed', 'failed'],
    ]) {
      const job = runner.submit({ sessionId: 's1', messageId: status, cwd: dir, label: status, error });
      await store.wait(job.jobId, 8000);
      const saved = new JobStore(join(dir, 'jobs')).get(job.jobId);
      assert.equal(saved.status, status);
      assert.equal(saved.error, error);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentRunner redacts access credentials in free-form output and the saved terminal error', async () => {
  const dir = makeTmpDir();
  try {
    const store = new JobStore(join(dir, 'jobs'));
    const syntheticToken = 'fixture-example-abcdefghijklmnop';
    const diagnostic = `Request rejected: Authorization: Bearer ${syntheticToken}`;
    const runner = new AgentRunner({
      agent: 'dsh', store, logger: createLogger('test'), maxConcurrent: 1, maxRuntimeMs: 5000,
      callbacks: {
        prepare: () => ({
          command: process.execPath,
          args: ['-e', `console.log(${JSON.stringify(diagnostic)}); console.error(${JSON.stringify(diagnostic)}); process.exitCode = 1;`],
          cwd: dir,
        }),
        onStderrLine: ({ line, state }) => { state.errorText = line; },
      },
    });
    const job = runner.submit({ sessionId: 's1', messageId: 'm1', cwd: dir, label: 'auth failure' });
    const saved = await store.wait(job.jobId, 5000);
    assert.equal(saved.status, 'failed');
    assert.match(saved.error, /Request rejected.*REDACTED/);
    const events = readFileSync(join(store.dirOf(job.jobId), 'events.ndjson'), 'utf8');
    assert.match(events, /"type":"stdout.raw".*REDACTED/);
    assert.match(events, /"type":"stderr".*REDACTED/);
    assert.ok(!events.includes(syntheticToken));
    assert.ok(!saved.error.includes(syntheticToken));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Retry on another engine reads the previous turns from the replay branch', async () => {
  const { buildContextHandoffCapsule, prependContextCapsule } = await import('../dist-electron/core.mjs');
  const dir = makeTmpDir();
  try {
    const manager = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const session = manager.createSession(dir, 'anti');
    for (const message of [
      { id: 'first', role: 'user', text: 'Context before retry' },
      { id: 'reply', role: 'assistant', text: 'Earlier assistant answer', status: 'completed' },
      { id: 'retry', role: 'user', text: 'Retry this request' },
      { id: 'limited', role: 'assistant', text: '', status: 'rate_limited', failureKind: 'rate_limited', error: '429 quota exceeded' },
    ]) {
      manager.sessionStore.appendMessage(session.id, { ...message, agent: 'anti', createdAt: new Date().toISOString() });
    }
    const original = manager.getSession(session.id);
    const branch = await manager.duplicateSession(session.id, 'retry');
    assert.equal(branch.messages.length, 2);
    assert.deepEqual(branch.engineSessions, {});
    const context = buildContextHandoffCapsule({ source: 'direct', sessionId: branch.id, messages: branch.messages, targetAgent: 'codex' });
    const prompt = prependContextCapsule(original.messages[2].text, context.capsuleText);
    assert.match(prompt, /Context before retry/);
    assert.match(prompt, /Earlier assistant answer/);
    assert.match(prompt, /Retry this request/);
    assert.doesNotMatch(prompt, /429 quota exceeded/);
    assert.deepEqual(manager.getSession(session.id), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('EngineManager end-to-end session persistence and fake-engine streaming', async () => {
  const dir = makeTmpDir();
  try {
    const fakeAgy = join(dir, 'fake-agy.cmd');
    const fakeJs = join(dir, 'fake-agy.mjs');
    writeFileSync(
      fakeJs,
      `
const args = process.argv.slice(2);
const isResume = args.includes('--resume');
console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-test-001' }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: isResume ? 'RESUMED-REPLY' : 'FIRST-REPLY' } }));
console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-test-001', status: 'SUCCESS', response: isResume ? 'RESUMED-REPLY' : 'FIRST-REPLY', usage: { input_tokens: 42, output_tokens: 7, total_tokens: 49 } } }));
`,
      'utf8',
    );
    writeFileSync(fakeAgy, `@echo off\r\n"${process.execPath}" "${fakeJs}" %*\r\n`, 'utf8');

    const mgr = new EngineManager({ appRoot: resolve('D:\\agent-hub'), dataDir: join(dir, 'data'), disableBackgroundServices: true });
    const cfg = mgr.getConfig();
    cfg.engines.anti.exePath = fakeAgy;
    mgr.saveConfig(cfg);
    // Quota and model probes would launch the same temporary fake executable again.
    mgr.refreshAgyQuota = async () => [];
    mgr.refreshAgyModels = async () => [];

    const events = [];
    mgr.subscribe((e) => events.push(e));

    const sess = mgr.createSession(dir, 'anti');
    const r1 = mgr.sendMessage({ sessionId: sess.id, agent: 'anti', prompt: 'hello 1' });
    const m1 = await mgr.jobStore.wait(r1.jobId, 8000);
    assert.equal(m1.status, 'completed');

    const after1 = mgr.getSession(sess.id);
    assert.equal(after1.engineSessions.anti, 'conv-test-001');
    assert.equal(after1.messages.at(-1).text, 'FIRST-REPLY');
    assert.equal(after1.messages.at(-1).usage.inputTokens, 42);

    // Second turn should automatically pass --resume conv-test-001
    const r2 = mgr.sendMessage({ sessionId: sess.id, agent: 'anti', prompt: 'hello 2' });
    const m2 = await mgr.jobStore.wait(r2.jobId, 8000);
    assert.equal(m2.status, 'completed');
    const after2 = mgr.getSession(sess.id);
    assert.equal(after2.messages.at(-1).text, 'RESUMED-REPLY');
    assert.ok(events.some((e) => e.type === 'message_delta'));
    assert.equal(mgr.usageStore.getToday('anti').calls, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('attachExternalSession imports a long Codex history once, in full, as a detached copy', async () => {
  const dir = makeTmpDir();
  const codexHome = join(dir, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  try {
    const turns = [];
    for (let i = 0; i < 620; i += 1) {
      turns.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        text: i === 0 ? `first-${'x'.repeat(20000)}` : `turn-${i}`,
      });
    }
    writeCodexRollout(codexHome, TEST_CODEX_ID, turns);

    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const sess = mgr.createSession(dir, 'codex');
    const [first, second] = await withCodexHome(codexHome, () =>
      Promise.all([
        mgr.attachExternalSession(sess.id, 'codex', TEST_CODEX_ID, { title: '长历史' }),
        mgr.attachExternalSession(sess.id, 'codex', TEST_CODEX_ID, { title: '长历史' }),
      ]),
    );

    for (const attached of [first, second]) {
      const imported = attached.messages.filter((m) => m.role !== 'system');
      assert.equal(imported.length, 620);
      assert.equal(imported[0].text, `first-${'x'.repeat(20000)}`);
      assert.equal(imported.at(-1).text, 'turn-619');
      assert.deepEqual(attached.engineSessions, {});
      assert.equal(attached.attachedExternalSessions, undefined);
      assert.equal(attached.externalImports[`codex:${TEST_CODEX_ID}`].messageCount, 620);
      assert.ok(attached.messages.every((message) => message.sourceUntrusted && !message.engineSessionId));
    }

    const beforeRetry = mgr.getSession(sess.id).messages.length;
    const retried = await withCodexHome(codexHome, () =>
      mgr.attachExternalSession(sess.id, 'codex', TEST_CODEX_ID, { title: '长历史' }),
    );
    assert.equal(retried.messages.length, beforeRetry);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('attaching external history to a Tape chat preserves its chosen workspace', async () => {
  const dir = makeTmpDir();
  try {
    const codexHome = join(dir, 'codex-home');
    const sourceWorkspace = join(dir, 'source');
    const tapeWorkspace = join(dir, 'target');
    mkdirSync(sourceWorkspace);
    mkdirSync(tapeWorkspace);
    writeCodexRollout(codexHome, TEST_CODEX_ID, [{ role: 'user', text: 'Native history' }]);
    const mgr = new EngineManager({ appRoot: dir, dataDir: join(dir, 'data'), disableBackgroundServices: true });
    const session = mgr.createSession(tapeWorkspace, 'codex');
    const attached = await withCodexHome(codexHome, () =>
      mgr.attachExternalSession(session.id, 'codex', TEST_CODEX_ID, { cwd: sourceWorkspace }),
    );
    assert.equal(attached.id, session.id);
    assert.equal(attached.workspacePath, tapeWorkspace);
    assert.deepEqual(attached.engineSessions, {});
    assert.deepEqual(readdirSync(sourceWorkspace), []);
    assert.deepEqual(readdirSync(tapeWorkspace), []);
    const explicit = await withCodexHome(codexHome, () =>
      mgr.importExternalSession('codex', TEST_CODEX_ID, tapeWorkspace, { cwd: sourceWorkspace }),
    );
    assert.equal(explicit.id, session.id);
    const originalDestination = await withCodexHome(codexHome, () =>
      mgr.importExternalSession('codex', TEST_CODEX_ID, tapeWorkspace, { cwd: sourceWorkspace, destination: 'source-workspace' }),
    );
    assert.notEqual(originalDestination.id, session.id);
    assert.equal(originalDestination.workspacePath, sourceWorkspace);
    const count = mgr.listSessions().length;
    await assert.rejects(mgr.importExternalSession('codex', TEST_CODEX_ID, tapeWorkspace, {
      cwd: join(dir, 'missing'), destination: 'source-workspace',
    }), /导入目标工作区不存在/);
    assert.equal(mgr.listSessions().length, count);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('attachExternalSession read failure leaves no binding/banner and retries cleanly', async () => {
  const dir = makeTmpDir();
  const codexHome = join(dir, 'codex-home');
  const missingId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
  mkdirSync(codexHome, { recursive: true });
  try {
    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const sess = mgr.createSession(dir, 'codex');
    const sessionFile = join(dir, 'data', 'sessions', `${sess.id}.json`);
    const before = readFileSync(sessionFile, 'utf8');

    await withCodexHome(codexHome, async () => {
      await assert.rejects(
        () => mgr.attachExternalSession(sess.id, 'codex', missingId, { title: '缺失' }),
        (err) => {
          assert.ok(err instanceof ExternalHistoryReadError);
          assert.equal(err.code, 'not_found');
          assert.match(err.message, /bbbbbbbb/);
          assert.match(err.message, /未找到 Codex 原对话/);
          return true;
        },
      );
    });

    assert.equal(readFileSync(sessionFile, 'utf8'), before);
    const failed = mgr.getSession(sess.id);
    assert.deepEqual(failed.engineSessions, {});
    assert.equal(failed.attachedExternalSessions, undefined);
    assert.equal(failed.messages.length, 0);
    assert.equal(failed.externalImports, undefined);

    writeCodexRollout(codexHome, missingId, [
      { role: 'user', text: 'u1' },
      { role: 'assistant', text: 'a1' },
    ]);
    const retried = await withCodexHome(codexHome, () =>
      mgr.attachExternalSession(sess.id, 'codex', missingId, { title: '缺失' }),
    );
    const imported = retried.messages.filter((m) => m.role !== 'system');
    assert.deepEqual(imported.map((m) => m.text), ['u1', 'a1']);
    assert.deepEqual(retried.engineSessions, {});
    assert.equal(retried.externalImports[`codex:${missingId}`].status, 'completed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('upgrade detaches legacy engines and preserves transcript, continuation and Claude profile', () => {
  const dir = makeTmpDir();
  const dataDir = join(dir, 'data');
  try {
    const first = new EngineManager({ appRoot: dir, dataDir, disableBackgroundServices: true });
    const session = first.createSession(dir, 'codex');
    const file = join(dataDir, 'sessions', session.id + '.json');
    const nativeHome = join(dir, 'native-codex');
    writeCodexRollout(nativeHome, TEST_CODEX_ID, [{ role: 'user', text: '原生历史' }]);
    const originalLog = join(nativeHome, 'sessions');
    const originalFiles = readdirSync(originalLog, { recursive: true });
    const legacy = {
      ...session, engineProfileVersion: undefined,
      engineSessions: { codex: TEST_CODEX_ID, anti: 'old-anti', dsh: 'old-dsh', opencode: 'old-open', claude: 'private-claude' },
      attachedExternalSessions: { codex: TEST_CODEX_ID },
      threadSyncStates: { [TEST_CODEX_ID]: { agent: 'codex' }, 'private-claude': { agent: 'claude' } },
      contextCursors: { codex: 3, anti: 2, claude: 1 },
      externalImports: {
        ['codex:' + TEST_CODEX_ID]: { agent: 'codex', externalSessionId: TEST_CODEX_ID, status: 'completed', messageCount: 1 },
      },
      messages: [
        { id: 'banner', role: 'system', text: '已无缝接管 Codex 原对话', engineSessionId: TEST_CODEX_ID },
        { id: 'imported', role: 'user', text: '原生历史', agent: 'codex', engineSessionId: TEST_CODEX_ID },
        { id: 'local', role: 'assistant', text: 'Tape 本地续聊', agent: 'codex', engineSessionId: TEST_CODEX_ID, jobId: 'local' },
      ],
    };
    writeFileSync(file, JSON.stringify(legacy));
    const reopened = new EngineManager({ appRoot: dir, dataDir, disableBackgroundServices: true });
    const migrated = reopened.getSession(session.id);
    assert.deepEqual(migrated.engineSessions, { claude: 'private-claude' });
    assert.deepEqual(migrated.contextCursors, { claude: 1 });
    assert.deepEqual(Object.keys(migrated.threadSyncStates), ['private-claude']);
    assert.equal(migrated.attachedExternalSessions, undefined);
    assert.match(migrated.messages[0].text, /独立会话/);
    assert.equal(migrated.messages[1].text, '原生历史');
    assert.equal(migrated.messages[1].sourceUntrusted, true);
    assert.equal(migrated.messages[2].text, 'Tape 本地续聊');
    assert.equal(migrated.externalImports['codex:' + TEST_CODEX_ID].mode, 'native');
    assert.deepEqual(readdirSync(originalLog, { recursive: true }), originalFiles);
    assert.deepEqual(new EngineManager({ appRoot: dir, dataDir, disableBackgroundServices: true }).getSession(session.id), migrated);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('attachExternalSession records a genuinely empty history once', async () => {
  const dir = makeTmpDir();
  const codexHome = join(dir, 'codex-home');
  const emptyId = '11111111-2222-4333-8444-555555555555';
  mkdirSync(codexHome, { recursive: true });
  try {
    writeCodexRollout(codexHome, emptyId, []);
    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const sess = mgr.createSession(dir, 'codex');
    const first = await withCodexHome(codexHome, () =>
      mgr.attachExternalSession(sess.id, 'codex', emptyId, { title: '空历史' }),
    );
    assert.equal(first.messages.length, 0);
    assert.equal(first.externalImports[`codex:${emptyId}`].messageCount, 0);
    const second = await withCodexHome(codexHome, () =>
      mgr.attachExternalSession(sess.id, 'codex', emptyId, { title: '空历史' }),
    );
    assert.equal(second.messages.length, 0);
    assert.equal(second.id, first.id);
    assert.deepEqual(second.engineSessions, {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('attachExternalSession creates a fresh session instead of writing into an unrelated chat', async () => {
  const dir = makeTmpDir();
  const codexHome = join(dir, 'codex-home');
  const freshId = 'dddddddd-eeee-4fff-8aaa-bbbbbbbbbbbb';
  mkdirSync(codexHome, { recursive: true });
  try {
    writeCodexRollout(codexHome, freshId, [
      { role: 'user', text: 'takeover-u' },
      { role: 'assistant', text: 'takeover-a' },
    ]);
    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const original = mgr.createSession(dir, 'codex');
    mgr.sessionStore.appendMessage(original.id, {
      id: 'existing-user',
      role: 'user',
      agent: 'codex',
      text: '已有内容',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const snapshot = JSON.stringify(mgr.getSession(original.id));

    const attached = await withCodexHome(codexHome, () =>
      mgr.attachExternalSession(original.id, 'codex', freshId, { title: '新接管' }),
    );
    assert.notEqual(attached.id, original.id);
    assert.equal(JSON.stringify(mgr.getSession(original.id)), snapshot);
    assert.equal(attached.messages.filter((m) => m.role !== 'system').length, 2);
    assert.deepEqual(attached.engineSessions, {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readExternalThreadFullHistory reports an invalid DSH record instead of returning empty', async () => {
  const dir = makeTmpDir();
  const dshHome = join(dir, 'dsh');
  const dshId = 'eeeeeeee-ffff-4aaa-8bbb-cccccccccccc';
  try {
    const sessionsDir = join(dshHome, 'storages', 'session_projcache', 'sessions');
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, `${dshId}.json`), '{not valid json', 'utf8');
    await assert.rejects(
      () => readExternalThreadFullHistory('dsh', dshId, { dshHomeOverride: dshHome }),
      (err) => {
        assert.ok(err instanceof ExternalHistoryReadError);
        assert.equal(err.code, 'invalid');
        assert.match(err.message, /eeeeeeee/);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readExternalThreadFullHistory imports raw DSH v4 history across compaction', async () => {
  const dir = makeTmpDir();
  const dshHome = join(dir, 'dsh');
  const dshId = 'session-12345678-1234-4234-8234-123456789abc';
  try {
    writeDshNativeLog(dshHome, dshId, [
      dshUser(0, 'first user'),
      dshAssistant(1, 'first answer'),
      dshUser(2, 'synthetic context', 'agent'),
      dshAssistant(3, 'second answer'),
      dshAssistant(4, 'compacted summary', {
        surfaceOp: { op: 'replace', startSeq: 0, endSeq: 3 },
      }),
      dshUser(5, 'after compaction'),
      dshAssistant(6, 'after answer'),
    ]);
    const turns = await readExternalThreadFullHistory('dsh', dshId, { dshHomeOverride: dshHome });
    assert.deepEqual(turns.map((turn) => turn.text), [
      'first user',
      'first answer',
      'second answer',
      'compacted summary',
      'after compaction',
      'after answer',
    ]);
    assert.deepEqual(turns.map((turn) => turn.role), [
      'user',
      'assistant',
      'assistant',
      'assistant',
      'user',
      'assistant',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const HAS_NODE_ZSTD =
  typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function';

test('readExternalThreadFullHistory decodes multi-frame DSH zstd logs', { skip: !HAS_NODE_ZSTD }, async () => {
  const dir = makeTmpDir();
  const dshHome = join(dir, 'dsh');
  const dshId = 'session-abcdefab-1234-4234-8234-abcdefabcdef';
  try {
    writeDshNativeLog(
      dshHome,
      dshId,
      [
        dshUser(0, 'zstd user 1'),
        dshAssistant(1, 'zstd answer 1'),
        dshUser(2, 'zstd user 2'),
        dshAssistant(3, 'zstd answer 2'),
      ],
      { zstd: true },
    );
    const turns = await readExternalThreadFullHistory('dsh', dshId, { dshHomeOverride: dshHome });
    assert.deepEqual(turns.map((turn) => turn.text), [
      'zstd user 1',
      'zstd answer 1',
      'zstd user 2',
      'zstd answer 2',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('attachExternalSession copies full DSH native history without a binding', async () => {
  const dir = makeTmpDir();
  const dshHome = join(dir, 'dsh');
  const dshId = 'session-99999999-8888-4777-8666-555555555555';
  const previousHome = process.env.DSH_HOME;
  try {
    writeDshNativeLog(dshHome, dshId, [
      dshUser(0, 'dsh user 1'),
      dshAssistant(1, 'dsh answer 1'),
      dshUser(2, 'dsh user 2'),
      dshAssistant(3, 'dsh answer 2'),
    ]);
    process.env.DSH_HOME = dshHome;
    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const sess = mgr.createSession(dir, 'dsh');
    const attached = await mgr.attachExternalSession(sess.id, 'dsh', dshId, { title: 'DSH 接管' });
    assert.deepEqual(
      attached.messages.filter((m) => m.role !== 'system').map((m) => m.text),
      ['dsh user 1', 'dsh answer 1', 'dsh user 2', 'dsh answer 2'],
    );
    assert.deepEqual(attached.engineSessions, {});
    assert.equal(attached.externalImports[`dsh:${dshId}`].messageCount, 4);
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readWorkspaceTaskboard folds rev revisions and computes status counts', () => {
  const dir = makeTmpDir();
  try {
    const collabDir = join(dir, 'collab');
    mkdirSync(collabDir, { recursive: true });
    const lines = [
      { type: 'task.upsert', task: { id: 't1', title: 'Old title', owner: 'alice', status: 'doing', rev: 1, updatedAt: '2026-12-08T10:00:00Z' } },
      { type: 'task.upsert', task: { id: 't2', title: 'Blocked one', owner: 'bob', status: 'blocked', rev: 1, updatedAt: '2026-12-08T11:00:00Z' } },
      { type: 'task.upsert', task: { id: 't3', title: 'Done old', owner: 'carol', status: 'done', rev: 1, updatedAt: '2026-12-08T09:00:00Z' } },
      { type: 'task.upsert', task: { id: 't1', title: 'New title', owner: 'alice', status: 'done', rev: 3, updatedAt: '2026-12-08T12:00:00Z' } },
      { type: 'task.upsert', task: { id: 't3', title: 'Done newest', owner: 'carol', status: 'done', rev: 2, updatedAt: '2026-12-08T13:00:00Z' } },
      { type: 'task.upsert', task: { id: 't1', title: 'Stale title', owner: 'alice', status: 'doing', rev: 2, updatedAt: '2026-12-08T14:00:00Z' } },
      { type: 'task.upsert', task: { id: 't4', title: 'Doing task', owner: 'dan', status: 'doing', rev: 1, updatedAt: '2026-12-08T08:00:00Z' } },
      'not json',
    ];
    writeFileSync(
      join(collabDir, 'taskboard.jsonl'),
      lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n',
      'utf8',
    );

    const board = readWorkspaceTaskboard(dir);
    assert.equal(board.taskboardPath, join(dir, 'collab', 'taskboard.jsonl'));
    assert.deepEqual(board.taskCounts, { total: 4, doing: 1, blocked: 1, done: 2 });
    assert.deepEqual(board.tasks.map((task) => task.id), ['t4', 't2', 't3', 't1']);
    assert.equal(board.tasks.find((task) => task.id === 't1').title, 'New title');
    assert.equal(board.tasks.find((task) => task.id === 't1').rev, 3);
    assert.equal(board.tasks.find((task) => task.id === 't3').title, 'Done newest');
    assert.ok(!board.tasks.some((task) => task.title === 'Stale title'));

    const missing = readWorkspaceTaskboard(join(dir, 'missing'));
    assert.deepEqual(missing.taskCounts, { total: 0, doing: 0, blocked: 0, done: 0 });
    assert.deepEqual(missing.tasks, []);
    assert.equal(missing.taskboardPath, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readDshExternalSessions unwraps the cache record and sums real token totals', () => {
  const dir = makeTmpDir();
  try {
    const sessionsDir = join(dir, 'storages', 'session_projcache', 'sessions');
    mkdirSync(sessionsDir, { recursive: true });
    const cache = {
      version: 7,
      record: {
        identity: { cwd: 'D:\\agent-hub' },
        rows: {
          title: { val: 'DSH cache title' },
          workingDirectory: { val: 'D:\\agent-hub' },
          modelSelection: { val: { lastUsed: { model: 'deepseek-reasoner' } } },
          tokenUsage: {
            val: {
              totals: { uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 30 },
            },
          },
        },
      },
    };
    writeFileSync(join(sessionsDir, 'session-test-001.json'), JSON.stringify(cache), 'utf8');

    const snapshot = readDshExternalSessions(dir);
    assert.equal(snapshot.threads.length, 1);
    assert.equal(snapshot.threads[0].id, 'session-test-001');
    assert.equal(snapshot.threads[0].title, 'DSH cache title');
    assert.equal(snapshot.threads[0].cwd, 'D:\\agent-hub');
    assert.equal(snapshot.threads[0].model, 'deepseek-reasoner');
    assert.equal(snapshot.threads[0].totalTokens, 60);
    assert.ok(snapshot.models.some((model) => model.id === 'deepseek-reasoner'));
    assert.ok(snapshot.models.some((model) => model.id === 'deepseek-flash'));

    const usage = readDshUsageSummary(dir);
    assert.equal(usage.totalTokens, 60);
    assert.equal(usage.inputTokens, 10);
    assert.equal(usage.outputTokens, 20);
    assert.equal(usage.cachedTokens, 30);
    assert.equal(usage.planLabel, 'DeepSeek 订阅账号');
    assert.match(usage.quotaNote, /DSH 客户端未暴露本地余额接口/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDshSpawnSpec writes a project-local model overlay under dataDir/patches', () => {
  const dir = makeTmpDir();
  try {
    const dataDir = join(dir, 'data');
    const config = {
      exePath: process.execPath,
      cliPath: join(dir, 'fake-dsh-cli.mjs'),
      profile: 'headless',
      patchPath: '',
      defaultModel: 'deepseek-flash',
      maxConcurrent: 1,
      timeoutMs: 1000,
    };
    const payload = {
      sessionId: 's1',
      messageId: 'm1',
      cwd: dir,
      label: 'test',
      prompt: 'implement it',
      model: 'deepseek-reasoner',
    };
    const spec = buildDshSpawnSpec(config, payload, dataDir);
    const expectedPatch = resolve(dataDir, 'patches', 'dsh-model-deepseek-reasoner.yml');
    const patchIndex = spec.args.indexOf('--patch');
    assert.ok(patchIndex >= 0);
    assert.equal(spec.args[patchIndex + 1], expectedPatch);
    assert.ok(existsSync(expectedPatch));

    const yaml = readFileSync(expectedPatch, 'utf8');
    assert.match(yaml, /- id: credentials\n  disabled: false/);
    assert.match(yaml, /- id: agent-default-model/);
    assert.match(yaml, /provider: deepseek-account/);
    assert.match(yaml, /model: "deepseek-reasoner"/);
    assert.ok(expectedPatch.startsWith(resolve(dataDir, 'patches')));
    assert.ok(!expectedPatch.includes('.dsh'));

    // Reusing the model reuses the same generated overlay.
    const second = buildDshSpawnSpec(config, payload, dataDir);
    assert.equal(second.args[second.args.indexOf('--patch') + 1], expectedPatch);

    const basePatch = join(dir, 'account.yml');
    const base = '- id: agent-default-model\n  config:\n    provider: custom\n    model: custom-model\n    reasoningEffort: high\n';
    writeFileSync(basePatch, base, 'utf8');

    const managed = buildDshSpawnSpec({ ...config, patchPath: basePatch }, payload, dataDir, true);
    assert.deepEqual(managed.args.slice(3, -1), ['--patch', basePatch, '--patch', expectedPatch]);
    assert.match(readFileSync(expectedPatch, 'utf8'), /provider: deepseek-account\n    model: "deepseek-reasoner"/);

    const custom = buildDshSpawnSpec({ ...config, patchPath: basePatch }, payload, dataDir);
    assert.deepEqual(custom.args.slice(3, -1), ['--patch', basePatch]);
    assert.equal(readFileSync(basePatch, 'utf8'), base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseLeadDispatch extracts and sanitizes tape-dispatch delegations', () => {
  const fence = '```';
  const payload = {
    delegations: [
      {
        to: 'dsh',
        kind: 'task',
        title: 'Inspect parser',
        prompt: 'Read src/core/foo.ts and report the parser behavior.',
        sandbox: 'workspace-write',
        writeScopes: ['src/core/foo.ts'],
      },
      {
        to: 'codex',
        kind: 'review',
        title: 'Review parser',
        prompt: 'Review the parser changes and list risks.',
        sandbox: 'workspace-write',
      },
    ],
  };
  const text = `Plan first.\n${fence}tape-dispatch\n${JSON.stringify(payload)}\n${fence}\nThanks.`;
  const parsed = parseLeadDispatch(text, { leadAgent: 'anti', maxAllowed: 5 });

  assert.equal(parsed.delegations.length, 2);
  assert.equal(parsed.delegations[0].to, 'dsh');
  assert.equal(parsed.delegations[0].kind, 'task');
  assert.equal(parsed.delegations[0].sandbox, 'workspace-write');
  assert.equal(parsed.delegations[1].to, 'codex');
  assert.equal(parsed.delegations[1].kind, 'review');
  assert.equal(parsed.delegations[1].sandbox, 'read-only');
  assert.equal(parsed.warnings.length, 0);
  assert.ok(parsed.cleanText.startsWith('Plan first.'));
  assert.ok(parsed.cleanText.endsWith('Thanks.'));
  assert.ok(!parsed.cleanText.includes('tape-dispatch'));
  assert.ok(!parsed.cleanText.includes('"delegations"'));

  const uppercaseFence = `A\n${fence}TAPE-DISPATCH\n${JSON.stringify({
    delegations: [{ to: 'dsh', title: 'Default kind', prompt: 'Return X.' }],
  })}\n${fence}\nB`;
  const upper = parseLeadDispatch(uppercaseFence, { leadAgent: 'anti', maxAllowed: 2 });
  assert.equal(upper.delegations.length, 1);
  assert.equal(upper.delegations[0].kind, 'task');
  assert.equal(upper.delegations[0].sandbox, 'read-only');
  assert.ok(upper.cleanText.startsWith('A'));
  assert.ok(upper.cleanText.endsWith('B'));

  const multiple = [
    `${fence}tape-dispatch`,
    JSON.stringify({ delegations: [{ to: 'dsh', title: 'First', prompt: 'First prompt.' }] }),
    fence,
    'middle prose',
    `${fence}tape-dispatch`,
    JSON.stringify({ delegations: [{ to: 'codex', title: 'Last', prompt: 'Last prompt.' }] }),
    fence,
  ].join('\n');
  const last = parseLeadDispatch(multiple, { leadAgent: 'anti', maxAllowed: 5 });
  assert.equal(last.delegations.length, 1);
  assert.equal(last.delegations[0].to, 'codex');
  assert.equal(last.delegations[0].title, 'Last');
  assert.ok(last.cleanText.includes('middle prose'));
  assert.ok(!last.cleanText.includes('tape-dispatch'));
});

test('Lead write access requires a specific workspace-relative scope', () => {
  const fence = '```';
  const base = { to: 'codex', kind: 'task', title: 'Worker', prompt: 'Inspect source', sandbox: 'workspace-write' };
  for (const writeScopes of [undefined, [], ['.'], ['./']]) {
    const payload = JSON.stringify({ delegations: [{ ...base, writeScopes }] });
    const result = parseLeadDispatch(fence + 'tape-dispatch\n' + payload + '\n' + fence, { leadAgent: 'codex', maxAllowed: 1 });
    assert.equal(result.delegations[0].sandbox, 'read-only');
    assert.ok(result.warnings.some((warning) => warning.includes('writeScopes')));
  }
});

test('parseLeadDispatch allows same-engine workers and enforces target and delegation caps and handles plain replies', () => {
  const fence = '```';
  const guarded = [
    'Delegating.',
    `${fence}tape-dispatch`,
    JSON.stringify({
      delegations: [
        { to: 'anti', kind: 'task', title: 'Second Antigravity process', prompt: 'Inspect the source.' },
        { to: 'gpt', kind: 'task', title: 'Unknown', prompt: 'Do unknown.' },
        { to: 'dsh', kind: 'task', title: 'Valid', prompt: 'Do valid work.' },
        { to: 'codex', kind: 'task', title: 'Valid 2', prompt: 'Do more valid work.' },
        { to: 'dsh', kind: 'task', title: 'No prompt' },
      ],
    }),
    fence,
  ].join('\n');

  const parsed = parseLeadDispatch(guarded, { leadAgent: 'anti', maxAllowed: 1 });
  assert.equal(parsed.delegations.length, 1);
  assert.equal(parsed.delegations[0].to, 'anti');
  assert.ok(parsed.warnings.some((warning) => warning.toLowerCase().includes('invalid target')));
  assert.ok(parsed.warnings.some((warning) => warning.toLowerCase().includes('cap')));
  assert.ok(parsed.warnings.some((warning) => warning.toLowerCase().includes('prompt')));

  const invalidJson = `before\n${fence}tape-dispatch\nnot valid json\n${fence}\nafter`;
  const invalid = parseLeadDispatch(invalidJson, { leadAgent: 'anti', maxAllowed: 3 });
  assert.deepEqual(invalid.delegations, []);
  assert.equal(invalid.warnings.length, 1);
  assert.ok(!invalid.cleanText.includes('tape-dispatch'));

  const plain = 'This is a direct answer with no delegation.';
  const direct = parseLeadDispatch(plain, { leadAgent: 'anti', maxAllowed: 3 });
  assert.deepEqual(direct.delegations, []);
  assert.equal(direct.cleanText, plain);
  assert.deepEqual(direct.warnings, []);
});

test('Lead protocol prompts carry guardrails and synthesis context', () => {
  assert.equal(clampLeadRounds(undefined), 2);
  assert.equal(clampLeadRounds(0), 1);
  assert.equal(clampLeadRounds(99), 3);
  assert.equal(clampLeadDelegations(undefined), 6);
  assert.equal(clampLeadDelegations(0), 1);
  assert.equal(clampLeadDelegations(99), 12);

  const leadPrompt = buildLeadPrompt({
    userPrompt: 'Investigate the parser.',
    leadAgent: 'anti',
    availableWorkers: ['anti', 'codex', 'dsh'],
    remainingDelegations: 2,
    round: 1,
    maxRounds: 2,
  });
  assert.match(leadPrompt, /tape-dispatch/);
  assert.match(leadPrompt, /delegations array/);
  assert.match(leadPrompt, /at most 2 subtasks/);
  assert.match(leadPrompt, /including the orchestrator engine/);
  assert.match(leadPrompt, /codex, dsh/);

  const resume = availableWorkers => buildLeadPrompt({
    userPrompt: 'Verify the parser.', leadAgent: 'codex', round: 1, maxRounds: 2,
    remainingDelegations: 1, availableWorkers, isResumedThread: true, canProposeEdits: false,
  });
  const resumed = resume(['anti']);
  const example = JSON.parse(resumed.match(/\{"delegations":\[.*\]\}/)[0]);
  assert.equal(example.delegations[0].to, 'anti');
  assert.equal(example.delegations[0].kind, 'review');
  assert.match(resumed, /smallest team/);
  assert.match(resume([]), /No dispatch is available/);
  assert.doesNotMatch(resume([]), /"delegations"/);

  const subtask = {
    id: 'subtask-1',
    round: 1,
    agent: 'dsh',
    kind: 'task',
    title: 'Inspect parser',
    prompt: 'Inspect it.',
    status: 'completed',
    text: 'DSH-SYNTHESIS-OUTPUT',
    createdAt: new Date().toISOString(),
    durationMs: 42,
  };
  const synthesisPrompt = buildLeadSynthesisPrompt({
    round: 2,
    maxRounds: 3,
    remainingDelegations: 1,
    operationReceipts: [
      { jobId: 'current-job', kind: 'command_exec', decision: 'allow_once', outcome: { status: 'applied', exitCode: 0, paths: [] } },
      { jobId: 'old-job', kind: 'command_exec', decision: 'deny', outcome: { status: 'failed', exitCode: 9, paths: [] } },
    ],
    results: [
      {
        subtask: { ...subtask, jobId: 'current-job' },
        truncatedText: 'DSH-SYNTHESIS-OUTPUT',
        finalFilePath: 'C:\\jobs\\job-dsh-1\\final.txt',
      },
    ],
  });
  assert.match(synthesisPrompt, /synthesize the worker results/);
  assert.match(synthesisPrompt, /dsh/);
  assert.match(synthesisPrompt, /Status: completed/);
  assert.match(synthesisPrompt, /Duration: 42ms/);
  assert.match(synthesisPrompt, /Current Tape execution receipts: .*"exitCode":0/);
  assert.doesNotMatch(synthesisPrompt, /"exitCode":9/);
  assert.match(synthesisPrompt, /DSH-SYNTHESIS-OUTPUT/);
  assert.match(synthesisPrompt, /C:\\jobs\\job-dsh-1\\final\.txt/);
  assert.match(synthesisPrompt, /remainingDelegations 1 is greater than 0/);

  const noMore = buildLeadSynthesisPrompt({
    round: 3,
    maxRounds: 3,
    remainingDelegations: 1,
    results: [{ subtask, truncatedText: 'DSH-SYNTHESIS-OUTPUT' }],
  });
  assert.match(noMore, /Do not emit another tape-dispatch block/);
});

test('EngineManager sendLeadTask runs Lead -> workers -> synthesis end-to-end', async () => {
  const dir = makeTmpDir();
  try {
    const fakeAntiJs = join(dir, 'fake-lead-anti.mjs');
    const fakeAntiCmd = join(dir, 'fake-lead-anti.cmd');
    const fakeDshJs = join(dir, 'fake-lead-dsh.mjs');
    const fakeCodexJs = join(dir, 'fake-lead-codex.mjs');
    const fakeCodexCmd = join(dir, 'fake-lead-codex.cmd');

    writeFileSync(
      fakeAntiJs,
      `
import { existsSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'usage' || args[0] === 'models') process.exit(0);
const allArgs = args.join(' ');
const marker = new URL('./lead-round.marker', import.meta.url);
const round = existsSync(marker) ? 2 : 1;
writeFileSync(marker, String(round));
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
emit({ event: 'init', conversation_id: 'lead-conv-001' });
if (args.includes('--resume') || round > 1) {
  const text = 'FINAL-SYNTHESIS dsh=' + allArgs.includes('DSH-WORKER-OUTPUT') + ' codex=' + allArgs.includes('CODEX-WORKER-OUTPUT');
  emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } });
  emit({ event: 'result', result: { conversation_id: 'lead-conv-001', status: 'SUCCESS', response: text, usage: { input_tokens: 150, output_tokens: 30, total_tokens: 180 } } });
} else {
  const fence = String.fromCharCode(96, 96, 96);
  const dispatch = { delegations: [
    { to: 'dsh', kind: 'task', title: 'DSH worker task', prompt: 'Use the dsh worker. Return DSH-WORKER-OUTPUT.' },
    { to: 'codex', kind: 'review', title: 'Codex worker review', prompt: 'Use the codex worker. Return CODEX-WORKER-OUTPUT.', sandbox: 'workspace-write' }
  ] };
  const text = 'Lead plan: delegate two independent checks.\\n' + fence + 'tape-dispatch\\n' + JSON.stringify(dispatch) + '\\n' + fence;
  emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } });
  emit({ event: 'result', result: { conversation_id: 'lead-conv-001', status: 'SUCCESS', response: text, usage: { input_tokens: 120, output_tokens: 20, total_tokens: 140 } } });
}
`,
      'utf8',
    );
    writeFakeCmd(fakeAntiCmd, fakeAntiJs);

    writeFileSync(
      fakeDshJs,
      `
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  emit({ type: 'session', sessionId: 'dsh-worker-session-001' });
  emit({ type: 'thinking', text: 'dsh thinking' });
  emit({ type: 'text', text: 'DSH-WORKER-OUTPUT' });
  emit({ type: 'status', phase: 'step_end', usage: { inputTokens: 200, outputTokens: 20, cacheReadTokens: 5, totalTokens: 220 } });
  emit({ type: 'final', sessionId: 'dsh-worker-session-001', text: 'DSH-WORKER-OUTPUT' });
});
`,
      'utf8',
    );

    writeFileSync(
      fakeCodexJs,
      `
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  emit({ type: 'thread.started', thread_id: '11111111-1111-4111-8111-111111111111' });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'CODEX-WORKER-OUTPUT' } });
  emit({ type: 'turn.completed', usage: { input_tokens: 300, cached_input_tokens: 30, output_tokens: 40 } });
});
`,
      'utf8',
    );
    writeFakeCmd(fakeCodexCmd, fakeCodexJs);

    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const cfg = mgr.getConfig();
    cfg.engines.anti.exePath = fakeAntiCmd;
    cfg.engines.anti.sandbox = false;
    cfg.engines.codex.exePath = fakeCodexCmd;
    cfg.engines.codex.autoDiscover = false;
    cfg.engines.dsh.exePath = process.execPath;
    cfg.engines.dsh.cliPath = fakeDshJs;
    cfg.engines.dsh.profile = 'headless';
    cfg.engines.dsh.patchPath = '';
    mgr.saveConfig(cfg);

    const events = [];
    mgr.subscribe((event) => events.push(event));
    const session = mgr.createSession(dir, 'anti');
    const task = mgr.sendLeadTask({
      sessionId: session.id,
      leadAgent: 'anti',
      prompt: 'Investigate the parser and synthesize the findings.',
      maxRounds: 2,
      maxDelegations: 3,
    });

    assert.match(task.runId, /^run-lead-/);
    const finalMessage = await waitUntil(() => {
      const current = mgr.getSession(session.id);
      const message = current.messages.find((m) => m.id === task.messageId);
      return message && message.status === 'completed' ? message : null;
    }, 10_000);

    assert.equal(finalMessage.mode, 'lead');
    assert.equal(finalMessage.leadRound, 2);
    assert.equal(finalMessage.leadMaxRounds, 2);
    assert.equal(finalMessage.leadMaxDelegations, 3);
    assert.equal(finalMessage.subtasks.length, 2);
    const dshSubtask = finalMessage.subtasks.find((subtask) => subtask.agent === 'dsh');
    const codexSubtask = finalMessage.subtasks.find((subtask) => subtask.agent === 'codex');
    assert.equal(dshSubtask.kind, 'task');
    assert.equal(dshSubtask.status, 'completed');
    assert.match(dshSubtask.text, /DSH-WORKER-OUTPUT/);
    assert.equal(codexSubtask.kind, 'review');
    assert.equal(codexSubtask.status, 'completed');
    assert.match(codexSubtask.text, /CODEX-WORKER-OUTPUT/);
    assert.match(finalMessage.text, /FINAL-SYNTHESIS/);
    assert.match(finalMessage.text, /dsh=true/);
    assert.match(finalMessage.text, /codex=true/);
    assert.ok(!finalMessage.text.includes('tape-dispatch'));
    assert.ok(finalMessage.usage.inputTokens > 0);

    const subtaskEvents = events.filter((event) => event.type === 'lead_subtask_updated');
    assert.ok(subtaskEvents.length >= 2);
    assert.ok(subtaskEvents.some((event) => event.payload.subtask.agent === 'dsh'));
    assert.ok(subtaskEvents.some((event) => event.payload.subtask.status === 'completed'));

    assert.ok(mgr.usageStore.getToday('anti').calls >= 2);
    assert.ok(mgr.usageStore.getToday('dsh').calls >= 1);
    assert.ok(mgr.usageStore.getToday('codex').calls >= 1);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows transient lock from background quota refresh
    }
  }
});

test('EngineManager cancelLeadRun cancels an in-flight Lead run and its subtasks', async () => {
  const dir = makeTmpDir();
  try {
    const fakeAntiJs = join(dir, 'fake-cancel-anti.mjs');
    const fakeAntiCmd = join(dir, 'fake-cancel-anti.cmd');
    const fakeDshJs = join(dir, 'fake-cancel-dsh.mjs');

    writeFileSync(
      fakeAntiJs,
      `
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
emit({ event: 'init', conversation_id: 'cancel-lead-conv' });
const fence = String.fromCharCode(96, 96, 96);
const dispatch = { delegations: [{ to: 'dsh', kind: 'task', title: 'Slow worker', prompt: 'SLOW-WORKER wait for instructions.' }] };
const text = 'Delegating to a slow worker.\\n' + fence + 'tape-dispatch\\n' + JSON.stringify(dispatch) + '\\n' + fence;
emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } });
emit({ event: 'result', result: { conversation_id: 'cancel-lead-conv', status: 'SUCCESS', response: text, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
`,
      'utf8',
    );
    writeFakeCmd(fakeAntiCmd, fakeAntiJs);

    writeFileSync(
      fakeDshJs,
      `
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  emit({ type: 'session', sessionId: 'slow-worker-session' });
  emit({ type: 'text', text: 'SLOW-WORKER-STARTED' });
  setTimeout(() => process.exit(0), 10000);
});
`,
      'utf8',
    );

    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data'), disableBackgroundServices: true });
    mgr.refreshAgyQuota = async () => [];
    mgr.refreshAgyModels = async () => [];
    mgr.refreshDshBalance = async () => {};
    const cfg = mgr.getConfig();
    cfg.engines.anti.exePath = fakeAntiCmd;
    cfg.engines.anti.sandbox = false;
    cfg.engines.dsh.exePath = process.execPath;
    cfg.engines.dsh.cliPath = fakeDshJs;
    cfg.engines.dsh.profile = 'headless';
    cfg.engines.dsh.patchPath = '';
    mgr.saveConfig(cfg);

    const events = [];
    mgr.subscribe((event) => events.push(event));
    const session = mgr.createSession(dir, 'anti');
    const task = mgr.sendLeadTask({
      sessionId: session.id,
      leadAgent: 'anti',
      prompt: 'Start a slow task.',
      maxRounds: 2,
      maxDelegations: 2,
    });

    const runningSubtask = await waitUntil(() => {
      const current = mgr.getSession(session.id);
      const message = current.messages.find((m) => m.id === task.messageId);
      const subtask = message?.subtasks?.[0];
      return subtask && subtask.status === 'running' && subtask.jobId ? subtask : null;
    }, 8000);

    const cancel = mgr.cancelLeadRun(task.messageId);
    assert.equal(cancel.canceled, true);

    const finalMessage = mgr.getSession(session.id).messages.find((m) => m.id === task.messageId);
    assert.equal(finalMessage.status, 'canceled');
    assert.equal(finalMessage.subtasks.length, 1);
    assert.equal(finalMessage.subtasks[0].status, 'canceled');
    assert.ok(
      events.some(
        (event) =>
          event.type === 'lead_subtask_updated' && event.payload.subtask.status === 'canceled',
      ),
    );
    assert.equal(mgr.cancelLeadRun(task.messageId).canceled, false);

    await mgr.jobStore.wait(runningSubtask.jobId, 5000);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Council protocol clamps rounds, normalizes participants, parses stances, and builds prompts', () => {
  assert.equal(clampCouncilRounds(undefined), 2);
  assert.equal(clampCouncilRounds(0), 1);
  assert.equal(clampCouncilRounds(99), 3);
  assert.equal(clampCouncilRounds(2.9), 2);
  assert.equal(clampCouncilRounds(Number.NaN), 2);

  assert.deepEqual(normalizeCouncilParticipants(['dsh', 'anti', 'dsh', 'bogus']), ['dsh', 'anti']);
  assert.deepEqual(normalizeCouncilParticipants(['codex']), ['anti', 'codex', 'dsh']);
  assert.deepEqual(normalizeCouncilParticipants(undefined), ['anti', 'codex', 'dsh']);
  assert.deepEqual(normalizeCouncilParticipants(['anti', 'nope', 'codex', 'anti']), ['anti', 'codex']);

  assert.deepEqual(parseCouncilStance('[STANCE: approve]\nLooks good.'), {
    stance: 'approve',
    cleanText: 'Looks good.',
  });
  assert.equal(parseCouncilStance('[Stance：Amend]\nPlease add tests.').stance, 'amend');
  assert.equal(parseCouncilStance('[STANCE: approve] inline critique').cleanText, 'inline critique');
  const objectStance = parseCouncilStance('intro\n[STANCE: object]\nUnsafe.');
  assert.equal(objectStance.stance, 'object');
  assert.equal(objectStance.cleanText, 'intro\nUnsafe.');
  assert.deepEqual(parseCouncilStance('No tag here.'), {
    stance: 'amend',
    cleanText: 'No tag here.',
  });

  const proposalPrompt = buildCouncilProposalPrompt({
    userPrompt: 'Design the parser migration.',
    agent: 'dsh',
    participants: ['anti', 'codex', 'dsh'],
  });
  assert.match(proposalPrompt, /Round 1 \(independent proposal\)/);
  assert.match(proposalPrompt, /read-only/);
  assert.match(proposalPrompt, /Core Approach/);
  assert.match(proposalPrompt, /Key Tradeoffs\/Risks/);
  assert.match(proposalPrompt, /Actionable Steps/);
  assert.match(proposalPrompt, /Design the parser migration/);
  assert.match(proposalPrompt, /anti, codex/);

  const peerEntry = {
    id: 'council-peer-1',
    round: 1,
    phase: 'propose',
    agent: 'codex',
    stance: 'propose',
    status: 'completed',
    text: 'X'.repeat(2500),
    createdAt: new Date().toISOString(),
  };
  const critiquePrompt = buildCouncilCritiquePrompt({
    userPrompt: 'Design the parser migration.',
    agent: 'anti',
    round: 2,
    maxRounds: 3,
    previousEntries: [
      { entry: peerEntry, finalFilePath: 'C:\\jobs\\job-codex-1\\final.txt' },
      { entry: { ...peerEntry, id: 'council-peer-2', agent: 'dsh', text: 'SHORT-PEER-OUTPUT' } },
    ],
  });
  assert.match(critiquePrompt, /Round 2 of 3 \(critique\)/);
  assert.match(critiquePrompt, /\[STANCE: approve\]/);
  assert.match(critiquePrompt, /read-only/);
  assert.match(critiquePrompt, /C:\\jobs\\job-codex-1\\final\.txt/);
  assert.match(critiquePrompt, /SHORT-PEER-OUTPUT/);
  assert.match(critiquePrompt, /truncated/);
  assert.ok(!critiquePrompt.includes('X'.repeat(2001)));

  const verdictPrompt = buildCouncilVerdictPrompt({
    userPrompt: 'Design the parser migration.',
    chairAgent: 'anti',
    converged: true,
    totalRounds: 2,
    entries: [
      { entry: peerEntry, finalFilePath: 'C:\\jobs\\job-codex-1\\final.txt' },
      { entry: { ...peerEntry, id: 'council-peer-2', agent: 'dsh', text: 'SHORT-PEER-OUTPUT' } },
    ],
  });
  assert.match(verdictPrompt, /chair \(engine anti\)/);
  assert.match(verdictPrompt, /converged early/);
  assert.match(verdictPrompt, /共识结论（可直接执行）/);
  assert.match(verdictPrompt, /关键采纳与修订点/);
  assert.match(verdictPrompt, /剩余分歧与需人工拍板项/);
  assert.match(verdictPrompt, /推荐下一步行动/);
  assert.match(verdictPrompt, /SHORT-PEER-OUTPUT/);
  assert.match(verdictPrompt, /C:\\jobs\\job-codex-1\\final\.txt/);
});

test('EngineManager sendCouncilTask proposes, critiques, converges early, and chairs the verdict', async () => {
  const dir = makeTmpDir();
  try {
    const fakeAntiJs = join(dir, 'fake-council-anti.mjs');
    const fakeAntiCmd = join(dir, 'fake-council-anti.cmd');
    const fakeCodexJs = join(dir, 'fake-council-codex.mjs');
    const fakeCodexCmd = join(dir, 'fake-council-codex.cmd');
    const fakeDshJs = join(dir, 'fake-council-dsh.mjs');

    writeFileSync(
      fakeAntiJs,
      `
const args = process.argv.slice(2);
if (args[0] === 'usage' || args[0] === 'models') process.exit(0);
const allArgs = args.join(' ');
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
emit({ event: 'init', conversation_id: 'council-anti-conv' });
let text;
if (allArgs.includes('final structured synthesis in Chinese Markdown')) {
  const peers = allArgs.includes('PROPOSAL-CODEX') && allArgs.includes('PROPOSAL-DSH');
  text = 'VERDICT-ANTI peers=' + (peers ? 'yes' : 'no') + ' consensus-synthesis';
} else if (allArgs.includes('independent proposal') || allArgs.includes('Round 1')) {
  text = 'PROPOSAL-ANTI core approach read-only';
} else {
  text = '[STANCE: approve]\\nCRITIQUE-ANTI';
}
emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } });
emit({ event: 'result', result: { conversation_id: 'council-anti-conv', status: 'SUCCESS', response: text, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
`,
      'utf8',
    );
    writeFakeCmd(fakeAntiCmd, fakeAntiJs);

    writeFileSync(
      fakeCodexJs,
      `
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  emit({ type: 'thread.started', thread_id: '22222222-2222-4222-8222-222222222222' });
  let text = 'PROPOSAL-CODEX core approach read-only';
  if (!input.includes('independent proposal')) text = '[STANCE: approve]\\nCRITIQUE-CODEX';
  emit({ type: 'item.completed', item: { type: 'agent_message', text: text } });
  emit({ type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 8 } });
});
`,
      'utf8',
    );
    writeFakeCmd(fakeCodexCmd, fakeCodexJs);

    writeFileSync(
      fakeDshJs,
      `
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  emit({ type: 'session', sessionId: 'council-dsh-session' });
  const text = input.includes('independent proposal')
    ? 'PROPOSAL-DSH core approach read-only'
    : '[STANCE: approve]\\nCRITIQUE-DSH';
  emit({ type: 'text', text: text });
  emit({ type: 'status', phase: 'step_end', usage: { inputTokens: 30, outputTokens: 9, totalTokens: 39 } });
  emit({ type: 'final', sessionId: 'council-dsh-session', text: text });
});
`,
      'utf8',
    );

    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const cfg = mgr.getConfig();
    cfg.engines.anti.exePath = fakeAntiCmd;
    cfg.engines.anti.sandbox = false;
    cfg.engines.codex.exePath = fakeCodexCmd;
    cfg.engines.codex.autoDiscover = false;
    cfg.engines.dsh.exePath = process.execPath;
    cfg.engines.dsh.cliPath = fakeDshJs;
    cfg.engines.dsh.profile = 'headless';
    cfg.engines.dsh.patchPath = '';
    mgr.saveConfig(cfg);

    const events = [];
    mgr.subscribe((event) => events.push(event));
    const session = mgr.createSession(dir, 'anti');
    const task = mgr.sendCouncilTask({
      sessionId: session.id,
      prompt: 'Design the parser migration and list the rollout risks.',
      participants: ['anti', 'codex', 'dsh'],
      chairAgent: 'anti',
      maxRounds: 3,
    });

    assert.match(task.runId, /^run-council-/);
    const finalMessage = await waitUntil(() => {
      const current = mgr.getSession(session.id);
      const message = current.messages.find((item) => item.id === task.messageId);
      return message && message.status === 'completed' ? message : null;
    }, 15_000);

    assert.equal(finalMessage.mode, 'council');
    assert.equal(finalMessage.agent, 'anti');
    assert.equal(finalMessage.councilPhase, 'done');
    assert.equal(finalMessage.councilConverged, true);
    assert.equal(finalMessage.councilRound, 2);
    assert.equal(finalMessage.councilMaxRounds, 3);
    assert.equal(finalMessage.councilChair, 'anti');
    assert.deepEqual(finalMessage.councilParticipants, ['anti', 'codex', 'dsh']);
    assert.equal(finalMessage.councilEntries.length, 6);

    const proposals = finalMessage.councilEntries.filter((entry) => entry.phase === 'propose');
    const critiques = finalMessage.councilEntries.filter((entry) => entry.phase === 'critique');
    assert.equal(proposals.length, 3);
    assert.equal(critiques.length, 3);
    assert.ok(proposals.every((entry) => entry.round === 1));
    assert.ok(proposals.every((entry) => entry.stance === 'propose'));
    assert.ok(proposals.every((entry) => entry.status === 'completed'));
    assert.ok(proposals.every((entry) => entry.text.startsWith('PROPOSAL-')));
    assert.ok(critiques.every((entry) => entry.round === 2));
    assert.ok(critiques.every((entry) => entry.stance === 'approve'));
    assert.ok(critiques.every((entry) => entry.status === 'completed'));
    assert.ok(critiques.every((entry) => !entry.text.includes('[STANCE')));
    assert.ok(!finalMessage.councilEntries.some((entry) => entry.round === 3));

    assert.match(finalMessage.text, /VERDICT-ANTI/);
    assert.match(finalMessage.text, /peers=yes/);
    assert.ok(finalMessage.usage.inputTokens > 0);

    const councilEvents = events.filter((event) => event.type === 'council_entry_updated');
    assert.ok(councilEvents.length >= 6);
    assert.ok(councilEvents.some((event) => event.payload.councilPhase === 'proposing'));
    assert.ok(councilEvents.some((event) => event.payload.councilPhase === 'critiquing'));
    assert.ok(councilEvents.some((event) => event.payload.entry.status === 'completed'));

    assert.ok(mgr.usageStore.getToday('anti').calls >= 3);
    assert.ok(mgr.usageStore.getToday('codex').calls >= 2);
    assert.ok(mgr.usageStore.getToday('dsh').calls >= 2);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows transient lock from background quota refresh
    }
  }
});

test('EngineManager cancelCouncilRun cancels an in-flight Council run cleanly', async () => {
  const dir = makeTmpDir();
  try {
    const fakeAntiJs = join(dir, 'fake-cancel-council-anti.mjs');
    const fakeAntiCmd = join(dir, 'fake-cancel-council-anti.cmd');
    const fakeDshJs = join(dir, 'fake-cancel-council-dsh.mjs');

    writeFileSync(
      fakeAntiJs,
      `
const args = process.argv.slice(2);
if (args[0] === 'usage' || args[0] === 'models') process.exit(0);
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
emit({ event: 'init', conversation_id: 'cancel-council-anti-conv' });
emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'PROPOSAL-ANTI-SLOW' } });
setTimeout(() => process.exit(0), 10000);
`,
      'utf8',
    );
    writeFakeCmd(fakeAntiCmd, fakeAntiJs);

    writeFileSync(
      fakeDshJs,
      `
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  emit({ type: 'session', sessionId: 'cancel-council-dsh-session' });
  emit({ type: 'text', text: 'PROPOSAL-DSH-SLOW' });
  setTimeout(() => process.exit(0), 10000);
});
`,
      'utf8',
    );

    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const cfg = mgr.getConfig();
    cfg.engines.anti.exePath = fakeAntiCmd;
    cfg.engines.anti.sandbox = false;
    cfg.engines.dsh.exePath = process.execPath;
    cfg.engines.dsh.cliPath = fakeDshJs;
    cfg.engines.dsh.profile = 'headless';
    cfg.engines.dsh.patchPath = '';
    mgr.saveConfig(cfg);

    const events = [];
    mgr.subscribe((event) => events.push(event));
    const session = mgr.createSession(dir, 'anti');
    const task = mgr.sendCouncilTask({
      sessionId: session.id,
      prompt: 'Try a council run that should be canceled.',
      participants: ['anti', 'dsh'],
      chairAgent: 'anti',
      maxRounds: 3,
    });

    const running = await waitUntil(() => {
      const current = mgr.getSession(session.id);
      const message = current.messages.find((item) => item.id === task.messageId);
      const entries = message?.councilEntries ?? [];
      if (entries.length < 2) return null;
      return entries.every((entry) => entry.status === 'running' && entry.jobId) ? entries : null;
    }, 8_000);
    const jobIds = running.map((entry) => entry.jobId);

    const cancel = mgr.cancelCouncilRun(task.messageId);
    assert.equal(cancel.canceled, true);

    const finalMessage = mgr.getSession(session.id).messages.find((item) => item.id === task.messageId);
    assert.equal(finalMessage.status, 'canceled');
    assert.equal(finalMessage.councilPhase, 'done');
    assert.ok(finalMessage.councilEntries.every((entry) => entry.status === 'canceled'));
    assert.ok(
      events.some(
        (event) =>
          event.type === 'council_entry_updated' && event.payload.entry.status === 'canceled',
      ),
    );
    assert.equal(mgr.cancelCouncilRun(task.messageId).canceled, false);

    for (const jobId of jobIds) await mgr.jobStore.wait(jobId, 5000);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows transient lock from background quota refresh
    }
  }
});

test('workspace commands end with a result analysis and omit terminal logs', async (context) => {
  const { createRequire } = await import('node:module');
  const { fileURLToPath } = await import('node:url');
  const { build } = await import('../scripts/esbuild-runtime.mjs');
  const require = createRequire(import.meta.url);
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const componentDir = new URL('../src/renderer/components/', import.meta.url);
  const source = readFileSync(new URL('ChatTimeline.tsx', componentDir), 'utf8');
  const compiled = await build({
    stdin: {
      contents: `${source}\nexport { AssistantTurn };\nexport { LocaleProvider } from '../utils/locale';`,
      resolveDir: fileURLToPath(componentDir),
      loader: 'tsx',
    },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react'],
  });
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, loaded, loaded.exports);
  const { AssistantTurn, LocaleProvider } = loaded.exports;
  const render = (message) => renderToStaticMarkup(createElement(LocaleProvider, null, createElement(AssistantTurn, {
    msg: { id: 'command-message', role: 'assistant', agent: 'codex', status: 'completed', createdAt: '2026-01-01T00:00:00Z', ...message },
    messageIndex: 0, markdownComponents: {},
  })));
  const command = { workspacePath: 'D:/workspace', command: 'npm.cmd run typecheck', status: 'applied', exitCode: 0, output: '> tsc --noEmit\n\nsample log' };
  const receipt = 'Tape 已执行命令，退出码 0。';
  const audit = { id: 'new', kind: 'command_exec', decision: 'allow_once', workspacePath: command.workspacePath, command: { command: command.command } };
  const toolBlock = (id) => ({ id, type: 'tool', tool: { id, label: command.command, isCommand: true } });
  await context.test('shows what typecheck confirmed and suppresses duplicate command events', () => {
    const html = render({ text: receipt, workspaceCommand: command,
      approvals: [{ ...audit, id: 'old' }, audit, { ...audit, id: 'denied', decision: 'deny' }],
      blocks: [toolBlock('old'), toolBlock('new'), { id: 'body', type: 'text', text: receipt }] });
    assert.equal([...html.matchAll(/class="gpt-command-analysis"/g)].length, 1);
    assert.match(html, /TypeScript 类型检查通过，未报告类型错误/);
    assert.doesNotMatch(html, /sample log|终端日志|Tape 已执行命令|step-group-toggle/);
  });

  await context.test('keeps the saved failure diagnosis and uses an honest fallback when absent', () => {
    const failed = { ...command, status: 'failed', exitCode: 2 };
    const html = render({ text: '**命令输出（末尾）**\n\n    sample log\n\n**命令失败分析**\n\n缺少依赖。', workspaceCommand: failed });
    assert.match(html, /结果分析[\s\S]*缺少依赖/);
    assert.doesNotMatch(html, /sample log|终端日志/);
    const missing = render({ text: '', workspaceCommand: { ...failed, output: '' } });
    assert.match(missing, /现有记录不足以确定失败原因/);
    assert.doesNotMatch(missing, /<pre/);
  });

  await context.test('reports all completed stages in a verification run with a truncated log', () => {
    const html = render({ text: '', workspaceCommand: {
      ...command, command: 'npm.cmd run verify', output: [
        '> npm run typecheck && npm run build && npm run test:all', '> tsc --noEmit',
        '> npm run build:electron && npm run build:renderer',
        'Built Electron main, preload, core, and IPC router bundles (esbuild-wasm).',
        'vite v6.4.6 building for production...', '（中间日志已省略）',
        'ℹ tests 4', 'ℹ pass 3', 'ℹ fail 0', 'ℹ skipped 1',
      ].join('\n'),
    } });
    assert.match(html, /TypeScript 类型检查通过.*桌面渲染端已完成生产构建.*测试共 4 项，3 项通过，0 项失败，1 项跳过/);
    assert.doesNotMatch(html, /中间日志已省略/);
  });

  await context.test('moves historical command output out of preserved prose', () => {
    const html = render({ text: `Keep this prose.\n\n${receipt}\n\n终端输出\n\n    sample log`, workspaceCommand: { ...command, output: 'sample log' } });
    assert.match(html, /<p>Keep this prose\.<\/p>/);
    assert.doesNotMatch(html, /sample log|终端输出/);
    assert.ok(html.indexOf('Keep this prose') < html.indexOf('结果分析') && !html.includes(receipt));
  });

  await context.test('preserves ordinary assistant text resembling a terminal receipt', () => {
    const html = render({ text: `${receipt}\n\n终端输出\n\n    sample log` });
    assert.ok(html.includes(receipt) && html.includes('终端输出'));
    assert.match(html, /gpt-text-block/);
    assert.doesNotMatch(html, /gpt-command-analysis/);
  });

  await context.test('displays a factual legacy file receipt and leaves the resumed conclusion to the engine', () => {
    const approvals = [{ ...audit, kind: 'workspace_write', outcome: {
      status: 'applied', paths: ['proof.txt'], createdPaths: ['proof.txt'],
    } }];
    const historical = render({ text: 'Tape 已修改：proof.txt。', agent: 'anti', approvals });
    assert.match(historical, /已在工作区创建 1 个文件/);
    assert.doesNotMatch(historical, /Tape 已修改|gpt-command-analysis/);
    const resumed = render({ text: '已读回内容，验证通过。', agent: 'anti', approvals, operationContinuation: true });
    assert.match(resumed, /已读回内容，验证通过/);
    assert.doesNotMatch(resumed, /gpt-file-receipt|gpt-command-analysis/);
  });
});
