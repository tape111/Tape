import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  EngineManager,
  buildSharedCouncilContextCapsule,
} from '../dist-electron/core.mjs';

// NOTE: dist-electron/core.mjs is generated. Run `npm run build:electron` (or
// the full `npm test`) before running this file directly with `node --test`.

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'agent-hub-council-receipt-'));
}

async function waitUntil(check, timeoutMs = 15_000, intervalMs = 25) {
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

/**
 * The anti CLI receives its prompt as a flattened single argv value, while
 * Codex/DSH receive it on stdin. Normalizing whitespace lets us compare the
 * exact same pre-Council background across all three transports.
 */
function extractSharedBackground(prompt) {
  const headingIndex = prompt.indexOf('Shared pre-Council session context');
  assert.notEqual(headingIndex, -1, 'Round 1 prompt is missing the shared pre-Council context');
  const requestIndex = prompt.indexOf('User request:', headingIndex);
  assert.notEqual(requestIndex, -1, 'Round 1 prompt is missing the user request marker');
  return prompt.slice(headingIndex, requestIndex).replace(/\s+/g, ' ').trim();
}

test('Council gives every engine the same pre-Council background without leaking Round 1 peers', async () => {
  const dir = makeTmpDir();
  try {
    const fakeAntiJs = join(dir, 'fake-context-anti.mjs');
    const fakeAntiCmd = join(dir, 'fake-context-anti.cmd');
    const fakeCodexJs = join(dir, 'fake-context-codex.mjs');
    const fakeCodexCmd = join(dir, 'fake-context-codex.cmd');
    const fakeDshJs = join(dir, 'fake-context-dsh.mjs');

    writeFileSync(
      fakeAntiJs,
      `
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'usage' || args[0] === 'models') process.exit(0);
const promptIndex = args.indexOf('-p');
const fmtIndex = args.indexOf('--output-format');
const prompt =
  promptIndex >= 0
    ? args.slice(promptIndex + 1, fmtIndex > promptIndex ? fmtIndex : args.length).join(' ')
    : '';
if (prompt.includes('Round 1 (independent proposal)')) {
  writeFileSync(new URL('./anti-r1.txt', import.meta.url), prompt, 'utf8');
}
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
emit({ event: 'init', conversation_id: 'council-receipt-anti' });
let text;
if (prompt.includes('You are the Council chair')) {
  text = 'VERDICT-ANTI-CONTEXT';
} else if (prompt.includes('Round 1 (independent proposal)')) {
  text = 'PROPOSAL-ANTI-CONTEXT core approach';
} else {
  text = '[STANCE: approve]\\nCRITIQUE-ANTI-CONTEXT';
}
emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: text } });
emit({ event: 'result', result: { conversation_id: 'council-receipt-anti', status: 'SUCCESS', response: text, usage: { input_tokens: 12, output_tokens: 6, total_tokens: 18 } } });
`,
      'utf8',
    );
    writeFakeCmd(fakeAntiCmd, fakeAntiJs);

    writeFileSync(
      fakeCodexJs,
      `
import { writeFileSync } from 'node:fs';
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const isRound1 = input.includes('Round 1 (independent proposal)');
  if (isRound1) {
    writeFileSync(new URL('./codex-r1.txt', import.meta.url), input, 'utf8');
  }
  emit({ type: 'thread.started', thread_id: '33333333-3333-4333-8333-333333333333' });
  const text = isRound1
    ? 'PROPOSAL-CODEX-CONTEXT core approach'
    : '[STANCE: approve]\\nCRITIQUE-CODEX-CONTEXT';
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
import { writeFileSync } from 'node:fs';
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const isRound1 = input.includes('Round 1 (independent proposal)');
  if (isRound1) {
    writeFileSync(new URL('./dsh-r1.txt', import.meta.url), input, 'utf8');
  }
  const text = isRound1
    ? 'PROPOSAL-DSH-CONTEXT core approach'
    : '[STANCE: approve]\\nCRITIQUE-DSH-CONTEXT';
  emit({ type: 'session', sessionId: 'council-receipt-dsh' });
  emit({ type: 'text', text: text });
  emit({ type: 'status', phase: 'step_end', usage: { inputTokens: 30, outputTokens: 9, totalTokens: 39 } });
  emit({ type: 'final', sessionId: 'council-receipt-dsh', text: text });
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

    const session = mgr.createSession(dir, 'anti');

    // The regression that motivated this test: a Council turn opened right after
    // a long topic must carry that topic into every participant, not start blank.
    const history = [
      {
        role: 'user',
        text: '上一轮我们先讨论了跨模型上下文共享与 Phase 0 方案：先把各引擎错过的对话压成共享背景胶囊，再进入 Council。',
      },
      {
        role: 'assistant',
        agent: 'anti',
        text: 'Phase 0 结论：共享背景只放会话历史，不放任何成员的 Round 1 提案；每家引擎的提案必须彼此隔离。',
      },
      {
        role: 'user',
        text: '继续确认 Council 的持久化回执：要记录 includedMessageIds、deliveredTo 和 capsuleDigest，便于排查跑题。',
      },
      {
        role: 'assistant',
        agent: 'dsh',
        text: '补充：上下文胶囊按最新优先截断，预算不足时先丢最旧的消息，并记录 truncationReasons。',
      },
    ];
    const historyIds = [];
    for (let index = 0; index < history.length; index += 1) {
      const item = history[index];
      const id = `msg-history-${index + 1}`;
      mgr.sessionStore.appendMessage(session.id, {
        id,
        role: item.role,
        ...(item.agent ? { agent: item.agent } : {}),
        text: item.text,
        status: 'completed',
        createdAt: new Date(Date.now() + index).toISOString(),
      });
      historyIds.push(id);
    }

    const councilPrompt = '你先看下上一轮咱们聊了什么，以及怎么切 Lead 干活';
    const task = mgr.sendCouncilTask({
      sessionId: session.id,
      prompt: councilPrompt,
      participants: ['anti', 'codex', 'dsh'],
      chairAgent: 'anti',
      maxRounds: 2,
    });
    assert.match(task.runId, /^run-council-/);

    const finalMessage = await waitUntil(() => {
      const current = mgr.getSession(session.id);
      const message = current?.messages.find((item) => item.id === task.messageId);
      return message && message.status === 'completed' ? message : null;
    }, 15_000);
    assert.match(finalMessage.text, /VERDICT-ANTI-CONTEXT/);

    const promptFiles = {
      anti: join(dir, 'anti-r1.txt'),
      codex: join(dir, 'codex-r1.txt'),
      dsh: join(dir, 'dsh-r1.txt'),
    };
    for (const [agent, file] of Object.entries(promptFiles)) {
      assert.ok(existsSync(file), `Round 1 prompt was not captured for ${agent}`);
    }
    const round1Prompts = Object.fromEntries(
      Object.entries(promptFiles).map(([agent, file]) => [agent, readFileSync(file, 'utf8')]),
    );

    // Each engine must actually have received the real Round 1 instruction.
    for (const [agent, prompt] of Object.entries(round1Prompts)) {
      assert.ok(prompt.includes('Round 1 (independent proposal)'), `${agent} did not receive a Round 1 proposal prompt`);
      assert.ok(prompt.includes(councilPrompt), `${agent} did not receive the Council question`);
    }

    // The pre-Council background must be byte-for-byte identical (after
    // whitespace normalization) across the three transports.
    const backgrounds = Object.fromEntries(
      Object.entries(round1Prompts).map(([agent, prompt]) => [agent, extractSharedBackground(prompt)]),
    );
    assert.equal(backgrounds.anti, backgrounds.codex);
    assert.equal(backgrounds.codex, backgrounds.dsh);
    for (const [agent, background] of Object.entries(backgrounds)) {
      assert.ok(background.includes('跨模型上下文共享'), `${agent} background is missing the previous topic`);
      assert.ok(background.includes('Phase 0'), `${agent} background is missing the Phase 0 decision`);
      assert.ok(background.includes('includedMessageIds'), `${agent} background is missing the receipt requirements`);
      assert.ok(background.includes('最新优先'), `${agent} background is missing the newest-first rule`);
    }

    // Round 1 stays isolated: no engine sees any peer proposal.
    assert.ok(!round1Prompts.anti.includes('PROPOSAL-CODEX-CONTEXT'));
    assert.ok(!round1Prompts.anti.includes('PROPOSAL-DSH-CONTEXT'));
    assert.ok(!round1Prompts.codex.includes('PROPOSAL-ANTI-CONTEXT'));
    assert.ok(!round1Prompts.codex.includes('PROPOSAL-DSH-CONTEXT'));
    assert.ok(!round1Prompts.dsh.includes('PROPOSAL-ANTI-CONTEXT'));
    assert.ok(!round1Prompts.dsh.includes('PROPOSAL-CODEX-CONTEXT'));

    // Read the receipt back from the on-disk session, not just from memory.
    const persistedSession = JSON.parse(
      readFileSync(join(dir, 'data', 'sessions', `${session.id}.json`), 'utf8'),
    );
    const persistedMessage = persistedSession.messages.find((item) => item.id === task.messageId);
    assert.ok(persistedMessage, 'Council assistant message was not persisted');
    const receipt = persistedMessage.contextReceipt;
    assert.ok(receipt, 'message.contextReceipt was not persisted');

    assert.equal(receipt.source, 'council');
    assert.equal(receipt.round1PeerIsolated, true);
    assert.equal(receipt.sessionId, session.id);
    assert.equal(receipt.truncated, false);
    assert.equal(receipt.omittedCount, 0);
    for (const id of historyIds) {
      assert.ok(receipt.includedMessageIds.includes(id), `receipt is missing history message ${id}`);
    }
    for (const agent of ['anti', 'codex', 'dsh']) {
      assert.ok(receipt.deliveredTo.includes(agent), `receipt is missing deliveredTo ${agent}`);
    }
    assert.equal(typeof receipt.capsuleDigest, 'string');
    assert.ok(receipt.capsuleDigest.startsWith('sha256:'), 'capsuleDigest should be a sha256 digest');
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows transient lock from background quota refresh
    }
  }
});

test('buildSharedCouncilContextCapsule keeps the newest messages and reports budget truncation', () => {
  const messages = [];
  for (let index = 1; index <= 19; index += 1) {
    const label = index === 1 ? 'OLDEST-01' : `OLD-${String(index).padStart(2, '0')}`;
    messages.push({
      id: `msg-old-${String(index).padStart(2, '0')}`,
      role: index % 2 === 0 ? 'assistant' : 'user',
      ...(index % 2 === 0 ? { agent: 'anti' } : {}),
      text: `${label} 早期历史：第 ${index} 条旧消息讨论共享上下文的早期草稿。`,
      status: 'completed',
      createdAt: new Date(2026, 0, 1, 0, 0, index).toISOString(),
    });
  }
  messages.push({
    id: 'msg-newest-20',
    role: 'assistant',
    agent: 'codex',
    text: 'NEWEST-20 最近补充：上下文胶囊必须最新优先，并保留 Phase 0 的共享方案。',
    status: 'completed',
    createdAt: new Date(2026, 0, 1, 1, 0, 0).toISOString(),
  });
  messages.push({
    id: 'msg-newest-21',
    role: 'user',
    text: 'NEWEST-21 最新结论：先看上一轮聊了什么，再切 Lead 干活，并持久化 receipt。',
    status: 'completed',
    createdAt: new Date(2026, 0, 1, 1, 0, 1).toISOString(),
  });

  // Much larger than the budget: an implementation that kept the oldest
  // messages first would show OLDEST-01 and drop the recent topic.
  const pinnedContext = `PINNED-CONTEXT ${'固定背景与验收约束。'.repeat(80)}`;
  const maxChars = 760;
  const result = buildSharedCouncilContextCapsule({
    sessionId: 'sess-budget',
    messages,
    participants: ['anti', 'codex', 'dsh'],
    pinnedContext,
    maxChars,
  });
  const { receipt } = result;

  assert.equal(receipt.source, 'council');
  assert.equal(receipt.round1PeerIsolated, true);
  assert.equal(receipt.truncated, true);
  assert.ok(receipt.omittedCount > 0, 'expected older messages to be omitted');
  assert.equal(receipt.budgetChars, maxChars);
  assert.ok(receipt.deliveredChars <= receipt.budgetChars, 'deliveredChars must respect the budget');
  assert.equal(receipt.deliveredChars, result.capsuleText.length);

  assert.ok(
    receipt.truncationReasons.some((reason) => /^older_messages_omitted:\d+$/.test(reason)),
    'expected an explicit older_messages_omitted reason',
  );
  assert.ok(receipt.truncationReasons.includes('capsule_budget_reached'));
  assert.ok(receipt.truncationReasons.includes('pinned_context_clipped'));
  assert.equal(receipt.pinnedIncluded, true);

  const included = receipt.includedMessageIds;
  assert.ok(included.length >= 2, 'expected several recent messages to survive');
  assert.ok(included.includes('msg-newest-21'), 'the very newest message must be kept');
  assert.ok(included.includes('msg-newest-20'), 'the second newest message must be kept');
  assert.ok(!included.includes('msg-old-01'), 'the oldest message must not crowd out recent ones');
  // Newest-first selection must still render the kept messages chronologically.
  assert.deepEqual(included, messages.slice(-included.length).map((message) => message.id));

  assert.match(result.capsuleText, /NEWEST-21/);
  assert.match(result.capsuleText, /NEWEST-20/);
  assert.ok(!result.capsuleText.includes('OLDEST-01'));
  assert.ok(!result.capsuleText.includes('OLD-05'));
});

test('buildSharedCouncilContextCapsule returns a complete receipt for an empty session', () => {
  const participants = ['anti', 'codex', 'dsh'];
  const result = buildSharedCouncilContextCapsule({
    sessionId: 'sess-empty',
    messages: [],
    participants,
  });

  assert.equal(result.capsuleText, '');
  const { receipt } = result;

  // The empty path must not short-circuit into a partial receipt.
  const expectedKeys = [
    'source',
    'sessionId',
    'totalSessionMessages',
    'scannedRange',
    'includedMessageIds',
    'omittedCount',
    'pinnedIncluded',
    'truncated',
    'truncationReasons',
    'deliveredChars',
    'budgetChars',
    'capsuleDigest',
    'deliveredTo',
    'round1PeerIsolated',
    'createdAt',
  ];
  assert.deepEqual(Object.keys(receipt).sort(), [...expectedKeys].sort());

  assert.equal(receipt.source, 'council');
  assert.equal(receipt.sessionId, 'sess-empty');
  assert.equal(receipt.totalSessionMessages, 0);
  assert.deepEqual(receipt.scannedRange, { startIndex: 0, endIndex: 0 });
  assert.deepEqual(receipt.includedMessageIds, []);
  assert.equal(receipt.omittedCount, 0);
  assert.equal(receipt.pinnedIncluded, false);
  assert.equal(receipt.truncated, false);
  assert.deepEqual(receipt.truncationReasons, []);
  assert.equal(receipt.deliveredChars, 0);
  assert.ok(receipt.budgetChars > 0);
  assert.equal(typeof receipt.capsuleDigest, 'string');
  assert.ok(receipt.capsuleDigest.length > 0);
  assert.deepEqual(receipt.deliveredTo, participants);
  assert.equal(receipt.round1PeerIsolated, true);
  assert.ok(!Number.isNaN(Date.parse(receipt.createdAt)));
});

test('buildSharedCouncilContextCapsule does not flag exact budget fit as truncated', () => {
  const messages = [
    {
      id: 'm-exact',
      role: 'user',
      agent: 'anti',
      text: 'A',
      createdAt: '2026-12-08T18:00:00.000Z',
    },
  ];
  // Exact length of "[用户] A" is 6 chars; header is skipped when budget < header + 80
  const result = buildSharedCouncilContextCapsule({
    sessionId: 'sess-exact',
    messages,
    participants: ['anti', 'codex'],
    maxChars: 6,
  });
  assert.equal(result.capsuleText, '[用户] A');
  assert.equal(result.receipt.truncated, false);
  assert.deepEqual(result.receipt.truncationReasons, []);
  assert.deepEqual(result.receipt.includedMessageIds, ['m-exact']);
  assert.equal(result.receipt.omittedCount, 0);
});
