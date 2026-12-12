import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  EngineManager,
  SessionStore,
  buildContextHandoffCapsule,
  buildLeadPrompt,
  digest,
  readExternalThreadFullHistory,
} from '../dist-electron/core.mjs';

// NOTE: dist-electron/core.mjs is generated. Run `npm run build:electron` (or
// the full `npm test`) before running this file directly with `node --test`.
// The regression coverage here targets the thread-sync ledger (M1) and the
// cache-friendly / newest-first prompt work (M2).

const OLD_CODEX_THREAD = '01a12e24-b576-71b0-ad5c-a289b3b24fc9';

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'agent-hub-cache-context-'));
}

async function waitUntil(check, timeoutMs = 15_000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, intervalMs));
  }
  throw new Error('waitUntil timed out');
}

function writeFakeCmd(file, script) {
  writeFileSync(file, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`, 'utf8');
}

function normalizeText(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function makeMessage(id, role, text, agent, second = 0) {
  return {
    id,
    role,
    ...(agent ? { agent } : {}),
    text,
    status: 'completed',
    createdAt: new Date(Date.UTC(2026, 11, 8, 18, 0, second)).toISOString(),
  };
}

function readJsonLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function commonPrefixLength(left, right) {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

test('M1 thread sync ledger dedupes pinned background, keeps budget-omitted messages uncovered, and exposes old history to a fresh thread', () => {
  const dir = makeTmpDir();
  try {
    const store = new SessionStore(join(dir, 'data'));

    // --- pinned background is delivered once per native thread ---
    const pinnedSession = store.create(dir, 'codex');
    const pinned = 'PINNED-M1 固定背景：所有跨模型回答都必须保留共享上下文与验收约束。';
    store.setPinnedContext(pinnedSession.id, pinned);

    const pinnedOld = makeMessage('msg-pinned-old', 'assistant', 'PINNED-OLD 旧轨道消息。', 'anti', 1);
    const pinnedNew = makeMessage('msg-pinned-new', 'assistant', 'PINNED-NEW 新轨道消息。', 'anti', 2);
    store.appendMessage(pinnedSession.id, pinnedOld);
    store.appendMessage(pinnedSession.id, pinnedNew);

    const pinnedThreadId = 'thread-pinned-m1';
    const pinnedCurrent = store.get(pinnedSession.id);
    const firstPinnedTurn = buildContextHandoffCapsule({
      sessionId: pinnedSession.id,
      messages: pinnedCurrent.messages,
      targetAgent: 'codex',
      lastSyncedCount: 0,
      pinnedContext: pinnedCurrent.pinnedContext,
      engineSessionId: pinnedThreadId,
      threadSyncState: null,
    });
    assert.equal(firstPinnedTurn.receipt.pinnedIncluded, true);
    assert.match(firstPinnedTurn.capsuleText, /PINNED-M1/);
    assert.deepEqual(firstPinnedTurn.receipt.includedMessageIds, [pinnedOld.id, pinnedNew.id]);

    const pinnedDigest = digest(normalizeText(pinned));
    // Mimic EngineManager.recordCompletedThreadSync: only the messages that
    // were actually delivered are written into the thread ledger.
    store.recordThreadSync(pinnedSession.id, pinnedThreadId, {
      agent: 'codex',
      coveredMessageIds: [pinnedOld.id],
      lastCoveredIndex: 0,
      pinnedDigest,
    });
    const pinnedState = store.getThreadSyncState(pinnedSession.id, pinnedThreadId);
    assert.ok(pinnedState);
    assert.equal(pinnedState.pinnedDigest, pinnedDigest);
    assert.deepEqual(pinnedState.coveredMessageIds, [pinnedOld.id]);

    const secondPinnedTurn = buildContextHandoffCapsule({
      sessionId: pinnedSession.id,
      messages: store.get(pinnedSession.id).messages,
      targetAgent: 'codex',
      pinnedContext: pinnedCurrent.pinnedContext,
      engineSessionId: pinnedThreadId,
      threadSyncState: pinnedState,
    });
    // The pinned background is already in this native thread, even though a
    // newly uncovered message still needs to be delivered.
    assert.equal(secondPinnedTurn.behindCount, 1);
    assert.deepEqual(secondPinnedTurn.receipt.includedMessageIds, [pinnedNew.id]);
    assert.equal(secondPinnedTurn.receipt.pinnedIncluded, false);
    assert.ok(!secondPinnedTurn.capsuleText.includes('PINNED-M1'));
    assert.match(secondPinnedTurn.capsuleText, /PINNED-NEW/);

    store.recordThreadSync(pinnedSession.id, pinnedThreadId, {
      agent: 'codex',
      coveredMessageIds: [pinnedNew.id],
      lastCoveredIndex: 1,
      pinnedDigest,
    });
    const thirdPinnedTurn = buildContextHandoffCapsule({
      sessionId: pinnedSession.id,
      messages: store.get(pinnedSession.id).messages,
      targetAgent: 'codex',
      pinnedContext: pinnedCurrent.pinnedContext,
      engineSessionId: pinnedThreadId,
      threadSyncState: store.getThreadSyncState(pinnedSession.id, pinnedThreadId),
    });
    assert.equal(thirdPinnedTurn.behindCount, 0);
    assert.equal(thirdPinnedTurn.capsuleText, '');
    assert.equal(thirdPinnedTurn.receipt.pinnedIncluded, false);

    // --- messages dropped by the budget must stay uncovered next turn ---
    const budgetSession = store.create(dir, 'codex');
    const history = [];
    for (let index = 1; index <= 18; index += 1) {
      const label = `HISTORY-${String(index).padStart(2, '0')}`;
      const message = makeMessage(
        `msg-budget-${String(index).padStart(2, '0')}`,
        'assistant',
        `${label} 预算裁剪回归：这条历史消息会挤占上下文胶囊空间。`,
        'anti',
        index,
      );
      history.push(message);
      store.appendMessage(budgetSession.id, message);
    }

    const budgetThreadId = 'thread-budget-m1';
    const budgetFirstTurn = buildContextHandoffCapsule({
      sessionId: budgetSession.id,
      messages: store.get(budgetSession.id).messages,
      targetAgent: 'codex',
      lastSyncedCount: 0,
      engineSessionId: budgetThreadId,
      threadSyncState: null,
      maxChars: 420,
    });
    assert.ok(budgetFirstTurn.receipt.omittedCount > 0, 'expected the small budget to omit history');
    const firstIncluded = budgetFirstTurn.receipt.includedMessageIds;
    assert.ok(firstIncluded.includes(history[history.length - 1].id));
    assert.ok(!firstIncluded.includes(history[0].id));
    const omittedIds = history.map((message) => message.id).filter((id) => !firstIncluded.includes(id));
    assert.ok(omittedIds.length > 0);

    store.recordThreadSync(budgetSession.id, budgetThreadId, {
      agent: 'codex',
      coveredMessageIds: firstIncluded,
      lastCoveredIndex: history.length - 1,
    });
    const budgetState = store.getThreadSyncState(budgetSession.id, budgetThreadId);
    assert.ok(budgetState);
    for (const omittedId of omittedIds) {
      assert.ok(
        !budgetState.coveredMessageIds.includes(omittedId),
        `budget-omitted message ${omittedId} must not enter coveredMessageIds`,
      );
    }

    const budgetSecondTurn = buildContextHandoffCapsule({
      sessionId: budgetSession.id,
      messages: store.get(budgetSession.id).messages,
      targetAgent: 'codex',
      engineSessionId: budgetThreadId,
      threadSyncState: budgetState,
      maxChars: 6000,
    });
    assert.equal(budgetSecondTurn.receipt.scannedRange.startIndex, 0);
    assert.ok(budgetSecondTurn.behindCount >= omittedIds.length);
    for (const omittedId of omittedIds) {
      assert.ok(
        budgetSecondTurn.receipt.includedMessageIds.includes(omittedId),
        `previously omitted message ${omittedId} must be recognized as uncovered`,
      );
    }

    // --- engineSessionId: null means a new native thread has no memory ---
    const freshSession = store.create(dir, 'codex');
    const freshMessages = [
      makeMessage('msg-fresh-user', 'user', 'FRESH-OLD-USER 旧线程里问过的问题。', undefined, 1),
      makeMessage('msg-fresh-codex', 'assistant', 'FRESH-OLD-CODEX 同引擎旧线程的回答。', 'codex', 2),
      makeMessage('msg-fresh-anti', 'assistant', 'FRESH-OLD-ANTI 另一个引擎的回答。', 'anti', 3),
    ];
    for (const message of freshMessages) store.appendMessage(freshSession.id, message);

    const freshThreadTurn = buildContextHandoffCapsule({
      sessionId: freshSession.id,
      messages: store.get(freshSession.id).messages,
      targetAgent: 'codex',
      engineSessionId: null,
      threadSyncState: null,
      maxChars: 6000,
    });
    assert.equal(freshThreadTurn.behindCount, freshMessages.length);
    assert.deepEqual(freshThreadTurn.receipt.includedMessageIds, freshMessages.map((message) => message.id));
    assert.equal(freshThreadTurn.receipt.scannedRange.startIndex, 0);
    assert.match(freshThreadTurn.capsuleText, /FRESH-OLD-USER/);
    assert.match(freshThreadTurn.capsuleText, /FRESH-OLD-CODEX/);
    assert.match(freshThreadTurn.capsuleText, /FRESH-OLD-ANTI/);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows transient lock from background quota refresh
    }
  }
});

test('M2 Lead prompts share a long stable prefix and handoff capsules truncate oldest messages first', () => {
  const promptA = buildLeadPrompt({
    userPrompt: 'FIRST-QUESTION 先检查解析器迁移。',
    leadAgent: 'codex',
    availableWorkers: ['anti', 'codex', 'dsh'],
    remainingDelegations: 6,
    round: 1,
    maxRounds: 3,
  });
  const promptB = buildLeadPrompt({
    userPrompt: 'SECOND-QUESTION 再补一轮回归与写锁检查。',
    leadAgent: 'codex',
    availableWorkers: ['anti', 'codex', 'dsh'],
    remainingDelegations: 3,
    round: 2,
    maxRounds: 3,
  });

  const sharedPrefix = promptA.slice(0, commonPrefixLength(promptA, promptB));
  assert.ok(sharedPrefix.length > 1000, `expected a long shared static prefix, got ${sharedPrefix.length} chars`);
  for (const marker of [
    'You are the Lead orchestrator, engine codex',
    'including the orchestrator engine',
    'How to respond:',
    'The top-level JSON object must have a delegations array',
    'For parallel execution: declare disjoint relative file/directory paths in writeScopes',
    '5. After workers finish, you will receive their results and be asked to synthesize the final answer.',
  ]) {
    assert.ok(sharedPrefix.includes(marker), `shared prefix is missing: ${marker}`);
  }
  assert.ok(!sharedPrefix.includes('FIRST-QUESTION'));
  assert.ok(!sharedPrefix.includes('SECOND-QUESTION'));
  assert.ok(!/Round \d+ of \d+/.test(sharedPrefix));
  assert.ok(promptA.includes('User request:\nFIRST-QUESTION'));
  assert.ok(promptB.includes('User request:\nSECOND-QUESTION'));
  assert.match(promptB, /Round 2 of 3/);

  // --- a large backlog must keep the newest messages, not the oldest ---
  const messages = [];
  for (let index = 1; index <= 24; index += 1) {
    const label =
      index === 1 ? 'OLDEST-01' : index >= 23 ? `NEWEST-${String(index).padStart(2, '0')}` : `OLD-${String(index).padStart(2, '0')}`;
    messages.push(
      makeMessage(
        `msg-m2-${String(index).padStart(2, '0')}`,
        'assistant',
        `${label} 大量漏同步历史：第 ${index} 条消息讨论上下文胶囊与预算。`,
        'anti',
        index,
      ),
    );
  }

  const result = buildContextHandoffCapsule({
    sessionId: 'sess-m2-budget',
    messages,
    targetAgent: 'codex',
    lastSyncedCount: 0,
    engineSessionId: 'thread-m2-budget',
    threadSyncState: null,
    maxChars: 640,
  });
  const { receipt } = result;

  assert.equal(receipt.truncated, true);
  assert.ok(receipt.omittedCount > 0);
  assert.equal(receipt.budgetChars, 640);
  assert.ok(receipt.deliveredChars <= receipt.budgetChars);
  assert.ok(receipt.truncationReasons.includes('capsule_budget_reached'));
  assert.ok(receipt.includedMessageIds.includes('msg-m2-24'), 'the newest message must survive');
  assert.ok(receipt.includedMessageIds.includes('msg-m2-23'), 'the second newest message must survive');
  assert.ok(!receipt.includedMessageIds.includes('msg-m2-01'), 'the oldest message must be dropped');
  // Newest-first selection must render the kept messages chronologically.
  assert.deepEqual(
    receipt.includedMessageIds,
    messages.slice(-receipt.includedMessageIds.length).map((message) => message.id),
  );
  assert.match(result.capsuleText, /NEWEST-24/);
  assert.match(result.capsuleText, /NEWEST-23/);
  assert.ok(!result.capsuleText.includes('OLDEST-01'));
});

test('Lead Codex does not replay a turn based on a legacy stderr write-lock diagnostic', async () => {
  const dir = makeTmpDir();
  try {
    const fakeCodexJs = join(dir, 'fake-lock-codex.mjs');
    const fakeCodexCmd = join(dir, 'fake-lock-codex.cmd');

    writeFileSync(
      fakeCodexJs,
      `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'usage' || args[0] === 'models') process.exit(0);
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const logFile = new URL('./lock-codex.jsonl', import.meta.url);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const resumeIndex = args.indexOf('resume');
  const resumeThreadId =
    resumeIndex >= 0
      ? (args.slice(resumeIndex + 1).find((arg) => uuidRe.test(arg)) ?? null)
      : null;
  appendFileSync(logFile, JSON.stringify({
    hasResume: resumeIndex >= 0,
    resumeThreadId,
    promptHasLead: input.includes('You are the Lead orchestrator'),
    promptHasTakeover: input.includes('[接管上下文]'),
  }) + '\\n');
  if (resumeIndex >= 0) {
    process.stderr.write('Error: thread/resume: thread/resume failed: thread ${OLD_CODEX_THREAD} already has an active writer (code -32600)\\n');
    process.exitCode = 1;
    return;
  }
  emit({ type: 'thread.started', thread_id: '44444444-4444-4444-8444-444444444444' });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'LEAD-CODEX-FRESH-THREAD-OK' } });
  emit({ type: 'turn.completed', usage: { input_tokens: 11, output_tokens: 4 } });
});
`,
      'utf8',
    );
    writeFakeCmd(fakeCodexCmd, fakeCodexJs);

    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const cfg = mgr.getConfig();
    cfg.engines.codex.exePath = fakeCodexCmd;
    cfg.engines.codex.autoDiscover = false;
    mgr.saveConfig(cfg);

    const session = mgr.createSession(dir, 'codex');
    // Simulate a native Codex thread that the desktop app still owns.
    mgr.sessionStore.setEngineSessionId(session.id, 'codex', OLD_CODEX_THREAD);

    const task = mgr.sendLeadTask({
      sessionId: session.id,
      leadAgent: 'codex',
      prompt: '请在检测到写锁冲突后自动切换新线程继续。',
      maxRounds: 1,
      maxDelegations: 2,
    });
    assert.match(task.runId, /^run-lead-/);

    const finalMessage = await waitUntil(() => {
      const current = mgr.getSession(session.id);
      const message = current?.messages.find((item) => item.id === task.messageId);
      return message && ['completed', 'failed', 'canceled'].includes(message.status) ? message : null;
    }, 15_000);
    assert.equal(finalMessage.status, 'failed', finalMessage.error);
    assert.equal(finalMessage.mode, 'lead');

    const current = mgr.getSession(session.id);
    const systemNotice = current.messages.find(
      (message) => message.role === 'system' && message.agent === 'codex' && /写锁冲突/.test(message.text),
    );
    assert.equal(systemNotice, undefined);
    assert.equal(current.engineSessions.codex, OLD_CODEX_THREAD);

    const lockLogs = readJsonLines(join(dir, 'lock-codex.jsonl'))
      .filter((entry) => entry.promptHasLead);
    assert.equal(lockLogs.length, 1);
    assert.equal(lockLogs[0].hasResume, true);
    assert.equal(lockLogs[0].resumeThreadId, OLD_CODEX_THREAD);
    assert.equal(lockLogs[0].promptHasTakeover, false);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows transient lock from background quota refresh
    }
  }
});

test('Council Round 2 reuses each Round 1 native thread and does not re-inject the shared pre-Council context', async () => {
  const dir = makeTmpDir();
  try {
    const fakeCodexJs = join(dir, 'fake-council-native-codex.mjs');
    const fakeCodexCmd = join(dir, 'fake-council-native-codex.cmd');
    const fakeDshJs = join(dir, 'fake-council-native-dsh.mjs');
    const CODEX_NATIVE_THREAD = '33333333-3333-4333-8333-333333333333';
    const DSH_NATIVE_SESSION = 'council-native-dsh-001';

    writeFileSync(
      fakeCodexJs,
      `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const logFile = new URL('./council-codex.jsonl', import.meta.url);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const resumeIndex = args.indexOf('resume');
  const resumeThreadId =
    resumeIndex >= 0
      ? (args.slice(resumeIndex + 1).find((arg) => uuidRe.test(arg)) ?? null)
      : null;
  let kind = 'other';
  if (input.includes('You are the Council chair')) kind = 'verdict';
  else if (input.includes('Round 1 (independent proposal)')) kind = 'proposal';
  else if (input.includes('reviewing peer responses')) kind = 'critique';
  appendFileSync(logFile, JSON.stringify({
    kind,
    hasResume: resumeIndex >= 0,
    resumeThreadId,
    hasSessionId: args.includes('--session-id'),
    sessionId: null,
    promptHasShared: input.includes('Shared pre-Council session context'),
    promptHasSeed: input.includes('PRE-COUNCIL-TOPIC'),
  }) + '\\n');
  emit({ type: 'thread.started', thread_id: '${CODEX_NATIVE_THREAD}' });
  let text = 'CODEX-OTHER';
  if (kind === 'proposal') text = 'PROPOSAL-CODEX native thread plan';
  else if (kind === 'critique') text = '[STANCE: amend]\\nCRITIQUE-CODEX peer review';
  else if (kind === 'verdict') text = 'VERDICT-CODEX final synthesis';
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
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const logFile = new URL('./council-dsh.jsonl', import.meta.url);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const sessionIndex = args.indexOf('--session-id');
  const resumedSessionId = sessionIndex >= 0 ? args[sessionIndex + 1] : null;
  let kind = 'other';
  if (input.includes('You are the Council chair')) kind = 'verdict';
  else if (input.includes('Round 1 (independent proposal)')) kind = 'proposal';
  else if (input.includes('reviewing peer responses')) kind = 'critique';
  appendFileSync(logFile, JSON.stringify({
    kind,
    hasResume: false,
    resumeThreadId: null,
    hasSessionId: sessionIndex >= 0,
    sessionId: resumedSessionId,
    promptHasShared: input.includes('Shared pre-Council session context'),
    promptHasSeed: input.includes('PRE-COUNCIL-TOPIC'),
  }) + '\\n');
  emit({ type: 'session', sessionId: '${DSH_NATIVE_SESSION}' });
  let text = 'DSH-OTHER';
  if (kind === 'proposal') text = 'PROPOSAL-DSH native thread plan';
  else if (kind === 'critique') text = '[STANCE: amend]\\nCRITIQUE-DSH peer review';
  else if (kind === 'verdict') text = 'VERDICT-DSH final synthesis';
  emit({ type: 'text', text: text });
  emit({ type: 'status', phase: 'step_end', usage: { inputTokens: 30, outputTokens: 9, totalTokens: 39 } });
  emit({ type: 'final', sessionId: '${DSH_NATIVE_SESSION}', text: text });
});
`,
      'utf8',
    );

    const mgr = new EngineManager({ appRoot: resolve('.'), dataDir: join(dir, 'data') });
    const cfg = mgr.getConfig();
    cfg.engines.codex.exePath = fakeCodexCmd;
    cfg.engines.codex.autoDiscover = false;
    cfg.engines.dsh.exePath = process.execPath;
    cfg.engines.dsh.cliPath = fakeDshJs;
    cfg.engines.dsh.profile = 'headless';
    cfg.engines.dsh.patchPath = '';
    mgr.saveConfig(cfg);

    const session = mgr.createSession(dir, 'codex');
    mgr.sessionStore.appendMessage(
      session.id,
      makeMessage(
        'msg-council-seed-user',
        'user',
        'PRE-COUNCIL-TOPIC 上一轮我们讨论过缓存友好的静态前缀与最新优先裁剪。',
        undefined,
        1,
      ),
    );
    mgr.sessionStore.appendMessage(
      session.id,
      makeMessage(
        'msg-council-seed-assistant',
        'assistant',
        'PRE-COUNCIL-TOPIC 结论：Round 1 隔离，Round 2 复用各自的原生线程。',
        'dsh',
        2,
      ),
    );

    const task = mgr.sendCouncilTask({
      sessionId: session.id,
      prompt: 'COUNCIL-QUESTION 基于上一轮讨论，给出两轮 Council 的最终方案。',
      participants: ['codex', 'dsh'],
      chairAgent: 'codex',
      maxRounds: 2,
    });
    assert.match(task.runId, /^run-council-/);

    const finalMessage = await waitUntil(() => {
      const current = mgr.getSession(session.id);
      const message = current?.messages.find((item) => item.id === task.messageId);
      return message && ['completed', 'failed', 'canceled'].includes(message.status) ? message : null;
    }, 20_000);
    assert.equal(finalMessage.status, 'completed', finalMessage.error);
    assert.match(finalMessage.text, /VERDICT-CODEX final synthesis/);
    assert.equal(finalMessage.councilEntries.filter((entry) => entry.phase === 'propose').length, 2);
    assert.equal(finalMessage.councilEntries.filter((entry) => entry.phase === 'critique').length, 2);

    const codexLogs = readJsonLines(join(dir, 'council-codex.jsonl'));
    const dshLogs = readJsonLines(join(dir, 'council-dsh.jsonl'));

    const codexProposal = codexLogs.find((entry) => entry.kind === 'proposal');
    const codexCritique = codexLogs.find((entry) => entry.kind === 'critique');
    const dshProposal = dshLogs.find((entry) => entry.kind === 'proposal');
    const dshCritique = dshLogs.find((entry) => entry.kind === 'critique');
    assert.ok(codexProposal && codexCritique && dshProposal && dshCritique);

    // Round 1 is fully isolated: no native thread is resumed for anyone.
    for (const proposal of [codexProposal, dshProposal]) {
      assert.equal(proposal.hasResume, false);
      assert.equal(proposal.hasSessionId, false);
      assert.equal(proposal.resumeThreadId, null);
      assert.equal(proposal.sessionId, null);
      // Round 1 still receives the shared pre-Council background.
      assert.equal(proposal.promptHasShared, true);
      assert.equal(proposal.promptHasSeed, true);
    }

    // Round 2 reuses the exact native session id returned by Round 1.
    assert.equal(codexCritique.hasResume, true);
    assert.equal(codexCritique.resumeThreadId, CODEX_NATIVE_THREAD);
    assert.equal(dshCritique.hasSessionId, true);
    assert.equal(dshCritique.sessionId, DSH_NATIVE_SESSION);

    // The reused thread already contains that background, so it is not sent again.
    for (const critique of [codexCritique, dshCritique]) {
      assert.equal(critique.promptHasShared, false);
      assert.equal(critique.promptHasSeed, false);
    }
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows transient lock from background quota refresh
    }
  }
});

test('readExternalThreadFullHistory streams full Codex rollout, skips giant blobs, and dedupes turns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-hub-stream-import-'));
  try {
    const sessDir = join(dir, 'sessions', '2026', '12', '08');
    mkdirSync(sessDir, { recursive: true });
    const tid = '01a12e24-b576-71b0-ad5c-a289b3b24fc9';
    const filePath = join(sessDir, `rollout-2026-12-08-${tid}.jsonl`);
    const giantToolLine = JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call_output', output: 'X'.repeat(300 * 1024) },
    });
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: tid, cwd: 'D:\\yolo' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: '第一句：规划 YOLO 改进' } }),
      // Duplicate representation Codex emits for the same user turn
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '第一句：规划 YOLO 改进' }] },
      }),
      giantToolLine,
      JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: '第一轮回复：建议先改数据增强与检测头' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: '最后一句：继续优化推理速度' } }),
    ];
    writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');

    const turns = await readExternalThreadFullHistory('codex', tid, { codexHomeOverride: dir });
    assert.equal(turns.length, 3);
    assert.equal(turns[0].role, 'user');
    assert.equal(turns[0].text, '第一句：规划 YOLO 改进');
    assert.equal(turns[1].role, 'assistant');
    assert.equal(turns[1].text, '第一轮回复：建议先改数据增强与检测头');
    assert.equal(turns[2].role, 'user');
    assert.equal(turns[2].text, '最后一句：继续优化推理速度');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
