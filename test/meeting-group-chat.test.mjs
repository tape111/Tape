import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  EngineManager,
  buildAntiSpawnSpec,
  parseMeetingMentions,
  parseMeetingReplyDirectives,
  resolveAntiModelAndEffort,
  resolveEffectiveModelAndEffort,
  resolveInitialSpeakerQueue,
  resolveMeetingHost,
} from '../dist-electron/core.mjs';

// NOTE: dist-electron/core.mjs is generated. Run `npm run build:electron` (or
// the full `npm test`) before running this file directly with `node --test`.

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'agent-hub-meeting-'));
}

async function waitUntil(check, timeoutMs = 20_000, intervalMs = 25) {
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

function readJsonLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function modelArg(args) {
  const index = args.indexOf('--model');
  return index >= 0 ? args[index + 1] : undefined;
}

/**
 * Writes fake anti/codex/dsh CLIs that pick a deterministic reply from the
 * prompt marker. Each turn's raw prompt is appended to a JSONL log so tests can
 * prove exactly which group context a speaker received.
 */
function writeFakeEngines(dir) {
  const antiJs = join(dir, 'fake-meeting-anti.mjs');
  const antiCmd = join(dir, 'fake-meeting-anti.cmd');
  const codexJs = join(dir, 'fake-meeting-codex.mjs');
  const codexCmd = join(dir, 'fake-meeting-codex.cmd');
  const dshJs = join(dir, 'fake-meeting-dsh.mjs');

  writeFileSync(
    antiJs,
    `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'models') {
  // Exit from the write callback so the piped stdout is fully flushed.
  process.stdout.write('gemini-4-neon-xhigh\\tGemini 4 Neon XHigh\\ngemini-4-neon-medium\\tGemini 4 Neon Medium\\n', () => process.exit(0));
} else if (args[0] === 'usage') {
  process.exit(0);
} else {
  const p = args.indexOf('-p');
  const f = args.indexOf('--output-format');
  const prompt = p >= 0 ? args.slice(p + 1, f > p ? f : args.length).join(' ') : '';
  appendFileSync(new URL('./anti-prompts.jsonl', import.meta.url), JSON.stringify({ args, prompt }) + '\\n');
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
  emit({ event: 'init', conversation_id: 'conv-meeting-anti' });
  let text = 'ANTI-OK';
  let delay = 0;
  if (prompt.includes('RELAY-TOPIC')) text = 'ANTI-RELAY-REPLY';
  else if (prompt.includes('BLIND-TOPIC')) { text = 'ANTI-BLIND-REPLY'; delay = 300; }
  else if (prompt.includes('PASS-ALL-TOPIC')) text = '[PASS]';
  else if (prompt.includes('PREEMPT-FIRST-TOPIC')) { text = 'ANTI-PREEMPT-REPLY'; delay = 900; }
  else if (prompt.includes('PREEMPT-SECOND-TOPIC')) text = 'ANTI-SECOND-REPLY';
  else if (prompt.includes('PAUSE-TOPIC')) text = 'ANTI-PAUSE-REPLY';
  setTimeout(() => {
    emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } });
    emit({ event: 'result', result: { conversation_id: 'conv-meeting-anti', status: 'SUCCESS', response: text, usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 } } });
  }, delay);
}
`,
    'utf8',
  );
  writeFakeCmd(antiCmd, antiJs);

  writeFileSync(
    codexJs,
    `
import { appendFileSync } from 'node:fs';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  appendFileSync(new URL('./codex-prompts.jsonl', import.meta.url), JSON.stringify({ input }) + '\\n');
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
  emit({ type: 'thread.started', thread_id: '22222222-2222-4222-8222-222222222222' });
  let text = 'CODEX-OK';
  if (input.includes('RELAY-TOPIC')) text = 'CODEX-RELAY-REPLY';
  else if (input.includes('BLIND-TOPIC')) text = 'CODEX-BLIND-REPLY';
  else if (input.includes('PASS-ALL-TOPIC')) text = '[PASS]';
  else if (input.includes('PREEMPT-FIRST-TOPIC') || input.includes('PREEMPT-SECOND-TOPIC')) text = 'CODEX-PREEMPT-REPLY';
  else if (input.includes('PAUSE-TOPIC')) text = 'CODEX-PAUSE-REPLY';
  emit({ type: 'item.completed', item: { type: 'agent_message', text } });
  emit({ type: 'turn.completed', usage: { input_tokens: 8, output_tokens: 3 } });
});
`,
    'utf8',
  );
  writeFakeCmd(codexCmd, codexJs);

  writeFileSync(
    dshJs,
    `
import { appendFileSync } from 'node:fs';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  appendFileSync(new URL('./dsh-prompts.jsonl', import.meta.url), JSON.stringify({ input }) + '\\n');
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
  emit({ type: 'session', sessionId: 'session-meeting-dsh' });
  let text = 'DSH-OK';
  if (input.includes('PASS-ALL-TOPIC')) text = '[PASS]';
  else if (input.includes('RELAY-TOPIC')) text = 'DSH-RELAY-REPLY';
  else if (input.includes('BLIND-TOPIC')) text = 'DSH-BLIND-REPLY';
  emit({ type: 'text', text });
  emit({ type: 'status', phase: 'step_end', usage: { inputTokens: 6, outputTokens: 2, totalTokens: 8 } });
  emit({ type: 'final', sessionId: 'session-meeting-dsh', text });
});
`,
    'utf8',
  );

  return { antiCmd, codexCmd, dshJs };
}

function makeMeetingManager(dir) {
  const { antiCmd, codexCmd, dshJs } = writeFakeEngines(dir);
  const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
  const cfg = mgr.getConfig();
  cfg.engines.anti.exePath = antiCmd;
  cfg.engines.anti.sandbox = false;
  cfg.engines.anti.defaultModel = 'gemini-4-neon-medium';
  cfg.engines.anti.defaultEffort = '';
  cfg.engines.codex.exePath = codexCmd;
  cfg.engines.codex.autoDiscover = false;
  cfg.engines.dsh.exePath = process.execPath;
  cfg.engines.dsh.cliPath = dshJs;
  cfg.engines.dsh.profile = 'headless';
  cfg.engines.dsh.patchPath = '';
  cfg.engines.dsh.defaultModel = 'deepseek-flash';
  mgr.saveConfig(cfg);
  return {
    mgr,
    antiLog: join(dir, 'anti-prompts.jsonl'),
    codexLog: join(dir, 'codex-prompts.jsonl'),
    dshLog: join(dir, 'dsh-prompts.jsonl'),
  };
}

function meetingMessages(mgr, sessionId, meetingRunId) {
  return (mgr.getSession(sessionId)?.messages ?? []).filter(
    (message) => message.meetingRunId === meetingRunId,
  );
}

function assistantMessages(mgr, sessionId, meetingRunId) {
  return meetingMessages(mgr, sessionId, meetingRunId).filter(
    (message) => message.role === 'assistant',
  );
}

function waitForMeetingIdle(events, meetingRunId, timeoutMs = 20_000) {
  return waitUntil(
    () =>
      events.find(
        (event) =>
          event.type === 'meeting_state' &&
          event.payload?.state?.meetingRunId === meetingRunId &&
          event.payload.state.status === 'idle',
      ),
    timeoutMs,
  );
}

async function dispose(dir, mgr) {
  try {
    mgr.cancelAllJobs('test cleanup');
  } catch {
    // ignore
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Ignore Windows transient locks from the background quota refresh.
  }
}

test('Antigravity never pairs a suffixed model with a separate --effort flag', () => {
  const config = {
    exePath: process.execPath,
    defaultModel: 'gemini-4-neon-medium',
    defaultEffort: 'xhigh',
    defaultMode: 'auto',
    sandbox: false,
    maxConcurrent: 1,
    timeoutMs: 1000,
  };
  const spec = buildAntiSpawnSpec(config, {
    cwd: process.cwd(),
    label: 'conflict',
    prompt: 'hello',
    model: 'gemini-4-neon-medium',
    effort: 'xhigh',
  });
  assert.equal(modelArg(spec.args), 'gemini-4-neon-medium');
  assert.ok(!spec.args.includes('--effort'), 'a suffixed model must never emit --effort');

  // A known matching variant is preferred and clears the separate effort.
  assert.deepEqual(
    resolveAntiModelAndEffort('gemini-4-neon-medium', 'xhigh', [
      { id: 'gemini-4-neon-medium', label: 'Medium' },
      { id: 'gemini-4-neon-xhigh', label: 'XHigh' },
    ]),
    { model: 'gemini-4-neon-xhigh', effort: undefined },
  );

  // Effective routing resolves the variant too, so the spawn spec stays clean.
  const effective = resolveEffectiveModelAndEffort(
    'anti',
    { model: 'gemini-4-neon-medium', antiEffort: 'xhigh' },
    {
      engines: {
        anti: config,
        codex: { defaultModel: '', defaultSandbox: 'read-only', maxConcurrent: 1, timeoutMs: 1000 },
        dsh: { defaultModel: '', maxConcurrent: 1, timeoutMs: 1000 },
      },
    },
    [{ id: 'gemini-4-neon-xhigh', label: 'XHigh' }],
  );
  assert.equal(effective.model, 'gemini-4-neon-xhigh');
  assert.equal(effective.effort, undefined);
});

test('steering never leaks a conflicting preferences.antiEffort onto a model variant', async () => {
  const dir = makeTmpDir();
  const { mgr, antiLog } = makeMeetingManager(dir);
  try {
    // Populate the live agy model list so the medium + xhigh pair can resolve.
    await mgr.refreshAllQuotasAndModels();
    const session = mgr.createSession(dir, 'anti');
    mgr.updateSessionMeta(session.id, {
      preferences: {
        selectedModels: { anti: 'gemini-4-neon-medium' },
        antiEffort: 'xhigh',
      },
    });

    const explicit = await mgr.steerActiveRun({
      sessionId: session.id,
      mode: 'direct',
      agent: 'anti',
      prompt: 'STEER-EXPLICIT',
      antiEffort: 'xhigh',
    });
    assert.ok(explicit.jobId, 'steering a direct turn must return a job id');
    await mgr.jobStore.wait(explicit.jobId, 12_000);
    const explicitCall = readJsonLines(antiLog)
      .filter((call) => call.prompt.includes('STEER-EXPLICIT'))
      .at(-1);
    assert.ok(explicitCall, 'the explicit steering turn never reached agy');
    assert.equal(modelArg(explicitCall.args), 'gemini-4-neon-xhigh');
    assert.ok(!explicitCall.args.includes('--effort'));

    // `options.antiEffort` is undefined here: the stored xhigh preference must
    // NOT be re-applied on top of an effort-suffixed model.
    const inherited = await mgr.steerActiveRun({
      sessionId: session.id,
      mode: 'direct',
      agent: 'anti',
      prompt: 'STEER-PREFERENCE',
    });
    await mgr.jobStore.wait(inherited.jobId, 12_000);
    const inheritedCall = readJsonLines(antiLog)
      .filter((call) => call.prompt.includes('STEER-PREFERENCE'))
      .at(-1);
    assert.ok(inheritedCall, 'the preference steering turn never reached agy');
    assert.equal(modelArg(inheritedCall.args), 'gemini-4-neon-medium');
    assert.ok(!inheritedCall.args.includes('--effort'));
  } finally {
    await dispose(dir, mgr);
  }
});

test('meeting protocol parses mentions, [PASS], and hand-off mentions', () => {
  const mentions = parseMeetingMentions(
    '@codex please look, @全体成员 check a@b.com and @deepseek too',
  );
  assert.ok(mentions.hasAll);
  assert.deepEqual(mentions.mentionedAgents, ['codex', 'dsh']);

  const pass = parseMeetingReplyDirectives('[PASS] @codex');
  assert.equal(pass.passed, true);
  assert.equal(pass.cleanText, '');
  assert.deepEqual(pass.mentionedAgents, ['codex']);

  const substantive = parseMeetingReplyDirectives('[PASS] but we still need to fix the parser');
  assert.equal(substantive.passed, false);
  assert.match(substantive.cleanText, /fix the parser/);
});

test('relay meetings run speakers sequentially with incremental peer context', async () => {
  const dir = makeTmpDir();
  const { mgr, antiLog, codexLog } = makeMeetingManager(dir);
  try {
    const session = mgr.createSession(dir, 'anti');
    const events = [];
    mgr.subscribe((event) => events.push(event));

    const result = await mgr.sendMeetingMessage({
      sessionId: session.id,
      prompt: 'RELAY-TOPIC: compare the two migration plans',
      members: ['anti', 'codex'],
      pacing: 'relay',
    });
    await waitForMeetingIdle(events, result.meetingRunId);

    const antiCall = readJsonLines(antiLog)
      .filter((call) => call.prompt.includes('RELAY-TOPIC'))
      .at(-1);
    const codexCall = readJsonLines(codexLog)
      .filter((call) => call.input.includes('RELAY-TOPIC'))
      .at(-1);
    assert.ok(antiCall && codexCall, 'both relay speakers must receive the user prompt');
    assert.ok(
      codexCall.input.includes('ANTI-RELAY-REPLY'),
      "speaker 2's incremental handoff must include speaker 1's persisted reply",
    );
    assert.ok(!antiCall.prompt.includes('CODEX-RELAY-REPLY'));

    const assistants = assistantMessages(mgr, session.id, result.meetingRunId).filter(
      (message) => message.status === 'completed',
    );
    assert.deepEqual(assistants.map((message) => message.agent), ['anti', 'codex']);
    assert.deepEqual(assistants.map((message) => message.meetingTurnIndex), [1, 2]);
    assert.ok(assistants.every((message) => message.meetingRunId === result.meetingRunId));
  } finally {
    await dispose(dir, mgr);
  }
});

test('relay rounds repeat the configured order, respect explicit mentions, and stop when members pass', async () => {
  const dir = makeTmpDir();
  const { mgr, antiLog } = makeMeetingManager(dir);
  try {
    const session = mgr.createSession(dir, 'anti');
    const events = [];
    mgr.subscribe((event) => events.push(event));
    const options = { sessionId: session.id, members: ['anti', 'codex'], host: 'codex', pacing: 'relay', relayRounds: 2 };
    const round = await mgr.sendMeetingMessage({ ...options, prompt: 'RELAY-TOPIC: examine the remaining disagreement' });
    const idle = await waitForMeetingIdle(events, round.meetingRunId);
    assert.equal(idle.payload.state.maxTurns, 4);
    assert.deepEqual(assistantMessages(mgr, session.id, round.meetingRunId).map((message) => message.agent),
      ['codex', 'anti', 'codex', 'anti']);
    assert.match(readJsonLines(antiLog).at(-1).prompt, /This is relay round 2/);

    const reply = await mgr.sendMeetingMessage({ ...options, prompt: '@Anti answer this directly' });
    await waitForMeetingIdle(events, reply.meetingRunId);
    assert.deepEqual(assistantMessages(mgr, session.id, reply.meetingRunId).map((message) => message.agent), ['anti']);

    const passSession = mgr.createSession(dir, 'anti');
    const passes = await mgr.sendMeetingMessage({ ...options, sessionId: passSession.id, prompt: 'PASS-ALL-TOPIC: no further points' });
    const converged = await waitForMeetingIdle(events, passes.meetingRunId);
    assert.equal(converged.payload.state.stopReason, 'converged');
    assert.equal(converged.payload.state.turnIndex, 2);
  } finally {
    await dispose(dir, mgr);
  }
});

test('a meeting defaults to the active member and a saved host leads new rounds and summaries', async () => {
  const dir = makeTmpDir();
  const { mgr } = makeMeetingManager(dir);
  try {
    const session = mgr.createSession(dir, 'codex');
    const events = [];
    mgr.subscribe((event) => events.push(event));
    const run = async (prompt, options = {}) => {
      const result = await mgr.sendMeetingMessage({ sessionId: session.id, prompt, ...options });
      await waitForMeetingIdle(events, result.meetingRunId);
      return assistantMessages(mgr, session.id, result.meetingRunId)
        .filter((message) => message.status === 'completed')
        .map((message) => message.agent);
    };
    mgr.updateSessionMeta(session.id, {
      preferences: { meetingConfig: { members: ['anti', 'codex'], pacing: 'relay' } },
    });
    assert.deepEqual(await run('AUTO-HOST-TOPIC'), ['codex', 'anti']);

    mgr.updateSessionMeta(session.id, { preferences: { meetingConfig: { host: 'anti' } } });
    assert.deepEqual(await run('PINNED-HOST-TOPIC'), ['anti', 'codex']);
    const summary = await mgr.summarizeMeeting({ sessionId: session.id });
    assert.deepEqual(
      assistantMessages(mgr, session.id, summary.meetingRunId)
        .map(({ agent, meetingSummary, status }) => [agent, meetingSummary, status]),
      [['anti', true, 'completed']],
    );

    mgr.updateSessionMeta(session.id, { preferences: { meetingConfig: { host: null } } });
    const commandSummary = await mgr.sendMeetingMessage({ sessionId: session.id, prompt: '/纪要' });
    assert.deepEqual(
      assistantMessages(mgr, session.id, commandSummary.meetingRunId)
        .map(({ agent, meetingSummary, status }) => [agent, meetingSummary, status]),
      [['codex', true, 'completed']],
    );
  } finally {
    await dispose(dir, mgr);
  }
});

test('meeting host priority preserves mentions, quotes, rotation and blind waves', () => {
  const members = ['anti', 'codex', 'dsh'];
  const options = { members, pacing: 'auto', mentions: [], host: 'dsh' };
  assert.deepEqual(resolveInitialSpeakerQueue(options), ['dsh', 'anti', 'codex']);
  assert.deepEqual(resolveInitialSpeakerQueue({ ...options, mentions: ['codex'] }), ['codex']);
  assert.deepEqual(resolveInitialSpeakerQueue({ ...options, replyToAgent: 'anti' }), members);
  assert.deepEqual(
    resolveInitialSpeakerQueue({ ...options, continueRound: true, lastSpeaker: 'anti' }),
    ['codex', 'dsh', 'anti'],
  );
  assert.deepEqual(resolveInitialSpeakerQueue({ ...options, pacing: 'blind' }), members);
  assert.equal(resolveMeetingHost(['dsh', 'codex'], 'anti', 'codex'), 'codex');
  assert.equal(resolveMeetingHost(['dsh'], 'anti', 'codex'), 'dsh');
});

test('blind meetings run all speakers on the same pre-wave snapshot', async () => {
  const dir = makeTmpDir();
  const { mgr, antiLog, codexLog } = makeMeetingManager(dir);
  try {
    const session = mgr.createSession(dir, 'anti');
    const events = [];
    mgr.subscribe((event) => events.push(event));

    const result = await mgr.sendMeetingMessage({
      sessionId: session.id,
      prompt: 'BLIND-TOPIC: independent first takes',
      members: ['anti', 'codex'],
      pacing: 'blind',
    });
    await waitForMeetingIdle(events, result.meetingRunId);

    const antiCall = readJsonLines(antiLog)
      .filter((call) => call.prompt.includes('BLIND-TOPIC'))
      .at(-1);
    const codexCall = readJsonLines(codexLog)
      .filter((call) => call.input.includes('BLIND-TOPIC'))
      .at(-1);
    assert.ok(antiCall && codexCall);
    assert.ok(!antiCall.prompt.includes('CODEX-BLIND-REPLY'));
    assert.ok(!codexCall.input.includes('ANTI-BLIND-REPLY'));

    const assistants = assistantMessages(mgr, session.id, result.meetingRunId).filter(
      (message) => message.status === 'completed',
    );
    assert.equal(assistants.length, 2);
    assert.deepEqual(assistants.map((message) => message.agent), ['anti', 'codex']);
    assert.notEqual(assistants[0].id, assistants[1].id);
    assert.deepEqual(assistants.map((message) => message.meetingTurnIndex), [1, 2]);
  } finally {
    await dispose(dir, mgr);
  }
});

test('auto meetings stop early when every active member passes', async () => {
  const dir = makeTmpDir();
  const { mgr } = makeMeetingManager(dir);
  try {
    const session = mgr.createSession(dir, 'anti');
    const events = [];
    mgr.subscribe((event) => events.push(event));

    const result = await mgr.sendMeetingMessage({
      sessionId: session.id,
      prompt: 'PASS-ALL-TOPIC: nobody has anything new',
      members: ['anti', 'codex'],
      pacing: 'auto',
      autoMaxTurns: 6,
    });
    const idle = await waitForMeetingIdle(events, result.meetingRunId);
    assert.equal(idle.payload.state.turnIndex, 2);

    const assistants = assistantMessages(mgr, session.id, result.meetingRunId).filter(
      (message) => message.status === 'completed',
    );
    assert.equal(assistants.length, 2, 'unanimous [PASS] must stop before maxTurns');
    for (const message of assistants) {
      assert.equal(message.meetingPassed, true);
      assert.match(message.text, /过麦/);
    }
  } finally {
    await dispose(dir, mgr);
  }
});

test('pause freezes the auto queue until resume', async () => {
  const dir = makeTmpDir();
  const { mgr } = makeMeetingManager(dir);
  try {
    const session = mgr.createSession(dir, 'anti');
    const events = [];
    mgr.subscribe((event) => events.push(event));

    const result = await mgr.sendMeetingMessage({
      sessionId: session.id,
      prompt: 'PAUSE-TOPIC: discuss the queue',
      members: ['anti', 'codex'],
      pacing: 'auto',
      autoMaxTurns: 2,
    });

    // The loop yields once before its first turn, so this pause always lands
    // before any speaker bubble is appended.
    assert.equal(mgr.pauseMeetingRun(session.id).paused, true);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(assistantMessages(mgr, session.id, result.meetingRunId).length, 0);
    assert.ok(
      events.some(
        (event) =>
          event.type === 'meeting_state' &&
          event.payload?.state?.meetingRunId === result.meetingRunId &&
          event.payload.state.status === 'paused',
      ),
    );

    assert.equal(mgr.resumeMeetingRun(session.id).resumed, true);
    await waitForMeetingIdle(events, result.meetingRunId);
    const completed = assistantMessages(mgr, session.id, result.meetingRunId).filter(
      (message) => message.status === 'completed',
    );
    assert.equal(completed.length, 2);
  } finally {
    await dispose(dir, mgr);
  }
});

test('a new user message preempts the rest of the running wave', async () => {
  const dir = makeTmpDir();
  const { mgr } = makeMeetingManager(dir);
  try {
    const session = mgr.createSession(dir, 'anti');
    const events = [];
    mgr.subscribe((event) => events.push(event));

    const first = await mgr.sendMeetingMessage({
      sessionId: session.id,
      prompt: 'PREEMPT-FIRST-TOPIC: slow opening statement',
      members: ['anti', 'codex'],
      pacing: 'relay',
    });
    await waitUntil(
      () => assistantMessages(mgr, session.id, first.meetingRunId).length > 0,
      10_000,
    );

    const second = await mgr.sendMeetingMessage({
      sessionId: session.id,
      prompt: 'PREEMPT-SECOND-TOPIC: changed direction',
      members: ['anti', 'codex'],
      pacing: 'relay',
    });
    await waitForMeetingIdle(events, second.meetingRunId);

    const firstAssistants = assistantMessages(mgr, session.id, first.meetingRunId);
    assert.equal(firstAssistants.length, 1, 'the remaining first-wave speaker must never start');
    assert.equal(firstAssistants[0].agent, 'anti');
    assert.equal(firstAssistants[0].status, 'canceled');
    assert.equal(firstAssistants[0].interruptionReason, 'steered');

    const secondAssistants = assistantMessages(mgr, session.id, second.meetingRunId).filter(
      (message) => message.status === 'completed',
    );
    assert.deepEqual(secondAssistants.map((message) => message.agent), ['anti', 'codex']);
  } finally {
    await dispose(dir, mgr);
  }
});
