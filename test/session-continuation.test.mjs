import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  appendTextToBlocks, appendThinkingToBlocks, buildCodexSpawnSpec, ConfigStore,
  describeComposerAttachments, EngineManager, SessionStore, upsertToolToBlocks,
} from '../dist-electron/core.mjs';

const externalId = 'f74897af-a5f3-456d-abd4-a7d9b63c0da4';
const newThreadId = 'a571187a-6136-4ca5-8c9c-cd04e9dc830a';

test('failed removal retains the session in memory and allows a retry', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tape-delete-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new SessionStore(root);
  const session = store.create(root, 'codex');
  const path = join(root, 'sessions', session.id + '.json');
  const saved = readFileSync(path);
  rmSync(path);
  mkdirSync(path);
  assert.throws(() => store.delete(session.id), { code: /^(EPERM|EISDIR|EACCES)$/ });
  assert.equal(store.get(session.id)?.id, session.id);
  rmSync(path, { recursive: true });
  writeFileSync(path, saved);
  assert.equal(store.delete(session.id), true);
  assert.equal(new SessionStore(root).get(session.id), null);
  const missing = store.create(root, 'codex');
  rmSync(join(root, 'sessions', missing.id + '.json'));
  assert.equal(store.delete(missing.id), true);
  assert.equal(store.get(missing.id), null);
});

function runFakeEngine() {
  const run = async () => {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    const { agent, prompt, engineSessionId, imagePaths, label } = JSON.parse(input);
    appendFileSync('calls.ndjson', JSON.stringify({ agent, prompt, engineSessionId, imagePaths, label }) + '\n');
    const emit = (event) => console.log(JSON.stringify(event));
    const text = (value) => {
      if (agent === 'codex') emit({ type: 'agent_message', text: value });
      if (agent === 'anti') emit({ type: 'result', result: { status: 'SUCCESS', response: value } });
      if (agent === 'dsh') emit({ type: 'final', text: value });
    };
    if (engineSessionId === 'f74897af-a5f3-456d-abd4-a7d9b63c0da4') {
      console.error('ERROR connection failed: original thread not found');
      process.exitCode = 1;
      return;
    }
    if (prompt.includes('FAIL_TWICE')) {
      console.error('ERROR network connection failed again');
      process.exitCode = 1;
      return;
    }
    if (agent === 'codex') emit({ type: 'thread.started', thread_id: 'a571187a-6136-4ca5-8c9c-cd04e9dc830a' });
    if (prompt.includes('HOLD_INITIAL') && !prompt.includes('NEW_GUIDANCE')) {
      text('已产生的部分文本');
      emit({ type: 'item.started', item: { type: 'command_execution', command: 'list fixtures' } });
      setInterval(() => {}, 1000);
      return;
    }
    if (prompt.includes('APPROVAL_BLOCK') && !prompt.includes('NEW_GUIDANCE')) {
      emit({ type: 'item.completed', item: {
        type: 'command_execution', status: 'failed', exit_code: 1, command: 'write test fixture',
        aggregated_output: 'Read-only file system',
      } });
    }
    if (prompt.includes('FILE_PROPOSAL') && !prompt.includes('NEW_GUIDANCE')) {
      const token = prompt.match(/"token":"([a-f0-9-]+)"/)?.[1];
      const fence = String.fromCharCode(96).repeat(3);
      text('已产生的部分文本\n\n' + fence + 'tape-edits\n' + JSON.stringify({ token,
        edits: [{ path: 'proposal.txt', before: null, after: 'do not apply after steering' }],
      }) + '\n' + fence);
      return;
    }
    if (prompt.includes('REAL_FAILURE')) emit({ type: 'turn.failed', error: { message: 'fatal protocol mismatch' } });
    if (prompt.includes('ROUTER_JSON_FAILURE')) {
      emit({ type: 'turn.failed', error: { message: 'codex_core::tools::router: unrecoverable tool failure' } });
    }
    if (prompt.includes('ROUTER_JSON_ERROR')) {
      emit({ type: 'error', message: 'codex_core::tools::router: unrecoverable tool failure' });
    }
    if (prompt.includes('ROUTER_NONZERO')) process.exitCode = 7;
    if (prompt.includes('ROUTER_')) {
      process.stderr.write('2026-12-09T15:00:00Z ERROR codex_core::tools::router: apply_patch verification failed (retrying)');
    }
    const ordered = prompt.includes('ORDERED_FLOW') || label?.startsWith('lead-r2:');
    if (ordered) {
      if (agent === 'codex') {
        emit({ type: 'reasoning.delta', item_id: 'think', delta: 'planning' });
        emit({ type: 'item.started', item: { id: 'read', type: 'command_execution', command: 'cat notes.txt' } });
        text('working');
        emit({ type: 'item.completed', item: { id: 'read', type: 'command_execution', command: 'cat notes.txt', exit_code: 0 } });
        emit({ type: 'reasoning.delta', item_id: 'think', delta: 'checked' });
      } else if (agent === 'dsh') {
        emit({ type: 'thinking', text: 'planning' });
        emit({ type: 'tool_start', callId: 'read', tool: 'read_file', input: { path: 'notes.txt' } });
        emit({ type: 'text', text: 'working' });
        emit({ type: 'tool_end', callId: 'read', result: 'file contents' });
        emit({ type: 'thinking', text: 'checked' });
      }
    }
    const answer = prompt.includes('DELEGATE_FIXTURE') && label?.startsWith('lead-r1:')
      ? 'Delegating\n```tape-dispatch\n' + JSON.stringify({ delegations: [
          { to: 'codex', kind: 'review', title: 'Verify order', prompt: 'ORDERED_FLOW' },
        ] }) + '\n```'
      : '新一轮完成';
    if (ordered && agent === 'dsh') {
      emit({ type: 'text', text: '\n' + answer });
      text('working\n' + answer);
    } else text(answer);
    if (agent === 'codex') emit({ type: 'turn.completed' });
    if (prompt.includes('ROLLOUT_NOTICE')) {
      process.stderr.write('2026-12-09T15:00:00Z ERROR codex_core::session: failed to record rollout items');
    }
  };
  void run();
}

function tempDir(t) {
  const root = mkdtempSync(join(tmpdir(), 'tape-continuation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function setup(t) {
  const root = tempDir(t);
  const script = join(root, 'fake-engine.mjs');
  writeFileSync(script, "import { appendFileSync } from 'node:fs';\n(" + runFakeEngine.toString() + ')();\n');
  const dataDir = join(root, 'data');
  const manager = new EngineManager({ appRoot: root, dataDir });
  const config = manager.getConfig();
  config.approvals.defaultMode = 'read-only';
  config.approvals.autoPromptOnBlocked = false;
  manager.saveConfig(config);
  manager.refreshAgyQuota = async () => [];
  manager.refreshAgyModels = async () => [];
  manager.refreshCodexQuotaAndModels = async () => [];
  for (const agent of ['anti', 'codex', 'dsh']) {
    manager.runnerFor(agent).callbacks.prepare = ({ payload }) => ({
      command: process.execPath,
      args: [script],
      cwd: root,
      stdin: JSON.stringify({ ...payload, agent }),
    });
  }
  const calls = () => readFileSync(join(root, 'calls.ndjson'), 'utf8').trim().split('\n').map(JSON.parse);
  return { manager, dataDir, root, calls };
}

function installCodexHistory(t, root, count = 10) {
  const home = join(root, 'codex-home');
  const logs = join(home, 'sessions', '2026', '12', '09');
  mkdirSync(logs, { recursive: true });
  const turns = Array.from({ length: count }, (_, index) => {
    const role = index % 2 ? 'assistant' : 'user';
    return {
      type: 'response_item',
      payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: `历史正文 ${index}` }] },
    };
  });
  writeFileSync(join(logs, `rollout-2026-12-09T00-00-00-${externalId}.jsonl`),
    [{ type: 'session_meta', payload: { id: externalId, cwd: root } }, ...turns]
      .map((row) => JSON.stringify(row)).join('\n'));
  writeFileSync(join(home, 'session_index.jsonl'), JSON.stringify({ id: externalId, thread_name: '原标题，保留完整名称' }) + '\n');
  const savedHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (savedHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedHome;
  });
}

function getMessage(manager, sessionId, messageId) {
  return manager.getSession(sessionId).messages.find((message) => message.id === messageId);
}

async function waitUntil(predicate) {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const value = predicate();
    if (value) return value;
    await delay(20);
  }
  assert.fail('Timed out waiting for the engine');
}

test('Codex rollout logging at EOF is benign, but real failures and approval blocks survive exit 0', async (t) => {
  const { manager, root } = setup(t);
  for (const [prompt, status, failureKind] of [
    ['ROLLOUT_NOTICE', 'completed', undefined],
    ['REAL_FAILURE ROLLOUT_NOTICE', 'failed', 'unknown'],
    ['APPROVAL_BLOCK ROLLOUT_NOTICE', 'failed', 'approval_blocked'],
  ]) {
    const session = manager.createSession(root, 'codex');
    const { jobId, messageId } = manager.sendMessage({ sessionId: session.id, agent: 'codex', prompt });
    const job = await manager.jobStore.wait(jobId);
    const message = getMessage(manager, session.id, messageId);
    assert.equal(job.exitCode, 0);
    assert.equal(job.status, status);
    assert.equal(message.text, '新一轮完成');
    assert.equal(message.status, status);
    assert.equal(message.failureKind, failureKind);
    if (status === 'completed') assert.equal(job.error, null);
    if (prompt.startsWith('REAL_FAILURE')) assert.match(job.error, /fatal protocol mismatch/);
  }
});

test('Codex router retries are stderr-only notices; JSON failures and nonzero exit still fail', async (t) => {
  const { manager, root } = setup(t);
  for (const [prompt, status, exitCode] of [
    ['ROUTER_RETRY', 'completed', 0],
    ['ROUTER_JSON_FAILURE', 'failed', 0],
    ['ROUTER_JSON_ERROR', 'failed', 0],
    ['ROUTER_NONZERO', 'failed', 7],
  ]) {
    const session = manager.createSession(root, 'codex');
    const { jobId, messageId } = manager.sendMessage({ sessionId: session.id, agent: 'codex', prompt });
    const job = await manager.jobStore.wait(jobId);
    assert.equal(job.exitCode, exitCode);
    assert.equal(job.status, status);
    assert.equal(getMessage(manager, session.id, messageId).status, status);
    if (status === 'completed') assert.equal(job.error, null);
    else assert.match(job.error, /unrecoverable tool failure|Exited with code 7/);
  }
});

test('ordered blocks coalesce only adjacent deltas and update tools in their original positions', () => {
  const target = { text: '' };
  const started = '2026-12-10T00:00:00.000Z';
  const ended = '2026-12-10T00:00:00.020Z';
  appendThinkingToBlocks(target, 'first ');
  appendThinkingToBlocks(target, 'thought');
  upsertToolToBlocks(target, { id: 'read', ts: started, label: 'read_file', detail: 'fixture.ts', status: 'running' });
  appendTextToBlocks(target, 'inter');
  appendTextToBlocks(target, 'lude');
  upsertToolToBlocks(target, { id: 'read', ts: ended, label: 'read_file', status: 'done' });
  appendThinkingToBlocks(target, 'next');
  upsertToolToBlocks(target, { id: 'web', ts: ended, label: 'web_search', status: 'done' });
  appendTextToBlocks(target, 'done');
  assert.deepEqual(target.blocks.map((block) => block.text ?? block.tool.category), [
    'first thought', 'read', 'interlude', 'next', 'web', 'done',
  ]);
  assert.deepEqual(target.blocks[1], {
    type: 'tool', id: 'read', ts: started, finishedAt: ended, durationMs: 20,
    tool: { id: 'read', ts: started, label: 'read_file', category: 'read', detail: 'fixture.ts', status: 'done' },
  });
  assert.equal(target.text, 'interludedone');
  assert.equal(target.thinking, 'first thoughtnext');
  assert.equal(target.toolEvents.length, 2);
});

test('mixed attachments round-trip through the queue and Direct, Lead, and Council prompts', async (t) => {
  const { manager, root, dataDir, calls } = setup(t);
  const imagePath = join(root, 'picture.png');
  const filePath = join(root, 'notes.txt');
  const folderPath = join(root, 'docs');
  const secretPath = join(root, '.env');
  const binaryPath = join(root, 'manual.bin');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0k0AAAAASUVORK5CYII=';
  writeFileSync(imagePath, Buffer.from(png, 'base64'));
  writeFileSync(filePath, 'summary\nfixture contents');
  writeFileSync(secretPath, 'example-secret-not-for-context');
  writeFileSync(binaryPath, Buffer.from([0, 255, 88]));
  mkdirSync(folderPath);
  const thumbnail = `data:image/png;base64,${png}`;
  const picked = await describeComposerAttachments([imagePath, filePath, folderPath, secretPath, binaryPath], 'any', async () => thumbnail);
  assert.deepEqual(picked.map((item) => item.kind), ['image', 'file', 'folder', 'file', 'file']);
  assert.equal(picked[0].previewDataUrl, thumbnail);
  assert.equal(picked[1].excerpt, 'summary\nfixture contents');
  assert.equal(picked[3].excerpt, undefined);
  assert.equal(picked[4].excerpt, undefined);
  await assert.rejects(describeComposerAttachments([filePath], 'image'), /图片/);
  const fileAttachments = [...picked, { id: 'diff', kind: 'git-diff', name: 'notes.txt', path: filePath, excerpt: '@@ -1 +1 @@\n+added fixture line' }];
  const attachments = [manager.saveAttachment({ name: 'pasted.png', mimeType: 'image/png', base64: png })];
  const expectedImages = [attachments[0].path, imagePath];
  const session = manager.createSession(root, 'codex');
  const queueItem = { id: 'queue', text: 'ORDERED_FLOW', createdAt: new Date().toISOString(), attachments, fileAttachments };
  manager.updateSessionQueue(session.id, [queueItem]);
  const store = new SessionStore(dataDir);
  assert.deepEqual(store.get(session.id).promptQueue, [queueItem]);
  const streamed = [];
  const unsubscribe = manager.subscribe((event) => streamed.push(event));
  t.after(unsubscribe);

  const direct = manager.sendMessage({ sessionId: session.id, agent: 'codex', prompt: queueItem.text, attachments, fileAttachments });
  await manager.jobStore.wait(direct.jobId);
  const lead = manager.sendLeadTask({ sessionId: session.id, leadAgent: 'dsh', prompt: 'ORDERED_FLOW DELEGATE_FIXTURE', maxRounds: 2, fileAttachments });
  const leadMessage = await waitUntil(() => {
    const message = getMessage(manager, session.id, lead.messageId);
    return message.status === 'completed' && message;
  });
  const council = manager.sendCouncilTask({ sessionId: session.id, chairAgent: 'codex', participants: ['codex', 'dsh'], prompt: queueItem.text, maxRounds: 1, fileAttachments });
  const councilMessage = await waitUntil(() => {
    const message = getMessage(manager, session.id, council.messageId);
    return message.status === 'completed' && message;
  });
  const directMessage = getMessage(manager, session.id, direct.messageId);
  for (const track of [directMessage, leadMessage, leadMessage.subtasks[0], councilMessage, ...councilMessage.councilEntries]) {
    assert.deepEqual(track.blocks.slice(0, 4).map((block) => block.type), ['thinking', 'tool', 'text', 'thinking']);
    assert.equal(track.blocks[1].tool.category, 'read');
    assert.equal(track.blocks[1].tool.status, 'done');
    assert.equal(track.blocks[2].text, 'working');
  }
  const streamedTool = streamed.filter((event) => event.messageId === direct.messageId && event.type === 'message_tool');
  assert.deepEqual(streamedTool.map((event) => event.payload.block.tool.status), ['running', 'done']);
  assert.equal(streamedTool[0].payload.block.id, streamedTool[1].payload.block.id);
  assert.ok(streamed.some((event) => event.payload.subtask?.blocks?.length));
  assert.ok(streamed.some((event) => event.payload.entry?.blocks?.length));
  assert.doesNotMatch(leadMessage.blocks.map((block) => block.text ?? '').join(''), /tape-dispatch/);
  assert.notEqual(leadMessage.blocks.filter((block) => block.type === 'tool')[0].id,
    leadMessage.blocks.filter((block) => block.type === 'tool')[1].id);
  const reread = new SessionStore(dataDir).get(session.id);
  const savedUser = reread.messages.find((message) => message.role === 'user');
  assert.deepEqual(savedUser.attachments, attachments);
  assert.deepEqual(savedUser.fileAttachments, fileAttachments);
  assert.equal(savedUser.text, queueItem.text);
  assert.deepEqual(reread.messages.find((message) => message.id === direct.messageId).blocks, directMessage.blocks);
  const nativeCalls = calls();
  const relevant = nativeCalls.filter((call) => call.prompt.includes('[用户附件引用 · JSON Lines]'));
  assert.ok(relevant.some((call) => call.label.startsWith('lead-r1:')));
  assert.ok(relevant.some((call) => call.label.startsWith('council-verdict:')));
  assert.ok(relevant.filter((call) => call.label.startsWith('council-')).length >= 3);
  for (const call of relevant) {
    assert.match(call.prompt, /"kind":"git-diff"/);
    assert.match(call.prompt, /added fixture line/);
    assert.match(call.prompt, /"kind":"folder"/);
    assert.doesNotMatch(call.prompt, /example-secret-not-for-context|data:image\//);
  }
  assert.deepEqual(nativeCalls[0].imagePaths, expectedImages);
  const codexCouncilCalls = relevant.filter((call) => call.agent === 'codex' && call.label.startsWith('council-'));
  assert.equal(codexCouncilCalls.length, 2);
  for (const call of codexCouncilCalls) assert.deepEqual(call.imagePaths, [imagePath]);
  const spec = buildCodexSpawnSpec({ exePath: process.execPath, defaultSandbox: 'read-only' }, {
    cwd: root, prompt: 'Inspect', imagePaths: expectedImages,
  }, root, 'fixture-job');
  assert.deepEqual(spec.args.flatMap((arg, index) => arg === '--image' ? [spec.args[index + 1]] : []), expectedImages);
});

test('default native import preserves local history and original title, and hands off to a different engine', async (t) => {
  const { manager, dataDir, root, calls } = setup(t);
  installCodexHistory(t, root, 620);
  const updates = [];
  manager.subscribe((event) => { if (event.type === 'session_updated') updates.push(event.sessionId); });
  await assert.rejects(manager.importExternalSession('codex', newThreadId, root), { code: 'not_found' });
  assert.equal(manager.listSessions().length, 0);
  const imported = await manager.importExternalSession('codex', externalId, root);
  assert.equal(imported.title, '原标题，保留完整名称');
  assert.equal(imported.messages.length, 620);
  assert.deepEqual(new Set(imported.messages.map((message) => message.role)), new Set(['user', 'assistant']));
  assert.deepEqual(imported.engineSessions, {});
  assert.deepEqual(imported.threadSyncStates, {});
  assert.equal(imported.attachedExternalSessions, undefined);
  assert.ok(imported.messages.every((message) => message.sourceUntrusted && !message.engineSessionId));
  assert.equal(imported.messages[0].text, '历史正文 0');
  assert.equal(imported.messages.at(-1).text, '历史正文 619');
  assert.equal(imported.blackboard.checkpoints.length, 1);
  assert.deepEqual(new SessionStore(dataDir).get(imported.id), imported);
  assert.deepEqual(updates, [imported.id]);
  const { jobId } = manager.sendMessage({ sessionId: imported.id, agent: 'dsh', prompt: '继续讨论' });
  assert.equal((await manager.jobStore.wait(jobId)).status, 'completed');
  assert.equal(calls()[0].engineSessionId, null);
  assert.match(calls()[0].prompt, /历史正文 619/);
  assert.match(calls()[0].prompt, /继续讨论/);
});

test('unconfirmed resume failures are not replayed and explicit retry can stay in the same chat', async (t) => {
  const { manager, root, calls } = setup(t);
  installCodexHistory(t, root);
  const bound = await manager.importExternalSession('codex', externalId, root, { mode: 'bind-thread', title: '外部原稿' });
  assert.deepEqual(bound.engineSessions, {});
  manager.sessionStore.setEngineSessionId(bound.id, 'codex', externalId);
  const { messageId } = manager.sendLeadTask({ sessionId: bound.id, leadAgent: 'codex', prompt: '继续 Lead 任务' });
  const lead = await waitUntil(() => {
    const message = getMessage(manager, bound.id, messageId);
    return message?.status !== 'running' && message;
  });
  assert.equal(lead.status, 'failed');
  assert.equal(manager.getSession(bound.id).engineSessions.codex, externalId);
  assert.deepEqual(calls().map((call) => call.engineSessionId), [externalId]);

  const second = await manager.importExternalSession('codex', externalId, root, { mode: 'bind-thread' });
  assert.equal(second.id, bound.id);
  manager.sessionStore.setEngineSessionId(second.id, 'codex', externalId);
  const direct = manager.sendMessage({ sessionId: second.id, agent: 'codex', prompt: 'Retry this request' });
  const failed = await waitUntil(() => {
    const message = getMessage(manager, second.id, direct.messageId);
    return message?.status === 'failed' && message;
  });
  assert.match(failed.error, /original thread not found/);
  assert.deepEqual(calls().map((call) => call.engineSessionId), [externalId, externalId]);
  const before = manager.getSession(second.id);
  const retry = manager.sendMessage({ sessionId: second.id, agent: 'codex', prompt: 'Retry this request', freshEngineSession: true });
  assert.equal((await manager.jobStore.wait(retry.jobId)).status, 'completed');
  assert.equal(retry.session.id, second.id);
  assert.equal(manager.listSessions().length, 1);
  assert.deepEqual(manager.getSession(second.id).messages.slice(0, before.messages.length), before.messages);
  assert.equal(calls().at(-1).engineSessionId, null);
  assert.match(calls().at(-1).prompt, /历史正文 9/);
});

test('Antigravity and DSH stderr errors never authorize resending a turn', async (t) => {
  const { manager, root, calls } = setup(t);
  for (const agent of ['anti', 'dsh']) {
    const session = manager.sessionStore.commitExternalImport({
      sessionId: null, workspacePath: root, agent, externalSessionId: externalId, title: '绑定会话',
      turns: [{ role: 'user', text: '原提问' }, { role: 'assistant', text: '原答复' }],
    });
    manager.sessionStore.setEngineSessionId(session.id, agent, externalId);
    const sent = manager.sendMessage({ sessionId: session.id, agent, prompt: '请续聊' });
    const message = await waitUntil(() => {
      const result = getMessage(manager, session.id, sent.messageId);
      return result?.status === 'failed' && result;
    });
    assert.equal(message.jobId, sent.jobId);
    assert.match(manager.jobStore.get(sent.jobId).error, /thread not found/);
    assert.equal(calls().at(-1).engineSessionId, externalId);
  }
  assert.equal(calls().length, 2);
});

test('duplicate persists a separate conversation, rebases checkpoints, and starts an independent thread', async (t) => {
  const { manager, dataDir, root, calls } = setup(t);
  installCodexHistory(t, root);
  const original = await manager.importExternalSession('codex', externalId, root, { title: '原会话' });
  manager.sessionStore.setEngineSessionId(original.id, 'codex', externalId);
  manager.sessionStore.recordThreadSync(original.id, externalId, {
    agent: 'codex', coveredMessageIds: [original.messages[0].id], lastCoveredIndex: 0,
  });
  manager.updateSessionMeta(original.id, { preferences: { selectedModels: { codex: 'example' } } });
  const events = [];
  manager.subscribe((event) => { if (event.type === 'session_updated') events.push(event.sessionId); });
  const copy = await manager.duplicateSession(original.id);
  assert.deepEqual(events, [copy.id]);
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.title, '原会话（副本）');
  assert.equal(copy.activeAgent, original.activeAgent);
  assert.equal(copy.workspacePath, original.workspacePath);
  assert.deepEqual(copy.engineSessions, {});
  assert.deepEqual(copy.threadSyncStates, {});
  assert.deepEqual(copy.messages.map((message) => message.text), original.messages.map((message) => message.text));
  assert.deepEqual(copy.blackboard.checkpoints[0].messageIds, copy.messages.slice(0, 4).map((message) => message.id));
  assert.deepEqual(copy.preferences.selectedModels, { codex: 'example' });
  assert.deepEqual(new SessionStore(dataDir).get(copy.id), copy);
  manager.sessionStore.mutateMessage(copy.id, copy.messages[0].id, (message) => { message.text = '只编辑副本'; });
  assert.equal(manager.getSession(original.id).messages[0].text, original.messages[0].text);
  const { jobId } = manager.sendMessage({ sessionId: copy.id, agent: 'codex', prompt: '副本续聊' });
  assert.equal((await manager.jobStore.wait(jobId)).status, 'completed');
  assert.equal(calls()[0].engineSessionId, null);
  assert.equal(manager.getSession(original.id).engineSessions.codex, externalId);
});

for (const mode of ['direct', 'lead']) {
  test(`steerActiveRun cancels ${mode}, keeps partial output and tools, then sends guidance`, async (t) => {
    const { manager, dataDir, root, calls } = setup(t);
    const session = manager.createSession(root, 'codex');
    const send = { sessionId: session.id, prompt: 'HOLD_INITIAL' };
    const started = mode === 'lead'
      ? manager.sendLeadTask({ ...send, leadAgent: 'codex' })
      : manager.sendMessage({ ...send, agent: 'codex' });
    t.after(() => manager.cancelAllJobs());
    const oldRun = await waitUntil(() => {
      const message = getMessage(manager, session.id, started.messageId);
      return message?.jobId && message.toolEvents?.length && message;
    });
    const steered = await manager.steerActiveRun({ sessionId: session.id, prompt: 'NEW_GUIDANCE 请改为验证结果' });
    const previous = getMessage(manager, session.id, started.messageId);
    assert.equal(manager.jobStore.get(oldRun.jobId).status, 'canceled');
    assert.equal(previous.status, 'canceled');
    assert.equal(previous.error, '已根据新引导转向');
    assert.equal(previous.text, '已产生的部分文本');
    assert.equal(previous.toolEvents[0].detail, 'list fixtures');
    assert.notEqual(steered.messageId, previous.id);
    const newMessage = await waitUntil(() => {
      const message = getMessage(manager, session.id, steered.messageId);
      return message?.status === 'completed' && message;
    });
    assert.equal(newMessage.text, '新一轮完成');
    assert.equal(new SessionStore(dataDir).get(session.id).messages[1].text, previous.text);
    assert.equal(calls().length, 2);
    assert.match(calls()[1].prompt, /NEW_GUIDANCE 请改为验证结果/);
    assert.match(calls()[1].prompt, /已产生的部分文本/);
  });
}

test('steerActiveRun dismisses a pending approval and keeps its partial answer', async (t) => {
  const { manager, root } = setup(t);
  const config = manager.getConfig();
  config.approvals.defaultMode = 'ask';
  config.approvals.autoPromptOnBlocked = true;
  manager.saveConfig(config);
  const session = manager.createSession(root, 'codex');
  const started = manager.sendMessage({ sessionId: session.id, agent: 'codex', prompt: 'FILE_PROPOSAL' });
  await waitUntil(() => manager.approvalBroker.listPendingApprovals()[0]);
  const steered = await manager.steerActiveRun({ sessionId: session.id, prompt: 'NEW_GUIDANCE' });
  assert.deepEqual(manager.approvalBroker.listPendingApprovals(), []);
  const previous = getMessage(manager, session.id, started.messageId);
  assert.equal(previous.status, 'canceled');
  assert.equal(previous.interruptionReason, 'steered');
  assert.equal(previous.text, '已产生的部分文本');
  assert.equal(existsSync(join(root, 'proposal.txt')), false);
  assert.equal((await manager.jobStore.wait(steered.jobId)).status, 'completed');
});

test('historical replay forks at a user message and keeps the source turn intact', async (t) => {
  const { manager, root } = setup(t);
  const session = manager.createSession(root, 'dsh');
  for (const prompt of ['first prompt', 'later prompt']) {
    const result = manager.sendMessage({ sessionId: session.id, agent: 'dsh', prompt });
    await manager.jobStore.wait(result.jobId);
  }
  const original = manager.getSession(session.id);
  const branch = await manager.duplicateSession(session.id, original.messages[2].id);
  assert.equal(branch.messages.length, 2);
  assert.deepEqual(branch.engineSessions, {});
  assert.equal(branch.messages[0].text, original.messages[0].text);
  assert.notEqual(branch.messages[0].id, original.messages[0].id);
  await assert.rejects(manager.duplicateSession(session.id, original.messages[1].id), /找不到/);
  assert.deepEqual(manager.getSession(session.id), original);
});

test('queues dispatch once in persisted order and preserve the selected engines', async (t) => {
  const { manager, root, calls } = setup(t);
  const session = manager.createSession(root, 'dsh');
  const initial = manager.sendMessage({ sessionId: session.id, agent: 'dsh', prompt: 'queue anchor' });
  const queue = ['anti', 'codex', 'dsh'].map((agent) => ({
    id: agent, agent, mode: 'direct', afterMessageId: initial.messageId,
    text: 'follow-up for ' + agent, createdAt: new Date().toISOString(),
    routing: { models: {} },
  }));
  manager.updateSessionQueue(session.id, queue, []);
  assert.throws(() => manager.updateSessionQueue(session.id, [queue[0]], []), /QUEUE_CHANGED/);
  await waitUntil(() => manager.getSession(session.id).messages.filter((item) => item.status === 'completed').length === 4);
  assert.deepEqual(manager.getSession(session.id).promptQueue, []);
  assert.deepEqual(calls().map((call) => call.agent), ['dsh', 'anti', 'codex', 'dsh']);
  await manager.dispatchQueuedPrompt(session.id, 'anti');
  assert.equal(calls().length, 4);
});

test('a canceled turn leaves its follow-up queued until manually dispatched', async (t) => {
  const { manager, root, calls } = setup(t);
  const session = manager.createSession(root, 'codex');
  const run = manager.sendMessage({ sessionId: session.id, agent: 'codex', prompt: 'HOLD_INITIAL' });
  await waitUntil(() => getMessage(manager, session.id, run.messageId)?.text);
  const followUp = {
    id: 'after-stopped-turn', agent: 'dsh', text: 'NEW_GUIDANCE manual recovery', mode: 'direct',
    afterMessageId: run.messageId, createdAt: new Date().toISOString(),
  };
  manager.updateSessionQueue(session.id, [followUp], []);
  manager.cancelJob(run.jobId);
  await waitUntil(() => getMessage(manager, session.id, run.messageId)?.status === 'canceled');
  assert.deepEqual(manager.getSession(session.id).promptQueue, [followUp]);
  assert.equal(calls().length, 1);
  const dispatched = await manager.dispatchQueuedPrompt(session.id, followUp.id);
  await waitUntil(() => manager.getSession(session.id).messages.at(-1)?.status === 'completed');
  assert.deepEqual(dispatched.session.promptQueue, []);
  assert.equal(calls().length, 2);
});

test('stopping a meeting keeps queued follow-ups under manual control', async (t) => {
  const { manager, root, calls } = setup(t);
  const session = manager.createSession(root, 'codex');
  await manager.sendMeetingMessage({ sessionId: session.id, members: ['codex', 'dsh'],
    pacing: 'relay', prompt: '@Codex HOLD_INITIAL' });
  const speaker = await waitUntil(() => manager.getSession(session.id).messages.find((item) =>
    item.role === 'assistant' && item.text.includes('已产生的部分文本')));
  const queueItem = { id: 'after-meeting', agent: 'dsh', text: 'after meeting',
    afterMessageId: speaker.id, createdAt: new Date().toISOString() };
  manager.updateSessionQueue(session.id, [queueItem], []);
  assert.equal(manager.cancelMeetingRun(session.id).canceled, true);
  await manager.jobStore.wait(speaker.jobId);
  const { afterMessageId, ...manualPrompt } = queueItem;
  assert.deepEqual(manager.getSession(session.id).promptQueue, [manualPrompt]);
  assert.equal(calls().length, 1);
});

test('UI config merges and resets with legacy config payloads', (t) => {
  const root = tempDir(t);
  const config = new ConfigStore(root, root);
  const legacy = config.get();
  delete legacy.ui;
  writeFileSync(config.getFilePath(), JSON.stringify(legacy));
  const reopened = new ConfigStore(root, root);
  const expected = {
    workbenchDock: 'right',
    autoOpenTracks: true,
    defaultExternalImportMode: 'native',
    minimizeToTray: true,
    autoCollapseActions: true,
    followUpBehavior: 'queue',
  };
  assert.deepEqual(reopened.get().ui, expected);
  reopened.save({ ...legacy, ui: { workbenchDock: 'left', autoOpenTracks: false, defaultExternalImportMode: 'bind-thread', followUpBehavior: 'redirect' } });
  assert.deepEqual(reopened.save({ ...legacy, ui: { workbenchDock: 'bottom' } }).ui,
    {
      workbenchDock: 'bottom',
      autoOpenTracks: false,
      defaultExternalImportMode: 'native',
      minimizeToTray: true,
      autoCollapseActions: true,
      followUpBehavior: 'redirect',
    });
  assert.equal(new ConfigStore(root, root).get().ui.workbenchDock, 'bottom');
  assert.deepEqual(reopened.reset().ui, expected);
});
