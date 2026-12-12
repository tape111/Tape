import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JobStore,
  parseAntiJsonEvent,
  parseCodexJsonEvent,
  parseDshJsonEvent,
} from '../dist-electron/core.mjs';

function makeFixture(agent) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-hub-adapters-'));
  const store = new JobStore(dir);
  const meta = store.create({
    agent,
    sessionId: 's1',
    messageId: 'm1',
    label: 'adapters-context',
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
  return { dir, store, jobId: meta.jobId, state };
}

function captureHooks() {
  const tools = [];
  return {
    tools,
    hooks: {
      onSessionBound: () => {},
      onTextDelta: () => {},
      onTextReplace: () => {},
      onThinkingDelta: () => {},
      onToolEvent: (label, detail, status) => tools.push({ label, detail, status }),
      onUsage: () => {},
    },
  };
}

const adapterFailures = [
  ['anti', parseAntiJsonEvent, (message) => ({ event: 'result', result: { status: 'ERROR', error: { message } } })],
  ['codex', parseCodexJsonEvent, (message) => ({ type: 'turn.failed', error: { message } })],
  ['dsh', parseDshJsonEvent, (message) => ({ type: 'error', message })],
];

for (const [agent, parse, makeEvent] of adapterFailures) {
  for (const [kind, message, resetAt] of [
    ['quota_exhausted', '429 quota exceeded; resets at 2030-01-02T03:04:05Z', '2030-01-02T03:04:05.000Z'],
    ['rate_limited', 'HTTP 429 Too Many Requests; Retry-After: 30', '2030-01-02T03:00:30.000Z'],
    [null, 'Compilation failed at source.ts:429; try again later', undefined],
  ]) {
    test(`${agent} classifies ${kind ?? 'ordinary failures'} from an engine error`, async () => {
      const { readEngineLimit } = await import('../dist-electron/core.mjs');
      const fixture = makeFixture(agent);
      try {
        const { hooks } = captureHooks();
        parse(makeEvent(message), fixture.jobId, fixture.state, fixture.store, hooks);
        assert.ok(fixture.state.errorText.includes(message));
        assert.equal(fixture.state.rateLimited, kind !== null);
        const limit = readEngineLimit(fixture.state.rateLimitReason ?? '', Date.parse('2030-01-02T03:00:00Z'));
        assert.equal(limit?.kind ?? null, kind);
        assert.equal(limit?.resetAt, resetAt);
      } finally {
        rmSync(fixture.dir, { recursive: true, force: true });
      }
    });
  }
}

function makeMessage(role, text, extra = {}) {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 10)}`,
    role,
    text,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

const reasoningCases = [
  ['codex', parseCodexJsonEvent, [
    { type: 'reasoning_delta', item_id: 'a', delta: '分析' },
    { type: 'item.updated', item: { id: 'a', type: 'reasoning', reasoning_content: '数据' } },
    { type: 'item.completed', item: { id: 'a', type: 'reasoning', summary: [{ text: '分析数据' }] } },
    { type: 'item.completed', item: { id: 'b', type: 'reasoning', summary: '核对结果' } },
    { type: 'item.completed', item: { id: 'c', type: 'reasoning', content: [{ text: '核对日志' }, '检查退出码'] } },
    { type: 'item.completed', item: { id: 'd', type: 'reasoning', content: '完成检查' } },
    { type: 'item.completed', item: { id: 'e', type: 'reasoning', text: '整理结论' } },
    { type: 'agent_message', text: '最终回答' },
  ], '分析数据\n核对结果\n核对日志\n检查退出码\n完成检查\n整理结论'],
  ['anti', parseAntiJsonEvent, [
    { event: 'step_update', step_update: { step_type: 'thought', step_id: 'a', text_delta: '分析' } },
    { event: 'step_update', step_update: { step_type: 'thinking', step_id: 'a', thinking_delta: ['数据'] } },
    { event: 'step_update', step_update: { step_type: 'reasoning', step_id: 'a', summary: '分析数据' } },
    { event: 'step_update', step_update: { step_type: 'reasoning', step_id: 'b', content: [{ text: '核对结果' }] } },
    { event: 'step_update', step_update: { id: 'c', thought: { text_delta: '完成检查' } } },
    { event: 'result', result: { status: 'SUCCESS', response: '最终回答', reasoning: '整理结论' } },
  ], '分析数据\n核对结果\n完成检查\n整理结论'],
  ['dsh', parseDshJsonEvent, [
    { type: 'thinking', data: { text: '分析' } },
    { type: 'reasoning_content', delta: { reasoning_content: '数据' } },
    { type: 'reasoning', data: { content: [{ text: '并核对' }] } },
    { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '结果' } },
    { type: 'final', final: '最终回答', reasoning_content: '分析数据并核对结果' },
  ], '分析数据并核对结果'],
];

for (const [agent, parse, events, expected] of reasoningCases) {
  test(`${agent} streams reasoning blocks and does not repeat a completed snapshot`, (t) => {
    const { dir, store, jobId, state } = makeFixture(agent);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const { hooks, tools } = captureHooks();
    const deltas = [];
    const answers = [];
    hooks.onThinkingDelta = (delta) => deltas.push(delta);
    hooks.onTextReplace = (text) => answers.push(text);
    for (const event of events) parse(event, jobId, state, store, hooks);
    assert.ok(deltas.length >= 3);
    assert.equal(deltas.join(''), expected);
    assert.equal(state.thinkingText, expected);
    assert.deepEqual(answers, ['最终回答']);
    assert.deepEqual(tools, []);
  });
}

test('parseDshJsonEvent emits human-readable tool labels and concise details', () => {
  const fixture = makeFixture('dsh');
  try {
    const { tools, hooks } = captureHooks();

    parseDshJsonEvent(
      {
        type: 'tool_call',
        callId: 'c1',
        tool: 'edit',
        input: {
          file_path: 'D:\\agent-hub\\src\\preload\\index.ts',
          old_string: 'before',
          new_string: 'after',
        },
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseDshJsonEvent(
      { type: 'tool_call', callId: 'c2', tool: 'bash', input: { command: 'npm run build' } },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseDshJsonEvent(
      {
        type: 'tool_call',
        callId: 'c3',
        tool: 'read',
        input: { file_path: 'D:\\agent-hub\\src\\renderer\\App.tsx', offset: 150, limit: 55 },
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseDshJsonEvent(
      {
        type: 'tool_result',
        callId: 'c1',
        status: 'completed',
        result: 'The file src/preload/index.ts has been updated successfully.\nRestart required.',
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseDshJsonEvent(
      { type: 'tool_result', callId: 'c2', status: 'error', isError: true, result: 'exit code 1' },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );

    assert.equal(tools[0].label, '编辑文件');
    assert.equal(tools[0].detail, 'preload/index.ts');
    assert.equal(tools[0].status, 'running');

    assert.equal(tools[1].label, '执行命令');
    assert.equal(tools[1].detail, 'npm run build');

    assert.equal(tools[2].label, '读取文件');
    assert.equal(tools[2].detail, 'renderer/App.tsx (L150-205)');

    assert.equal(tools[3].label, '工具完成');
    assert.equal(tools[3].status, 'done');
    assert.ok(tools[3].detail.includes('updated successfully'));
    assert.ok(!tools[3].detail.includes('\n'));

    assert.equal(tools[4].status, 'error');
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('parseCodexJsonEvent humanizes command, file_change, MCP, and web search items', () => {
  const fixture = makeFixture('codex');
  try {
    const { tools, hooks } = captureHooks();

    parseCodexJsonEvent(
      { type: 'item.started', item: { type: 'command_execution', command: 'npm test' } },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseCodexJsonEvent(
      {
        type: 'item.completed',
        item: {
          type: 'command_execution',
          command: 'npm test',
          aggregated_output: 'ok',
          exit_code: 0,
        },
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseCodexJsonEvent(
      {
        type: 'item.completed',
        item: {
          type: 'file_change',
          changes: [
            { path: 'src/core/a.ts', kind: 'update' },
            { path: 'src/core/b.ts', kind: 'add' },
            { path: 'src/core/c.ts', kind: 'delete' },
            { path: 'src/core/d.ts', kind: 'update' },
          ],
        },
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseCodexJsonEvent(
      {
        type: 'item.completed',
        item: { type: 'mcp_tool_call', tool: 'repo_search', arguments: { query: 'rate_limits' } },
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseCodexJsonEvent(
      { type: 'item.started', item: { type: 'web_search', query: 'typescript 5.8' } },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );

    assert.equal(tools[0].label, '执行命令');
    assert.equal(tools[0].detail, 'npm test');
    assert.equal(tools[0].status, 'running');

    assert.equal(tools[1].label, '执行命令');
    assert.ok(tools[1].detail.includes('npm test'));
    assert.ok(tools[1].detail.includes('(exit 0)'));
    assert.equal(tools[1].status, 'done');

    assert.equal(tools[2].label, '修改文件');
    assert.ok(tools[2].detail.includes('core/a.ts'));
    assert.ok(tools[2].detail.includes('core/b.ts'));
    assert.ok(tools[2].detail.includes('core/c.ts'));
    assert.ok(!tools[2].detail.includes('core/d.ts'));

    assert.equal(tools[3].label, 'repo_search');
    assert.ok(tools[3].detail.includes('rate_limits'));

    assert.equal(tools[4].label, '网页搜索');
    assert.equal(tools[4].detail, 'typescript 5.8');
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('parseAntiJsonEvent humanizes step_update tool calls', () => {
  const fixture = makeFixture('anti');
  try {
    const { tools, hooks } = captureHooks();

    parseAntiJsonEvent(
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-anti-1',
          step_type: 'tool_call',
          tool_name: 'run_command',
          args: { command: 'npm run build' },
          state: 'DONE',
        },
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseAntiJsonEvent(
      {
        event: 'step_update',
        step_update: {
          step_type: 'file_edit',
          tool_name: 'edit',
          input: { file_path: 'D:\\agent-hub\\src\\renderer\\App.tsx' },
          state: 'RUNNING',
        },
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );
    parseAntiJsonEvent(
      {
        event: 'step_update',
        step_update: {
          step_type: 'search',
          tool_name: 'grep',
          args: { pattern: 'rate_limits' },
          state: 'DONE',
        },
      },
      fixture.jobId,
      fixture.state,
      fixture.store,
      hooks,
    );

    assert.equal(tools[0].label, '执行命令');
    assert.equal(tools[0].detail, 'npm run build');
    assert.equal(tools[0].status, 'done');

    assert.equal(tools[1].label, '编辑文件');
    assert.equal(tools[1].detail, 'renderer/App.tsx');
    assert.equal(tools[1].status, 'running');

    assert.equal(tools[2].label, '搜索代码');
    assert.equal(tools[2].detail, 'rate_limits');
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('context-sync computes incremental handoff and keeps same-track turns free', async (t) => {
  const core = await import('../dist-electron/core.mjs');
  if (
    typeof core.computeBehindCount !== 'function' ||
    typeof core.buildContextHandoffCapsule !== 'function' ||
    typeof core.prependContextCapsule !== 'function'
  ) {
    t.skip('context-sync is not exported from dist-electron/core.mjs yet');
    return;
  }

  const messages = [
    makeMessage('user', '请检查登录模块'),
    makeMessage('assistant', '登录模块存在令牌刷新问题。', { agent: 'anti', status: 'completed' }),
    makeMessage('user', '请修复它'),
    makeMessage('assistant', '已修复并补充测试。', { agent: 'codex', status: 'completed' }),
  ];

  assert.equal(core.computeBehindCount(messages, 'dsh', 0), 4);
  assert.equal(core.computeBehindCount(messages, 'dsh', 4), 0);
  assert.equal(core.computeBehindCount(messages, 'dsh', 3), 1);

  const summary = core.buildContextHandoffCapsule({
    messages,
    targetAgent: 'dsh',
    lastSyncedCount: 0,
  });
  assert.equal(summary.agent, 'dsh');
  assert.equal(summary.behindCount, 4);
  assert.ok(summary.capsuleText.includes('跨轨道上下文同步'));
  assert.ok(summary.capsuleText.includes('[用户] 请检查登录模块'));
  assert.ok(summary.capsuleText.includes('[Antigravity] 登录模块存在令牌刷新问题。'));
  assert.ok(summary.capsuleText.includes('[Codex] 已修复并补充测试。'));
  assert.ok(summary.capsuleText.endsWith('[请基于以上同步背景直接回答用户下面的最新指示，无需复述本摘要]'));

  const sameTrack = [
    makeMessage('user', '只问 Codex'),
    makeMessage('assistant', 'Codex 已处理。', { agent: 'codex', status: 'completed' }),
  ];
  assert.equal(core.computeBehindCount(sameTrack, 'codex'), 0);
  assert.equal(core.computeBehindCount(sameTrack, 'codex', 0), 0);
  const sameTrackCapsule = core.buildContextHandoffCapsule({ messages: sameTrack, targetAgent: 'codex' });
  assert.equal(sameTrackCapsule.behindCount, 0);
  assert.equal(sameTrackCapsule.capsuleText, '');

  const noHistory = core.buildContextHandoffCapsule({ messages: [], targetAgent: 'dsh' });
  assert.equal(noHistory.behindCount, 0);
  assert.equal(noHistory.capsuleText, '');
});

test('context-sync supports pinned background, maxChars budget, and prompt prepending', async (t) => {
  const core = await import('../dist-electron/core.mjs');
  if (
    typeof core.buildContextHandoffCapsule !== 'function' ||
    typeof core.prependContextCapsule !== 'function'
  ) {
    t.skip('context-sync is not exported from dist-electron/core.mjs yet');
    return;
  }

  const pinnedOnly = core.buildContextHandoffCapsule({
    messages: [],
    targetAgent: 'dsh',
    pinnedContext: '项目使用 Electron + TypeScript。',
  });
  assert.equal(pinnedOnly.behindCount, 0);
  assert.ok(pinnedOnly.capsuleText.includes('[会话固定背景]'));
  assert.ok(pinnedOnly.capsuleText.includes('Electron + TypeScript'));

  const longMessages = [
    makeMessage('user', '长'.repeat(5000)),
    makeMessage('assistant', '答'.repeat(5000), { agent: 'anti', status: 'completed' }),
  ];
  const limited = core.buildContextHandoffCapsule({
    messages: longMessages,
    targetAgent: 'dsh',
    lastSyncedCount: 0,
    pinnedContext: '固定背景'.repeat(200),
    maxChars: 400,
  });
  assert.equal(limited.behindCount, 2);
  assert.ok(limited.capsuleText.length <= 400, `capsule length ${limited.capsuleText.length}`);
  assert.ok(limited.capsuleText.includes('无需复述本摘要'));
  assert.ok(limited.capsuleText.includes('[会话固定背景]'));

  assert.equal(core.prependContextCapsule('请继续', ''), '请继续');
  const prefixed = core.prependContextCapsule('请继续', limited.capsuleText);
  assert.ok(prefixed.startsWith(limited.capsuleText));
  assert.ok(prefixed.includes('---\n用户最新指示：\n请继续'));
});
