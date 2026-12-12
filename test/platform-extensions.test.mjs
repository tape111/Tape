import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BotBridge,
  ConfigStore,
  EngineManager,
  ExtensionsManager,
  engineProfileEnv,
  engineProfilePath,
  listOpenCodeSessions,
  readOpenCodeHistory,
  SchedulerService,
  chunkTelegramText,
  computeFeishuSignature,
  computeNextCronRun,
  matchesCron,
  sanitizeConfigForDiagnostics,
} from '../dist-electron/core.mjs';

test('managed profiles replace inherited vendor storage for every engine and installation', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tape-runtime-profiles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inherited = {
    CODEX_HOME: 'external-codex', AGY_HOME: 'external-anti', DSH_HOME: 'external-dsh',
    OPENCODE_DB: 'external-db', CLAUDE_CONFIG_DIR: 'external-claude',
    USERPROFILE: 'original-user', XDG_DATA_HOME: 'original-xdg', LOCALAPPDATA: 'original-local',
    OPENAI_API_KEY: 'fixture-openai', ANTHROPIC_API_KEY: 'fixture-anthropic', DEEPSEEK_API_KEY: 'fixture-deepseek',
    GEMINI_API_KEY: 'fixture-gemini', OTHER_CREDENTIAL: 'fixture-unknown', NETWORK_SETTING: 'fixture-unknown-env',
    NODE_OPTIONS: '--fake-option', PATH: 'fixture-path', HTTPS_PROXY: 'http://proxy.example',
  };
  const agents = ['codex', 'anti', 'dsh', 'opencode', 'claude'];
  for (const installation of ['new-install', 'other-install']) {
    const data = join(root, installation);
    for (const agent of agents) {
      const profile = engineProfilePath(data, agent);
      const env = engineProfileEnv(data, agent, inherited);
      assert.equal(env.HOME, join(profile, 'home'));
      assert.equal(env.USERPROFILE, env.HOME);
      assert.equal(env.XDG_DATA_HOME, join(profile, 'data'));
      assert.ok(Object.values(env).every((value) => !/^external-|^original-/.test(value)));
      const ownCredential = { codex: 'OPENAI_API_KEY', claude: 'ANTHROPIC_API_KEY', dsh: 'DEEPSEEK_API_KEY', anti: 'GEMINI_API_KEY' }[agent];
      for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'GEMINI_API_KEY', 'OTHER_CREDENTIAL', 'NODE_OPTIONS']) {
        assert.equal(env[key], key === ownCredential ? inherited[key] : undefined);
      }
      assert.equal(env.PATH, inherited.PATH);
      assert.equal(env.HTTPS_PROXY, inherited.HTTPS_PROXY);
      assert.equal(env.TEMP, join(profile, 'tmp'));
      if (agent === 'codex') assert.equal(env.CODEX_HOME, profile);
      if (agent === 'anti') assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
      if (agent === 'dsh') assert.equal(env.DSH_HOME, profile);
      if (agent === 'opencode') assert.equal(env.OPENCODE_DB, join(profile, 'data', 'opencode', 'opencode.db'));
      if (agent === 'claude') assert.equal(env.CLAUDE_CONFIG_DIR, profile);
    }
    assert.equal(new Set(agents.map((agent) => engineProfilePath(data, agent))).size, agents.length);
    const opencode = engineProfileEnv(data, 'opencode', inherited, ['anthropic_api_key', 'NODE_OPTIONS', 'USERPROFILE']);
    assert.equal(opencode.ANTHROPIC_API_KEY, inherited.ANTHROPIC_API_KEY);
    assert.equal(opencode.OPENAI_API_KEY, undefined);
    assert.equal(opencode.NODE_OPTIONS, undefined);
    assert.notEqual(opencode.USERPROFILE, inherited.USERPROFILE);
  }
});

test('desktop workspace memory migrates legacy data and creates no repository files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tape-workspace-memory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'profile');
  const oldWorkspace = join(root, 'legacy-repository');
  const newWorkspace = join(root, 'clean-repository');
  mkdirSync(join(oldWorkspace, '.tape'), { recursive: true });
  mkdirSync(newWorkspace);
  const legacy = join(oldWorkspace, '.tape', 'memory.md');
  writeFileSync(legacy, '# Tape Workspace Memory\n\n- [x] Keep integration checks repeatable.\n');
  const manager = new EngineManager({ appRoot: root, dataDir, disableBackgroundServices: true });
  const original = readFileSync(legacy, 'utf8');
  const migrated = manager.getWorkspaceMemory(oldWorkspace);
  assert.match(migrated.entries[0].text, /repeatable/);
  assert.ok(migrated.tapeMemoryPath.startsWith(join(dataDir, 'workspace-memory')));
  manager.deleteWorkspaceMemoryEntry(oldWorkspace, migrated.entries[0].id);
  assert.deepEqual(manager.getWorkspaceMemory(oldWorkspace).entries, []);
  assert.equal(readFileSync(legacy, 'utf8'), original);
  const written = manager.saveWorkspaceMemoryEntry(newWorkspace, { text: 'Keep this repository free of app state.' });
  assert.equal(written.entries.length, 1);
  assert.notEqual(written.tapeMemoryPath, migrated.tapeMemoryPath);
  assert.deepEqual(readdirSync(newWorkspace), []);
});

test('OpenCode import includes committed WAL frames and archives without changing native DB, WAL or SHM', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tape-opencode-history-'));
  const file = join(root, 'native.db');
  const previous = process.env.OPENCODE_DB;
  process.env.OPENCODE_DB = file;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_DB;
    else process.env.OPENCODE_DB = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const db = new DatabaseSync(file);
  t.after(() => { if (db.isOpen) db.close(); });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE session_v2(id, title, directory, time_updated, time_archived);
    CREATE TABLE session_message(id, session_id, type, seq, time_created, data);
    CREATE TABLE session_part(message_id, session_id, ordinal, type, data);
    CREATE TABLE credentials(content);
    INSERT INTO session_v2 VALUES ('ses_fixture', 'Source chat', NULL, 1, NULL);
    INSERT INTO credentials VALUES ('not a transcript');
    INSERT INTO session_message VALUES ('u', 'ses_fixture', 'user', 1, 1, '{"text":"old question"}');
    INSERT INTO session_message VALUES ('a', 'ses_fixture', 'assistant', 2, 2, '{}');
    INSERT INTO session_part VALUES ('a', 'ses_fixture', 0, 'reasoning', '{"text":"private reasoning"}');
    INSERT INTO session_part VALUES ('a', 'ses_fixture', 1, 'text', '{"text":"old answer"}');
    PRAGMA wal_checkpoint(TRUNCATE);
  `);
  db.exec(`
    INSERT INTO session_v2 VALUES ('ses_archived', 'Archived chat', NULL, 2, 2);
    INSERT INTO session_message VALUES ('tail', 'ses_fixture', 'user', 3, 3, '{"text":"committed in WAL"}');
  `);
  const files = readdirSync(root);
  const before = files.map((name) => readFileSync(join(root, name)));
  try {
    assert.deepEqual((await listOpenCodeSessions()).map(({ id, title, archived }) => [id, title, archived]),
      [['ses_archived', 'Archived chat', true], ['ses_fixture', 'Source chat', undefined]]);
    assert.deepEqual((await readOpenCodeHistory('ses_fixture')).map(({ role, text }) => [role, text]),
      [['user', 'old question'], ['assistant', 'old answer'], ['user', 'committed in WAL']]);
    await assert.rejects(readOpenCodeHistory('missing'), /not found/);
    assert.deepEqual(files.map((name) => readFileSync(join(root, name))), before);
  } finally { db.close(); }
  assert.ok(files.some((name) => name.endsWith('-wal')));
});

function tempDir(t, prefix = 'tape-platform-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function minimalConfig(dir, bots = {}) {
  return {
    defaultWorkspace: dir,
    recentWorkspaces: [dir],
    notificationsEnabled: true,
    ui: { workbenchDock: 'right', autoOpenTracks: true, defaultExternalImportMode: 'native', minimizeToTray: true },
    bots,
    engines: {
      anti: { exePath: '', defaultModel: '', defaultEffort: '', defaultMode: 'auto', sandbox: false, maxConcurrent: 2, timeoutMs: 1000 },
      codex: { exePath: '', autoDiscover: true, defaultModel: '', defaultSandbox: 'read-only', maxConcurrent: 1, timeoutMs: 1000 },
      dsh: { exePath: '', cliPath: '', profile: 'headless', patchPath: '', apiKey: '', maxConcurrent: 5, timeoutMs: 1000 },
    },
  };
}

test('cron matcher supports wildcards, ranges, lists, steps and Sunday alias 7', () => {
  const at = (day, hour, minute) => new Date(2026, 0, day, hour, minute, 0, 0);

  assert.equal(matchesCron('*/5 * * * *', at(1, 10, 10)), true);
  assert.equal(matchesCron('*/5 * * * *', at(1, 10, 7)), false);
  assert.equal(matchesCron('5,10-12 * * * *', at(1, 10, 11)), true);
  assert.equal(matchesCron('5,10-12 * * * *', at(1, 10, 13)), false);
  assert.equal(matchesCron('30 14 1 * *', at(1, 14, 30)), true);
  assert.equal(matchesCron('30 14 1 * *', at(2, 14, 30)), false);

  // 2026-01-04 is a Sunday.
  assert.equal(at(4, 9, 0).getDay(), 0);
  assert.equal(matchesCron('0 9 * * 7', at(4, 9, 0)), true);
  assert.equal(matchesCron('0 9 * * 0', at(4, 9, 0)), true);
  assert.equal(matchesCron('0 9 * * 1-5', at(2, 9, 0)), true);
  assert.equal(matchesCron('0 9 * * 1-5', at(3, 9, 0)), false);

  assert.equal(matchesCron('not a cron', at(1, 9, 0)), false);
  assert.equal(matchesCron('* * * *', at(1, 9, 0)), false);
  assert.equal(computeNextCronRun('invalid'), undefined);
});

test('computeNextCronRun scans to the next matching minute/weekday', () => {
  const from = new Date(2026, 0, 2, 10, 0, 0, 0);
  const monday = new Date(2026, 0, 5, 9, 0, 0, 0).toISOString();
  assert.equal(computeNextCronRun('0 9 * * 1-5', from), monday);

  const nextMinute = new Date(2026, 0, 2, 10, 1, 0, 0).toISOString();
  assert.equal(computeNextCronRun('* * * * *', from), nextMinute);

  const everyFive = new Date(2026, 0, 2, 10, 5, 0, 0).toISOString();
  assert.equal(computeNextCronRun('*/5 * * * *', from), everyFive);
});

test('SchedulerService persists CRUD, honors runNow, and disables once tasks after firing', async (t) => {
  const dir = tempDir(t, 'tape-scheduler-');
  const triggered = [];
  const service = new SchedulerService(dir, {
    onTrigger: async (task) => {
      triggered.push(task.id);
      return { sessionId: `session-${triggered.length}` };
    },
  });

  const saved = service.save({
    name: 'Every minute',
    enabled: true,
    kind: 'interval',
    intervalMinutes: 5,
    workspacePath: dir,
    mode: 'direct',
    agent: 'dsh',
    approvalMode: 'ask',
    prompt: 'check the build',
  });
  assert.ok(saved.id);
  assert.equal(saved.runCount, 0);
  assert.ok(saved.nextRunAt);

  const updated = service.save({ ...saved, id: saved.id, name: 'Renamed' });
  assert.equal(updated.name, 'Renamed');
  assert.equal(updated.runCount, 0);
  assert.equal(service.list().length, 1);

  const toggledOff = service.toggle(saved.id, false);
  assert.equal(toggledOff.enabled, false);
  assert.equal(toggledOff.nextRunAt, undefined);
  const toggledOn = service.toggle(saved.id, true);
  assert.equal(toggledOn.enabled, true);
  assert.ok(toggledOn.nextRunAt);

  const run = await service.runNow(saved.id);
  assert.equal(run.ok, true);
  assert.equal(run.sessionId, 'session-1');
  const afterRun = service.list()[0];
  assert.equal(afterRun.lastStatus, 'completed');
  assert.equal(afterRun.runCount, 1);
  assert.equal(afterRun.sessionId, 'session-1');

  const reopened = new SchedulerService(dir, { onTrigger: async () => ({}) });
  assert.equal(reopened.list().length, 1);
  assert.equal(reopened.list()[0].name, 'Renamed');

  const once = reopened.save({
    name: 'Once',
    enabled: true,
    kind: 'once',
    runAt: new Date(Date.now() - 1000).toISOString(),
    workspacePath: dir,
    mode: 'direct',
    agent: 'anti',
    approvalMode: 'ask',
    prompt: 'run once',
  });
  assert.ok(once.nextRunAt);
  reopened.start(250);
  await delay(700);
  reopened.stop();
  const fired = reopened.list().find((task) => task.id === once.id);
  assert.equal(fired.enabled, false, 'once task must auto-disable after firing');
  assert.equal(fired.lastStatus, 'completed');
  assert.equal(fired.runCount, 1);

  assert.equal(reopened.delete(once.id), true);
  assert.equal(reopened.delete(once.id), false);
  assert.equal(reopened.list().length, 1);
});

test('BotBridge sends Feishu HMAC payloads, Telegram approvals and routes chat commands', async (t) => {
  const dir = tempDir(t, 'tape-bot-');
  const calls = { fetch: [], sent: [], engine: [], resolve: [] };
  const config = minimalConfig(dir, {
    telegram: {
      enabled: true,
      botToken: 'token-123',
      allowedChatIds: ['42'],
      defaultWorkspace: dir,
      defaultAgent: 'dsh',
      approvalMode: 'ask',
    },
    feishu: {
      enabled: true,
      webhookUrl: 'https://feishu.example/hook',
      secret: 'secret-abc',
      notifyOnComplete: true,
      notifyOnApproval: true,
      notifyOnSchedule: true,
    },
    genericWebhook: {
      enabled: true,
      url: 'https://generic.example/hook',
      notifyOnComplete: true,
      notifyOnApproval: true,
      notifyOnSchedule: true,
    },
  });

  let updatesCalls = 0;
  const owner = { chat: { id: 42, type: 'private' }, from: { id: 42 } };
  const pending = new Set();
  const session = {
    id: 'sess-1',
    title: 'Telegram',
    workspacePath: dir,
    activeAgent: 'dsh',
    engineSessions: {},
    messages: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const engineManager = {
    createSession: () => ({ ...session }),
    sendMessage: (options) => {
      calls.engine.push({ kind: 'message', options });
      return { session: { ...session }, jobId: 'job-1', messageId: 'msg-1' };
    },
    sendLeadTask: (options) => {
      calls.engine.push({ kind: 'lead', options });
      return { session: { ...session }, messageId: 'msg-1', runId: 'run-1' };
    },
    getSession: () => ({
      ...session,
      messages: [
        {
          id: 'msg-1',
          role: 'assistant',
          agent: 'dsh',
          text: 'hello from engine',
          status: 'completed',
          createdAt: new Date().toISOString(),
        },
      ],
    }),
    getEngineStatuses: () => [
      { agent: 'anti', state: 'idle', activeJobs: 0, queuedJobs: 0, configured: true, detectedPath: '', todayCalls: 0, todayInputTokens: 0, todayOutputTokens: 0, todayCachedTokens: 0, todayDurationMs: 0 },
      { agent: 'codex', state: 'running', activeJobs: 1, queuedJobs: 0, configured: true, detectedPath: '', todayCalls: 0, todayInputTokens: 0, todayOutputTokens: 0, todayCachedTokens: 0, todayDurationMs: 0 },
      { agent: 'dsh', state: 'idle', activeJobs: 0, queuedJobs: 0, configured: true, detectedPath: '', todayCalls: 0, todayInputTokens: 0, todayOutputTokens: 0, todayCachedTokens: 0, todayDurationMs: 0 },
    ],
    approvalBroker: {
      listPendingApprovals: () => [...pending].map((id) => ({ id })),
      resolve: (id, decision, _note, _options, actor) => {
        if (!pending.delete(id)) return { ok: false };
        calls.resolve.push([id, decision, actor]);
        return { ok: true };
      },
    },
  };

  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.fetch.push({ url: target, init });
    if (target.includes('getMe')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { username: 'tape_bot' } }) };
    }
    if (target.includes('getUpdates')) {
      await delay(25);
      updatesCalls += 1;
      const result = updatesCalls === 1
        ? [{ update_id: 10, message: { ...owner, text: '/status' } }]
        : [];
      return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
    }
    if (target.includes('sendMessage')) {
      calls.sent.push(JSON.parse(init.body || '{}'));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (target.includes('feishu.example') || target.includes('generic.example')) {
      calls.sent.push(JSON.parse(init.body || '{}'));
      return { ok: true, status: 200, json: async () => ({ code: 0 }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const bridge = new BotBridge({
    getConfig: () => config,
    engineManager,
    onStatusChange: () => {},
  });
  t.after(() => bridge.stop());

  await bridge.start();
  await delay(250);
  assert.equal(bridge.getStatus().telegram.state, 'connected');
  assert.ok(calls.sent.some((payload) => typeof payload.text === 'string' && payload.text.includes('Tape 引擎状态')));

  const notify = async (id, sessionId) => bridge.handleHubEvent({
    type: 'approval_requested',
    ts: new Date().toISOString(),
    payload: {
      request: {
        id,
        sessionId,
        agent: 'dsh',
        kind: 'workspace_write',
        risk: 'low',
        title: 'Write file',
        summary: 'Touch src',
        workspacePath: dir,
        ruleKey: 'write',
        ruleLabel: 'Write',
        details: { fileChanges: [{ path: 'src/a.ts', before: 'const x = 1;', after: 'const x = 2;' }] },
        createdAt: new Date().toISOString(),
      },
    },
  });
  await notify('external-req', 'external-session');
  assert.equal(calls.sent.some((payload) => payload.reply_markup?.inline_keyboard), false);
  await bridge.handleTelegramUpdate({ update_id: 11, message: { ...owner, text: 'hello' } });
  pending.add('req-1');
  await notify('req-1', 'sess-1');
  const approvalMessage = calls.sent.find((payload) => payload.reply_markup?.inline_keyboard);
  assert.ok(approvalMessage, 'telegram approval message was not sent');
  assert.equal(approvalMessage.chat_id, '42');
  assert.match(approvalMessage.reply_markup.inline_keyboard[0][0].callback_data, /^approve:req-1$/);

  const feishuPayload = calls.sent.find((payload) => payload.msg_type === 'text' && payload.sign);
  assert.ok(feishuPayload, 'feishu signed payload was not sent');
  assert.match(feishuPayload.timestamp, /^\d+$/);
  assert.equal(
    feishuPayload.sign,
    computeFeishuSignature(feishuPayload.timestamp, 'secret-abc'),
  );
  assert.ok(calls.sent.some((payload) => payload.event === 'approval_requested'));

  const sentMessage = calls.engine.find((entry) => entry.kind === 'message');
  assert.ok(sentMessage);
  assert.equal(sentMessage.options.agent, 'dsh');
  assert.equal(sentMessage.options.prompt, 'hello');
  assert.ok(calls.sent.some((payload) => payload.text === 'hello from engine'));

  await bridge.handleTelegramUpdate({ update_id: 12, message: { ...owner, text: '/approve external-req' } });
  await bridge.handleTelegramUpdate({ update_id: 13, callback_query: { id: 'foreign', data: 'approve:req-1', from: { id: 99 }, message: owner } });
  assert.equal(calls.resolve.length, 0);
  await bridge.handleTelegramUpdate({ update_id: 14, callback_query: { id: 'owner', data: 'approve:req-1', from: owner.from, message: owner } });
  assert.deepEqual(calls.resolve.at(-1), ['req-1', 'allow_once', { channel: 'telegram', userId: '42', chatId: '42' }]);

  pending.add('req-2');
  await notify('req-2', 'sess-1');
  await bridge.handleTelegramUpdate({ update_id: 15, message: { ...owner, text: '/deny req-2' } });
  assert.equal(calls.resolve.at(-1)?.[1], 'deny');
  await bridge.handleTelegramUpdate({ update_id: 16, message: { ...owner, text: '/lead ship it' } });
  const leadCall = calls.engine.find((entry) => entry.kind === 'lead');
  assert.ok(leadCall);
  assert.equal(leadCall.options.prompt, 'ship it');

  const beforeRejected = calls.engine.length;
  await bridge.handleTelegramUpdate({ update_id: 17, message: { chat: { id: 99, type: 'private' }, from: { id: 99 }, text: 'spam' } });
  assert.equal(calls.engine.length, beforeRejected, 'disallowed chat must be ignored');

  const feishuTest = await bridge.testConnection('feishu');
  assert.equal(feishuTest.ok, true);

  assert.deepEqual(chunkTelegramText('a'.repeat(4000)).map((chunk) => chunk.length), [3800, 200]);
});

test('ExtensionsManager imports skills/plugins, compiles the shared index, and syncs MCP to all engines', async (t) => {
  const home = tempDir(t, 'tape-home-');
  const dataDir = tempDir(t, 'tape-data-');
  const previousHome = process.env.TAPE_USER_HOME;
  process.env.TAPE_USER_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.TAPE_USER_HOME;
    else process.env.TAPE_USER_HOME = previousHome;
  });

  const manager = new ExtensionsManager();
  assert.equal(manager.skillsDir, join(home, '.tape', 'skills'));

  const skillSrc = join(home, 'skill-src');
  mkdirSync(skillSrc, { recursive: true });
  writeFileSync(
    join(skillSrc, 'SKILL.md'),
    '---\nname: Shared Skill\ndescription: shared description\n---\n# Body\n',
    'utf8',
  );
  const skill = manager.importSkillFromFolder(skillSrc);
  assert.equal(skill.name, 'Shared Skill');
  assert.equal(skill.description, 'shared description');
  assert.equal(skill.source, 'tape');
  assert.ok(existsSync(skill.filePath));
  assert.ok(manager.listExtensions().skills.some((entry) => entry.id === skill.id));

  const index = manager.compileEnabledSkillsIndex();
  assert.match(index, /\[Tape 共享技能\]/);
  assert.match(index, /Shared Skill/);
  assert.match(index, /shared description/);

  assert.equal(manager.toggleSkill(skill.id, false).enabled, false);
  assert.equal(manager.compileEnabledSkillsIndex(), '');
  assert.equal(manager.toggleSkill(skill.id, true).enabled, true);

  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => '---\nname: URL Skill\ndescription: from url\n---\nbody\n',
  });
  const urlSkill = await manager.importSkillFromUrl('https://example.com/url-skill.md');
  assert.equal(urlSkill.name, 'URL Skill');
  assert.ok(existsSync(join(home, '.tape', 'skills', 'URL-Skill', 'SKILL.md')));

  const imported = manager.importMcpJson(
    JSON.stringify({
      mcpServers: {
        demo: { command: 'node', args: ['server.js'], env: { TOKEN: 'x' } },
        web: { url: 'https://mcp.example.com/sse', headers: { Authorization: 'Bearer x' } },
      },
    }),
  );
  assert.equal(imported.length, 2);
  assert.equal(imported.find((server) => server.id === 'demo').transport, 'stdio');
  assert.equal(imported.find((server) => server.id === 'web').transport, 'http');
  assert.equal(manager.listExtensions().mcpServers.length, 2);

  const stdioTest = await manager.testMcpServer('demo');
  assert.equal(stdioTest.ok, true);

  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(
    join(home, '.codex', 'config.toml'),
    '# user config\nmodel = "gpt-5"\n',
    'utf8',
  );
  mkdirSync(join(home, '.gemini', 'antigravity'), { recursive: true });
  writeFileSync(
    join(home, '.gemini', 'antigravity', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { userServer: { command: 'user-cmd' } }, otherSetting: true }),
    'utf8',
  );
  const nativeCodex = join(home, '.codex', 'config.toml');
  const nativeAnti = join(home, '.gemini', 'antigravity', 'mcp_config.json');
  const privateCodex = join(dataDir, 'engine-profiles', 'codex', 'config.toml');
  const privateAnti = join(dataDir, 'engine-profiles', 'anti', 'home', '.gemini', 'config', 'mcp_config.json');
  const nativeCodexBefore = readFileSync(nativeCodex, 'utf8');
  const nativeAntiBefore = readFileSync(nativeAnti, 'utf8');

  const firstSync = await manager.syncMcpToEngines(dataDir);
  assert.equal(firstSync.ok, true);
  assert.deepEqual([...firstSync.synced].sort(), ['anti', 'codex', 'dsh']);

  const codexText = readFileSync(privateCodex, 'utf8');
  assert.match(codexText, /# BEGIN TAPE MANAGED MCP/);
  assert.match(codexText, /# END TAPE MANAGED MCP/);
  assert.doesNotMatch(codexText, /model = "gpt-5"/);
  assert.match(codexText, /\[mcp_servers\.demo\]/);
  assert.match(codexText, /command = "node"/);
  assert.equal((codexText.match(/# BEGIN TAPE MANAGED MCP/g) ?? []).length, 1);

  const antiConfig = JSON.parse(
    readFileSync(privateAnti, 'utf8'),
  );
  assert.equal(antiConfig.otherSetting, undefined);
  assert.equal(antiConfig.mcpServers.userServer, undefined);
  assert.equal(antiConfig.mcpServers.demo.command, 'node');
  assert.equal(antiConfig.mcpServers.web.url, 'https://mcp.example.com/sse');

  const yml = readFileSync(join(dataDir, 'patches', 'tape-mcp-overlay.yml'), 'utf8');
  assert.match(yml, /mcp_servers:/);
  assert.match(yml, /demo:/);
  assert.match(yml, /url: "https:\/\/mcp\.example\.com\/sse"/);

  await manager.syncMcpToEngines(dataDir);
  const secondCodexText = readFileSync(privateCodex, 'utf8');
  assert.equal((secondCodexText.match(/# BEGIN TAPE MANAGED MCP/g) ?? []).length, 1);

  manager.toggleMcpServer('demo', false);
  await manager.syncMcpToEngines(dataDir);
  const antiAfterToggle = JSON.parse(
    readFileSync(privateAnti, 'utf8'),
  );
  assert.equal(antiAfterToggle.mcpServers.demo, undefined);
  assert.equal(antiAfterToggle.mcpServers.userServer, undefined);
  assert.equal(readFileSync(nativeCodex, 'utf8'), nativeCodexBefore);
  assert.equal(readFileSync(nativeAnti, 'utf8'), nativeAntiBefore);

  const pluginSrc = join(home, 'plugin-src');
  mkdirSync(pluginSrc, { recursive: true });
  writeFileSync(
    join(pluginSrc, 'manifest.json'),
    JSON.stringify({
      id: 'demo-plugin',
      name: 'Demo Plugin',
      version: '1.0.0',
      description: 'plugin description',
      commands: [{ id: 'hello', title: 'Say hello', prompt: 'hello', mode: 'direct', agent: 'dsh' }],
      scheduleTemplates: [{ name: 'daily', cron: '0 9 * * *', prompt: 'daily prompt' }],
    }),
    'utf8',
  );
  const plugin = manager.importPluginFromFolder(pluginSrc);
  assert.equal(plugin.id, 'demo-plugin');
  assert.equal(plugin.commands[0].id, 'hello');
  assert.equal(plugin.scheduleTemplates[0].cron, '0 9 * * *');
  assert.ok(manager.listExtensions().plugins.some((entry) => entry.id === 'demo-plugin'));
  assert.equal(manager.togglePlugin('demo-plugin', false).enabled, false);
  assert.equal(manager.deletePlugin('demo-plugin'), true);
  assert.equal(manager.listExtensions().plugins.length, 0);

  assert.equal(manager.deleteSkill(skill.id), true);
  assert.equal(existsSync(skill.dirPath), false);
  assert.equal(manager.deleteSkill(skill.id), false);
});

test('ConfigStore encrypts bot credentials, normalizes defaults and masks diagnostics', (t) => {
  const dataDir = tempDir(t, 'tape-cfg-data-');
  const appRoot = tempDir(t, 'tape-cfg-root-');
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer) => buffer.toString('utf8').replace(/^enc:/, ''),
  };

  const store = new ConfigStore(dataDir, appRoot, cipher);
  const initial = store.get();
  assert.equal(initial.ui.minimizeToTray, true);
  assert.equal(initial.ui.autoCollapseActions, true);
  assert.equal(initial.bots.telegram.enabled, false);
  assert.deepEqual(initial.bots.telegram.allowedChatIds, []);
  assert.equal(initial.bots.feishu.enabled, false);
  assert.equal(initial.bots.genericWebhook.enabled, false);

  const saved = store.save({
    ...initial,
    ui: { ...initial.ui, minimizeToTray: false, autoCollapseActions: false },
    bots: {
      telegram: {
        enabled: true,
        botToken: 'tg-secret-token',
        allowedChatIds: ['42', ' 42 ', ''],
        defaultWorkspace: appRoot,
        defaultAgent: 'dsh',
        approvalMode: 'ai-auto',
      },
      feishu: {
        enabled: true,
        webhookUrl: 'https://feishu.example/hook',
        secret: 'feishu-secret',
        notifyOnComplete: true,
        notifyOnApproval: false,
        notifyOnSchedule: true,
      },
      genericWebhook: { enabled: false, url: 'https://example.test/hook/private-token', notifyOnComplete: false, notifyOnApproval: false, notifyOnSchedule: false },
    },
  });
  assert.equal(saved.bots.telegram.botToken, 'tg-secret-token');
  assert.deepEqual(saved.bots.telegram.allowedChatIds, ['42']);
  assert.equal(saved.ui.minimizeToTray, false);
  assert.equal(saved.ui.autoCollapseActions, false);

  const disk = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
  assert.match(disk.bots.telegram.botToken, /^enc:v1:/);
  assert.match(disk.bots.feishu.secret, /^enc:v1:/);
  assert.ok(!JSON.stringify(disk).includes('tg-secret-token'));
  assert.ok(!JSON.stringify(disk).includes('feishu-secret'));

  const sanitized = sanitizeConfigForDiagnostics(saved);
  assert.equal(sanitized.bots.telegram.botToken, '***CONFIGURED***');
  assert.equal(sanitized.bots.feishu.secret, '***CONFIGURED***');
  assert.equal(sanitized.bots.feishu.webhookUrl, '***CONFIGURED***');
  assert.equal(sanitized.bots.genericWebhook.url, '***CONFIGURED***');
  assert.equal(sanitized.engines.dsh.apiKey, '');

  const reopened = new ConfigStore(dataDir, appRoot, cipher);
  assert.equal(reopened.get().bots.telegram.botToken, 'tg-secret-token');
  assert.equal(reopened.get().bots.feishu.secret, 'feishu-secret');
  assert.equal(reopened.get().ui.minimizeToTray, false);
  assert.equal(reopened.get().bots.feishu.notifyOnApproval, false);
});

test('EngineManager disables background services when requested and exposes platform APIs', (t) => {
  const dataDir = tempDir(t, 'tape-mgr-data-');
  const appRoot = tempDir(t, 'tape-mgr-root-');
  const manager = new EngineManager({
    appRoot,
    dataDir,
    disableBackgroundServices: true,
    logToFile: false,
  });
  t.after(() => manager.shutdown('test cleanup'));

  assert.equal(manager.schedulerService.isRunning(), false);
  assert.equal(manager.botBridge.isPolling(), false);
  assert.equal(manager.getBotStatus().telegram.state, 'stopped');
  assert.deepEqual(manager.listSchedules(), []);

  const task = manager.saveSchedule({
    name: 'IPC visible',
    enabled: true,
    kind: 'interval',
    intervalMinutes: 10,
    workspacePath: appRoot,
    mode: 'direct',
    agent: 'anti',
    approvalMode: 'ask',
    prompt: 'ping',
  });
  assert.equal(manager.listSchedules().length, 1);
  assert.equal(manager.toggleSchedule(task.id, false).enabled, false);
  assert.equal(manager.deleteSchedule(task.id).ok, true);
  assert.equal(manager.getExtensions(appRoot).skillsDir.endsWith('.tape/skills') || manager.getExtensions(appRoot).skillsDir.endsWith('.tape\\skills'), true);
});
