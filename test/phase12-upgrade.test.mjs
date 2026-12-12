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
  ApprovalBroker,
  EngineManager,
  buildCodexSpawnSpec,
  resolveCodexNetworkAccess,
} from '../dist-electron/core.mjs';

// NOTE: dist-electron/core.mjs is generated. Run `npm run build:electron` (or
// the full `npm test`) before running this file directly with `node --test`.

function makeTmpDir(prefix = 'agent-hub-phase12-') {
  return mkdtempSync(join(tmpdir(), prefix));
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

/**
 * Writes lightweight fake Anti/Codex CLIs. Meeting replies are chosen from the
 * prompt marker, and the Codex fixture exits non-zero for FAIL-TOPIC so the
 * automatic meeting loop observes a genuine speaker failure.
 */
function writeFakeEngines(dir) {
  const antiJs = join(dir, 'fake-phase12-anti.mjs');
  const antiCmd = join(dir, 'fake-phase12-anti.cmd');
  const codexJs = join(dir, 'fake-phase12-codex.mjs');
  const codexCmd = join(dir, 'fake-phase12-codex.cmd');

  writeFileSync(
    antiJs,
    `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'models') {
  process.stdout.write('gemini-4-neon-medium\\tGemini 4 Neon Medium\\n', () => process.exit(0));
} else if (args[0] === 'usage') {
  process.exit(0);
} else {
  const p = args.indexOf('-p');
  const f = args.indexOf('--output-format');
  const prompt = p >= 0 ? args.slice(p + 1, f > p ? f : args.length).join(' ') : '';
  appendFileSync(new URL('./anti-invocations.jsonl', import.meta.url), JSON.stringify({ args, prompt }) + '\\n');
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
  emit({ event: 'init', conversation_id: 'conv-phase12-anti' });
  let text = 'ANTI-NORMAL-REPLY';
  if (prompt.includes('PASS-ALL-TOPIC')) text = '[PASS]';
  else if (prompt.includes('MAX-TURNS-TOPIC')) text = 'ANTI-MAX-TURNS-REPLY';
  else if (prompt.includes('FAIL-TOPIC')) text = 'ANTI-FAIL-TOPIC-REPLY';
  setTimeout(() => {
    emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } });
    emit({ event: 'result', result: { conversation_id: 'conv-phase12-anti', status: 'SUCCESS', response: text, usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 } } });
  }, 0);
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
  appendFileSync(new URL('./codex-invocations.jsonl', import.meta.url), JSON.stringify({ input }) + '\\n');
  if (input.includes('FAIL-TOPIC')) {
    process.stderr.write('phase12 fake codex exited with a failure\\n');
    process.exit(1);
  }
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
  emit({ type: 'thread.started', thread_id: '22222222-2222-4222-8222-222222222222' });
  let text = 'CODEX-NORMAL-REPLY';
  if (input.includes('PASS-ALL-TOPIC')) text = '[PASS]';
  else if (input.includes('MAX-TURNS-TOPIC')) text = 'CODEX-MAX-TURNS-REPLY';
  emit({ type: 'item.completed', item: { type: 'agent_message', text } });
  emit({ type: 'turn.completed', usage: { input_tokens: 8, output_tokens: 3 } });
});
`,
    'utf8',
  );
  writeFakeCmd(codexCmd, codexJs);

  return {
    antiCmd,
    codexCmd,
    antiLog: join(dir, 'anti-invocations.jsonl'),
    codexLog: join(dir, 'codex-invocations.jsonl'),
  };
}

/**
 * Builds an EngineManager backed by the fake CLIs and registers one cleanup
 * hook that cancels every running job before removing the temp directory.
 */
function makeManager(t) {
  const dir = makeTmpDir();
  const { antiCmd, codexCmd, antiLog, codexLog } = writeFakeEngines(dir);
  const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
  const cfg = mgr.getConfig();
  cfg.engines.anti.exePath = antiCmd;
  cfg.engines.anti.sandbox = false;
  cfg.engines.anti.defaultModel = '';
  cfg.engines.anti.defaultEffort = '';
  cfg.engines.codex.exePath = codexCmd;
  cfg.engines.codex.autoDiscover = false;
  cfg.engines.codex.defaultModel = '';
  cfg.engines.codex.defaultSandbox = 'read-only';
  cfg.engines.codex.defaultReasoningEffort = '';
  mgr.saveConfig(cfg);

  t.after(() => {
    try {
      mgr.cancelAllJobs('test cleanup');
    } catch {
      // ignore
    }
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore Windows transient locks from background quota refreshes.
    }
  });
  return { mgr, dir, antiLog, codexLog };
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

function meetingAssistantMessages(mgr, sessionId, meetingRunId) {
  return (mgr.getSession(sessionId)?.messages ?? []).filter(
    (message) => message.role === 'assistant' && message.meetingRunId === meetingRunId,
  );
}

test('auto meetings report the real stop reason and never misreport convergence', async (t) => {
  const { mgr, dir } = makeManager(t);
  const events = [];
  mgr.subscribe((event) => events.push(event));

  async function runMeeting(prompt, autoMaxTurns) {
    const session = mgr.createSession(dir, 'anti');
    const result = await mgr.sendMeetingMessage({
      sessionId: session.id,
      prompt,
      members: ['anti', 'codex'],
      pacing: 'auto',
      autoMaxTurns,
    });
    const idle = await waitForMeetingIdle(events, result.meetingRunId);
    return { session, result, idle, state: idle.payload.state };
  }

  // 1) Every seat passes: the only legitimate convergence case.
  const converged = await runMeeting('PASS-ALL-TOPIC: everyone has nothing new', 6);
  assert.equal(converged.state.stopReason, 'converged');
  const convergedTurns = meetingAssistantMessages(
    mgr,
    converged.session.id,
    converged.result.meetingRunId,
  ).filter((message) => message.status === 'completed');
  assert.equal(convergedTurns.length, 2);
  assert.ok(convergedTurns.every((message) => message.meetingPassed === true));

  // 2) Members speak normally but hit autoMaxTurns: this must stay max_turns.
  const maxed = await runMeeting('MAX-TURNS-TOPIC: keep discussing the plan', 2);
  assert.equal(maxed.state.stopReason, 'max_turns');
  assert.notEqual(maxed.state.stopReason, 'converged');
  assert.doesNotMatch(maxed.state.statusText ?? '', /已收敛/);

  // 3) A member exits non-zero: a failed seat must never look converged.
  const failed = await runMeeting('FAIL-TOPIC: one seat cannot answer', 2);
  assert.equal(failed.state.stopReason, 'speaker_failed');
  assert.notEqual(failed.state.stopReason, 'converged');
  assert.doesNotMatch(failed.state.statusText ?? '', /已收敛/);
});

test('queued prompts are removed atomically and replayed by queuedItemId exactly once', async (t) => {
  const { mgr, dir, antiLog } = makeManager(t);
  const session = mgr.createSession(dir, 'anti');
  mgr.updateSessionMeta(session.id, {
    promptQueue: [
      {
        id: 'q-item-1',
        text: 'QUEUE-ONCE',
        createdAt: new Date().toISOString(),
        mode: 'direct',
        agent: 'anti',
      },
    ],
  });

  const first = mgr.sendMessage({
    sessionId: session.id,
    agent: 'anti',
    prompt: 'QUEUE-ONCE',
    queuedItemId: 'q-item-1',
  });

  // The backend must consume the queued item before the turn can be replayed.
  assert.equal(
    (mgr.getSession(session.id)?.promptQueue ?? []).some((item) => item.id === 'q-item-1'),
    false,
  );

  await mgr.jobStore.wait(first.jobId, 12_000);
  const userMessagesAfterFirst = mgr.getSession(session.id).messages.filter(
    (message) => message.role === 'user',
  );
  assert.equal(userMessagesAfterFirst.length, 1);
  assert.equal(userMessagesAfterFirst[0].text, 'QUEUE-ONCE');
  assert.equal(readJsonLines(antiLog).length, 1);

  // Re-sending the same queued item is an idempotent replay, not a new turn.
  const second = mgr.sendMessage({
    sessionId: session.id,
    agent: 'anti',
    prompt: 'QUEUE-ONCE',
    queuedItemId: 'q-item-1',
  });
  assert.equal(second.messageId, first.messageId);
  assert.equal(second.jobId, first.jobId);

  await new Promise((r) => setTimeout(r, 150));
  assert.equal(
    mgr.getSession(session.id).messages.filter((message) => message.role === 'user').length,
    1,
  );
  assert.equal(readJsonLines(antiLog).length, 1);
  assert.equal(
    (mgr.getSession(session.id)?.promptQueue ?? []).some((item) => item.id === 'q-item-1'),
    false,
  );
});

test('approval broker records per-task decisions and network authorization in the audit', async (t) => {
  const dir = makeTmpDir('agent-hub-phase12-approval-');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const broker = new ApprovalBroker(dir);
  const baseInput = {
    sessionId: 'session-phase12',
    workspacePath: dir,
    ruleKey: 'lead-write-dispatch',
    agent: 'codex',
    kind: 'lead_write_dispatch',
    risk: 'medium',
    title: 'Approve Lead subtasks',
    summary: 'Two worker tasks need write access',
    ruleLabel: 'Lead write dispatch',
    details: {
      tasks: [
        { id: 'sub-1', title: 'Edit source', agent: 'codex', kind: 'task', writeScopes: ['src'] },
        { id: 'sub-2', title: 'Edit tests', agent: 'codex', kind: 'task', writeScopes: ['test'] },
      ],
    },
  };

  const pendingTasks = broker.request(baseInput);
  const tasksRequest = broker.listPendingApprovals().at(-1);
  assert.ok(tasksRequest);
  assert.equal(
    broker.resolve(tasksRequest.id, 'allow_once', undefined, {
      approvedTaskIds: ['sub-1'],
    }).ok,
    true,
  );
  const tasksResult = await pendingTasks;
  assert.deepEqual(tasksResult.audit.approvedTaskIds, ['sub-1']);
  assert.deepEqual(tasksResult.audit.deniedTaskIds, ['sub-2']);
  assert.deepEqual(tasksResult.approvedTaskIds, ['sub-1']);
  const persistedTasks = new ApprovalBroker(dir).listApprovalAudit(1)[0];
  assert.deepEqual(persistedTasks.approvedTaskIds, ['sub-1']);
  assert.deepEqual(persistedTasks.deniedTaskIds, ['sub-2']);

  const pendingNetwork = broker.request({
    ...baseInput,
    ruleKey: 'codex-network-approval',
    kind: 'permission_escalation',
    details: {
      tasks: [],
      requestedNetworkAccess: true,
      currentAccess: 'read-only',
      requestedAccess: 'workspace-write',
    },
  });
  const networkRequest = broker.listPendingApprovals().at(-1);
  assert.ok(networkRequest);
  assert.equal(
    broker.resolve(networkRequest.id, 'allow_once', undefined, {
      allowNetworkAccess: true,
    }).ok,
    true,
  );
  const networkResult = await pendingNetwork;
  assert.equal(networkResult.allowNetworkAccess, true);
  assert.equal(networkResult.audit.allowNetworkAccess, true);
  assert.equal(new ApprovalBroker(dir).listApprovalAudit(1)[0].allowNetworkAccess, true);
});

test('Codex only enables workspace-write network access on an explicit opt-in', (t) => {
  const dir = makeTmpDir('agent-hub-phase12-codex-');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const config = {
    exePath: process.execPath,
    autoDiscover: false,
    defaultModel: '',
    defaultSandbox: 'read-only',
    defaultReasoningEffort: '',
    allowNetworkAccess: true,
    maxConcurrent: 1,
    timeoutMs: 5_000,
  };
  const networkFlag = 'sandbox_workspace_write.network_access=true';
  const specFor = (sandbox, allowNetworkAccess) =>
    buildCodexSpawnSpec(
      config,
      { cwd: dir, label: 'phase12', prompt: 'phase12 network check', sandbox, allowNetworkAccess },
      join(dir, 'jobs'),
      `job-${sandbox}-${allowNetworkAccess}`,
    );

  // read-only never gets network, even when explicitly requested.
  assert.equal(
    resolveCodexNetworkAccess(config, { sandbox: 'read-only', allowNetworkAccess: true }),
    false,
  );
  assert.ok(!specFor('read-only', true).args.includes(networkFlag));
  assert.ok(!specFor('read-only', false).args.includes(networkFlag));

  // workspace-write still needs a per-turn opt-in.
  assert.equal(
    resolveCodexNetworkAccess(config, { sandbox: 'workspace-write', allowNetworkAccess: false }),
    false,
  );
  assert.ok(!specFor('workspace-write', false).args.includes(networkFlag));

  assert.equal(
    resolveCodexNetworkAccess(config, { sandbox: 'workspace-write', allowNetworkAccess: true }),
    true,
  );
  assert.ok(specFor('workspace-write', true).args.includes(networkFlag));
});
