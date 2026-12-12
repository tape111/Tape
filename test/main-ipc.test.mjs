import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createIpcInvoker,
  createIpcRoutes,
  IpcValidationError,
} from '../dist-electron/ipc-router.mjs';

// NOTE: dist-electron/ipc-router.mjs is generated. Run `npm run build:electron`
// (or the full `npm test`) before running this file directly with `node --test`.

const CORE_CHANNELS = [
  'hub:getBootstrap',
  'hub:sendMessage',
  'hub:resolveApproval',
  'hub:createWorkspaceFolder',
  'hub:exportDiagnostics',
  'hub:getRuntimeInfo',
  'hub:openRuntimePath',
  'hub:truncateSessionMessages',
  'hub:setThemeOverlay',
];

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'agent-hub-ipc-'));
}

function makeHarness() {
  const dir = makeTmpDir();
  const calls = {
    sendMessage: [],
    resolveApproval: [],
    setThemeOverlay: [],
    saveDialogs: 0,
  };
  const config = {
    defaultWorkspace: dir,
    recentWorkspaces: [dir],
    engines: {
      anti: { exePath: '', defaultModel: '', defaultEffort: '', defaultMode: 'auto', sandbox: false, maxConcurrent: 2, timeoutMs: 1000 },
      codex: { exePath: '', autoDiscover: true, defaultModel: '', defaultSandbox: 'read-only', maxConcurrent: 1, timeoutMs: 1000 },
      dsh: { exePath: '', cliPath: '', profile: 'headless', patchPath: '', apiKey: '', maxConcurrent: 5, timeoutMs: 1000 },
    },
  };

  const manager = {
    configStore: {
      getFilePath: () => join(dir, 'config.json'),
      addRecentWorkspace: () => config,
    },
    approvalBroker: {
      listPendingApprovals: () => [],
      listApprovalRules: () => [],
      clearApprovalRules: () => ({ ok: true, removedCount: 0 }),
      removeApprovalRule: () => ({ ok: true }),
      listApprovalAudit: () => [{ id: 'audit-1', decision: 'allow_once' }],
      resolve: (...args) => {
        calls.resolveApproval.push(args);
        return { ok: true };
      },
    },
    getLogsDir: () => join(dir, 'logs'),
    isSecretEncryptionActive: () => true,
    getConfig: () => config,
    listSessions: () => [{ id: 'session-1', title: 'demo' }],
    getEngineStatuses: () => [{ agent: 'dsh', state: 'idle' }],
    listJobs: () => [
      { jobId: 'job-1', status: 'completed' },
      { jobId: 'job-2', status: 'failed' },
    ],
    listRuns: () => [{ runId: 'run-1', status: 'completed' }],
    sendMessage: (options) => {
      calls.sendMessage.push(options);
      return { session: { id: options.sessionId }, jobId: 'job-1', messageId: 'msg-1' };
    },
    truncateSessionMessages: (sessionId, keepCount) => ({ id: sessionId, kept: keepCount }),
    createWorkspaceFolder: () => ({ ok: true, path: join(dir, 'created') }),
  };

  const deps = {
    manager,
    appRoot: dir,
    dataDir: join(dir, 'data'),
    crashLogPath: join(dir, 'crash.log'),
    appVersion: '9.9.9',
    getMainWindow: () => ({ isDestroyed: () => false, setTitleBarOverlay: () => {} }),
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => {
        calls.saveDialogs += 1;
        return { canceled: false, filePath: join(dir, 'tape-diagnostics.json') };
      },
      showMessageBox: async () => ({ response: 0 }),
    },
    clipboard: { writeText: () => {} },
    shell: {
      openPath: async () => '',
      showItemInFolder: () => {},
      openExternal: async () => {},
    },
    getDocumentsPath: () => dir,
    buildDiagnosticsBundle: () => ({
      generatedAt: '2026-01-02T03:04:05.000Z',
      jsonText: JSON.stringify({ generatedAt: '2026-01-02T03:04:05.000Z', redacted: true }, null, 2),
    }),
    setThemeOverlay: (theme) => {
      calls.setThemeOverlay.push(theme);
    },
  };

  const routes = createIpcRoutes(deps);
  return { dir, deps, routes, invoke: createIpcInvoker(routes), calls };
}

test('IPC registry exposes unique, complete hub channels', (t) => {
  const { dir, routes } = makeHarness();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const channels = routes.map((route) => route.channel);
  assert.equal(new Set(channels).size, channels.length, 'duplicate IPC channel registered');
  assert.ok(routes.length >= 70, `expected >= 70 routes, got ${routes.length}`);
  for (const channel of CORE_CHANNELS) {
    assert.ok(channels.includes(channel), `missing core channel ${channel}`);
  }
  for (const route of routes) {
    assert.equal(typeof route.validate, 'function', `${route.channel} has no validator`);
    assert.equal(typeof route.impl, 'function', `${route.channel} has no implementation`);
  }
});

test('engine sign-in hands off the native authorization URL to the desktop shell', async (t) => {
  const { dir, deps, invoke } = makeHarness();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const opened = [];
  deps.shell.openExternal = async (url) => { opened.push(url); };
  deps.manager.openEngineSignIn = async (agent, openBrowser) => {
    assert.equal(agent, 'codex');
    await openBrowser('https://auth.openai.com/oauth/authorize');
  };
  await invoke('hub:openEngineSignIn', 'codex');
  assert.deepEqual(opened, ['https://auth.openai.com/oauth/authorize']);
});

test('IPC validation rejects malformed renderer payloads before routing', async (t) => {
  const { dir, invoke, calls } = makeHarness();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const rejectsWithValidationError = async (channel, ...args) => {
    await assert.rejects(
      () => invoke(channel, ...args),
      (error) => {
        assert.ok(error instanceof IpcValidationError, `${channel} did not raise IpcValidationError`);
        assert.equal(error.channel, channel);
        return true;
      },
    );
  };

  // sendMessage: missing sessionId, then an unknown agent, then an empty prompt.
  await rejectsWithValidationError('hub:sendMessage', { agent: 'anti', prompt: 'hello' });
  await rejectsWithValidationError('hub:sendMessage', {
    sessionId: 'session-1',
    agent: 'gpt-unknown',
    prompt: 'hello',
  });
  await rejectsWithValidationError('hub:sendMessage', {
    sessionId: 'session-1',
    agent: 'dsh',
    prompt: '   ',
  });

  await rejectsWithValidationError('hub:resolveApproval', 'request-1', 'maybe');
  await rejectsWithValidationError('hub:truncateSessionMessages', 'session-1', -1);
  await rejectsWithValidationError('hub:createWorkspaceFolder', {
    parentDir: dir,
    folderName: '../evil',
  });
  await rejectsWithValidationError('hub:openExternalTarget', 'https://example.com', 'hack');
  await rejectsWithValidationError('hub:setThemeOverlay', 'blue');

  // A rejected payload must never reach the manager.
  assert.equal(calls.sendMessage.length, 0);
  assert.equal(calls.resolveApproval.length, 0);
});

test('valid IPC payloads route to the manager and return its result', async (t) => {
  const { dir, invoke, calls } = makeHarness();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const options = { sessionId: 'session-1', agent: 'dsh', prompt: 'ship it' };
  const sent = await invoke('hub:sendMessage', options);
  assert.deepEqual(sent, {
    session: { id: 'session-1' },
    jobId: 'job-1',
    messageId: 'msg-1',
  });
  assert.deepEqual(calls.sendMessage, [options]);

  const resolved = await invoke('hub:resolveApproval', 'request-1', 'allow_once', 'ok');
  assert.deepEqual(resolved, { ok: true });
  assert.deepEqual(calls.resolveApproval[0].slice(0, 3), ['request-1', 'allow_once', 'ok']);

  await invoke('hub:setThemeOverlay', 'light');
  assert.deepEqual(calls.setThemeOverlay, ['light']);

  const bootstrap = await invoke('hub:getBootstrap');
  assert.equal(bootstrap.sessions.length, 1);
  assert.equal(bootstrap.engines.length, 1);

  const runtime = await invoke('hub:getRuntimeInfo');
  assert.equal(runtime.appVersion, '9.9.9');
  assert.equal(runtime.dataDir, join(dir, 'data'));
  assert.equal(runtime.logsDir, join(dir, 'logs'));
  assert.equal(runtime.secretStorageEncrypted, true);
  assert.equal(runtime.sessionCount, 1);
  assert.equal(runtime.jobCount, 2);
});

test('combined workspace operations preflight once and keep ordered command and diagnosis receipts', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const { EngineManager, upsertToolToBlocks } = await import('../dist-electron/core.mjs');
  const { mkdirSync, rmdirSync, writeFileSync } = await import('node:fs');
  const cases = [
    { name: 'duplicate proposal fences', duplicateProposal: true, preflight: /检测到多个操作提案/ },
    { name: 'unauthorized output', writeScopes: ['dist-electron'], preflight: /命令写入范围超出子任务授权/ },
    { name: 'invalid command cwd', cwd: 'missing-cwd', preflight: /目录不存在/ },
    { name: 'non-unique file match', original: 'before before', preflight: /无法唯一匹配/ },
    { name: 'entire proposal denied', decision: 'deny', status: 'failed', reason: /未批准文件修改.*预算不允许/ },
    { name: 'approval canceled before any effect', decision: 'cancel', status: 'canceled', reason: /文件审批已取消/ },
    { name: 'command unchecked', decision: 'skip', status: 'completed', reason: /终端命令未执行/ },
    { name: 'runtime directory changed', decision: 'change-cwd', status: 'failed', reason: /终端命令无法启动/ },
    { name: 'worker command failed', status: 'failed', reason: /终端命令执行失败/ },
    { name: 'lead command failed', lead: true, status: 'failed', reason: /终端命令执行失败/ },
    { name: 'direct command failed', direct: true, status: 'failed', reason: /终端命令执行失败/ },
    { name: 'diagnostic engine failed', noDiagnosis: true, status: 'failed', reason: /终端命令执行失败/ },
    { name: 'diagnostic canceled', direct: true, cancelDiagnosis: true, status: 'canceled', reason: /终端命令执行失败/ },
  ];
  for (const scenario of cases) await t.test(scenario.name, async (subtest) => {
    const dir = makeTmpDir();
    subtest.after(() => rmSync(dir, { recursive: true, force: true }));
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir);
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'command-cwd'));
    const source = join(dir, 'src', 'file.ts');
    const original = scenario.original ?? 'before';
    writeFileSync(source, original);
    const message = {
      status: 'running', text: '代理回复', blocks: [{ id: 'prose', type: 'text', text: '代理回复' }],
      subtasks: [{ id: 'worker', jobId: 'job', status: 'running', text: '代理回复', blocks: [{ id: 'prose', type: 'text', text: '代理回复' }] }],
    };
    const diagnoses = [];
    const canceledJobs = [];
    const commandTools = [];
    const requests = [];
    const outcomes = [];
    const events = [];
    const controller = new AbortController();
    const manager = Object.assign(Object.create(EngineManager.prototype), {
      dataDir, approvalGeneration: 0, sessionEditGeneration: new Map(), pendingWorkspaceOperations: new Map(),
      configStore: { get: () => ({ engines: { codex: { exePath: process.execPath, autoDiscover: false } } }) },
      sessionStore: {
        get: () => ({ title: 'Workspace test' }),
        mutateMessage: (_sessionId, _messageId, apply) => { apply(message); return message; },
      },
      approvalBroker: {
        request: async (request) => {
          requests.push(request);
          assert.equal(readFileSync(source, 'utf8'), original);
          if (scenario.decision === 'deny') return { decision: 'deny', audit: { id: request.kind, note: '预算不允许' } };
          if (scenario.decision === 'cancel') {
            controller.abort();
            return { decision: 'deny', canceled: true };
          }
          if (scenario.decision === 'change-cwd') rmdirSync(join(dir, 'command-cwd'));
          const followUpAudit = { id: 'command_exec', decision: scenario.decision === 'skip' ? 'deny' : 'allow_once' };
          return { decision: 'allow_once', audit: { id: request.kind }, followUpAudit };
        },
      },
      emit: (event) => events.push(structuredClone(event)),
      recordEditOutcome: (id, outcome) => outcomes.push({ id, ...outcome }),
      messageOutputHooks: () => ({ onToolEvent: (...args) => {
        commandTools.push(args);
        const [label, detail, status, meta] = args;
        upsertToolToBlocks(message, { label, detail, status, ...meta });
      } }),
      startEngineJob: (agent, input) => {
        assert.equal(readFileSync(source, 'utf8'), 'after');
        diagnoses.push({ agent, ...input });
        if (scenario.cancelDiagnosis) {
          queueMicrotask(() => controller.abort());
          return { jobId: 'diagnosis', done: new Promise(() => {}) };
        }
        return {
          jobId: 'diagnosis',
          done: Promise.resolve({
            status: scenario.noDiagnosis ? 'failed' : 'completed',
            finalText: '命令失败的测试诊断。',
          }),
        };
      },
      cancelJob: (id) => { canceledJobs.push(id); },
    });
    const token = 'test-token';
    const proposal = {
      token, edits: [{ path: 'src/file.ts', before: 'before', after: 'after' }],
      command: { command: 'exit 7', cwd: scenario.cwd ?? 'command-cwd', writeScopes: scenario.writeScopes ?? ['dist'] },
    };
    const prefix = scenario.duplicateProposal ? '代理回复\n\n```tape-edits\n{"edits":[\n\n' : '代理回复\n\n';
    const result = await EngineManager.prototype.completeWorkspaceOperations.call(manager, {
      cwd: dir, sessionId: 'session', messageId: 'message',
      model: 'fixture-model',
      edit: {
        token, generation: 0, sessionGeneration: 0, mode: 'review', lead: scenario.lead,
        scopes: scenario.lead || scenario.direct ? undefined : ['src', 'dist'], signal: controller.signal,
      },
    }, {
      status: 'completed', finalText: `${prefix}\`\`\`tape-actions\n${JSON.stringify(proposal)}\n\`\`\``,
      jobId: 'job', agent: 'codex', durationMs: 1, engineSessionId: null, error: null,
    });
    if (scenario.preflight) {
      assert.equal(result.status, 'failed');
      assert.match(result.finalText, /预检失败，未应用任何文件/);
      assert.match(result.finalText, scenario.preflight);
      assert.equal(readFileSync(source, 'utf8'), original);
      assert.deepEqual(requests, []);
      assert.deepEqual(outcomes, []);
      assert.deepEqual(diagnoses, []);
      return;
    }
    assert.equal(result.status, scenario.status);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].kind, 'workspace_write');
    assert.equal(requests[0].details.followUpCommand.command.command, 'exit 7');
    if (scenario.decision === 'deny' || scenario.decision === 'cancel') {
      assert.match(result.error, scenario.reason);
      assert.equal(readFileSync(source, 'utf8'), original);
      assert.deepEqual(outcomes, []);
      assert.deepEqual(diagnoses, []);
      return;
    }
    assert.equal(readFileSync(source, 'utf8'), 'after');
    assert.match(result.finalText, /Tape 已修改：src\/file\.ts/);
    assert.match(result.finalText, scenario.reason);
    assert.doesNotMatch(result.finalText, /Tape 已执行命令/);
    assert.deepEqual(outcomes[0], { id: 'workspace_write', status: 'applied', paths: ['src/file.ts'], error: undefined });
    if (!scenario.lead && !scenario.direct && scenario.decision !== 'skip' && scenario.decision !== 'change-cwd') {
      assert.ok(events.some(({ type, payload }) => type === 'lead_subtask_updated' &&
        payload.subtask.queueReason === '正在执行终端命令'));
    }
    if (!scenario.decision || scenario.decision === 'change-cwd') {
      assert.equal(outcomes[1]?.status, 'failed');
      assert.equal(outcomes[1]?.id, 'command_exec');
      if (!scenario.decision) assert.ok(outcomes[1].exitCode > 0);
      assert.equal(diagnoses.length, 1);
      assert.equal(diagnoses[0].agent, 'codex');
      assert.equal(diagnoses[0].model, 'fixture-model');
      assert.equal(diagnoses[0].engineSessionId, null);
      assert.equal(diagnoses[0].edit, undefined);
      assert.notEqual(diagnoses[0].messageId, 'message');
      assert.match(diagnoses[0].prompt, /exit 7/);
      assert.match(diagnoses[0].prompt, scenario.reason);
      const diagnostic = JSON.parse(diagnoses[0].prompt.split('\n').at(-1));
      assert.equal(diagnostic.exitCode, outcomes[1].exitCode ?? null);
      assert.equal(typeof diagnostic.stdout, 'string');
      assert.equal(typeof diagnostic.stderr, 'string');
      if (scenario.noDiagnosis) assert.doesNotMatch(result.finalText, /命令失败分析/);
      else if (scenario.cancelDiagnosis) {
        assert.match(result.finalText, /已停止分析命令失败原因/);
        assert.deepEqual(canceledJobs, ['diagnosis']);
      } else {
        assert.match(result.finalText, /命令失败的测试诊断/);
      }
      if (!scenario.cancelDiagnosis) {
        const target = scenario.lead || scenario.direct ? message : message.subtasks[0];
        const executionIndex = target.blocks.findIndex(({ tool }) => tool?.isCommand);
        const summaryIndex = target.blocks.findIndex(({ text }) => text?.includes('终端命令'));
        assert.ok(executionIndex > 0 && summaryIndex > executionIndex);
        assert.equal(target.blocks.at(-1).type, 'text');
        assert.equal(target.text, result.finalText);
      }
      if (scenario.lead || scenario.direct) {
        assert.equal(message.workspaceCommand.status, 'failed');
        assert.ok(commandTools.some(([label, , status]) => label === '分析命令失败原因' && status === 'running'));
      }
    } else {
      assert.deepEqual(diagnoses, []);
    }
  });
});

test('only the exact verification command in its expected scope is eligible for approval reuse', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const { EngineManager } = await import('../dist-electron/core.mjs');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = makeTmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(dir, 'node_modules'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { verify: 'npm.cmd run typecheck' } }));
  const command = 'npm.cmd run verify';
  const writeScopes = ['dist-electron', 'dist-renderer', 'node_modules/.vite-temp'];
  for (const [requested, risk] of [
    [{ command, cwd: '.', writeScopes }, 'medium'],
    [{ command: command + '\nWrite-Output extra', cwd: '.', writeScopes }, 'high'],
    [{ command, cwd: '.', writeScopes: [...writeScopes, 'src'] }, 'high'],
    [{ command, cwd: 'src', writeScopes }, 'high'],
  ]) {
    const requests = [];
    const manager = Object.assign(Object.create(EngineManager.prototype), {
      dataDir, approvalGeneration: 0, sessionEditGeneration: new Map(), pendingWorkspaceOperations: new Map(),
      configStore: { get: () => ({ engines: { codex: { exePath: process.execPath, autoDiscover: false } } }) },
      sessionStore: { get: () => ({ title: 'Verify command' }), mutateMessage: () => {} },
      approvalBroker: {
        request: async (request) => {
          requests.push(request);
          return { decision: 'deny', audit: { id: 'command' } };
        },
      },
    });
    const token = 'verify-command-test';
    const result = await EngineManager.prototype.completeWorkspaceOperations.call(manager, {
      cwd: dir, sessionId: 'session', messageId: 'message',
      edit: { token, generation: 0, sessionGeneration: 0, mode: 'review', signal: new AbortController().signal },
    }, {
      status: 'completed',
      finalText: ['```tape-actions', JSON.stringify({ token, command: requested }), '```'].join('\n'),
      jobId: 'job', agent: 'codex', durationMs: 1, engineSessionId: null, error: null,
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].kind, 'command_exec');
    assert.equal(requests[0].risk, risk);
    assert.equal(requests[0].details.networkAccess, 'disabled');
    assert.match(result.error, /未批准终端命令/);
  }
});

test('hub:exportDiagnostics writes the sanitized bundle through the save dialog', async (t) => {
  const { dir, invoke, calls } = makeHarness();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const result = await invoke('hub:exportDiagnostics');
  assert.deepEqual(result, { ok: true, filePath: join(dir, 'tape-diagnostics.json') });
  assert.equal(calls.saveDialogs, 1);

  const target = join(dir, 'tape-diagnostics.json');
  assert.ok(existsSync(target), 'diagnostics file was not written');
  const parsed = JSON.parse(readFileSync(target, 'utf8'));
  assert.equal(parsed.redacted, true);
  assert.equal(parsed.generatedAt, '2026-01-02T03:04:05.000Z');
});

test('client updates require an explicit desktop confirmation for the same executable', async t => {
  const {dir,deps,invoke}=makeHarness();
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let calls=0;
  const engine={agent:'anti',installed:true,displayName:'Anti',detectedPath:'a.exe',client:{kind:'standalone'}};
  deps.manager.getEngineStatuses=()=>[engine];
  deps.manager.maintainClient=async()=>{calls++;return {automatic:true}};
  deps.dialog.showMessageBox=async ()=>({response:1});
  assert.equal(await invoke('hub:maintainClient','anti','update'),null);
  await assert.rejects(async()=>invoke('hub:maintainClient','anti','install-from-url'),IpcValidationError);
  deps.dialog.showMessageBox=async ()=>{engine.detectedPath='b.exe';return {response:0};};
  assert.equal(await invoke('hub:maintainClient','anti','enable'),null);
  assert.equal(calls,0);
  deps.dialog.showMessageBox=async ()=>({response:0});
  await invoke('hub:maintainClient','anti','update');
  assert.equal(calls,1);
});
