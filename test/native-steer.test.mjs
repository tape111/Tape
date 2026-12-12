import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  antigravityNativeTurn, captureGuidancePosition, codexNativeTurn, EngineManager,
  checkWorkspacePath, claudeNativeTurn, listClaudeSessions, openCodeNativeTurn, parseCodexJsonEvent, projectGuidanceTimeline,
  readClaudeHistory, supportsManagedClaude,
} from '../dist-electron/core.mjs';

function wire() {
  const requests = [];
  const events = [];
  const completion = [];
  let ready = false;
  const io = {
    write: (message) => requests.push(message),
    emit: (event) => events.push(event),
    finish: (error) => completion.push(error),
    ready: (value) => { ready = value; },
  };
  return { io, requests, events, completion, isReady: () => ready };
}

test('Codex authorizes recovery only for a confirmed rejection of thread/resume before a prompt', async () => {
  const thread = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const notFound = `no rollout found for thread ${thread}`;
  for (const scenario of [
    { method: 'thread/resume', error: { code: -32600, message: notFound }, allowed: true },
    { method: 'thread/resume', error: { code: -32600, message: 'session network connection closed' }, allowed: false },
    { method: 'turn/start', error: { code: -32600, message: notFound }, allowed: false },
  ]) {
    const fixture = wire();
    let finish;
    const completion = new Promise((resolve) => { finish = resolve; });
    const connection = codexNativeTurn({ ...fixture.io, finish: (message, allowed) => finish({ message, allowed }) },
      { cwd: process.cwd(), prompt: 'Fixture', threadId: thread });
    async function respond(method, payload) {
      const request = fixture.requests.find((item) => item.method === method);
      assert.ok(request, method);
      connection.receive(JSON.stringify({ id: request.id, ...payload }));
      await Promise.resolve();
    }
    try {
      connection.start();
      await respond('initialize', { result: {} });
      if (scenario.method === 'turn/start') await respond('thread/resume', {
        result: { thread: { id: thread }, approvalPolicy: 'never', sandbox: { type: 'readOnly' } },
      });
      await respond(scenario.method, { error: scenario.error });
      const result = await completion;
      assert.equal(result.message, scenario.error.message);
      assert.equal(result.allowed === true, scenario.allowed);
      assert.equal(fixture.requests.some((item) => item.method === 'turn/start'), scenario.method === 'turn/start');
    } finally { connection.close(); }
  }
});

function simulate(make, input) {
  const fixture = wire();
  const connection = make(fixture.io, input);
  const receive = (message) => connection.receive(JSON.stringify(message));
  const reply = async (method, result) => {
    const request = fixture.requests.filter((message) => message.method === method && message.id).at(-1);
    assert.ok(request, method);
    receive({ id: request.id, result });
    await Promise.resolve();
  };
  return { ...fixture, connection, reply, receive };
}

test('Codex refuses to send any prompt when an ephemeral thread is not confirmed', async () => {
  for (const ephemeral of [false, undefined]) {
    const s = simulate(codexNativeTurn, { cwd: '/workspace', prompt: 'private task', ephemeral: true });
    try {
      s.connection.start();
      await s.reply('initialize', {});
      await s.reply('thread/start', { thread: { id: 'thread', ephemeral }, approvalPolicy: 'never', sandbox: { type: 'readOnly' } });
      await new Promise(resolve => setImmediate(resolve));
      assert.match(s.completion[0], /未确认临时会话/);
      assert.ok(!s.requests.some(m => m.method === 'turn/start' || m.method === 'thread/name/set'));
    } finally { s.connection.close(); }
  }
});

test('Codex workspace reads are bound to the originating turn on new and resumed threads', async () => {
  for (const threadId of [undefined, 'thread-1']) {
    let seen = 0;
    const s = simulate(codexNativeTurn, { cwd: '/workspace', prompt: 'test', threadId,
      workspaceRead: () => { seen++; return { text:'{"exists":false}', failed:false }; } });
    try {
      s.connection.start();
      await s.reply('initialize', {});
      const start = s.requests.at(-1);
      if (!threadId) assert.equal(start.params.dynamicTools[0].name, 'workspace_action');
      await s.reply(threadId ? 'thread/resume' : 'thread/start', { thread: { id:'thread-1' }, approvalPolicy:'never', sandbox:{type:'readOnly'} });
      await new Promise(resolve=>setImmediate(resolve));
      await s.reply('turn/start', { turn:{id:'turn-1'} });
      for (const [id, turnId, tool, ok] of [[10,'other','workspace_action',false],[11,'turn-1','shell',false],[12,'turn-1','workspace_action',true]]) {
        s.receive({id, method:'item/tool/call', params:{threadId:'thread-1',turnId,tool,callId:String(id),arguments:{checkPath:'no'}}});
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(s.requests.find(x=>x.id===id)?.result?.success,ok);
      }
      assert.equal(seen,1);
    } finally { s.connection.close(); }
  }
});

test('Codex counts every inference once across a resumed turn without charging prior history', async () => {
  const s = simulate(codexNativeTurn, { cwd: '/workspace', prompt: 'question', threadId: 'same', threadName: 'Do not rename' });
  try {
    s.connection.start();
    await s.reply('initialize', {});
    await s.reply('thread/resume', { thread: { id: 'same' }, approvalPolicy: 'never', sandbox: { type: 'readOnly' } });
    const report = (turnId, input, output, lifetimeInput, lifetimeOutput) => s.receive({
      method: 'thread/tokenUsage/updated', params: { threadId: 'same', turnId, tokenUsage: {
        last: { inputTokens: input, outputTokens: output, cachedInputTokens: 5, reasoningOutputTokens: 1 },
        total: { inputTokens: lifetimeInput, outputTokens: lifetimeOutput, totalTokens: lifetimeInput + lifetimeOutput },
      } },
    });
    report(undefined, 21862, 192, 80000, 800);
    await s.reply('turn/start', { turn: { id: 'new' } });
    assert.ok(!s.requests.some(r => r.method === 'thread/name/set'));
    report('previous', 123, 5, 80000, 800);
    report('new', 19770, 196, 99770, 996);
    report('new', 19770, 196, 99770, 996);
    report('new', 20022, 33, 119792, 1029);
    report('new', 20107, 236, 139899, 1265);
    const usage = s.events.filter(event => event.type === 'native.usage');
    assert.equal(usage.length, 3);
    assert.equal(usage[0].usage.totalTokens, 19966);
    assert.deepEqual(usage.at(-1).usage, { inputTokens:59899, outputTokens:465, totalTokens:60364,
      cachedInputTokens:15, thinkingTokens:3, lastInputTokens:20107 });
  } finally { s.connection.close(); }
});

test('Only new durable Codex sessions receive a display name and a naming error never resends a turn', async () => {
  for (const ephemeral of [false, true]) {
    const s = simulate(codexNativeTurn, { cwd: '/workspace', prompt: 'internal protocol', threadName: 'Simple\ntitle', ephemeral });
    try {
      s.connection.start();
      await s.reply('initialize', {});
      await s.reply('thread/start', { thread: { id: 'new', ephemeral }, approvalPolicy: 'never', sandbox: { type: 'readOnly' } });
      await s.reply('turn/start', { turn: { id: 'active' } });
      const request = s.requests.find(r => r.method === 'thread/name/set');
      assert.equal(!!request,!ephemeral);
      if (request) {
        assert.equal(request.params.name,'Simple title');
        s.receive({id:request.id,error:{code:-32601,message:'not supported'}});
      }
      await Promise.resolve();
      assert.equal(s.requests.filter(r => r.method === 'turn/start').length,1);
      assert.deepEqual(s.completion,[]);
    } finally { s.connection.close(); }
  }
});

test('Antigravity reports ACP prompt tokens without counting context occupancy as spend', async () => {
  const s = simulate(antigravityNativeTurn, {cwd:'/workspace',prompt:'test'});
  try {
    s.connection.start();
    await s.reply('initialize',{});
    await s.reply('session/new',{sessionId:'acp'});
    await s.reply('session/set_config_option',{});
    s.receive({method:'session/update',params:{sessionId:'acp',update:{sessionUpdate:'usage_update',used:50000,size:100000}}});
    assert.ok(!s.events.some(e => e.type === 'native.usage'));
    await s.reply('session/prompt',{stopReason:'end_turn',usage:{inputTokens:12,outputTokens:3,totalTokens:15}});
    assert.equal(s.events.find(e => e.type === 'native.usage').usage.totalTokens,15);
  } finally { s.connection.close(); }
});

test('refreshing models includes OpenCode without needing to start a chat turn', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tape-catalog-refresh-'));
  const manager = new EngineManager({ appRoot: root, dataDir: root, disableBackgroundServices: true });
  t.after(() => {
    manager.shutdown();
    rmSync(root, { recursive: true, force: true });
  });
  manager.refreshAgyQuota = async () => [];
  manager.refreshAgyModels = async () => [];
  manager.refreshDshBalance = async () => {};
  const options = [{ id: 'opencode/one', label: 'One' }, { id: 'opencode/two', label: 'Two' }];
  manager.refreshOpenCodeModels = async () => { manager.modelCatalog.opencode = options; return options; };
  const refreshed = await manager.refreshAllQuotasAndModels();
  assert.deepEqual(refreshed.find(({ agent }) => agent === 'opencode').models, options);
  assert.deepEqual(manager.listJobs(), []);
});

test('Codex sends native guidance to the live turn and decline responses preserve Tape authorization', async () => {
  const s = simulate(codexNativeTurn, { cwd: '/workspace', prompt: 'original', threadId: 'thread-1' });
  try {
    s.connection.start();
    await s.reply('initialize', {});
    assert.equal(s.requests.at(-1).method, 'thread/resume');
    await s.reply('thread/resume', { thread: { id: 'thread-1' }, approvalPolicy: 'never', sandbox: { type: 'readOnly' } });
    await s.reply('turn/start', { turn: { id: 'turn-1' } });
    assert.equal(s.isReady(), true);
    const guidance = s.connection.steer('new instruction', 'guidance-1');
    const wireRequest = s.requests.at(-1);
    assert.equal(wireRequest.method, 'turn/steer');
    assert.equal(wireRequest.params.expectedTurnId, 'turn-1');
    assert.equal(wireRequest.params.threadId, 'thread-1');
    await s.reply('turn/steer', { turnId: 'turn-1' });
    await guidance;
    const mismatch = s.connection.steer('another', 'guidance-2');
    const rejected = assert.rejects(mismatch, /其他轮次/);
    await s.reply('turn/steer', { turnId: 'turn-2' });
    await rejected;
    s.receive({ id: 'request-approval', method: 'item/commandExecution/requestApproval', params: {} });
    assert.deepEqual(s.requests.at(-1).result, { decision: 'decline' });
    s.receive({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } });
    assert.equal(s.isReady(), false);
    assert.deepEqual(s.completion, [undefined]);
    await assert.rejects(s.connection.steer('too late', 'guidance-3'), /窗口已关闭/);
  } finally {
    s.connection.close();
  }
});

test('Codex keeps the same turn across approval, failed execution, and a second decision', async () => {
  const decisions = [];
  const receipts = [];
  const s = simulate(codexNativeTurn, {
    cwd: '/workspace', prompt: 'Run and check', access: 'workspace-write',
    approve: async (request) => {
      decisions.push(request);
      return decisions.length === 1
        ? { decision: 'approve', receipt: (...args) => receipts.push(args) }
        : { decision: 'deny' };
    },
  });
  try {
    s.connection.start();
    await s.reply('initialize', {});
    assert.equal(s.requests.at(-1).params.approvalPolicy, 'on-request');
    await s.reply('thread/start', { thread: { id: 'thread' }, approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } });
    const { sandboxPolicy } = s.requests.at(-1).params;
    assert.equal(sandboxPolicy.networkAccess, false);
    assert.deepEqual(sandboxPolicy.writableRoots, ['/workspace']);
    await s.reply('turn/start', { turn: { id: 'turn' } });
    const turn = { threadId: 'thread', turnId: 'turn' };
    const request = (id, params) => s.receive({ id, method: 'item/commandExecution/requestApproval', params });
    request('wrong', { ...turn, threadId: 'other', itemId: 'cmd', command: 'echo test' });
    assert.equal(s.requests.at(-1).result.decision, 'decline');
    request('first', { ...turn, itemId: 'cmd', command: 'echo test' });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(s.requests.at(-1).result.decision, 'accept');
    s.receive({ method: 'item/completed', params: { ...turn, item: {
      type: 'commandExecution', id: 'cmd', status: 'failed', exitCode: 1,
    } } });
    assert.equal(receipts[0][0], 'failed');
    assert.equal(receipts[0][2], 1);
    request('second', { ...turn, itemId: 'check', command: 'echo follow-up' });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(s.requests.at(-1).result.decision, 'decline');
    s.receive({ method: 'item/agentMessage/delta', params: { ...turn, itemId: 'answer', delta: 'I verified the result.' } });
    s.receive({ method: 'turn/completed', params: { ...turn, turn: { id: 'turn', status: 'completed' } } });
    assert.deepEqual(s.completion, [undefined]);
    assert.equal(s.requests.filter(({ method }) => method === 'turn/start').length, 1);
  } finally { s.connection.close(); }
});

test('OpenCode negotiates models, restores a session and delivers only the current turn', async () => {
  const s = simulate(openCodeNativeTurn, {
    cwd: '/workspace', prompt: 'Read', sessionId: 'ses-1', model: 'provider/model/high',
  });
  const update = (sessionId, text) => s.receive({
    method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
  });
  try {
    s.connection.start();
    await s.reply('initialize', {
      protocolVersion: 1, agentInfo: { version: '2.5.1' },
      agentCapabilities: { sessionCapabilities: { resume: {} } },
    });
    await Promise.resolve();
    update('ses-1', 'replayed history');
    await s.reply('session/resume', { configOptions: [{
      category: 'model', id: 'model', currentValue: 'default/model',
      options: [{ value: 'provider/model', name: 'Fixture model' }],
    }] });
    assert.equal(s.requests.at(-1).params.value, 'provider/model');
    await s.reply('session/set_config_option', { configOptions: [{
      category: 'thought_level', id: 'effort', currentValue: 'default',
      options: [{ value: 'high', name: 'High' }],
    }] });
    assert.equal(s.requests.at(-1).params.configId, 'effort');
    assert.equal(s.requests.at(-1).params.value, 'high');
    await s.reply('session/set_config_option', {});
    assert.equal(s.requests.at(-1).method, 'session/prompt');
    update('ses-other', 'another session');
    update('ses-1', 'current response');
    s.receive({ id: 'approval-request', method: 'session/request_permission', params: {
      options: [{ kind: 'allow_always', optionId: 'always' }],
    } });
    assert.deepEqual(s.requests.at(-1).result, { outcome: { outcome: 'cancelled' } });
    assert.equal(s.isReady(), false);
    await s.reply('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 5 } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(s.events.filter((entry) => entry.type === 'native.text_delta').map(({ text }) => text), ['current response']);
    assert.ok(s.events.find((entry) => entry.type === 'native.models').models.some(({ id }) => id === 'provider/model/high'));
    assert.deepEqual(s.events.at(-1), { type: 'native.usage', usage: { inputTokens: 20, outputTokens: 5 } });
    assert.deepEqual(s.completion, [undefined]);
  } finally {
    s.connection.close();
  }
});

test('OpenCode rejects an unsupported policy version before creating a session', async () => {
  const s = simulate(openCodeNativeTurn, { cwd: '/workspace', prompt: 'Must not be sent' });
  try {
    s.connection.start();
    await s.reply('initialize', { protocolVersion: 1, agentInfo: { version: '1.19.6' } });
    await Promise.resolve();
    assert.deepEqual(s.requests.map(({ method }) => method), ['initialize']);
    assert.match(s.completion[0], /requires OpenCode 2\.4/);
  } finally {
    s.connection.close();
  }
});

test('Claude streams text once, tracks tools, validates usage and preserves the native session', () => {
  const fixture = wire();
  const thread = '57fa6997-d664-4ff0-9490-bdf3bb6e4190';
  const protocol = claudeNativeTurn(fixture.io, [{ type: 'text', text: 'Inspect this project' }]);
  const receive = (message) => protocol.receive(JSON.stringify(message));
  protocol.start();
  assert.equal(fixture.requests[0].message.role, 'user');
  receive({ type: 'system', subtype: 'init', session_id: thread });
  receive({ type: 'stream_event', event: { type: 'message_start' } });
  receive({ type: 'stream_event', event: { type: 'content_block_delta', index: 0,
    delta: { type: 'text_delta', text: 'Start. ' } } });
  receive({ type: 'assistant', message: { model: 'claude-test', content: [
    { type: 'text', text: 'Start. ' },
    { type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'README.md' } },
  ] } });
  receive({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'read-1', content: 'private tool output' },
  ] } });
  receive({ type: 'stream_event', parent_tool_use_id: 'foreign', event: { type: 'content_block_delta', index: 0,
    delta: { type: 'text_delta', text: 'ignored' } } });
  receive({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } });
  receive({ type: 'result', subtype: 'success', session_id: thread, result: 'Done.',
    usage: { input_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 4 } });
  assert.deepEqual(fixture.events.filter(({ type }) => type === 'native.session'), [{ type: 'native.session', sessionId: thread }]);
  assert.deepEqual(fixture.events.filter(({ type }) => type === 'native.text_delta').map(({ text }) => text), ['Start. ', 'Done.']);
  assert.deepEqual(fixture.events.filter(({ type }) => type === 'native.tool').map(({ status }) => status), ['running', 'done']);
  assert.ok(!JSON.stringify(fixture.events).includes('private tool output'));
  assert.deepEqual(fixture.events.at(-1).usage, { inputTokens: 35, cachedInputTokens: 20, outputTokens: 4, totalTokens: 39 });
  assert.deepEqual(fixture.completion, [undefined]);
  assert.equal(fixture.isReady(), false);
  assert.equal(supportsManagedClaude('2.1.285 (Claude Code)'), false);
  assert.equal(supportsManagedClaude('2.1.341 (Claude Code)'), true);
});

test('Claude local history imports the actual conversation and excludes tool results and sidechains', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'tape-claude-history-'));
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  t.after(() => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
    rmSync(home, { recursive: true, force: true });
  });
  const project = join(home, 'projects', 'repo');
  mkdirSync(project, { recursive: true });
  const sessionId = '57fa6997-d664-4ff0-9490-bdf3bb6e4190';
  const assistant = { type: 'assistant', uuid: 'assistant-1', message: { content: [{ type: 'text', text: 'Answer' }] } };
  const rows = [
    { type: 'user', message: { content: 'Original prompt' } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'Private tool body' }] } },
    { ...assistant, isSidechain: true, uuid: 'subagent', message: { content: 'Subagent text' } },
    assistant, assistant,
  ].map((row) => ({ ...row, sessionId, cwd: home }));
  const file = join(project, sessionId + '.jsonl');
  const original = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(file, original);
  assert.equal(listClaudeSessions()[0].title, 'Original prompt');
  assert.deepEqual((await readClaudeHistory(sessionId)).map(({ text }) => text), ['Original prompt', 'Answer']);
  await assert.rejects(readClaudeHistory('../history'), /标识/);
});

test('Codex forwards completed native image paths without logging the encoded image', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'tape-codex-image-'));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const s = simulate(codexNativeTurn, { cwd: home, prompt: 'generate an image' });
  t.after(() => {
    s.connection.close();
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(home, { force: true, recursive: true });
  });
  const threadId = '00000000-0000-0000-0000-000000000001';
  const dir = join(home, 'generated_images', threadId);
  mkdirSync(dir, { recursive: true });
  const savedPath = join(dir, 'exec-image.png');
  writeFileSync(savedPath, 'image fixture');

  s.connection.start();
  await s.reply('initialize', {});
  await s.reply('thread/start', { thread: { id: threadId }, approvalPolicy: 'never', sandbox: { type: 'readOnly' } });
  await s.reply('turn/start', { turn: { id: 'turn-1' } });
  const item = { type: 'imageGeneration', id: 'exec-image', savedPath, result: 'ENCODED_IMAGE' };
  const send = (method, patch, scope = {}) => s.receive({
    method, params: { threadId, turnId: 'turn-1', ...scope, item: { ...item, ...patch } },
  });
  send('item/started', { status: 'in_progress' });
  send('item/completed', { status: 'completed' });
  send('item/completed', { status: 'failed' });
  send('item/completed', { status: 'completed', savedPath: join(home, 'other.png') });
  send('item/completed', { status: 'completed', id: '../exec-image', savedPath: null });
  send('item/completed', { status: 'completed' }, { turnId: 'another-turn' });

  const reports = [];
  const state = { engineSessionId: null };
  for (const event of s.events) {
    parseCodexJsonEvent(event, 'job-image', state, { setEngineSession() {} }, {
      onSessionBound() {}, onToolEvent: (label, _detail, status, meta) => reports.push({ label, status, meta }),
    });
  }
  assert.equal(state.engineSessionId, threadId);
  assert.equal(JSON.stringify(s.events).includes(item.result), false);
  assert.deepEqual(reports.map(({ label, status, meta }) => [label, status, meta.filePaths]), [
    ['image_generation', 'running', undefined],
    ['image_generation', 'done', [savedPath]],
    ['image_generation', 'error', undefined],
    ['image_generation', 'done', undefined],
    ['image_generation', 'done', undefined],
  ]);
});

test('reopening a legacy Codex reply restores the matching generated PNG only', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'tape-codex-history-'));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(home, { force: true, recursive: true });
  });
  const threadId = 'thread-original';
  const jobId = 'job-original';
  const images = join(home, 'generated_images', threadId);
  mkdirSync(images, { recursive: true });
  const savedPath = join(images, 'exec-image.png');
  writeFileSync(savedPath, 'image fixture');
  const ts = '2026-12-10T12:00:00.000Z';
  const event = { id: jobId + ':exec-image', label: 'image_generation', status: 'done', ts };
  const reply = {
    id: 'msg-image', agent: 'codex', role: 'assistant', text: 'Image generated.',
    status: 'completed', createdAt: ts, engineSessionId: threadId, jobId, toolEvents: [event],
    blocks: [{ type: 'tool', ts, id: event.id, tool: event }],
  };
  const unrelated = [
    { id: 'different-thread', engineSessionId: 'thread-other' },
    { id: 'different-job', jobId: 'job-other' },
    { id: 'different-provider', agent: 'dsh' },
    { id: 'imported', sourceUntrusted: true },
    { id: 'failed-image', toolEvents: [{ ...event, status: 'error' }], blocks: [] },
  ].map((patch) => ({ ...reply, ...patch }));
  const dataDir = join(home, 'data');
  const sessions = join(dataDir, 'sessions');
  mkdirSync(sessions, { recursive: true });
  const session = { id: 'sess-image', title: 'Legacy image', workspacePath: home, activeAgent: 'codex',
    createdAt: ts, updatedAt: ts, messages: [reply, ...unrelated] };
  writeFileSync(join(sessions, 'sess-image.json'), JSON.stringify(session));
  const manager = new EngineManager({ appRoot: home, dataDir, disableBackgroundServices: true });
  const [restored, ...unchanged] = manager.getSession(session.id).messages;
  const copied = join(dataDir, 'engine-profiles', 'codex', 'generated_images', threadId, 'exec-image.png');
  assert.deepEqual(restored.toolEvents[0].filePaths, [copied]);
  assert.deepEqual(restored.blocks[0].tool.filePaths, [copied]);
  for (const message of unchanged) assert.equal(message.toolEvents[0].filePaths, undefined, message.id);
  assert.ok(existsSync(savedPath));
  rmSync(savedPath);
  assert.deepEqual(manager.getSession(session.id).messages[0].toolEvents[0].filePaths, [copied]);
  rmSync(copied);
  assert.equal(manager.getSession(session.id).messages[0].toolEvents[0].filePaths, undefined);
});

test('Antigravity keeps the ACP connection open after the original prompt reply until its guidance finishes', async () => {
  const s = simulate(antigravityNativeTurn, { cwd: '/workspace', prompt: 'original' });
  try {
    s.connection.start();
    await s.reply('initialize', {});
    await s.reply('session/new', { sessionId: 'acp-1' });
    assert.equal(s.requests.at(-1).params.value, 'plan');
    await s.reply('session/set_config_option', {});
    const original = s.requests.at(-1);
    s.receive({ method: 'session/update', params: { sessionId: 'acp-1', update: {
      sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' },
    } } });
    const guidance = s.connection.steer('steer this turn', 'acp-guide');
    const follow = s.requests.at(-1);
    assert.equal(follow.method, 'session/prompt');
    assert.equal(follow.params.sessionId, original.params.sessionId);
    s.receive({ id: original.id, result: { stopReason: 'end_turn' } });
    await Promise.resolve();
    assert.deepEqual(s.completion, []);
    s.receive({ method: 'session/update', params: { sessionId: 'acp-1', update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'steered response' },
    } } });
    s.receive({ id: follow.id, result: { stopReason: 'end_turn' } });
    await guidance;
    assert.deepEqual(s.completion, [undefined]);
    assert.equal(s.events.at(-1).text, 'steered response');
  } finally {
    s.connection.close();
  }
});

test('Antigravity distinguishes its ACP quota banner from normal assistant text', async () => {
  const notice = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 93h40m24s.';
  for (const scenario of [
    { chunks: [`\n${notice}\n`], error: notice },
    { chunks: ['\n⚠ FAILED_PRECONDITION (code 400): User location ', 'is not supported for the API use.\n'],
      error: '服务商不支持当前地区的 API 请求。' },
    { chunks: ['The log reads:\n⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.'] },
    { chunks: ['\n⚠️ Individual quota', ' reached.', ' Resets in 1h20m.\n'],
      error: '⚠️ Individual quota reached. Resets in 1h20m.' },
    { chunks: [`The log contains the following warning:\n${notice}\nCheck the account before retrying.`] },
    { chunks: ['```text\n', notice, '\n```'] },
  ]) {
    const s = simulate(antigravityNativeTurn, { cwd: '/workspace', prompt: 'Read a file' });
    try {
      s.connection.start();
      await s.reply('initialize', {});
      await s.reply('session/new', { sessionId: 'acp-1' });
      await s.reply('session/set_config_option', {});
      for (const text of scenario.chunks) {
        s.receive({ method: 'session/update', params: { sessionId: 'acp-1', update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
        } } });
      }
      await s.reply('session/prompt', { stopReason: 'end_turn' });
      assert.deepEqual(s.completion, [scenario.error]);
      assert.deepEqual(s.events.filter(({ type }) => type === 'native.text_delta').map(({ text }) => text), scenario.chunks);
    } finally {
      s.connection.close();
    }
  }
});

test('Antigravity pauses a native shell request and continues from the Tape receipt on the same session', async () => {
  let finishOperation;
  const operation = new Promise((resolve) => { finishOperation = resolve; });
  const calls = [];
  const s = simulate(antigravityNativeTurn, {
    cwd: process.cwd(), prompt: 'Verify the result',
    executeBlockedCommand: (command, cwd) => { calls.push({ command, cwd }); return operation; },
  });
  try {
    s.connection.start();
    await s.reply('initialize', {});
    await s.reply('session/new', { sessionId: 'same-session' });
    await s.reply('session/set_config_option', {});
    s.receive({ method: 'session/request_permission', id: 'terminal', params: {
      sessionId: 'same-session', toolCall: { toolCallId: 'native-1', kind: 'execute',
        rawInput: { command: 'Write-Output fixture' } },
      options: [{ kind: 'reject_once', optionId: 'deny-native' }],
    } });
    assert.deepEqual(calls, [{ command: 'Write-Output fixture', cwd: '.' }]);
    assert.equal(s.requests.some(({ id }) => id === 'terminal'), false);
    finishOperation({ text: '{"exitCode":0,"output":"fixture"}', failed: false });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(s.requests.at(-1).result.outcome.optionId, 'deny-native');
    await s.reply('session/prompt', { stopReason: 'end_turn' });
    const followUp = s.requests.at(-1);
    assert.equal(followUp.method, 'session/prompt');
    assert.equal(followUp.params.sessionId, 'same-session');
    assert.match(followUp.params.prompt[0].text, /Tape command receipts/);
    assert.match(followUp.params.prompt[0].text, /fixture/);
    await s.reply('session/prompt', { stopReason: 'end_turn' });
    assert.deepEqual(s.completion, [undefined]);
  } finally { s.connection.close(); }
});

test('Antigravity only allows the MCP tool registered for this turn', async () => {
  for (const registered of [true, false]) {
    const s = simulate(antigravityNativeTurn, { cwd: process.cwd(), prompt: 'Read one path',
      workspaceTool: registered ? { type: 'http', url: 'http://127.0.0.1:99/mcp/test', headers: {} } : undefined,
    });
    const toolCall = { toolCallId: 'tape-read', kind: 'execute', name: 'call_mcp_tool', title: 'MCP Tool workspace_action',
      rawInput: { Arguments: { checkPath: 'probe.txt' }, ServerName: 'tape', ToolName: 'workspace_action' } };
    const options = [{ kind: 'allow_once', optionId: 'once' }, { kind: 'allow_always', optionId: 'always' },
      { kind: 'reject_once', optionId: 'no' }];
    const request = (tool, sessionId = 'anti-mcp', choices = options) => {
      s.receive({ method: 'session/request_permission', id: tool.toolCallId, params: {
        sessionId, toolCall: tool, options: choices,
      } });
      return s.requests.at(-1).result.outcome;
    };
    try {
      s.connection.start();
      await s.reply('initialize', { agentCapabilities: { mcpCapabilities: { http: true } } });
      assert.equal(s.requests.at(-1).params.mcpServers.length, registered ? 1 : 0);
      await s.reply('session/new', { sessionId: 'anti-mcp' });
      await s.reply('session/set_config_option', {});
      assert.equal(request(toolCall).optionId, registered ? 'once' : 'no');
      assert.equal(request({ ...toolCall, toolCallId: 'different-server', rawInput: { ...toolCall.rawInput, ServerName: 'other' } }).optionId, 'no');
      assert.equal(request({ ...toolCall, toolCallId: 'different-tool', rawInput: { ...toolCall.rawInput, ToolName: 'other' } }).optionId, 'no');
      assert.equal(request({ ...toolCall, toolCallId: 'title-only', name: undefined, rawInput: {} }).optionId, 'no');
      assert.equal(request({ ...toolCall, toolCallId: 'wrong-session' }, 'other-session').optionId, 'no');
      assert.equal(request({ ...toolCall, toolCallId: 'permanent' }, 'anti-mcp', options.slice(1)).optionId, 'no');
      assert.deepEqual(request({ ...toolCall, toolCallId: 'shared-id' }, 'anti-mcp', [
        { kind: 'allow_once', optionId: 'ambiguous' }, { kind: 'reject_once', optionId: 'ambiguous' },
      ]), { outcome: 'cancelled' });
      if (registered) {
        s.receive({method:'session/update', params:{sessionId:'anti-mcp', update:{
          sessionUpdate:'tool_call_update', toolCallId:'tape-read', status:'failed', rawOutput:'File could not be checked',
        }}});
        assert.equal(s.events.at(-1).detail, 'File could not be checked');
      }
      await s.reply('session/prompt', { stopReason: 'end_turn' });
      assert.deepEqual(s.completion, [undefined]);
    } finally {
      s.connection.close();
    }
  }
});

test('Antigravity uses the existing Tape proposal channel if MCP permission metadata is unavailable', async () => {
  const s = simulate(antigravityNativeTurn, { cwd: process.cwd(), prompt: 'Create a file with a Tape proposal if needed',
    workspaceTool: { type: 'http', url: 'http://127.0.0.1:99/mcp/test', headers: {} },
  });
  try {
    s.connection.start();
    await s.reply('initialize', { agentCapabilities: { mcpCapabilities: { http: true } } });
    await s.reply('session/new', { sessionId: 'fallback' });
    await s.reply('session/set_config_option', {});
    s.receive({method:'session/update', params:{sessionId:'fallback', update:{
      sessionUpdate:'tool_call_update', toolCallId:'missing', title:'MCP Tool workspace_action',
      status:'failed', rawOutput:'user denied permission to run command',
    }}});
    await s.reply('session/prompt', { stopReason: 'end_turn' });
    assert.match(s.requests.at(-1).params.prompt[0].text, /existing task token.*tape-actions/);
    assert.equal(s.requests.at(-1).params.sessionId, 'fallback');
    s.receive({method:'session/update',params:{sessionId:'fallback',update:{
      sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Proposal created.'},
    }}});
    await s.reply('session/prompt', { stopReason: 'end_turn' });
    assert.deepEqual(s.completion, [undefined]);
  } finally {
    s.connection.close();
  }
});

test('Antigravity reports a rejected tool when the turn ends without a subsequent response', async () => {
  for (const recovers of [false, true]) {
    const s = simulate(antigravityNativeTurn, { cwd: '/workspace', prompt: 'Check a file' });
    const update = (update) => s.receive({ method: 'session/update', params: { sessionId: 'acp-1', update } });
    try {
      s.connection.start();
      await s.reply('initialize', {});
      await s.reply('session/new', { sessionId: 'acp-1' });
      await s.reply('session/set_config_option', {});
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '准备检查。' } });
      s.receive({ id: 'permission', method: 'session/request_permission', params: {
        sessionId: 'acp-1', toolCall: { toolCallId: 'shell', kind: 'execute' }, options: [{ kind: 'reject_once', optionId: 'no' }],
      } });
      assert.deepEqual(s.requests.at(-1).result, { outcome: { outcome: 'selected', optionId: 'no' } });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'failed', rawOutput: 'user denied permission to run command' });
      assert.match(s.events.at(-1).detail, /Tape 的只读策略/);
      if (recovers) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '无法运行命令，已说明检查结果。' } });
      await s.reply('session/prompt', { stopReason: 'end_turn' });
      if (recovers) assert.deepEqual(s.completion, [undefined]);
      else assert.match(s.completion[0], /权限被拦截.*未收到处理结果/);
    } finally {
      s.connection.close();
    }
  }
});

test('Antigravity recovers a root listing in the same ACP session without authorizing the shell', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tape-anti-listing-'));
  writeFileSync(join(root, 'package.json'), '{"name":"fixture"}');
  writeFileSync(join(root, '.env'), 'hidden');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const empty = mkdtempSync(join(tmpdir(), 'tape-empty-read-'));
  t.after(() => rmSync(empty, { recursive:true, force:true }));
  for (const scenario of [
    { command: 'Get-ChildItem -Name', cwd: empty, resume: true, data: { entries: [] } },
    { command: `Get-ChildItem "${root}" -Name | Select-Object -First 40`, resume: true },
    { command: `Select-String -Path package.json -Pattern '"name"' | Select-Object -First 1; Test-Path probe.txt`,
      resume: true, data: { packageName: 'fixture', file: { path: 'probe.txt', exists: false } } },
    { command: 'Get-ChildItem .. -Name | Select-Object -First 40', resume: false },
    { command: 'Get-ChildItem . -Name | Select-Object -First 40; Write-Output extra', resume: false },
  ]) {
    const s = simulate(antigravityNativeTurn, { cwd: scenario.cwd ?? root, prompt: '原审批请求' });
    const update = (body) => s.receive({ method: 'session/update', params: { sessionId: 'acp-1', update: body } });
    try {
      s.connection.start();
      await s.reply('initialize', {});
      await s.reply('session/new', { sessionId: 'acp-1' });
      await s.reply('session/set_config_option', {});
      update({ sessionUpdate: 'tool_call', toolCallId: 'list', title: scenario.command, status: 'in_progress' });
      s.receive({ id: 'permission', method: 'session/request_permission', params: {
        sessionId: 'acp-1', toolCall: { toolCallId: 'list' },
        options: [{ kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }],
      } });
      assert.deepEqual(s.requests.at(-1).result, { outcome: { outcome: 'selected', optionId: 'no' } });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'list', status: 'failed' });
      await s.reply('session/prompt', { stopReason: 'end_turn' });
      if (!scenario.resume) {
        assert.match(s.completion[0], /权限被拦截/);
        assert.ok(s.completion[0].includes(scenario.command));
        assert.match(s.completion[0], /只读策略/);
        assert.equal(s.requests.filter(({ method }) => method === 'session/prompt').length, 1);
        continue;
      }
      assert.deepEqual(s.completion, []);
      const recovery = s.requests.at(-1);
      assert.equal(recovery.method, 'session/prompt');
      assert.equal(recovery.params.sessionId, 'acp-1');
      const [record] = JSON.parse(recovery.params.prompt[0].text.split('\n').at(-1));
      assert.equal(record.command,scenario.command);
      assert.equal(record.status,'completed');
      assert.deepEqual(record.result,scenario.data ?? { entries: ['package.json'] });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已提交原审批请求。' } });
      await s.reply('session/prompt', { stopReason: 'end_turn' });
      assert.deepEqual(s.completion, [undefined]);
    } finally {
      s.connection.close();
    }
  }
});

test('Antigravity answers literal Test-Path on the same session with no shell execution', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tape-anti-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'folder with spaces'));
  writeFileSync(join(root, 'folder with spaces', 'test.txt'), 'untouched');
  for (const { command, expected, lateTitle, raw } of [
    { command: `Test-Path -LiteralPath "${join(root, 'folder with spaces', 'test.txt')}"`,
      expected: { path: 'folder with spaces/test.txt', exists: true } },
    { command: 'Test-Path -Path future/nested.txt', lateTitle: true,
      expected: { path: 'future/nested.txt', exists: false } },
    { command: 'Test-Path test.txt', raw: { command: 'Test-Path test.txt', cwd: 'folder with spaces' },
      expected: { path: 'folder with spaces/test.txt', exists: true } },
    { command: 'Test-Path package.json; (Get-ChildItem -Name | Measure-Object).Count; Get-ChildItem -Name',
      expected: { path: 'package.json', exists: false, count: 1, entries: ['folder with spaces'] } },
    { command: 'Get-ChildItem -Name; (Get-ChildItem -Name).Count; Test-Path test.txt', lateTitle: true,
      expected: { path: 'test.txt', exists: false, count: 1, entries: ['folder with spaces'] } },
    { command: 'Test-Path package.json; (Get-ChildItem -Name | Measure-Object).Count; Get-ChildItem -Name; Write-Output no' },
    { command: 'Test-Path package.json; (Get-ChildItem .. -Name | Measure-Object).Count; Get-ChildItem -Name' },
    { command: 'Test-Path approval-test.txt; Get-ChildItem -Name',
      expected: { path: 'approval-test.txt', exists: false, entries: ['folder with spaces'] } },
    { command: 'Get-ChildItem -Name; Test-Path future.txt', lateTitle: true,
      expected: { path: 'future.txt', exists: false, entries: ['folder with spaces'] } },
    { command: 'Test-Path ../outside.txt' },
    { command: 'Test-Path file.txt; Write-Output extra' },
    { command: 'Test-Path file.txt; Get-ChildItem .. -Name' },
    { command: 'Test-Path file.txt; Get-ChildItem -Name; Write-Output extra' },
    { command: 'Test-Path *.txt' },
    { command: 'Test-Path .git/config' },
  ]) {
    let shellCalls = 0;
    const s = simulate(antigravityNativeTurn, { cwd: root, prompt: 'Check only',
      executeBlockedCommand: async () => { shellCalls++; return { text: '', failed: true }; } });
    const update = (body) => s.receive({ method: 'session/update', params: { sessionId: 'native-path', update: body } });
    try {
      s.connection.start();
      await s.reply('initialize', {});
      await s.reply('session/new', { sessionId: 'native-path' });
      await s.reply('session/set_config_option', {});
      if (!lateTitle) update({ sessionUpdate: 'tool_call', toolCallId: 'path', title: command, rawInput: raw });
      s.receive({ id: 'permission', method: 'session/request_permission', params: {
        sessionId: 'native-path', toolCall: { toolCallId: 'path' },
        options: [{ kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }],
      } });
      assert.equal(s.requests.at(-1).result.outcome.optionId, 'no');
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'path', title: command, status: 'failed' });
      await s.reply('session/prompt', { stopReason: 'end_turn' });
      assert.equal(shellCalls, 0);
      if (!expected) {
        assert.match(s.completion[0], /权限被拦截/);
        continue;
      }
      assert.deepEqual(s.completion, []);
      assert.equal(s.events.some(({ type, status }) => type === 'native.tool' && status === 'error'), false);
      const receipt = s.requests.at(-1);
      assert.equal(receipt.params.sessionId, 'native-path');
      assert.deepEqual(JSON.parse(receipt.params.prompt[0].text.split('\n').at(-1)), [{ command, status: 'completed', result: expected }]);
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已收到文件状态。' } });
      await s.reply('session/prompt', { stopReason: 'end_turn' });
      assert.deepEqual(s.completion, [undefined]);
    } finally {
      s.connection.close();
    }
  }
});

test('Workspace existence checks protect Tape data and do not traverse links', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tape-path-policy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  const protectedDirectory = join(workspace, 'tape-user-data');
  mkdirSync(protectedDirectory, { recursive: true });
  writeFileSync(join(protectedDirectory, 'exists.txt'), 'protected');
  writeFileSync(join(root, 'outside.txt'), 'outside');
  writeFileSync(join(workspace, 'ordinary.txt'), 'ordinary');
  assert.deepEqual(checkWorkspacePath(workspace, '.', protectedDirectory), { path: '.', exists: true });
  assert.deepEqual(checkWorkspacePath(workspace, 'ordinary.txt/child', protectedDirectory),
    { path: 'ordinary.txt/child', exists: false });
  for (const path of ['tape-user-data/exists.txt', '../outside.txt', join(root, 'outside.txt'), '.env', 'foo:stream', 'NUL']) {
    assert.equal(checkWorkspacePath(workspace, path, protectedDirectory), undefined, path);
  }
  await t.test('a workspace link does not reveal external file existence', (child) => {
    try {
      symlinkSync(root, join(workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if (['EPERM', 'EACCES'].includes(error.code)) return child.skip(error.code);
      throw error;
    }
    assert.equal(checkWorkspacePath(workspace, 'linked/outside.txt', protectedDirectory), undefined);
    assert.equal(checkWorkspacePath(workspace, 'linked/missing.txt', protectedDirectory), undefined);
  });
});

test('the timeline keeps streamed text, consecutive guidance, and the final reply in order', () => {
  const text = (value) => ({ id: 'first-block', type: 'text', text: value, ts: '2026-12-10T12:00:00.000Z' });
  const reply = { id: 'reply', role: 'assistant', agent: 'codex', status: 'running', text: 'Before · Between · After',
    createdAt: '2026-12-10T12:00:00.000Z', blocks: [text('Before · Between · After')] };
  const guide = (id, position) => ({ id, role: 'user', text: id, nativeGuidance: { messageId: reply.id, position } });
  const first = guide('First instruction', captureGuidancePosition({ ...reply, blocks: [text('Before · ')] }));
  const second = guide('Second instruction', captureGuidancePosition({ ...reply, blocks: [text('Before · Between · ')] }));
  const rows = projectGuidanceTimeline([reply, first, second]);
  assert.deepEqual(rows.map((row) => row.text), ['Before · ', first.text, 'Between · ', second.text, 'After']);
  assert.deepEqual(rows.filter((row) => row.role === 'assistant').map((row) => row.status),
    ['completed', 'completed', 'running']);
  assert.equal(rows.at(-1).id, reply.id);
  assert.equal(reply.blocks[0].text, 'Before · Between · After');
  const legacy = guide('Legacy instruction');
  assert.deepEqual(projectGuidanceTimeline([reply, legacy]).map((row) => row.text), [legacy.text, reply.text]);
});

function managerFixture(steer) {
  const session = { id: 'chat', messages: [{
    id: 'reply', role: 'assistant', status: 'running', agent: 'dsh', jobId: 'live', text: '',
  }] };
  const jobs = [
    { jobId: 'review', messageId: 'audit', agent: 'dsh', label: 'AI review' },
    { jobId: 'live', messageId: 'reply', agent: 'dsh', label: 'Chat' },
    { jobId: 'unbound', messageId: 'reply', agent: 'dsh', label: 'Unbound' },
  ];
  return { session, jobs, deps: {
    sessionStore: {
      get: (id) => id === session.id ? session : undefined,
      appendMessage: (_id, message) => session.messages.push(message),
    },
    jobStore: { listActiveForSession: () => jobs },
    runners: { dsh: { canSteer: () => true, steer } },
    nativeGuidanceInFlight: new Map(),
    requireValidWorkspace: () => process.cwd(),
    compileReferencedSessions: () => ({ text: '', refs: [] }),
    emit: () => {},
  } };
}

test('the same ownership rule applies to the native target list and direct calls', async () => {
  const { EngineManager } = await import('../dist-electron/core.mjs');
  const sends = [];
  const { session, jobs, deps } = managerFixture(async (...args) => { sends.push(args); });
  const manager = Object.assign(Object.create(EngineManager.prototype), deps);
  const input = { sessionId: session.id, jobId: 'live', clientRequestId: 'chat-guide', prompt: 'Guide' };
  assert.deepEqual(manager.getNativeSteerTargets(session.id).map(({ jobId }) => jobId), ['live']);
  for (const jobId of ['review', 'unbound', 'made-up']) {
    await assert.rejects(manager.steerNativeTurn({ ...input, jobId }), /NOT_SENT/);
  }
  assert.equal(sends.length, 0);
  const message = await manager.steerNativeTurn(input);
  assert.equal(message.nativeGuidance.messageId, 'reply');
  assert.deepEqual(sends[0].slice(0, 3), ['live', 'Guide', 'chat-guide']);
  jobs.splice(1);
  assert.deepEqual(manager.getNativeSteerTargets(session.id), []);
  await assert.rejects(manager.steerNativeTurn({ ...input, jobId: 'review', clientRequestId: 'only-review' }), /NOT_SENT/);
  assert.equal(await manager.steerNativeTurn({ ...input, checkOnly: true }), message);
  await assert.rejects(manager.steerNativeTurn({ ...input, jobId: 'review', checkOnly: true }), /UNVERIFIABLE/);
  assert.equal(sends.length, 1);
  assert.equal(session.messages.length, 2);
});

test('timed-out guidance can be checked after its target closes and is sent once', async (t) => {
  const { EngineManager } = await import('../dist-electron/core.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let sends = 0;
  let confirm;
  const { jobs, deps } = managerFixture(() => {
    sends++;
    return new Promise((resolve) => { confirm = resolve; });
  });
  const manager = Object.assign(Object.create(EngineManager.prototype), deps);
  const input = { sessionId: 'chat', jobId: 'live', clientRequestId: 'pending-id', prompt: 'Guide' };
  const first = assert.rejects(manager.steerNativeTurn(input), /PENDING/);
  t.mock.timers.tick(4000);
  await first;
  const check = manager.steerNativeTurn({ ...input, checkOnly: true });
  jobs.splice(1);
  confirm();
  const receipt = await check;
  assert.equal(receipt.clientRequestId, 'pending-id');
  assert.equal(await manager.steerNativeTurn({ ...input, checkOnly: true }), receipt);
  assert.equal(sends, 1);
});

test('unverifiable receipts and checks with no record never dispatch again', async () => {
  const { EngineManager } = await import('../dist-electron/core.mjs');
  let sends = 0;
  const { session, deps } = managerFixture(async () => {
    sends++;
    throw new Error('connection lost');
  });
  const manager = Object.assign(Object.create(EngineManager.prototype), deps);
  const input = { sessionId: 'chat', jobId: 'live', clientRequestId: 'unknown-result', prompt: 'Guide' };
  await assert.rejects(manager.steerNativeTurn({ ...input, checkOnly: true }), /UNVERIFIABLE/);
  assert.equal(sends, 0);
  await assert.rejects(manager.steerNativeTurn(input), /UNVERIFIABLE/);
  await assert.rejects(manager.steerNativeTurn({ ...input, checkOnly: true }), /UNVERIFIABLE/);
  await assert.rejects(manager.steerNativeTurn(input), /UNVERIFIABLE/);
  assert.equal(sends, 1);
  assert.equal(session.messages.length, 1);
});

test('DSH verifies consumption after a lost reply and distinguishes preflight failure from turn end', async (t) => {
  const { build } = await import('../scripts/esbuild-runtime.mjs');
  const { fileURLToPath } = await import('node:url');
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/core/adapters/dsh-native.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const { dshNativeTurn } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const records = [];
  const sent = [];
  const methods = [];
  let accountStatus = 'signed-out';
  const cwd = process.cwd();
  let running = false;
  let seq = 0;
  const push = (type, data) => records.push({ event: { seq: ++seq, type, data } });
  globalThis.fetch = async (url, init) => {
    if (url.pathname === '/connect') return new Response(null, { status: 302, headers: { 'set-cookie': 'test=1' } });
    const { rpcId, method, payload } = JSON.parse(init.body);
    methods.push(method);
    let value;
    if (method === 'permissionPresets/catalog') value = { defaultPreset: 'read-only', options: [] };
    else if (method === 'account/getState') value = { status: accountStatus };
    else if (method === 'session/projections') value = { values: { permissions: { currentValue: 'read-only' }, workingDirectory: cwd } };
    else if (method === 'session/state') value = { running };
    else if (method === 'session/events') value = { records };
    else if (method === 'session/prompt') {
      const { request } = payload.args;
      if (request.mode === 'queue') {
        running = true;
        push('turn/start', { turn: 1 });
        value = { accepted: true };
      } else {
        assert.equal(rpcId, request.requestId);
        sent.push(request.requestId);
        if (request.requestId === 'lost') {
          push('user/message', { turn: 1, source: { rpcId: request.requestId } });
          throw new Error('reply lost');
        }
        if (request.requestId === 'declined') value = { accepted: false };
        else {
          push('user/message', { turn: 2, source: { rpcId: request.requestId } });
          push('turn/end', { turn: 1, reason: { kind: 'error', error: {
            code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'Sign in before using the account provider.',
          } } });
          value = { accepted: true };
        }
      }
    } else throw new Error(method);
    return Response.json({ rpcId, result: { ok: true, value } });
  };
  const unauthenticated = wire();
  let finishSignOut;
  const signedOut = new Promise((resolve) => { finishSignOut = resolve; });
  const blocked = dshNativeTurn({ ...unauthenticated.io, finish: finishSignOut }, { cwd, prompt: 'start' }, true);
  t.after(() => blocked.close());
  blocked.start();
  blocked.receive('http://127.0.0.1:1234/?token=test');
  assert.match(await signedOut, /ACCOUNT_SIGN_IN_REQUIRED/);
  assert.deepEqual(methods, ['permissionPresets/catalog', 'account/getState']);
  blocked.close();
  accountStatus = 'credential-stored';
  const fixture = wire();
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  const connection = dshNativeTurn({
    ...fixture.io, ready: (value) => { if (value) ready(); },
  }, { cwd, prompt: 'start', engineSessionId: 'dsh-test' }, true);
  t.after(() => connection.close());
  connection.start();
  connection.receive('http://127.0.0.1:1234/?token=test');
  await started;
  running = false;
  await assert.rejects(connection.steer('preflight', 'unsent'), /NOT_SENT/);
  running = true;
  await assert.rejects(connection.steer('rejected', 'declined'), /NOT_SENT/);
  await connection.steer('can verify', 'lost');
  await assert.rejects(connection.steer('cannot verify', 'ended'), /UNVERIFIABLE/);
  assert.deepEqual(sent, ['declined', 'lost', 'ended']);
  await Promise.resolve();
  assert.match(fixture.completion[0], /Tape 专用登录.*Sign in.*ACCOUNT_SIGN_IN_REQUIRED/);
});
