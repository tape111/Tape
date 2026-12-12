import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConfigStore,
  EngineManager,
  buildCodexSpawnSpec,
  findOpenCodeExe,
  parseLeadDispatch,
} from '../dist-electron/core.mjs';

function makeTmpDir(prefix = 'tape-settings-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

const initialConcurrency = { anti: 4, codex: 4, dsh: 4, opencode: 4, claude: 4 };

function concurrencyByEngine({ engines }) {
  return Object.fromEntries(Object.entries(engines).map(([id, engine]) => [id, engine.maxConcurrent]));
}

test('fresh and reset profiles use four slots per engine, upgrades retain explicit limits', (t) => {
  const root = makeTmpDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const store = new ConfigStore(data, root);
  const config = store.get();
  assert.deepEqual(concurrencyByEngine(config), initialConcurrency);
  assert.equal(config.engines.opencode.enabled, false);
  assert.equal(config.engines.claude.enabled, false);
  const limits = { anti: 2, codex: 2, dsh: 5, opencode: 1, claude: 1 };
  for (const [id, limit] of Object.entries(limits)) config.engines[id].maxConcurrent = limit;
  store.save(config);
  const upgraded = new ConfigStore(data, join(root, 'new-install'));
  assert.deepEqual(concurrencyByEngine(upgraded.get()), limits);
  assert.deepEqual(concurrencyByEngine(upgraded.reset()), initialConcurrency);
  assert.deepEqual(concurrencyByEngine(new ConfigStore(data, root).get()), initialConcurrency);
});

test('each default engine runner starts four tasks and drains the fifth when a slot opens', async (t) => {
  const root = makeTmpDir();
  const manager = new EngineManager({ appRoot: root, dataDir: join(root, 'data'), disableBackgroundServices: true });
  t.after(() => {
    manager.cancelAllJobs();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  for (const agent of Object.keys(initialConcurrency)) {
    const runner = manager.runnerFor(agent);
    const started = [];
    // Use real worker processes with a local response, never an authenticated provider.
    runner.callbacks = {
      prepare: ({ payload }) => {
        started.push(payload.label);
        return { command: process.execPath, args: ['-e', 'console.log(JSON.stringify({done:true}))'], cwd: root };
      },
      onJsonEvent: ({ event, state }) => { if (event.done) state.finalText = 'ok'; },
    };
    const jobs = Array.from({ length: 5 }, (_, index) => runner.submit({
      sessionId: 'session-' + index, messageId: 'msg-' + index, cwd: root, label: 'task-' + index,
    }));
    assert.deepEqual(runner.getStats(), { activeJobs: 4, queuedJobs: 1 }, agent);
    assert.deepEqual(started, ['task-0', 'task-1', 'task-2', 'task-3']);
    const done = await Promise.all(jobs.map(job => manager.jobStore.wait(job.jobId, 10000)));
    assert.ok(done.every(job => job.status === 'completed'), agent);
    assert.equal(started[4], 'task-4');
    assert.deepEqual(runner.getStats(), { activeJobs: 0, queuedJobs: 0 }, agent);
  }
});

test('a fresh installed profile starts outside the application folder and keeps the chosen workspace on reset', (t) => {
  const root = makeTmpDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const application = join(root, 'resources', 'app');
  const workspace = join(root, 'Documents', 'Tape Workspace');
  const project = join(root, 'Project');
  for (const folder of [application, workspace, project]) mkdirSync(folder, { recursive: true });
  const store = new ConfigStore(join(root, 'hub-data'), application, null, workspace);
  assert.equal(store.get().defaultWorkspace, workspace);
  assert.deepEqual(store.get().recentWorkspaces, [workspace]);
  store.save({ ...store.get(), defaultWorkspace: project });
  assert.equal(store.reset().defaultWorkspace, project);
});

test('the setup guide and workspace persist across application paths, including a stale settings save', (t) => {
  const root = makeTmpDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, 'chosen-project');
  const data = join(root, 'hub-data');
  mkdirSync(workspace);
  const first = new ConfigStore(data, join(root, 'old-install'));
  const beforeSetup = first.addRecentWorkspace(workspace);
  assert.notEqual(beforeSetup.ui.setupGuideShown, true);
  first.markSetupGuideShown();
  first.save(beforeSetup);
  const reopened = new ConfigStore(data, join(root, 'new-install'));
  assert.equal(reopened.get().ui.setupGuideShown, true);
  assert.equal(reopened.get().defaultWorkspace, workspace);
  assert.equal(reopened.reset().ui.setupGuideShown, true);
});

test('DSH upgrades the built-in login overlay when the application moves and preserves custom patches', (t) => {
  const root = makeTmpDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const oldConfig = join(root, 'previous-install', 'config');
  const dataDir = join(root, 'data');
  const appRoot = join(root, 'new-install');
  mkdirSync(oldConfig, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const patchPath = join(oldConfig, 'dsh-headless-auth.yml');
  const expected = [
    '- id: credentials', '  disabled: false',
    '- id: authorization', '  disabled: false',
    '- id: deepseek-account', '  disabled: false',
    '- id: agent-default-model', '  config:',
    '    provider: deepseek-account', '    model: deepseek-flash', '',
  ].join('\r\n');
  const saved = { engines: { dsh: { patchPath, defaultModel: 'deepseek-reasoner' } } };
  writeFileSync(patchPath, expected, 'utf8');
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify(saved), 'utf8');
  const changed = new ConfigStore(dataDir, appRoot).get().engines.dsh;
  assert.equal(changed.patchPath, '');
  assert.equal(changed.defaultModel, 'deepseek-reasoner');
  writeFileSync(patchPath, expected.replace('provider: deepseek-account', 'provider: custom-provider'), 'utf8');
  assert.equal(new ConfigStore(dataDir, appRoot).get().engines.dsh.patchPath, patchPath);
});

test('OpenCode detection finds the newest complete desktop CLI for the current architecture', {
  skip: process.platform !== 'win32' || !['x64', 'arm64'].includes(process.arch),
}, (t) => {
  const root = makeTmpDir('tape-opencode-desktop-');
  const previous = process.env.APPDATA;
  process.env.APPDATA = root;
  t.after(() => {
    if (previous === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const staging = join(root, 'ai.opencode.desktop', 'cli');
  const build = (version, architecture = process.arch) => {
    const dir = join(staging, version + '-' + architecture);
    mkdirSync(dir, { recursive: true });
    return join(dir, 'opencode-cli.exe');
  };
  const older = build('2.9.9');
  const latest = build('2.10.0');
  build('2.11.0');
  for (const path of [older, latest, build('2.50.0', process.arch === 'arm64' ? 'x64' : 'arm64')]) {
    writeFileSync(path, 'desktop installation fixture');
  }
  assert.equal(findOpenCodeExe(), latest);

  const configPath = join(root, 'tape');
  mkdirSync(configPath);
  writeFileSync(join(configPath, 'config.json'), JSON.stringify({ engines: { opencode: { exePath: '', enabled: false } } }));
  const saved = new ConfigStore(configPath, root).get();
  assert.equal(saved.engines.opencode.exePath, latest);
  assert.equal(saved.engines.opencode.enabled, false);
});

test('parseLeadDispatch preserves delegations even when prompt strings contain triple backticks', () => {
  const payload = {
    delegations: [
      {
        id: 's1',
        to: 'dsh',
        kind: 'task',
        title: 'Build component with code block in prompt',
        prompt: 'Implement:\n```ts\nexport interface Foo { bar: string }\n```\nDone.',
        writeScopes: ['src/renderer/components/SettingsModal.tsx'],
      },
    ],
  };
  const reply = [
    '准备派发任务：',
    '',
    '```tape-dispatch',
    JSON.stringify(payload, null, 2),
    '```',
  ].join('\n');

  const parsed = parseLeadDispatch(reply, { leadAgent: 'anti', maxAllowed: 6 });
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.delegations.length, 1);
  assert.equal(parsed.delegations[0].id, 's1');
  assert.match(parsed.delegations[0].prompt, /export interface Foo/);
  assert.equal(parsed.cleanText, '准备派发任务：');
});

test('ConfigStore merges legacy config, clamps defaults, and resets without dropping valid workspace', () => {
  const dataDir = makeTmpDir('tape-cfg-data-');
  const appRoot = makeTmpDir('tape-cfg-root-');
  const customWs = makeTmpDir('tape-cfg-ws-');
  try {
    // Write a legacy config missing notificationsEnabled, defaults, and codex.defaultReasoningEffort
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({
        defaultWorkspace: customWs,
        recentWorkspaces: [customWs],
        engines: {
          anti: { exePath: 'C:\\fake\\agy.exe', maxConcurrent: 3 },
          codex: { exePath: 'C:\\fake\\codex.exe', autoDiscover: false },
          dsh: { exePath: 'C:\\fake\\dsh.exe', maxConcurrent: 7 },
        },
      }),
      'utf8',
    );

    const store = new ConfigStore(dataDir, appRoot);
    const loaded = store.get();
    assert.equal(loaded.notificationsEnabled, true);
    assert.equal(loaded.defaults?.handoffBudgetChars, 4800);
    assert.equal(loaded.defaults?.councilBudgetChars, 5200);
    assert.equal(loaded.defaults?.autoCheckpoint, true);
    assert.equal(loaded.engines.codex.defaultReasoningEffort, '');
    assert.deepEqual(concurrencyByEngine(loaded), { ...initialConcurrency, anti: 3, dsh: 7 });
    assert.equal(store.getFilePath(), join(dataDir, 'config.json'));

    // Save out-of-range defaults -> should clamp safely
    const saved = store.save({
      ...loaded,
      notificationsEnabled: false,
      defaults: {
        chatMode: 'lead',
        activeAgent: 'codex',
        leadMaxRounds: 99,
        leadMaxDelegations: 99,
        councilParticipants: ['codex'], // < 2 participants -> falls back to all 3
        councilChair: 'dsh',
        councilMaxRounds: 0,
        handoffBudgetChars: 99999,
        councilBudgetChars: 100,
        autoCheckpoint: false,
      },
    });
    assert.equal(saved.notificationsEnabled, false);
    assert.equal(saved.defaults?.chatMode, 'lead');
    assert.equal(saved.defaults?.activeAgent, 'codex');
    assert.equal(saved.defaults?.leadMaxRounds, 3);
    assert.equal(saved.defaults?.leadMaxDelegations, 12);
    assert.deepEqual(saved.defaults?.councilParticipants, ['anti', 'codex', 'dsh']);
    assert.equal(saved.defaults?.councilChair, 'dsh');
    assert.equal(saved.defaults?.councilMaxRounds, 1);
    assert.equal(saved.defaults?.handoffBudgetChars, 16000);
    assert.equal(saved.defaults?.councilBudgetChars, 2400);
    assert.equal(saved.defaults?.autoCheckpoint, false);

    // Reset restores defaults while preserving valid workspace
    const reset = store.reset();
    assert.equal(reset.defaultWorkspace, customWs);
    assert.equal(reset.notificationsEnabled, true);
    assert.equal(reset.defaults?.handoffBudgetChars, 4800);
    assert.equal(reset.defaults?.autoCheckpoint, true);
    assert.deepEqual(concurrencyByEngine(reset), initialConcurrency);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(appRoot, { recursive: true, force: true });
    rmSync(customWs, { recursive: true, force: true });
  }
});

test('buildCodexSpawnSpec falls back to config.defaultReasoningEffort when payload omits it', () => {
  const dir = makeTmpDir('tape-codex-cfg-');
  const fakeExe = join(dir, 'codex.exe');
  const jobsDir = join(dir, 'jobs');
  mkdirSync(jobsDir, { recursive: true });
  writeFileSync(fakeExe, 'stub', 'utf8');
  try {
    const cfg = {
      exePath: fakeExe,
      autoDiscover: false,
      defaultModel: 'gpt-5.4',
      defaultSandbox: 'workspace-write',
      defaultReasoningEffort: 'high',
      maxConcurrent: 1,
      timeoutMs: 600000,
    };

    const specDefault = buildCodexSpawnSpec(
      cfg,
      { cwd: dir, prompt: 'hi' },
      jobsDir,
      'job-1',
    );
    assert.ok(specDefault.args.includes('model_reasoning_effort="high"'));

    const specOverride = buildCodexSpawnSpec(
      cfg,
      { cwd: dir, prompt: 'hi', reasoningEffort: 'low' },
      jobsDir,
      'job-2',
    );
    assert.ok(specOverride.args.includes('model_reasoning_effort="low"'));
    assert.ok(!specOverride.args.includes('model_reasoning_effort="high"'));

    const specCleared = buildCodexSpawnSpec(
      cfg,
      { cwd: dir, prompt: 'hi', reasoningEffort: '' },
      jobsDir,
      'job-3',
    );
    assert.ok(!specCleared.args.some((a) => a.includes('model_reasoning_effort=')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('EngineManager.resetConfig resets persisted config and keeps existing sessions intact', () => {
  const dataDir = makeTmpDir('tape-mgr-data-');
  const appRoot = makeTmpDir('tape-mgr-root-');
  try {
    const mgr = new EngineManager({ appRoot, dataDir });
    const session = mgr.createSession(appRoot, 'anti');
    const cfg = mgr.getConfig();
    mgr.saveConfig({
      ...cfg,
      notificationsEnabled: false,
      defaults: { ...cfg.defaults, handoffBudgetChars: 8000, autoCheckpoint: false },
    });
    assert.equal(mgr.getConfig().notificationsEnabled, false);
    assert.equal(mgr.getConfig().defaults?.handoffBudgetChars, 8000);

    const reset = mgr.resetConfig();
    assert.equal(reset.notificationsEnabled, true);
    assert.equal(reset.defaults?.handoffBudgetChars, 4800);
    assert.equal(reset.defaults?.autoCheckpoint, true);
    assert.ok(mgr.getSession(session.id), 'existing session must remain untouched');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(appRoot, { recursive: true, force: true });
  }
});

test('settings show both local Codex choices, default missing values to temporary and hide them for other accounts', async (t) => {
  const { createRequire } = await import('node:module');
  const { fileURLToPath } = await import('node:url');
  const { build } = await import('../scripts/esbuild-runtime.mjs');
  const require = createRequire(import.meta.url);
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const compiled = await build({
    stdin: {
      contents: "export { SettingsCenter } from './SettingsCenter'; export { LocaleProvider } from '../utils/locale';",
      resolveDir: fileURLToPath(new URL('../src/renderer/components/', import.meta.url)),
    },
    bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
    loader: { '.css': 'empty', '.svg': 'dataurl' }, external: ['react', 'lucide-react'],
  });
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, loaded, loaded.exports);
  const { SettingsCenter, LocaleProvider } = loaded.exports;
  const root = makeTmpDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = new ConfigStore(join(root, 'data'), root).get();
  config.engines.codex.connectionMode = 'local';
  const render = (activeAgent = 'codex') => renderToStaticMarkup(createElement(LocaleProvider, null, createElement(SettingsCenter, {
    config: { ...config, defaults: { ...config.defaults, activeAgent } },
    initialTab: 'engines', theme: 'light', engines: [], approvalAudit: [], approvalRules: [],
  })));
  for (const mode of ['resume', 'ephemeral', undefined]) {
    config.engines.codex.localSessionMode = mode;
    const html = render();
    const radios = html.match(/<input [^>]*type="radio"[^>]*value="(?:resume|ephemeral)"[^>]*>/g);
    assert.equal(radios?.length, 2);
    const checked = radios.filter(radio => /\bchecked=/.test(radio));
    assert.equal(checked.length, 1);
    assert.ok(checked[0].includes(`value="${mode ?? 'ephemeral'}"`));
    assert.match(html, /Codex 历史/);
    assert.match(html, /有限的上下文/);
  }
  assert.doesNotMatch(render('anti'), /value="(?:resume|ephemeral)"/);
  config.engines.codex.connectionMode = 'isolated';
  assert.doesNotMatch(render(), /value="(?:resume|ephemeral)"/);
});
