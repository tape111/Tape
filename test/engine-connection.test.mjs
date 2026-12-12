import { test } from 'node:test';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  ConfigStore, EngineManager, buildClaudeSpawnSpec, buildCodexSpawnSpec, buildOpenCodeSpawnSpec, codexNativeTurn, codexProfileOptions,
  engineProfilePath, engineRuntimeEnv, engineRuntimeHome,
  parseHostPlan, runHostPlan, openCodeCatalog,
} from '../dist-electron/core.mjs';

const agents = ['anti', 'codex', 'dsh', 'opencode', 'claude'];

test('OpenCode accepts only complete model identifiers when the provider hangs after printing the catalog', () => {
  const stdout = 'loading...\r\nvendor/base\r\nvendor/base\r\nvendor/model:2\nvendor/cut';
  assert.deepEqual(openCodeCatalog({stdout,code:124}).map(m=>m.id),['vendor/base','vendor/model:2']);
  assert.equal(openCodeCatalog({stdout,code:0}).length,3);
  assert.deepEqual(openCodeCatalog({stdout,code:1}),[]);
  assert.deepEqual(openCodeCatalog({stdout:'vendor/partial',code:124}),[]);
});
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'tape-connection-'));
  const dataDir = join(root, 'data');
  const home = join(root, 'native');
  mkdirSync(home);
  const managers = new Set();
  t.after(() => {
    for (const manager of managers) manager.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const start = () => {
    const manager = new EngineManager({ appRoot: root, dataDir, initialConnectionMode: 'local',
      disableBackgroundServices: true, logToFile: false });
    managers.add(manager);
    return manager;
  };
  return { root, dataDir, home, start, stop(manager) { manager.shutdown(); managers.delete(manager); } };
}

test('Host review exposes a fresh read-only job and returns receipts without accepting edit or profile options', async t => {
  const {start,home} = fixture(t);
  const manager = start();
  const session = manager.createSession(home,'codex');
  const calls = [];
  manager.runnerFor('codex').submit = input => {
    calls.push(input);
    const jobId = 'mock-host';
    const hooks = manager.hookFor(input);
    hooks.onToolEvent('read','one','done',{workspaceRead:{operation:'checkPath',source:'workspace_action',status:'completed',summary:'exists'}});
    hooks.onFinished({jobId,agent:'codex',status:'completed',finalText:'reviewed',error:null,durationMs:2});
    return {jobId};
  };
  const result = await manager.runHostReview(session.id,'codex','review','optional-model');
  assert.equal(result.outcome,'verified');
  assert.equal(result.evidence.workspaceReads[0].summary,'exists');
  assert.equal(calls.length,1);
  assert.equal(calls[0].model,'optional-model');
  assert.equal(calls[0].transient,true);
  assert.equal(calls[0].edit,undefined);
  assert.equal(calls[0].engineSessionId,null);
  assert.equal(calls[0].allowNetworkAccess,false);
  assert.equal(calls[0].workspaceReads,true);
  assert.equal(calls[0].codexSandbox,'read-only');
  assert.equal(calls[0].cwd,home);
  assert.deepEqual(manager.approvalBroker.listPendingApprovals(),[]);
});

test('Host plans reject executable paths, arbitrary tools, extra permissions and malformed participants', () => {
  const plan = {mode:'lead',prompt:'inspect',workers:[{agent:'codex'}]};
  for (const extra of [{mode:'auto'},{mode:'discussion'},{approvalMode:'full-access'},{cwd:'external'},
    {workers:[{agent:'codex',exePath:'custom'}]},{workers:[{agent:'dsh',edit:true}]},{workers:[{agent:'unknown'}]},
    {workers:[{agent:'opencode',model:'--help'}]},{workers:[{agent:'anti',engineSessionId:'native'}]}]) {
    assert.throws(() => parseHostPlan({...plan,...extra}));
  }
});

test('A live tool without a final answer cannot invent a successful result on denial, failure, or missing receipt', async t => {
  const {start,home} = fixture(t);
  const manager = start();
  const session = manager.createSession(home,'codex');
  const input = {sessionId:session.id,messageId:'msg',edit:{recoverOperations:true,signal:new AbortController().signal}};
  const info = {jobId:'job',status:'failed',failureKind:'empty_output_exit_0',finalText:'准备检查'};
  manager.liveToolJobs.add('job');
  manager.editPolicyIsCurrent=()=>true;
  let calls=0;
  manager.continueWorkspaceTask=async (_input,_info,result)=>{ calls++; return result; };
  const approvals = [];
  manager.sessionStore.get=()=>({messages:[{id:'msg',approvals}]});
  const applied = {jobId:'job',decision:'allow_once',outcome:{status:'applied'}};
  for (const extra of [[],[{...applied,jobId:'other'}],[{jobId:'job',decision:'deny'}],
    [{jobId:'job',decision:'allow_once'}],[applied,{...applied,outcome:{status:'failed'}}]]) {
    approvals.splice(0,approvals.length,...extra);
    assert.equal(manager.recoverBlockedNativeTurn(input,info),undefined);
  }
  assert.equal(calls,0);
  approvals.splice(0,approvals.length,applied);
  assert.equal((await manager.recoverBlockedNativeTurn(input,info)).status,'applied');
  assert.equal(calls,1);
});

test('Host lead makes no extra chair call. Discussion shares only successful answers and stops with one survivor', async () => {
  const plan = {mode:'lead',prompt:'inspect',workers:agents.map(agent=>({agent}))};
  const calls = [];
  const review = async ({agent},prompt) => {
    calls.push({agent,prompt});
    return agent === 'dsh' ? {status:'failed',text:'do not share this'} : {status:'completed',text:'reply from '+agent};
  };
  const lead = await runHostPlan(parseHostPlan(plan),process.cwd(),review);
  assert.equal(lead.results.length,5);
  assert.equal(calls.length,5);
  calls.length=0;
  const discussion = await runHostPlan(parseHostPlan({...plan,mode:'discussion'}),process.cwd(),review);
  assert.equal(discussion.results.length,9);
  assert.equal(calls.filter(c=>c.agent==='dsh').length,1);
  for(const {prompt} of calls.slice(5)) {
    assert.match(prompt,/reply from codex/);
    assert.doesNotMatch(prompt,/do not share this/);
  }
  const partial = await runHostPlan(parseHostPlan({...plan,mode:'discussion',workers:[{agent:'codex'},{agent:'dsh'}]}),process.cwd(),review);
  assert.equal(partial.results.length,2);
  assert.ok(partial.skipped);
});

test('desktop defaults only apply to a clean install, reset and detection preserve each mode', t => {
  const { start, stop, dataDir, root } = fixture(t);
  const manager = start();
  const config = manager.getConfig();
  for (const agent of agents) assert.equal(config.engines[agent].connectionMode, 'local');
  assert.equal(config.engines.codex.localSessionMode, 'resume');
  config.engines.anti.connectionMode = 'isolated';
  delete config.engines.codex.connectionMode;
  delete config.engines.codex.localSessionMode;
  assert.equal(manager.saveConfig(config).engines.codex.connectionMode, 'local');
  stop(manager);
  const store = new ConfigStore(dataDir, root);
  for (const settings of [store.get(), store.autoDetect(), store.reset()]) {
    for (const agent of agents) assert.equal(settings.engines[agent].connectionMode, agent === 'anti' ? 'isolated' : 'local');
    assert.equal(settings.engines.codex.localSessionMode, 'resume');
  }
});

test('legacy, incomplete or damaged installs never opt in to local credentials on upgrade', t => {
  const { root } = fixture(t);
  for (const name of ['sessions', 'engine-profiles', 'claude-managed', 'saved', 'damaged']) {
    const dir = join(root, name);
    mkdirSync(dir);
    if (name === 'saved') writeFileSync(join(dir, 'config.json'), JSON.stringify({ engines: { codex: { connectionMode: 'invalid' } } }));
    else if (name === 'damaged') writeFileSync(join(dir, 'config.json'), '{');
    else mkdirSync(join(dir, name));
    const config = new ConfigStore(dir, root, null, root, 'local').get();
    for (const agent of agents) assert.equal(config.engines[agent].connectionMode, 'isolated', name + '/' + agent);
    assert.equal(config.engines.codex.localSessionMode, 'ephemeral');
  }
});

test('upgrading a local account never opts existing users into native Codex history', t => {
  const { root, dataDir } = fixture(t);
  mkdirSync(dataDir);
  for (const localSessionMode of [undefined, 'invalid', 'ephemeral']) {
    const codex = { connectionMode: 'local', localSessionMode };
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ engines: { codex } }));
    const store = new ConfigStore(dataDir, root, null, root, 'local');
    for (const settings of [store.get(), store.autoDetect(), store.reset()]) {
      assert.equal(settings.engines.codex.connectionMode, 'local');
      assert.equal(settings.engines.codex.localSessionMode, 'ephemeral');
    }
  }
});

test('upgrading local profiles detaches native IDs once and preserves transcripts and imports', t => {
  const { start, stop, root, dataDir } = fixture(t);
  let manager = start();
  const { id } = manager.createSession(root, 'codex');
  manager.sessionStore.appendMessage(id, { id: 'message', text: 'preserve', role: 'user', createdAt: new Date().toISOString() });
  stop(manager);
  const file = join(dataDir, 'sessions', id + '.json');
  const old = JSON.parse(readFileSync(file, 'utf8'));
  delete old.localRuntimeVersion;
  old.engineSessions = Object.fromEntries(agents.map(a => [a, 'native-' + a]));
  old.engineSessionModes = Object.fromEntries(agents.map(a => [a, 'local']));
  old.contextCursors = Object.fromEntries(agents.map(a => [a, 1]));
  old.threadSyncStates = Object.fromEntries(agents.map(a => ['native-' + a, { agent: a }]));
  old.externalImports = { 'codex:original': { mode: 'native', agent: 'codex', externalSessionId: 'original' } };
  writeFileSync(file, JSON.stringify(old));
  manager = start();
  const current = manager.sessionStore.get(id);
  assert.deepEqual(current.engineSessions, {});
  assert.deepEqual(current.contextCursors, {});
  assert.deepEqual(current.threadSyncStates, {});
  assert.equal(current.updatedAt, old.updatedAt);
  assert.deepEqual(current.messages, old.messages);
  assert.deepEqual(current.externalImports, old.externalImports);
  manager.sessionStore.setEngineSessionId(id, 'dsh', 'private-id');
  stop(manager);
  assert.deepEqual(start().sessionStore.get(id).engineSessions, { dsh: 'private-id' });
});

test('switching disconnects only the selected thread and its cursor, including after restart', t => {
  const { start, stop, root, dataDir } = fixture(t);
  let manager = start();
  const strict = manager.getConfig();
  strict.engines.codex.localSessionMode = 'ephemeral';
  manager.saveConfig(strict);
  const { id } = manager.createSession(root, 'codex');
  manager.sessionStore.appendMessage(id, { id: 'message', text: 'keep this', role: 'user', createdAt: new Date().toISOString() });
  for (const agent of agents) manager.sessionStore.setEngineSessionId(id, agent, 'thread-' + agent);
  stop(manager);
  const file = join(dataDir, 'sessions', id + '.json');
  const persisted = JSON.parse(readFileSync(file, 'utf8'));
  persisted.engineSessions.codex = 'thread-codex';
  persisted.engineSessionModes.codex = 'local';
  persisted.contextCursors = { codex: 1, anti: 1 };
  persisted.threadSyncStates = { 'thread-codex': { agent: 'codex' }, 'thread-anti': { agent: 'anti' } };
  writeFileSync(file, JSON.stringify(persisted));
  manager = start();
  const config = manager.getConfig();
  assert.equal(manager.sessionStore.get(id).engineSessions.codex, undefined);
  config.engines.codex.connectionMode = 'isolated';
  manager.saveConfig(config);
  const after = manager.sessionStore.get(id);
  assert.equal(after.engineSessions.codex, undefined);
  assert.deepEqual(after.contextCursors, { anti: 1 });
  assert.deepEqual(Object.keys(after.threadSyncStates), ['thread-anti']);
  assert.equal(after.updatedAt, persisted.updatedAt);
  assert.equal(after.messages[0].text, 'keep this');
  manager.sessionStore.setEngineSessionId(id, 'codex', 'private-thread');
  stop(manager);
  manager = start();
  assert.equal(manager.sessionStore.get(id).engineSessions.codex, 'private-thread');
  config.engines.codex.connectionMode = 'local';
  manager.saveConfig(config);
  stop(manager);
  const loaded = start().sessionStore.get(id);
  assert.equal(loaded.engineSessions.codex, undefined);
  assert.equal(loaded.messages[0].text, 'keep this');
  assert.equal(loaded.engineSessions.claude, undefined);
  assert.equal(loaded.engineSessions.opencode, undefined);
  for (const agent of ['anti','dsh']) assert.equal(loaded.engineSessions[agent], 'thread-' + agent);
});

test('local DSH switches between Tape and custom homes only while idle and drops only the DSH binding', t => {
  const { start, stop, root } = fixture(t);
  let manager = start();
  const cfg = manager.getConfig();
  const cliPath = join(root, 'app.asar', 'pkg', 'dsh-desktop-host', 'lib', 'cli.js');
  Object.assign(cfg.engines.dsh, { exePath: join(root, 'DeepSeek Harness.exe'), cliPath, patchPath: '' });
  manager.saveConfig(cfg);
  const { id } = manager.createSession(root, 'dsh');
  manager.sessionStore.appendMessage(id, { id: 'question', role: 'user', text: 'keep me', createdAt: new Date().toISOString() });
  manager.sessionStore.setEngineSessionId(id, 'anti', 'unrelated');
  manager.sessionStore.setEngineSessionId(id, 'dsh', 'tape-id');
  manager.sessionStore.markAgentSynced(id, 'dsh', 1);
  manager.sessionStore.recordThreadSync(id, 'tape-id', { agent: 'dsh', coveredMessageIds: ['question'], lastCoveredIndex: 0 });
  stop(manager);
  manager = start();
  const before = manager.getSession(id);
  assert.equal(before.engineSessions.dsh, 'tape-id');
  cfg.engines.dsh.patchPath = join(root, 'custom.yml');
  writeFileSync(cfg.engines.dsh.patchPath, '[]');
  manager.leadRuns.set('test', {});
  try { assert.throws(() => manager.saveConfig(cfg), /Finish running/); }
  finally { manager.leadRuns.delete('test'); }
  assert.equal(manager.getConfig().engines.dsh.patchPath, '');
  assert.equal(manager.getSession(id).engineSessions.dsh, 'tape-id');
  manager.saveConfig(cfg);
  const detached = manager.getSession(id);
  assert.deepEqual(detached.engineSessions, { anti: 'unrelated' });
  assert.equal(detached.contextCursors.dsh, undefined);
  assert.equal(detached.threadSyncStates['tape-id'], undefined);
  assert.deepEqual(detached.messages, before.messages);
  assert.equal(detached.updatedAt, before.updatedAt);
  manager.sessionStore.setEngineSessionId(id, 'dsh', 'custom-id');
  stop(manager);
  manager = start();
  assert.equal(manager.getSession(id).engineSessions.dsh, 'custom-id');
  cfg.engines.dsh.patchPath = '';
  manager.saveConfig(cfg);
  assert.equal(manager.getSession(id).engineSessions.dsh, undefined);
  manager.sessionStore.setEngineSessionId(id, 'dsh', 'another-tape-id');
  cfg.engines.dsh.cliPath = join(root, 'custom-cli.js');
  manager.saveConfig(cfg);
  assert.deepEqual(manager.getSession(id).engineSessions, { anti: 'unrelated' });
});

test('local Codex detaches the old thread on a privacy switch and never rebinds temporary jobs', t => {
  const { start, stop, root } = fixture(t);
  let manager = start();
  const { id } = manager.createSession(root, 'codex');
  const msg = { id: 'main', role: 'assistant', text: 'keep me', createdAt: new Date().toISOString() };
  manager.sessionStore.appendMessage(id, msg);
  manager.sessionStore.setEngineSessionId(id, 'anti', 'unrelated');
  const main = { sessionId: id, messageId: msg.id };
  manager.handleEngineSessionBound('codex', main, 'first');
  manager.handleEngineSessionBound('codex', { ...main, transient: true }, 'worker');
  manager.sessionStore.recordThreadSync(id, 'first', { agent: 'codex', coveredMessageIds: [msg.id], lastCoveredIndex: 0 });
  manager.sessionStore.markAgentSynced(id, 'codex', 1);
  stop(manager);
  manager = start();
  const before = manager.sessionStore.get(id);
  assert.equal(before.engineSessions.codex, 'first');
  assert.equal(before.messages[0].engineSessionId, 'first');
  assert.ok(before.threadSyncStates.first);
  const config = manager.getConfig();
  config.engines.codex.localSessionMode = 'ephemeral';
  manager.saveConfig(config);
  manager.handleEngineSessionBound('codex', main, 'temporary');
  manager.sessionStore.setEngineSessionId(id, 'codex', 'stale');
  const detached = manager.sessionStore.get(id);
  assert.deepEqual(detached.engineSessions, { anti: 'unrelated' });
  assert.equal(detached.contextCursors.codex, undefined);
  assert.equal(detached.threadSyncStates.first, undefined);
  assert.deepEqual(detached.messages, before.messages);
  assert.equal(detached.updatedAt, before.updatedAt);
  stop(manager);
  manager = start();
  assert.equal(manager.getConfig().engines.codex.localSessionMode, 'ephemeral');
  config.engines.codex.localSessionMode = 'resume';
  manager.saveConfig(config);
  assert.equal(manager.sessionStore.get(id).engineSessions.codex, undefined);
  manager.handleEngineSessionBound('codex', main, 'second');
  assert.equal(manager.sessionStore.get(id).engineSessions.codex, 'second');
});

test('a local history setting cannot split a task, approval or sign-in, or disturb an isolated binding', t => {
  const { start, root } = fixture(t);
  const manager = start();
  const config = manager.getConfig();
  config.engines.codex.localSessionMode = 'bad';
  assert.throws(() => manager.saveConfig(config), /Invalid Codex session mode/);
  config.engines.codex.localSessionMode = 'ephemeral';
  for (const [map, key] of [[manager.leadRuns, 'run'], [manager.directApprovals, 'request'], [manager.browserSignIns, 'codex']]) {
    map.set(key, {});
    try { assert.throws(() => manager.saveConfig(config), /Finish running/); }
    finally { map.delete(key); }
    assert.equal(manager.getConfig().engines.codex.localSessionMode, 'resume');
  }
  config.engines.codex.connectionMode = 'isolated';
  manager.saveConfig(config);
  const { id } = manager.createSession(root, 'codex');
  manager.sessionStore.setEngineSessionId(id, 'codex', 'private');
  config.engines.codex.localSessionMode = 'resume';
  manager.saveConfig(config);
  assert.equal(manager.sessionStore.get(id).engineSessions.codex, 'private');
});

test('local sign-in cannot use a Tape login flow and switching cannot split a run or login', async t => {
  const manager = fixture(t).start();
  for (const agent of agents) await assert.rejects(manager.openEngineSignIn(agent, () => assert.fail()), /local client/);
  const config = manager.getConfig();
  config.engines.codex.connectionMode = 'isolated';
  manager.leadRuns.set('test', {});
  try { assert.throws(() => manager.saveConfig(config), /Finish running/); }
  finally { manager.leadRuns.delete('test'); }
  assert.equal(manager.getConfig().engines.codex.connectionMode, 'local');
  manager.saveConfig(config);
  manager.browserSignIns.set('codex', { closed: false, close() {} });
  config.engines.codex.connectionMode = 'local';
  assert.throws(() => manager.saveConfig(config), /sign-in/);
  assert.equal(manager.getConfig().engines.codex.connectionMode, 'isolated');
  manager.browserSignIns.delete('codex');
  config.engines.codex.connectionMode = 'other';
  assert.throws(() => manager.saveConfig(config), /Invalid connection/);
});

test('five launch environments select their own profile without inheriting unrelated secrets', t => {
  const { home, dataDir } = fixture(t);
  const inherited = { HOME: home, USERPROFILE: home, APPDATA: join(home, 'roaming'), XDG_DATA_HOME: join(home, 'xdg'),
    CODEX_HOME: join(home, 'codex'), DSH_HOME: join(home, 'dsh'), CLAUDE_CONFIG_DIR: join(home, 'claude'),
    GEMINI_CLI_HOME: join(home, 'gemini'), OPENCODE_DB: join(home, 'db'), OPENCODE_CONFIG_DIR: join(home, 'oc'),
    NODE_OPTIONS: 'ignored', PRIVATE_TOKEN: 'private', ANTHROPIC_API_KEY: 'fixture', CUSTOM_KEY: 'provider' };
  for (const agent of agents) {
    const config = { connectionMode: 'local', credentialEnv: ['CUSTOM_KEY'] };
    const env = engineRuntimeEnv(dataDir, agent, config, inherited);
    const isolated = engineRuntimeEnv(dataDir, agent, { connectionMode: 'isolated' }, inherited);
    assert.equal(env.HOME, home);
    assert.equal(env.APPDATA, inherited.APPDATA);
    assert.equal(env.XDG_DATA_HOME, inherited.XDG_DATA_HOME);
    assert.notEqual(isolated.HOME, home);
    assert.ok(isolated.HOME.startsWith(engineProfilePath(dataDir, agent)));
    for (const key of ['NODE_OPTIONS', 'PRIVATE_TOKEN']) for (const profile of [env, isolated]) assert.equal(profile[key], undefined);
    assert.equal(env.CUSTOM_KEY, agent === 'opencode' ? 'provider' : undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(isolated.ANTHROPIC_API_KEY, agent === 'claude' ? 'fixture' : undefined);
    const key = { codex: 'CODEX_HOME', dsh: 'DSH_HOME', anti: 'GEMINI_CLI_HOME', opencode: 'OPENCODE_DB', claude: 'CLAUDE_CONFIG_DIR' }[agent];
    assert.equal(env[key], inherited[key]);
    assert.notEqual(isolated[key], env[key]);
    if (agent === 'anti') {
      assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);
      assert.equal(isolated.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
    }
    if (agent === 'codex' || agent === 'dsh') {
      assert.equal(engineRuntimeHome(dataDir, agent, config, inherited), env[key]);
      assert.equal(engineRuntimeHome(dataDir, agent, config, { HOME: home }), join(home, '.' + agent));
    }
  }
  assert.deepEqual(codexProfileOptions({ connectionMode: 'local' }), []);
  const mixed = engineRuntimeEnv(dataDir, 'claude', { connectionMode: 'local' }, { HOME: home, Anthropic_Api_Key: 'test' });
  assert.equal(mixed.Anthropic_Api_Key, undefined);
  assert.ok(codexProfileOptions({}).join(' ').includes('cli_auth_credentials_store'));
});

test('Claude keeps its tool limits in both modes and cannot silently use the API key for local sign-in', t => {
  const { dataDir, home } = fixture(t);
  const previous = process.env.ANTHROPIC_API_KEY;
  const probe = t.mock.method(childProcess, 'spawnSync', (_command, args, options) => {
    assert.deepEqual(args, ['--version']);
    assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
    return { status: 0, stdout: '2.1.286 (Claude Code)' };
  });
  syncBuiltinESMExports();
  try {
    process.env.ANTHROPIC_API_KEY = 'fixture';
    for (const connectionMode of ['local', 'isolated']) {
      const { env, args } = buildClaudeSpawnSpec({ connectionMode, enabled: true, exePath: process.execPath },
        { cwd: home, prompt: 'fixture' }, dataDir);
      const local = connectionMode === 'local';
      assert.equal(env.ANTHROPIC_API_KEY, local ? undefined : 'fixture');
      assert.equal(args.includes('--bare'), !local);
      assert.ok(args.includes('--restricted') && args.includes('--strict-mcp-config'));
      assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
      assert.doesNotMatch(args[args.indexOf('--tools') + 1], /Bash|Write|Edit/);
    }
  } finally {
    probe.mock.restore();
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
  }
});

test('OpenCode keeps generated access policy inside Tape for both profiles', t => {
  const { dataDir, home } = fixture(t);
  const target = join(home, 'opencode.json');
  writeFileSync(target, 'unchanged');
  const original = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = home;
  try {
    const configs = ['isolated', 'local'].map(connectionMode => {
      const spec = buildOpenCodeSpawnSpec({ enabled: true, connectionMode, exePath: process.execPath }, { onPermission() {} }, dataDir);
      assert.ok(spec.env.OPENCODE_CONFIG.startsWith(engineProfilePath(dataDir, 'opencode')));
      assert.ok(existsSync(spec.env.OPENCODE_CONFIG));
      const policy = JSON.parse(readFileSync(spec.env.OPENCODE_CONFIG, 'utf8'));
      assert.equal(policy.permissions[0].effect, 'deny');
      assert.ok(policy.permissions.some(rule => rule.effect === 'ask' && rule.action === 'webfetch'));
      return spec.env.OPENCODE_CONFIG;
    });
    assert.notEqual(...configs);
    assert.equal(readFileSync(target, 'utf8'), 'unchanged');
  } finally {
    if (original === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = original;
  }
});

test('temporary jobs discard old and new IDs, only the local Codex main turn can opt into resume', async t => {
  const { root, start } = fixture(t);
  const manager = start();
  const { id } = manager.createSession(root, 'codex');
  for (const [agent, mode, transient, resume, disposable, strategy = 'ephemeral'] of [
    ['codex', 'local', true, null, true], ['codex', 'local', true, 'previous', true],
    ['codex', 'local', false, 'previous', true],
    ['codex', 'local', false, 'previous', false, 'resume'],
    ['codex', 'local', true, 'previous', true, 'resume'],
    ['codex', 'local', false, null, true], ['anti', 'local', true, null, false],
    ['claude', 'local', false, 'previous', true],
    ['opencode', 'local', false, 'previous', true],
    ['codex', 'isolated', true, null, false],
  ]) {
    const config = manager.getConfig();
    config.engines[agent].enabled = true;
    config.engines[agent].connectionMode = mode;
    config.engines.codex.localSessionMode = strategy;
    manager.saveConfig(config);
    const runner = manager.runnerFor(agent);
    const submit = runner.submit;
    let payload;
    runner.submit = p => { payload = p; return { jobId: 'fixture' }; };
    try {
      const job = manager.startEngineJob(agent, {
        sessionId: id, messageId: 'test', cwd: root, label: 'test', prompt: 'test', transient, engineSessionId: resume,
      }, {});
      assert.equal(payload.transient, disposable);
      assert.equal(payload.engineSessionId, disposable ? null : resume);
      const state = { finalText: 'fixture result', engineSessionId: 'received' };
      manager.handleJobFinished(agent, job.jobId, payload, null, null, state, 'completed', null);
      const info = await job.done;
      assert.equal(info.engineSessionId, disposable ? null : 'received');
      assert.equal(info.finalText, state.finalText);
    } finally { runner.submit = submit; }
  }
});

test('Direct and Lead share a local Codex main thread while Council, Meeting and minutes leave it alone', async t => {
  const { root, start } = fixture(t);
  const manager = start();
  const { id: sessionId } = manager.createSession(root, 'codex');
  const calls = [];
  const waitFor = async done => {
    for (let i = 0; i < 100 && !done(); i++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(done(), 'mocked run must complete');
  };
  for (const agent of ['codex', 'anti']) {
    manager.runnerFor(agent).submit = input => {
      const jobId = 'mock-' + calls.length;
      const engineSessionId = input.engineSessionId ?? 'thread-' + calls.length;
      calls.push({ agent, input });
      queueMicrotask(() => {
        manager.handleEngineSessionBound(agent, input, engineSessionId);
        manager.handleJobFinished(agent, jobId, input, null, null,
          { engineSessionId, finalText: 'Reviewed the plan and found no issues.' }, 'completed', null);
      });
      return { jobId };
    };
  }
  const direct = manager.sendMessage({ sessionId, agent: 'codex', prompt: 'Plan the migration.' });
  const completed = result => manager.getSession(sessionId).messages.find(m => m.id === result.messageId)?.status === 'completed';
  await waitFor(() => completed(direct));
  assert.equal(manager.getSession(sessionId).engineSessions.codex, 'thread-0');
  const lead = manager.sendLeadTask({ sessionId, leadAgent: 'codex', prompt: 'Review the migration.' });
  await waitFor(() => completed(lead));
  assert.equal(calls[1].input.engineSessionId, 'thread-0');
  assert.equal(calls[1].input.transient, false);
  await manager.sendMeetingMessage({ sessionId, prompt: '@Codex review the plan.', members: ['codex'], host: 'codex', pacing: 'relay' });
  await waitFor(() => !manager.meetingRuns.has(sessionId));
  const minutes = await manager.summarizeMeeting({ sessionId, agent: 'codex' });
  assert.ok(completed(minutes));
  const council = manager.sendCouncilTask({ sessionId, prompt: 'Vote on the plan.', participants: ['codex', 'anti'], chairAgent: 'codex', maxRounds: 1 });
  await waitFor(() => completed(council));
  const temporary = calls.slice(2).filter(c => c.agent === 'codex');
  assert.equal(temporary.length, 4);
  for (const { input } of temporary) {
    assert.equal(input.transient, true, input.label);
    assert.equal(input.engineSessionId, null, input.label);
  }
  assert.equal(manager.getSession(sessionId).engineSessions.codex, 'thread-0');
});

test('Codex exec fallback enforces the same account and local worker policy as app-server', t => {
  const { root } = fixture(t);
  for (const [connectionMode, localSessionMode, transient, ephemeral] of [
    ['local', undefined, false, true], ['local', 'ephemeral', false, true],
    ['local', 'resume', false, false], ['local', 'resume', true, true],
    ['isolated', 'ephemeral', false, false],
  ]) {
    const { args } = buildCodexSpawnSpec(
      { exePath: process.execPath, defaultSandbox: 'read-only', connectionMode, localSessionMode },
      { cwd: root, transient, engineSessionId: 'previous' }, root, 'test',
    );
    assert.equal(args.includes('--ephemeral'), ephemeral);
    assert.equal(args.includes('resume'), !ephemeral);
    assert.equal(args.includes('previous'), !ephemeral);
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  }
});

test('Codex temporary tasks ask for an ephemeral thread, never modify a resume and keep the sandbox', async () => {
  for (const [ephemeral, threadId] of [[true, undefined], [false, undefined], [true, 'existing']]) {
    const sent = [];
    const rpc = codexNativeTurn({ write: m => sent.push(m), emit() {}, finish() {}, ready() {} },
      { cwd: process.cwd(), prompt: 'test', ephemeral, threadId });
    try {
      rpc.start();
      rpc.receive(JSON.stringify({ id: sent.find(m => m.method === 'initialize').id, result: {} }));
      await Promise.resolve();
      const request = sent.find(m => m.method === (threadId ? 'thread/resume' : 'thread/start'));
      assert.equal(request.params.ephemeral, ephemeral && !threadId ? true : undefined);
      assert.equal(request.params.sandbox, 'read-only');
      assert.equal(request.params.approvalPolicy, 'never');
    } finally { rpc.close(); }
  }
});
