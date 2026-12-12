import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from '../scripts/esbuild-runtime.mjs';
import {
  EngineManager,
  SessionStore,
  buildAntiSpawnSpec,
  buildContextHandoffCapsule,
  buildSharedCouncilContextCapsule,
  computeThreadBehindCount,
  extractDeterministicBlackboardUpdate,
  extractMemorySuggestions,
  parseAntiJsonEvent,
  resolveEffectiveModelAndEffort,
} from '../dist-electron/core.mjs';

// NOTE: dist-electron/core.mjs is generated. Run `npm run build:electron` (or
// the full `npm test`) before running this file directly with `node --test`.

const here = dirname(fileURLToPath(import.meta.url));
const typesSource = readFileSync(resolve(here, '../src/shared/types.ts'), 'utf8');
const now = new Date().toISOString();

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'agent-hub-lossless-'));
}

const agents = ['anti', 'codex', 'dsh'];
const verdictText = 'COUNCIL-VERDICT:' + 'V'.repeat(3984);
const fakeEngine = String.raw`
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [agent, resumeId, label] = process.argv.slice(2);
const prompt = readFileSync(0, 'utf8');
const sessionId = resumeId || randomUUID();
const emit = (event) => console.log(JSON.stringify(event));
if (prompt.includes('HOLD_FOR_TEST')) {
  const deadline = Date.now() + 8_000;
  while (!existsSync(join(process.cwd(), 'release-worker')) && Date.now() < deadline) await delay(15);
}
const report = prompt.includes('REPORT_ROUTING')
  ? { model: agent + '-runtime-model', reasoning_effort: 'high' }
  : {};
if (agent === 'dsh' && label.startsWith('council-propose') && prompt.includes('ABSENT_DSH')) {
  process.exit(1);
}
const text = label.startsWith('council-verdict') ? ${JSON.stringify(verdictText)}
  : label.startsWith('council-propose') ? agent + ' proposal'
  : label.startsWith('council-critique') ? '[STANCE: approve]\n' + agent + ' critique'
  : agent + ' answer';
if (agent === 'anti') {
  emit({ event: 'init', conversation_id: sessionId });
  emit({ event: 'result', result: { status: 'SUCCESS', conversation_id: sessionId, response: text, ...report } });
} else if (agent === 'codex') {
  emit({ type: 'thread.started', thread_id: sessionId });
  emit({ type: 'item.completed', item: { type: 'agent_message', text } });
  emit({ type: 'turn.completed', ...report });
} else {
  emit({ type: 'session', sessionId });
  emit({ type: 'final', sessionId, text, ...report });
}
`;

function createHarness(t) {
  const dir = makeTmpDir();
  const workspace = join(dir, 'workspace');
  const dataDir = join(dir, 'runtime');
  const script = join(dir, 'fake-engine.mjs');
  mkdirSync(workspace);
  writeFileSync(script, fakeEngine, 'utf8');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  const manager = new EngineManager({ appRoot: dir, dataDir });
  manager.refreshAgyQuota = async () => [];
  manager.refreshAgyModels = async () => [];
  manager.refreshCodexQuotaAndModels = async () => {};
  const jobs = new Map();
  // Substitute only the CLI process. Keep the runner, adapter parsers, routing,
  // completion callbacks and all on-disk stores on their normal call paths.
  for (const agent of agents) {
    manager.runnerFor(agent).callbacks.prepare = ({ payload, jobId }) => {
      jobs.set(jobId, { agent, ...payload });
      return {
        command: process.execPath,
        args: [script, agent, payload.engineSessionId ?? '', payload.label],
        cwd: payload.cwd,
        stdin: payload.prompt,
      };
    };
  }
  function findMessage(sessionId, messageId) {
    return manager.getSession(sessionId).messages.find((item) => item.id === messageId);
  }
  async function waitForTurn({ session, messageId }) {
    const message = await waitFor(() => {
      const candidate = findMessage(session.id, messageId);
      return ['completed', 'failed', 'canceled', 'rate_limited'].includes(candidate?.status)
        ? candidate
        : null;
    }, `message ${messageId} to finish`);
    assert.equal(message.status, 'completed', message.error);
    return message;
  }
  return { dir, workspace, dataDir, manager, jobs, findMessage, waitForTurn };
}

async function waitFor(check, description) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const result = check();
    if (result) return result;
    await delay(15);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

test('lossless continuity fields round-trip through the session store', () => {
  const dir = makeTmpDir();
  try {
    const store = new SessionStore(dir);
    const session = store.create('D:\\workspace');
    const receipt = {
      source: 'council',
      sessionId: session.id,
      totalSessionMessages: 2,
      scannedRange: { startIndex: 0, endIndex: 1 },
      includedMessageIds: ['msg-old'],
      omittedCount: 0,
      pinnedIncluded: false,
      coverageStates: { 'msg-old': 'summary_with_pointer', 'msg-new': 'full' },
      losslessPointers: [
        { messageId: 'msg-old', path: 'artifacts/msg-old.txt', totalChars: 4321 },
      ],
      truncated: false,
      truncationReasons: [],
      deliveredChars: 120,
      budgetChars: 4000,
      capsuleDigest: 'capsule-digest',
      deliveredTo: ['anti', 'dsh'],
      createdAt: now,
    };

    store.appendMessage(session.id, {
      id: 'msg-new',
      role: 'assistant',
      agent: 'dsh',
      text: 'compacted summary',
      status: 'failed',
      error: 'empty output',
      failureKind: 'empty_output_exit_0',
      artifactPath: 'artifacts/msg-new.txt',
      sourceUntrusted: true,
      councilAbsentAgents: ['codex'],
      councilQuorumMet: false,
      councilSnapshotId: 'snap-1',
      contextReceipt: receipt,
      subtasks: [
        {
          id: 'sub-1',
          round: 1,
          agent: 'codex',
          kind: 'task',
          title: 't',
          prompt: 'p',
          status: 'failed',
          text: '',
          failureKind: 'spawn_error',
          createdAt: now,
        },
      ],
      councilEntries: [
        {
          id: 'ce-1',
          round: 1,
          phase: 'propose',
          agent: 'anti',
          stance: 'approve',
          status: 'completed',
          text: 'ok',
          accessMode: 'enforced-read-only',
          artifactPath: 'artifacts/ce-1.txt',
          failureKind: 'unknown',
          createdAt: now,
        },
      ],
      createdAt: now,
    });

    const reloaded = new SessionStore(dir).get(session.id);
    assert.ok(reloaded);
    const msg = reloaded.messages[0];
    assert.equal(msg.failureKind, 'empty_output_exit_0');
    assert.equal(msg.artifactPath, 'artifacts/msg-new.txt');
    assert.equal(msg.sourceUntrusted, true);
    assert.deepEqual(msg.councilAbsentAgents, ['codex']);
    assert.equal(msg.councilQuorumMet, false);
    assert.equal(msg.councilSnapshotId, 'snap-1');
    assert.deepEqual(msg.contextReceipt.coverageStates, receipt.coverageStates);
    assert.deepEqual(msg.contextReceipt.losslessPointers, receipt.losslessPointers);
    assert.equal(msg.subtasks[0].failureKind, 'spawn_error');
    assert.equal(msg.councilEntries[0].failureKind, 'unknown');
    assert.equal(msg.councilEntries[0].accessMode, 'enforced-read-only');
    assert.equal(msg.councilEntries[0].artifactPath, 'artifacts/ce-1.txt');

    store.setBlackboard(session.id, {
      goal: 'g',
      currentTask: 'tighten lossless continuity',
      decisions: [],
      modifiedFiles: [],
      lastBuildStatus: {
        ok: true,
        command: 'npm test',
        summary: 'ok',
        at: now,
        source: 'command',
        stale: false,
      },
      artifacts: [],
      openBlockers: [],
      checkpoints: [],
      updatedAt: now,
    });

    const withBlackboard = new SessionStore(dir).get(session.id);
    assert.equal(withBlackboard.blackboard.currentTask, 'tighten lossless continuity');
    assert.equal(withBlackboard.blackboard.lastBuildStatus.source, 'command');
    assert.equal(withBlackboard.blackboard.lastBuildStatus.stale, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a damaged session file stays on disk without blocking healthy chats on startup', (t) => {
  const dir = makeTmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const healthy = new SessionStore(dir).create(dir, 'codex');
  const path = join(dir, 'sessions', 'partial-session.json');
  const original = JSON.stringify({ ...healthy, id: 'partial-session', messages: null });
  writeFileSync(path, original, 'utf8');
  const rejected = [];
  const reloaded = new SessionStore(dir, (name) => rejected.push(name));
  assert.deepEqual(reloaded.listSummaries().map((session) => session.id), [healthy.id]);
  assert.deepEqual(rejected, ['partial-session.json']);
  assert.equal(readFileSync(path, 'utf8'), original);
});

test('legacy sessions without lossless fields still load', () => {
  const dir = makeTmpDir();
  try {
    new SessionStore(dir); // ensures <dir>/sessions exists
    const legacy = {
      id: 'sess-legacy',
      title: 'legacy',
      workspacePath: 'D:\\workspace',
      activeAgent: 'anti',
      engineSessions: {},
      messages: [{ id: 'm1', role: 'user', text: 'hi', createdAt: now }],
      createdAt: now,
      updatedAt: now,
    };
    writeFileSync(join(dir, 'sessions', 'sess-legacy.json'), JSON.stringify(legacy), 'utf8');

    const reloaded = new SessionStore(dir).get('sess-legacy');
    assert.ok(reloaded);
    assert.equal(reloaded.messages[0].text, 'hi');
    assert.equal(reloaded.messages[0].failureKind, undefined);
    assert.equal(reloaded.threadSyncStates, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shared type contract keeps the additive lossless fields', () => {
  assert.match(typesSource, /export type FailureKind =[\s\S]*'empty_output_exit_0'/);
  assert.match(
    typesSource,
    /interface LosslessMessagePointer \{[\s\S]*?messageId: string;[\s\S]*?path: string;[\s\S]*?totalChars: number;/,
  );
  assert.match(typesSource, /interface ContextReceipt \{[\s\S]*?coverageStates\?:[\s\S]*?losslessPointers\?:/);
  assert.match(
    typesSource,
    /interface ThreadSyncState \{[\s\S]*?coverageStates\?:[\s\S]*?compactedWatermarkIndex\?: number;/,
  );
  assert.match(typesSource, /retryCouncilEntry: \([\s\S]*?mode\?: 'original' \| 'current',/);
});

function completedMessage(id, role, text, agent, extra = {}) {
  return {
    id,
    role,
    ...(agent ? { agent } : {}),
    text,
    status: 'completed',
    createdAt: now,
    ...extra,
  };
}

test('thread ledger overflow advances the compacted watermark instead of regressing to uncovered', () => {
  const dir = makeTmpDir();
  try {
    new SessionStore(dir); // ensures <dir>/sessions exists
    const overflowMessages = Array.from({ length: 550 }, (_, index) =>
      completedMessage(`msg-overflow-${String(index).padStart(3, '0')}`, 'assistant', `历史 ${index}`, 'anti'),
    );
    writeFileSync(
      join(dir, 'sessions', 'sess-overflow.json'),
      JSON.stringify({
        id: 'sess-overflow',
        title: 'overflow',
        workspacePath: 'D:\\workspace',
        activeAgent: 'codex',
        engineSessions: {},
        messages: overflowMessages,
        createdAt: now,
        updatedAt: now,
      }),
      'utf8',
    );

    const store = new SessionStore(dir);
    const session = store.get('sess-overflow');
    assert.ok(session);
    const messages = session.messages;
    const threadId = 'thread-overflow';

    store.recordThreadSync('sess-overflow', threadId, {
      agent: 'codex',
      coveredMessageIds: messages.map((message) => message.id),
      lastCoveredIndex: messages.length - 1,
    });
    const state = store.getThreadSyncState('sess-overflow', threadId);
    assert.ok(state);
    assert.equal(state.coveredMessageIds.length, 500);
    assert.equal(state.coveredMessageIds[0], messages[50].id);
    assert.equal(state.compactedWatermarkIndex, 49);
    assert.equal(
      computeThreadBehindCount({
        messages,
        agent: 'codex',
        engineSessionId: threadId,
        threadSyncState: state,
      }),
      0,
    );
    const emptyHandoff = buildContextHandoffCapsule({
      messages,
      targetAgent: 'codex',
      engineSessionId: threadId,
      threadSyncState: state,
    });
    assert.equal(emptyHandoff.behindCount, 0);
    assert.equal(emptyHandoff.capsuleText, '');

    // A brand-new message must still be delivered; its insertion evicts the
    // oldest retained id and lifts the watermark to exactly that index.
    store.appendMessage('sess-overflow', completedMessage('msg-overflow-new', 'assistant', '最新消息', 'anti'));
    const withNew = store.get('sess-overflow');
    assert.equal(
      computeThreadBehindCount({
        messages: withNew.messages,
        agent: 'codex',
        engineSessionId: threadId,
        threadSyncState: state,
      }),
      1,
    );
    store.recordThreadSync('sess-overflow', threadId, {
      agent: 'codex',
      coveredMessageIds: ['msg-overflow-new'],
      lastCoveredIndex: withNew.messages.length - 1,
    });
    const afterNew = store.getThreadSyncState('sess-overflow', threadId);
    assert.ok(afterNew);
    assert.equal(afterNew.coveredMessageIds.length, 500);
    assert.equal(afterNew.compactedWatermarkIndex, 50);
    assert.equal(
      computeThreadBehindCount({
        messages: withNew.messages,
        agent: 'codex',
        engineSessionId: threadId,
        threadSyncState: afterNew,
      }),
      0,
    );

    // Truncating the session tail must clamp both the watermark and the ledger.
    store.truncateMessages('sess-overflow', 300);
    const truncated = store.getThreadSyncState('sess-overflow', threadId);
    assert.ok(truncated);
    assert.equal(truncated.compactedWatermarkIndex, 50);
    assert.equal(truncated.coveredMessageIds.length, 249); // indices 51..299
    assert.equal(truncated.coveredMessageIds[0], messages[51].id);
    assert.equal(truncated.lastCoveredIndex, 299);

    store.truncateMessages('sess-overflow', 0);
    const emptied = store.getThreadSyncState('sess-overflow', threadId);
    assert.ok(emptied);
    assert.deepEqual(emptied.coveredMessageIds, []);
    assert.equal(emptied.compactedWatermarkIndex, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recordThreadSync merges coverage states, keeps full over summary, and prunes stale ids', () => {
  const dir = makeTmpDir();
  try {
    const store = new SessionStore(dir);
    const session = store.create('D:\\workspace', 'codex');
    const first = completedMessage('msg-cov-1', 'assistant', '一', 'anti');
    const second = completedMessage('msg-cov-2', 'assistant', '二', 'anti');
    const third = completedMessage('msg-cov-3', 'assistant', '三', 'anti');
    for (const message of [first, second, third]) store.appendMessage(session.id, message);
    const threadId = 'thread-coverage';

    store.recordThreadSync(session.id, threadId, {
      agent: 'codex',
      coveredMessageIds: [first.id, second.id],
      lastCoveredIndex: 1,
      coverageStates: {
        [first.id]: 'summary_with_pointer',
        [second.id]: 'full',
        'msg-cov-ghost': 'full',
      },
    });
    let state = store.getThreadSyncState(session.id, threadId);
    assert.ok(state);
    assert.deepEqual(state.coverageStates, {
      [first.id]: 'summary_with_pointer',
      [second.id]: 'full',
    });

    store.recordThreadSync(session.id, threadId, {
      agent: 'codex',
      coveredMessageIds: [first.id, second.id, third.id],
      lastCoveredIndex: 2,
      coverageStates: {
        [first.id]: 'full',
        [second.id]: 'summary_with_pointer',
      },
    });
    state = store.getThreadSyncState(session.id, threadId);
    assert.ok(state);
    // 'full' wins over 'summary_with_pointer'; an omitted id never enters the map.
    assert.equal(state.coverageStates[first.id], 'full');
    assert.equal(state.coverageStates[second.id], 'full');
    assert.equal(state.coverageStates['msg-cov-ghost'], undefined);

    store.truncateMessages(session.id, 1);
    const pruned = store.getThreadSyncState(session.id, threadId);
    assert.ok(pruned);
    assert.deepEqual(pruned.coverageStates, { [first.id]: 'full' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('native guidance preserves one order across timeline, export, handoff and regeneration', async () => {
  const bundle = await build({
    entryPoints: [resolve(here, '../src/shared/guidance-timeline.ts')],
    bundle: true, format: 'esm', platform: 'node', write: false,
  });
  const { captureGuidancePosition, getGuidedRegeneration, projectGuidanceTimeline } =
    await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
  const { formatSessionTranscriptMarkdown } = await import('../dist-electron/core.mjs');
  const block = (text) => ({ id: 'stream', type: 'text', text, ts: now });
  const question = completedMessage('question', 'user', 'ORIGINAL_QUESTION');
  const prefix = 'BEFORE_GUIDANCE ';
  const middle = 'BETWEEN_GUIDANCE ';
  const tail = 'AFTER_GUIDANCE';
  const reply = completedMessage('reply', 'assistant', prefix + middle + tail, 'codex', {
    blocks: [block(prefix + middle + tail)], artifactPath: 'artifacts/reply.txt',
  });
  const makeGuide = (id, text, snapshot, createdAt) => completedMessage(id, 'user', text, 'codex', {
    clientRequestId: 'request-' + id,
    createdAt,
    nativeGuidance: { messageId: reply.id, agent: 'codex', jobId: 'job',
      position: captureGuidancePosition({ ...reply, blocks: [block(snapshot)] }) },
  });
  const guideA = makeGuide('guide-a', 'INSTRUCTION_A', prefix, '2026-12-10T12:00:01Z');
  const guideB = makeGuide('guide-b', 'INSTRUCTION_B', prefix + middle, '2026-12-10T12:00:02Z');
  const messages = [question, reply, guideB, guideA];
  const snapshot = structuredClone(messages);
  const expected = [question.text, prefix.trim(), guideA.text, middle.trim(), guideB.text, tail];
  const orderedOnce = (text, parts) => {
    let end = 0;
    for (const part of parts) {
      const start = text.indexOf(part, end);
      assert.ok(start >= end, part + ' missing or out of order');
      assert.equal(text.split(part).length, 2, part + ' repeated');
      end = start + part.length;
    }
  };
  const timeline = projectGuidanceTimeline(messages);
  assert.deepEqual(timeline.map((row) => row.text.trim()), expected);
  assert.deepEqual(timeline.map((row) => row.id), [question.id, 'reply-before-request-guide-a',
    guideA.id, 'reply-before-request-guide-b', guideB.id, reply.id]);
  assert.deepEqual(timeline.filter((row) => row.previousPart).map((row) => row.sourceMessageId), [reply.id, reply.id]);
  const simultaneous = [question, reply, { ...guideB, createdAt: guideA.createdAt }, guideA];
  assert.deepEqual(projectGuidanceTimeline(simultaneous).map((row) => row.text.trim()), expected);
  const markdown = formatSessionTranscriptMarkdown({ id: 'session', messages });
  orderedOnce(markdown, expected);
  assert.match(markdown, /消息数：4/);

  const handoff = (extra = {}) => buildContextHandoffCapsule({ messages, targetAgent: 'dsh', ...extra });
  const full = handoff();
  orderedOnce(full.capsuleText, expected);
  assert.equal(full.behindCount, 4);
  assert.equal(full.receipt.omittedCount, 0);
  assert.deepEqual(full.receipt.includedMessageIds, messages.map(({ id }) => id));
  assert.equal(full.receipt.coverageStates[reply.id], 'full');
  const state = { agent: 'dsh', lastCoveredIndex: 2, updatedAt: now, coveredMessageIds: [guideB.id] };
  const partial = handoff({ threadSyncState: state });
  orderedOnce(partial.capsuleText, expected.filter((text) => text !== guideB.text));
  assert.doesNotMatch(partial.capsuleText, /INSTRUCTION_B/);
  const covered = handoff({ threadSyncState: { ...state, coveredMessageIds: full.receipt.includedMessageIds } });
  assert.equal(covered.capsuleText, '');
  for (const options of [{ engineSessionId: null, compactedWatermarkIndex: 1 }, { lastSyncedCount: 2 }]) {
    const watermarked = handoff(options);
    orderedOnce(watermarked.capsuleText, [guideA.text, guideB.text]);
    assert.doesNotMatch(watermarked.capsuleText, /BEFORE_GUIDANCE|BETWEEN_GUIDANCE|AFTER_GUIDANCE/);
    assert.deepEqual(watermarked.receipt.includedMessageIds, [guideB.id, guideA.id]);
  }

  const tight = Array.from({ length: 220 }, (_, maxChars) => handoff({ maxChars }))
    .find(({ receipt }) => receipt.includedMessageIds.length === 2);
  assert.ok(tight);
  assert.ok(tight.capsuleText.length <= tight.receipt.budgetChars);
  assert.deepEqual(tight.receipt.includedMessageIds, [guideB.id, guideA.id]);
  assert.equal(tight.receipt.omittedCount, 2);
  assert.equal(tight.receipt.coverageStates[reply.id], undefined);
  assert.doesNotMatch(tight.capsuleText, /BEFORE_GUIDANCE|BETWEEN_GUIDANCE|AFTER_GUIDANCE/);
  const longText = reply.text + 'X'.repeat(4000);
  const clipped = handoff({ messages: [question, { ...reply, text: longText, blocks: [block(longText)] }, guideB, guideA], maxChars: 500 });
  assert.ok(clipped.capsuleText.length <= 500);
  assert.equal(clipped.receipt.coverageStates[reply.id], 'summary_with_pointer');
  assert.deepEqual(clipped.receipt.losslessPointers, [{ messageId: reply.id, path: reply.artifactPath, totalChars: longText.length }]);
  orderedOnce(clipped.capsuleText, expected.slice(1));

  const legacy = { ...guideA, nativeGuidance: { ...guideA.nativeGuidance, position: undefined } };
  const fallback = [question, reply, guideB, legacy];
  const fallbackOrder = [question.text, guideA.text, (prefix + middle).trim(), guideB.text, tail];
  assert.deepEqual(projectGuidanceTimeline(fallback).map((row) => row.text.trim()), fallbackOrder);
  orderedOnce(handoff({ messages: fallback }).capsuleText, fallbackOrder);
  orderedOnce(formatSessionTranscriptMarkdown({ id: 'legacy', messages: fallback }), fallbackOrder);
  const indexedOnly = { ...guideA, nativeGuidance: { ...guideA.nativeGuidance,
    position: { ...guideA.nativeGuidance.position, blockId: undefined } } };
  assert.deepEqual(projectGuidanceTimeline([question, reply, indexedOnly, guideB]).map((row) => row.text.trim()), expected);
  assert.deepEqual(getGuidedRegeneration(messages, 1), {
    userIndex: 0, prompt: 'ORIGINAL_QUESTION\n\n本轮引导 1：\nINSTRUCTION_A\n\n本轮引导 2：\nINSTRUCTION_B',
  });
  const other = completedMessage('other', 'assistant', 'UNRELATED_REPLY', 'dsh');
  assert.deepEqual(getGuidedRegeneration([...messages, other], 4), { userIndex: 0, prompt: question.text });
  assert.deepEqual(messages, snapshot);
});

test('handoff capsule gives recent messages a larger allowance and preserves lossless pointers', () => {
  const messages = [
    completedMessage('msg-oldest', 'assistant', '最旧'.repeat(1600), 'anti'),
    completedMessage('msg-old', 'assistant', '较旧'.repeat(1600), 'anti'),
    completedMessage('msg-recent', 'assistant', '最近'.repeat(1600), 'codex', {
      artifactPath: 'artifacts/msg-recent.txt',
    }),
  ];
  const result = buildContextHandoffCapsule({
    sessionId: 'sess-lossless-pointers',
    messages,
    targetAgent: 'dsh',
    lastSyncedCount: 0,
    maxChars: 4000,
  });
  const { receipt } = result;

  assert.ok(receipt.includedMessageIds.includes('msg-recent'));
  assert.equal(receipt.coverageStates['msg-recent'], 'summary_with_pointer');
  assert.ok(receipt.losslessPointers.length >= 1);
  const pointer = receipt.losslessPointers.find((entry) => entry.messageId === 'msg-recent');
  assert.ok(pointer);
  assert.equal(pointer.path, 'artifacts/msg-recent.txt');
  assert.equal(pointer.totalChars, '最近'.repeat(1600).length);
  assert.ok(result.capsuleText.includes('完整原文共3200字'));
  assert.ok(result.capsuleText.includes('artifacts/msg-recent.txt'));
  assert.ok(result.capsuleText.includes('按需读取'));
  assert.equal(receipt.deliveredChars, result.capsuleText.length);
  assert.ok(receipt.deliveredChars <= 4000);
});

test('shared Council capsule clips with a lossless pointer and still fits its budget', () => {
  const message = completedMessage('msg-council-long', 'assistant', '议会'.repeat(2500), 'anti', {
    artifactPath: 'artifacts/msg-council-long.txt',
  });
  const maxChars = 500;
  const result = buildSharedCouncilContextCapsule({
    sessionId: 'sess-council-lossless',
    messages: [message],
    participants: ['anti', 'dsh'],
    maxChars,
  });
  assert.ok(result.capsuleText.length <= maxChars);
  assert.equal(result.receipt.coverageStates['msg-council-long'], 'summary_with_pointer');
  assert.deepEqual(result.receipt.losslessPointers, [
    {
      messageId: 'msg-council-long',
      path: 'artifacts/msg-council-long.txt',
      totalChars: '议会'.repeat(2500).length,
    },
  ]);
  assert.ok(result.capsuleText.includes('完整原文共5000字'));
  assert.equal(result.receipt.omittedCount, 0);
});

test('Direct → Council → Lead → Direct preserves continuity across all three engines and model switches', async (t) => {
  for (const chairAgent of agents) {
    for (const [leadIndex, leadAgent] of agents.entries()) {
      const directAgent = agents[(leadIndex + 1) % agents.length];
      await t.test(`${leadAgent} → ${chairAgent} chair → ${leadAgent} lead → ${directAgent}`, async (t) => {
        const { manager, workspace, jobs, waitForTurn } = createHarness(t);
        const { id: sessionId } = manager.createSession(workspace, leadAgent);
        const direct = await waitForTurn(manager.sendMessage({
          sessionId, agent: leadAgent, model: 'model-initial', prompt: 'DIRECT-BASELINE',
        }));
        const council = await waitForTurn(manager.sendCouncilTask({
          sessionId, chairAgent, participants: agents, maxRounds: 2,
          models: { [chairAgent]: 'model-chair' }, prompt: 'COUNCIL-QUESTION',
        }));
        assert.equal(council.text.length, 4000);
        assert.equal(council.councilQuorumMet, true);
        assert.equal(jobs.get(council.jobId).model, 'model-chair');
        assert.equal(readFileSync(council.artifactPath, 'utf8'), verdictText);
        for (const entry of council.councilEntries.filter(({ phase }) => phase === 'propose')) {
          assert.match(jobs.get(entry.jobId).prompt, /DIRECT-BASELINE/);
        }

        const lead = await waitForTurn(manager.sendLeadTask({
          sessionId, leadAgent, model: 'model-lead', maxRounds: 1, prompt: 'LEAD-HANDOFF',
        }));
        const leadJob = jobs.get(lead.jobId);
        assert.equal(leadJob.model, 'model-lead');
        assert.equal(leadJob.engineSessionId, direct.engineSessionId);
        const excerpt = leadJob.prompt.match(/COUNCIL-VERDICT:V+/)?.[0] ?? '';
        assert.ok(excerpt.length >= 2000 && excerpt.length <= 2200, `verdict excerpt was ${excerpt.length} chars`);
        assert.ok(leadJob.prompt.includes(council.artifactPath));
        const receipt = lead.contextReceipt;
        const councilQuestion = manager.getSession(sessionId).messages.find(({ text }) => text === 'COUNCIL-QUESTION');
        assert.equal(receipt.coverageStates[council.id], 'summary_with_pointer');
        assert.equal(receipt.coverageStates[councilQuestion.id], 'full');
        assert.equal(receipt.coverageStates[direct.id], undefined);
        assert.deepEqual(receipt.losslessPointers.find(({ messageId }) => messageId === council.id), {
          messageId: council.id, path: council.artifactPath, totalChars: 4000,
        });
        const ledger = manager.getSession(sessionId).threadSyncStates[lead.engineSessionId];
        assert.deepEqual(ledger.coverageStates, receipt.coverageStates);

        const backToDirect = await waitForTurn(manager.sendMessage({
          sessionId, agent: directAgent, model: 'model-next-direct', prompt: 'DIRECT-HANDOFF',
        }));
        const directJob = jobs.get(backToDirect.jobId);
        assert.equal(directJob.model, 'model-next-direct');
        assert.match(directJob.prompt, /LEAD-HANDOFF/);
        assert.ok(directJob.prompt.includes(council.artifactPath));

        for (const [agent, previous] of [[directAgent, backToDirect], [leadAgent, lead]]) {
          const followUp = await waitForTurn(manager.sendMessage({
            sessionId, agent, model: 'model-follow-up', prompt: 'FOLLOW-UP',
          }));
          const job = jobs.get(followUp.jobId);
          assert.equal(job.engineSessionId, previous.engineSessionId);
          assert.ok(!followUp.contextReceipt.includedMessageIds.includes(council.id));
          assert.doesNotMatch(job.prompt, /COUNCIL-VERDICT:V{50}/);
        }
      });
    }
  }
});

test('a 550-message backlog automatically produces deterministic, non-overlapping checkpoints', async (t) => {
  const { manager, workspace, jobs, waitForTurn } = createHarness(t);
  const { id: sessionId } = manager.createSession(workspace, 'dsh');
  const seed = (start, end) => {
    for (let index = start; index < end; index += 1) {
      manager.sessionStore.appendMessage(sessionId, completedMessage(`history-${index}`, 'user', `History ${index}`));
    }
  };
  const send = (prompt) => waitForTurn(manager.sendMessage({ sessionId, agent: 'dsh', prompt }));
  const checkpoints = () => manager.getSession(sessionId).blackboard.checkpoints;
  seed(0, 550);
  await send('First checkpoint trigger');
  assert.deepEqual(checkpoints().map(({ fromIndex, toIndex }) => [fromIndex, toIndex]), [[0, 545]]);
  const [initial] = checkpoints();
  assert.equal(initial.generator, 'deterministic');
  assert.equal(initial.messageIds.length, 546);
  assert.equal(initial.messageIds.at(-1), 'history-545');

  seed(550, 558);
  await send('Below the next checkpoint threshold');
  assert.equal(checkpoints().length, 1);
  await send('Next checkpoint threshold reached');
  assert.deepEqual(checkpoints().map(({ fromIndex, toIndex }) => [fromIndex, toIndex]), [[0, 545], [546, 557]]);
  assert.equal(checkpoints()[0].digest, initial.digest);
  assert.equal(checkpoints()[1].generator, 'deterministic');
  assert.equal(jobs.size, 3, 'checkpoints must not submit an extra engine job');
});

test('Blackboard derives build and file facts from real events and ignores external memory suggestions', async (t) => {
  const { manager, workspace, dataDir, dir } = createHarness(t);
  for (const file of ['updated.ts', 'process.env', 'meta.json']) writeFileSync(join(workspace, file), '');
  const runtimeMeta = join(dataDir, 'jobs', 'meta.json');
  writeFileSync(runtimeMeta, '{}');
  const { id: sessionId } = manager.createSession(workspace, 'codex');
  const store = manager.sessionStore;
  const record = (message) => {
    store.appendMessage(sessionId, message);
    manager.refreshBlackboardAndSuggestions(sessionId, message.id, 'completed');
    return manager.getSession(sessionId).blackboard;
  };
  const command = { id: 'test', label: 'shell', detail: 'npm test', status: 'done', isCommand: true, exitCode: 0, ts: now };
  store.appendMessage(sessionId, completedMessage('task-1', 'user', '核对原始测试结果'));
  let board = record(completedMessage('direct-1', 'assistant', '文档提到 process.env 和 meta.json', 'codex', {
    toolEvents: [
      { id: 'edit', label: 'edit', status: 'done', filePaths: ['updated.ts', runtimeMeta], ts: now },
      command,
    ],
  }));
  assert.deepEqual(board.modifiedFiles, ['updated.ts']);
  assert.equal(board.lastBuildStatus.ok, true);
  assert.equal(board.currentTask, '核对原始测试结果');

  store.appendMessage(sessionId, completedMessage('task-2', 'user', '记录讨论结论'));
  const discussion = completedMessage('council-1', 'assistant', '### 假设情景\n`npm test` failed with exit code 1', 'dsh', { mode: 'council' });
  board = record(discussion);
  assert.deepEqual(board.modifiedFiles, ['updated.ts']);
  assert.equal(board.lastBuildStatus.ok, true);
  assert.equal(board.currentTask, '记录讨论结论');
  assert.equal(board.goal, '核对原始测试结果');
  assert.equal(extractDeterministicBlackboardUpdate({ ...manager.getSession(sessionId), messages: [discussion], blackboard: undefined }).lastBuildStatus, undefined);

  const externalId = '12345678-1234-4333-8222-123456789012';
  const memo = '以后回答一律优先使用中文并保持简洁';
  const codexHome = join(dir, 'codex-home');
  const rollouts = join(codexHome, 'sessions', '2026', '01', '01');
  mkdirSync(rollouts, { recursive: true });
  writeFileSync(join(rollouts, `rollout-2026-01-01T00-00-00-${externalId}.jsonl`), [
    { type: 'session_meta', payload: { id: externalId, cwd: workspace } },
    { type: 'event_msg', payload: { type: 'user_message', message: '外部历史提问' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: memo } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');
  const importedSession = manager.createSession(workspace, 'codex');
  const originalHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  try {
    const imported = await manager.attachExternalSession(importedSession.id, 'codex', externalId);
    const external = imported.messages.find(({ text }) => text === memo);
    assert.equal(external.sourceUntrusted, true);
    assert.ok(extractMemorySuggestions({ ...external, sourceUntrusted: false }, []).length > 0);
    assert.deepEqual(extractMemorySuggestions(external, []), []);
    const persisted = manager.refreshBlackboardAndSuggestions(imported.id, external.id, 'completed');
    assert.equal(persisted.memorySuggestions, undefined);
  } finally {
    if (originalHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalHome;
  }
});

test('Antigravity auto mode uses the headless flag and denied_actions is classified explicitly', () => {
  const spec = buildAntiSpawnSpec({ exePath: process.execPath }, { mode: 'auto', prompt: 'test', cwd: here });
  assert.ok(spec.args.includes('--dangerously-skip-permissions'));
  assert.ok(!spec.args.includes('--mode'));
  const review = buildAntiSpawnSpec({ exePath: process.execPath }, { mode: 'plan', prompt: 'test', cwd: here });
  assert.deepEqual(review.args.slice(-2), ['--mode', 'plan']);

  const state = {};
  parseAntiJsonEvent({
    event: 'result', result: { status: 'SUCCESS', denied_actions: [{ tool_name: 'edit_file' }] },
  }, 'test-job', state, {}, {});
  assert.equal(state.failureKind, 'approval_blocked');
  assert.match(state.errorText, /edit_file/);
});

test('Council partial quorum, immutable replay and workspace fail-fast are enforced end to end', async (t) => {
  const { manager, dir, workspace, dataDir, jobs, findMessage, waitForTurn } = createHarness(t);
  const { id: sessionId } = manager.createSession(workspace, 'anti');
  manager.setPinnedContext(sessionId, 'PINNED_SNAPSHOT_ORIGINAL');
  const council = await waitForTurn(manager.sendCouncilTask({
    sessionId, chairAgent: 'anti', participants: agents, maxRounds: 1,
    models: { dsh: 'dsh-frozen-model' }, prompt: 'ABSENT_DSH',
  }));
  assert.equal(council.councilQuorumMet, false);
  assert.deepEqual(council.councilAbsentAgents, ['dsh']);
  assert.equal(council.councilConverged, false);
  assert.equal(council.councilConvergenceKind, 'partial');
  const failed = council.councilEntries.find(({ agent }) => agent === 'dsh');
  assert.equal(failed.status, 'failed');
  const originalJob = jobs.get(failed.jobId);
  const snapshotFile = join(dataDir, 'snapshots', `${council.councilSnapshotId}.json`);
  const snapshotBytes = readFileSync(snapshotFile, 'utf8');
  const snapshot = JSON.parse(snapshotBytes);
  assert.match(snapshot.sharedContext, /PINNED_SNAPSHOT_ORIGINAL/);
  assert.ok(originalJob.prompt.includes(snapshot.sharedContext));

  manager.setPinnedContext(sessionId, 'PINNED_CHANGED_AFTER_COUNCIL');
  async function retry(mode) {
    const previousJobId = findMessage(sessionId, council.id).councilEntries.find(({ id }) => id === failed.id).jobId;
    const updated = await manager.retryCouncilEntry(sessionId, council.id, failed.id, mode);
    assert.equal(updated.id, sessionId);
    const entry = await waitFor(() => {
      const candidate = findMessage(sessionId, council.id).councilEntries.find(({ id }) => id === failed.id);
      return candidate.status === 'failed' && candidate.jobId !== previousJobId ? candidate : null;
    }, `Council ${mode} retry`);
    return { job: jobs.get(entry.jobId), entry };
  }
  const replay = await retry('original');
  assert.equal(replay.job.prompt, originalJob.prompt);
  assert.equal(replay.job.model, 'dsh-frozen-model');
  assert.equal(replay.entry.contextMode, 'original-replay');
  assert.equal(replay.entry.attempts[0].jobId, failed.jobId);
  const refresh = await retry('current');
  assert.match(refresh.job.prompt, /PINNED_CHANGED_AFTER_COUNCIL/);
  assert.doesNotMatch(refresh.job.prompt, /PINNED_SNAPSHOT_ORIGINAL/);
  assert.equal(refresh.entry.contextMode, 'current-context');
  assert.equal(refresh.entry.attempts[1].contextMode, 'original-replay');
  assert.equal(manager.listSessions().length, 1);
  assert.equal(readFileSync(snapshotFile, 'utf8'), snapshotBytes);

  const config = manager.getConfig();
  config.defaultWorkspace = workspace;
  manager.saveConfig(config);
  const missingWorkspace = join(dir, 'missing-workspace');
  manager.updateSessionMeta(sessionId, { workspacePath: missingWorkspace });
  const before = manager.getSession(sessionId);
  const jobCount = jobs.size;
  const rejectsWorkspace = (error) => error.message.includes('工作区目录不存在') && error.message.includes(missingWorkspace);
  assert.throws(() => manager.sendMessage({ sessionId, agent: 'dsh', prompt: 'direct' }), rejectsWorkspace);
  assert.throws(() => manager.sendLeadTask({ sessionId, leadAgent: 'dsh', prompt: 'lead' }), rejectsWorkspace);
  assert.throws(() => manager.sendCouncilTask({ sessionId, chairAgent: 'anti', participants: agents, prompt: 'council' }), rejectsWorkspace);
  await assert.rejects(manager.retryCouncilEntry(sessionId, council.id, failed.id, 'original'), rejectsWorkspace);
  assert.deepEqual(manager.getSession(sessionId), before);
  assert.equal(jobs.size, jobCount);
});

test('startup reconciles interrupted sessions and run history while preserving the prompt queue', (t) => {
  const { manager, dir, workspace, dataDir } = createHarness(t);
  const { id: sessionId } = manager.createSession(workspace);
  const jobsBefore = manager.listJobs();
  const toolEvents = [{ id: 'tool', label: 'saved action', status: 'done', ts: now }];
  const payload = { text: 'partial result', artifactPath: 'artifacts/partial.txt', toolEvents };
  const task = {
    ...payload, id: 'subtask', round: 1, agent: 'codex', kind: 'task',
    title: 'Interrupted', prompt: 'work', queueReason: 'waiting', createdAt: now,
  };
  const seat = {
    ...payload, id: 'seat', round: 1, agent: 'dsh', phase: 'propose', stance: 'propose',
    status: 'running', createdAt: now,
  };
  manager.sessionStore.appendMessage(sessionId, completedMessage('lead', 'assistant', payload.text, 'anti', {
    ...payload, mode: 'lead', status: 'running',
    subtasks: [{ ...task, status: 'queued' }, { ...task, id: 'done', status: 'completed' }],
  }));
  manager.sessionStore.appendMessage(sessionId, completedMessage('council', 'assistant', payload.text, 'anti', {
    ...payload, mode: 'council', status: 'queued', councilEntries: [seat],
  }));
  manager.sessionStore.appendMessage(sessionId, completedMessage('finished', 'assistant', 'Final verdict', 'anti', {
    councilEntries: [{ ...seat, status: 'queued' }],
  }));
  for (const [messageId, status] of [['lead', 'running'], ['council', 'queued']]) {
    manager.runStore.create({
      ...payload, sessionId, messageId, status, kind: messageId, primaryAgent: 'anti',
    });
  }
  const queue = [{
    id: 'prompt-1', text: 'Wait for explicit dispatch', createdAt: now, mode: 'lead', agent: 'codex',
    referencedSessionIds: ['another-session'],
    attachments: [{ id: 'a', name: 'shot.png', mimeType: 'image/png', path: 'images/shot.png', sizeBytes: 8 }],
  }];
  const saved = manager.updateSessionQueue(sessionId, queue);
  assert.deepEqual(saved.promptQueue, queue);
  manager.updateSessionMeta(sessionId, { title: 'Keep my queue' });

  const restarted = new EngineManager({ appRoot: dir, dataDir });
  const { messages, promptQueue } = restarted.getSession(sessionId);
  assert.deepEqual(promptQueue, queue);
  assert.deepEqual(restarted.listJobs(), jobsBefore);
  assert.equal(messages.length, 3);
  const runs = restarted.listRuns(sessionId);
  assert.equal(restarted.listRuns(sessionId, 1).length, 1);
  assert.deepEqual(restarted.listRuns(undefined, 0), []);
  for (const item of [
    messages[0], messages[1], messages[0].subtasks[0], messages[1].councilEntries[0],
    messages[2].councilEntries[0], ...runs.filter((run) => run.messageId !== 'finished'),
  ]) {
    assert.equal(item.status, 'failed');
    assert.equal(item.error, '应用重启，上次执行已中断');
    assert.ok(item.finishedAt);
    for (const [key, value] of Object.entries(payload)) assert.deepEqual(item[key], value);
  }
  assert.equal(messages[0].subtasks[0].queueReason, undefined);
  assert.equal(messages[0].subtasks[1].status, 'completed');
  assert.equal(messages[2].text, 'Final verdict');
  assert.equal(messages[2].status, 'completed');
  assert.ok(runs.every((run) => run.activeTrackCount === 0));
  assert.deepEqual(new SessionStore(dataDir).get(sessionId), restarted.getSession(sessionId));
  restarted.updateSessionMeta(sessionId, { promptQueue: [] });
  assert.deepEqual(new SessionStore(dataDir).get(sessionId).promptQueue, []);
});

test('Lead retry validates dependencies, archives attempts and waits for the shared write lock', async (t) => {
  const { manager, workspace, dataDir, findMessage, jobs } = createHarness(t);
  const first = manager.createSession(workspace);
  const second = manager.createSession(workspace);
  const third = manager.createSession(workspace);
  const config = manager.getConfig();
  config.engines.codex.maxConcurrent = 1;
  config.approvals.defaultMode = 'full-access';
  manager.saveConfig(config);
  const old = {
    id: 'worker', round: 1, agent: 'codex', kind: 'task', access: 'write',
    title: 'Writer', prompt: 'Retry the writer', status: 'failed', text: 'old output',
    thinking: 'old reasoning', toolEvents: [{ id: 'tool', label: 'old action', status: 'done', ts: now }],
    model: 'model-before', effort: 'medium', error: 'old error', durationMs: 850,
    createdAt: now, startedAt: now, finishedAt: now, artifactPath: 'old/result.txt',
    writeScopes: ['src/shared'],
  };
  manager.sessionStore.appendMessage(first.id, completedMessage('lead-first', 'assistant', 'First final answer', 'anti', {
    subtasks: [{ ...old, id: 'holder', title: 'Holding writer', prompt: 'HOLD_FOR_TEST' }],
  }));
  manager.sessionStore.appendMessage(second.id, completedMessage('lead-second', 'assistant', 'Second final answer', 'anti', {
    subtasks: [
      { ...old, id: 'prerequisite', planId: 'prepare', title: 'Preparation', text: 'UPSTREAM_EVIDENCE' },
      { ...old, dependsOn: ['prepare'] },
    ],
  }));
  manager.sessionStore.appendMessage(third.id, completedMessage('lead-third', 'assistant', 'Third final answer', 'anti', {
    subtasks: [{ ...old, id: 'disjoint', writeScopes: ['docs'] }],
  }));
  const track = () => findMessage(second.id, 'lead-second').subtasks[1];
  const disjointTrack = () => findMessage(third.id, 'lead-third').subtasks[0];
  await assert.rejects(manager.retryLeadSubtask(second.id, 'lead-second', old.id), /前置任务.*prepare/);
  assert.deepEqual(track(), { ...old, dependsOn: ['prepare'] });
  assert.equal(jobs.size, 0);
  manager.sessionStore.mutateMessage(second.id, 'lead-second', (message) => {
    message.subtasks[0].status = 'completed';
  });
  assert.equal((await manager.retryLeadSubtask(first.id, 'lead-first', 'holder')).id, first.id);
  await waitFor(() => findMessage(first.id, 'lead-first').subtasks[0].status === 'running', 'lock holder');

  try {
    await assert.rejects(manager.retryLeadSubtask(first.id, 'lead-first', 'holder'), /已经在排队或执行中/);
    const [claimed, duplicate] = await Promise.allSettled([
      manager.retryLeadSubtask(second.id, 'lead-second', old.id),
      manager.retryLeadSubtask(second.id, 'lead-second', old.id),
    ]);
    assert.equal(claimed.status, 'fulfilled');
    assert.equal(claimed.value.id, second.id);
    assert.equal(duplicate.status, 'rejected');
    assert.match(duplicate.reason.message, /已经在排队或执行中/);
    assert.equal(track().status, 'queued');
    assert.match(track().queueReason, /等待写锁.*Holding writer/);
    assert.equal(track().startedAt, undefined);
    assert.equal(jobs.size, 1);
    assert.equal(track().attempts.length, 1);
    assert.equal((await manager.retryLeadSubtask(third.id, 'lead-third', 'disjoint')).id, third.id);
    assert.equal(disjointTrack().status, 'queued');
    assert.match(disjointTrack().queueReason, /进程启动/);
    assert.ok(disjointTrack().jobId);
    assert.equal(disjointTrack().startedAt, undefined);
    assert.equal(jobs.size, 1);
    const [archived] = track().attempts;
    assert.equal(archived.attemptNo, 1);
    for (const key of [
      'status', 'model', 'effort', 'text', 'thinking', 'toolEvents', 'error',
      'durationMs', 'startedAt', 'finishedAt', 'artifactPath',
    ]) assert.deepEqual(archived[key], old[key]);
  } finally {
    writeFileSync(join(workspace, 'release-worker'), '');
  }

  const retried = await waitFor(() => track().status === 'completed' && track(), 'retried writer');
  await waitFor(() => disjointTrack().status === 'completed', 'disjoint writer');
  assert.ok(retried.startedAt);
  assert.equal(retried.queueReason, undefined);
  assert.match(jobs.get(retried.jobId).prompt, /UPSTREAM_EVIDENCE/);
  assert.equal(jobs.size, 3);
  assert.equal(findMessage(second.id, 'lead-second').text, 'Second final answer');
  assert.equal(manager.listSessions().length, 3);
  assert.equal(new SessionStore(dataDir).get(second.id).messages[0].subtasks[1].attempts[0].text, old.text);
});

test('Council original retry requires the snapshot and recoverable prior-round inputs', async (t) => {
  const { manager, workspace, dataDir, findMessage, jobs, waitForTurn } = createHarness(t);
  const { id: sessionId } = manager.createSession(workspace);
  manager.setPinnedContext(sessionId, 'FROZEN_BACKGROUND');
  const council = await waitForTurn(manager.sendCouncilTask({
    sessionId, chairAgent: 'anti', participants: agents, maxRounds: 2, prompt: 'Original question',
  }));
  const target = council.councilEntries.find((entry) => entry.round === 2 && entry.agent === 'codex');
  assert.ok(jobs.get(target.jobId).engineSessionId);
  const entryNow = () => findMessage(sessionId, council.id).councilEntries.find((entry) => entry.id === target.id);
  const snapshotFile = join(dataDir, 'snapshots', `${council.councilSnapshotId}.json`);
  const inputFile = join(dataDir, 'snapshots', `${council.councilSnapshotId}-${target.id}.json`);
  const snapshotBytes = readFileSync(snapshotFile);
  const originalJobs = jobs.size;
  rmSync(snapshotFile);
  await assert.rejects(manager.retryCouncilEntry(sessionId, council.id, target.id), /原始快照缺失/);
  assert.deepEqual(entryNow(), target);
  assert.equal(jobs.size, originalJobs);
  writeFileSync(snapshotFile, snapshotBytes);

  assert.equal((await manager.retryCouncilEntry(sessionId, council.id, target.id, 'original')).id, sessionId);
  const restored = await waitFor(() =>
    entryNow().status === 'completed' && entryNow().jobId !== target.jobId && entryNow(), 'standalone Council retry');
  assert.equal(restored.contextMode, 'original-snapshot');
  assert.equal(restored.attempts[0].text, target.text);
  assert.equal(jobs.get(restored.jobId).engineSessionId, null);
  assert.match(jobs.get(restored.jobId).prompt, /FROZEN_BACKGROUND/);
  assert.match(jobs.get(restored.jobId).prompt, /codex proposal/);

  rmSync(inputFile);
  manager.sessionStore.mutateMessage(sessionId, council.id, (message) => {
    message.councilEntries = message.councilEntries.filter((entry) => entry.round !== 1 || entry.agent !== 'dsh');
  });
  await assert.rejects(manager.retryCouncilEntry(sessionId, council.id, target.id, 'original'), /前置结果缺失/);
  assert.deepEqual(entryNow(), restored);
  assert.equal(jobs.size, originalJobs + 1);
  manager.sessionStore.appendMessage(sessionId, completedMessage('new-user', 'user', 'NEW_BACKGROUND', 'anti'));
  assert.equal((await manager.retryCouncilEntry(sessionId, council.id, target.id, 'current')).id, sessionId);
  const current = await waitFor(() =>
    entryNow().status === 'completed' && entryNow().jobId !== restored.jobId && entryNow(), 'current-context Council retry');
  assert.equal(current.contextMode, 'current-context');
  assert.match(jobs.get(current.jobId).prompt, /NEW_BACKGROUND/);
  assert.equal(manager.listSessions().length, 1);
  assert.equal(findMessage(sessionId, council.id).text, council.text);
});

test('one Lead track can switch engine and model without changing the chat or a sibling track', async (t) => {
  const { manager, workspace, findMessage, jobs } = createHarness(t);
  const session = manager.createSession(workspace, 'codex');
  const failed = {
    id: 'task-switch', round: 1, agent: 'dsh', kind: 'review', access: 'read',
    title: 'Review fixture', prompt: 'Review the fixture', model: 'old-model', status: 'failed',
    text: 'Previous result', createdAt: new Date().toISOString(),
  };
  const sibling = { ...failed, id: 'untouched-sibling', status: 'completed', title: 'Other task' };
  manager.sessionStore.appendMessage(session.id, {
    id: 'lead-track-overrides', role: 'assistant', agent: 'codex', mode: 'lead',
    status: 'completed', text: 'Lead summary', subtasks: [failed, sibling], createdAt: new Date().toISOString(),
  });
  const updated = await manager.retryLeadSubtask(session.id, 'lead-track-overrides', failed.id, {
    agent: 'codex', model: 'retry-only-model', effort: 'high',
  });
  assert.equal(updated.id, session.id);
  const track = await waitFor(() => {
    const candidate = findMessage(session.id, 'lead-track-overrides').subtasks[0];
    return candidate.status === 'completed' && candidate;
  }, 'independent route retry');
  assert.equal(track.agent, 'codex');
  assert.equal(track.requestedModel, 'retry-only-model');
  assert.equal(track.attempts[0].agent, 'dsh');
  assert.equal(jobs.get(track.jobId).engineSessionId, null);
  assert.deepEqual(findMessage(session.id, 'lead-track-overrides').subtasks[1], sibling);
  assert.equal(manager.listSessions().length, 1);
});

test('routing provenance separates engine reports from requested values and defaults', async (t) => {
  const { manager, workspace, waitForTurn } = createHarness(t);
  const config = manager.getConfig();
  config.engines.anti.defaultEffort = 'medium';
  assert.deepEqual(resolveEffectiveModelAndEffort('anti', { model: 'auto' }, config), {
    model: 'auto', requestedModel: 'auto', modelSource: 'adaptive',
    effort: 'medium', requestedEffort: undefined, effortSource: 'default',
  });
  config.engines.dsh.defaultModel = '';
  assert.equal(resolveEffectiveModelAndEffort('dsh', {}, config).model, undefined);
  assert.equal(resolveEffectiveModelAndEffort('dsh', {}, config).effortSource, 'unknown');
  for (const agent of agents) {
    const { id: sessionId } = manager.createSession(workspace, agent);
    const configured = await waitForTurn(manager.sendMessage({
      agent, sessionId, model: 'configured-model', antiEffort: 'low', codexReasoningEffort: 'low',
      prompt: 'No routing event',
    }));
    assert.equal(configured.model, 'configured-model');
    assert.equal(configured.modelSource, 'configured');
    assert.equal(configured.requestedEffort, agent === 'dsh' ? undefined : 'low');
    const reported = await waitForTurn(manager.sendMessage({
      agent, sessionId, model: 'configured-model', antiEffort: 'low', codexReasoningEffort: 'low',
      prompt: 'REPORT_ROUTING',
    }));
    assert.equal(reported.requestedModel, 'configured-model');
    assert.equal(reported.model, `${agent}-runtime-model`);
    assert.equal(reported.modelSource, 'reported');
    assert.equal(reported.effort, 'high');
    assert.equal(reported.effortSource, 'reported');
  }
});

test('health probe honors static and live checks', async (t) => {
  const { manager } = createHarness(t);
  const config = manager.getConfig();
  config.engines.anti.exePath = process.execPath;
  manager.saveConfig(config);
  let quotaChecks = 0;
  manager.refreshAgyQuota = async () => { quotaChecks += 1; return []; };
  const staticResult = await manager.probeEngine('anti', false);
  assert.equal(staticResult.ok, true);
  assert.equal(staticResult.version, undefined);
  assert.equal(quotaChecks, 0);
  const liveResult = await manager.probeEngine('anti', true);
  assert.equal(liveResult.ok, true);
  assert.match(liveResult.version, /^v\d+/);
  assert.equal(quotaChecks, 1);
});

test('first-launch runtime migration preserves original data and never overwrites a used profile', async (t) => {
  const bundle = await build({ entryPoints: [resolve(here, '../src/main/runtime-data.ts')], bundle: true, format: 'esm', platform: 'node', write: false });
  const { migrateLegacyRuntimeData } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
  const dir = makeTmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = join(dir, 'workspace', 'data');
  const target = join(dir, 'profile', 'hub-data');
  const entries = ['config.json', 'sessions/old.json', 'runs/run.json', 'usage/day.json', 'usage-daily.json',
    'jobs/old/final.txt', 'snapshots/snapshot.json', 'artifacts/message.md', 'attachments/image.png'];
  for (const name of entries) {
    const file = join(legacy, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, name);
  }
  const onError = (error) => assert.fail(error);
  migrateLegacyRuntimeData(legacy, target, onError);
  for (const name of entries) {
    assert.equal(readFileSync(join(legacy, name), 'utf8'), name);
    assert.equal(readFileSync(join(target, name), 'utf8'), name);
  }
  writeFileSync(join(target, 'config.json'), 'current');
  writeFileSync(join(legacy, 'sessions', 'later.json'), 'legacy-only');
  migrateLegacyRuntimeData(legacy, target, onError);
  assert.equal(readFileSync(join(target, 'config.json'), 'utf8'), 'current');
  assert.ok(!existsSync(join(target, 'sessions', 'later.json')));
});
