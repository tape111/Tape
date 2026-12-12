import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = mkdtempSync(join(tmpdir(), 'agent-hub-run-store-build-'));
const require = createRequire(import.meta.url);

after(() => {
  rmSync(buildDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function loadRunStore() {
  // Prefer the shared core bundle once the Lead wires the export. Until then,
  // transpile just this module into a temp directory so the test stays
  // runnable without touching src/core/index.ts (owned by parallel tasks).
  try {
    const core = await import(
      pathToFileURL(join(projectRoot, 'dist-electron', 'core.mjs')).href
    );
    if (typeof core.RunStore === 'function') return core.RunStore;
  } catch {
    // Fall through to the source transpile.
  }

  const typescript = require('typescript');
  const outDir = join(buildDir, 'compiled');
  mkdirSync(outDir, { recursive: true });

  const compile = (name) => {
    const source = readFileSync(join(projectRoot, 'src', 'core', `${name}.ts`), 'utf8');
    const output = typescript.transpileModule(source, {
      compilerOptions: {
        module: typescript.ModuleKind.CommonJS,
        target: typescript.ScriptTarget.ES2022,
        esModuleInterop: true,
        isolatedModules: true,
      },
      fileName: `${name}.ts`,
    }).outputText;
    const file = join(outDir, `${name}.js`);
    writeFileSync(file, output, 'utf8');
    return file;
  };

  compile('fsjson');
  const module = require(compile('run-store'));
  if (typeof module.RunStore !== 'function') {
    throw new Error('run-store.ts did not export RunStore');
  }
  return module.RunStore;
}

const RunStore = await loadRunStore();

function makeDataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-hub-runs-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return dir;
}

function readIndex(dataDir) {
  const raw = JSON.parse(readFileSync(join(dataDir, 'runs', 'index.json'), 'utf8'));
  return Array.isArray(raw) ? raw : raw.runs;
}

function historySessions() {
  const createdAt = '2026-03-01T09:00:00.000Z';
  const leadFinishedAt = '2026-03-01T09:05:00.000Z';
  return [
    {
      id: 's1',
      title: 'Run history',
      workspacePath: 'D:\\work',
      activeAgent: 'anti',
      engineSessions: {},
      createdAt,
      updatedAt: '2026-03-01T09:10:00.000Z',
      messages: [
        {
          id: 'msg-u1',
          role: 'user',
          agent: 'anti',
          text: 'Investigate and synthesize',
          createdAt,
        },
        {
          id: 'msg-lead',
          role: 'assistant',
          agent: 'anti',
          mode: 'lead',
          status: 'completed',
          text: 'Lead result',
          leadRound: 2,
          leadMaxRounds: 2,
          leadMaxDelegations: 4,
          subtasks: [
            {
              id: 'st-1',
              round: 1,
              agent: 'dsh',
              kind: 'task',
              title: 'Inspect parser',
              prompt: 'Inspect it.',
              status: 'completed',
              text: 'done',
              createdAt,
              finishedAt: leadFinishedAt,
            },
            {
              id: 'st-2',
              round: 1,
              agent: 'codex',
              kind: 'review',
              title: 'Review parser',
              prompt: 'Review it.',
              status: 'running',
              text: '',
              createdAt,
            },
          ],
          createdAt,
          finishedAt: leadFinishedAt,
          durationMs: 300_000,
        },
        {
          id: 'msg-council',
          role: 'assistant',
          agent: 'anti',
          mode: 'council',
          status: 'running',
          text: '',
          councilRound: 1,
          councilMaxRounds: 3,
          councilParticipants: ['anti', 'codex', 'dsh'],
          councilChair: 'anti',
          councilPhase: 'proposing',
          councilEntries: [
            {
              id: 'ce-1',
              round: 1,
              phase: 'propose',
              agent: 'anti',
              stance: 'propose',
              status: 'completed',
              text: 'proposal',
              createdAt,
            },
            {
              id: 'ce-2',
              round: 1,
              phase: 'propose',
              agent: 'codex',
              stance: 'propose',
              status: 'running',
              text: '',
              createdAt,
            },
            {
              id: 'ce-3',
              round: 1,
              phase: 'propose',
              agent: 'dsh',
              stance: 'propose',
              status: 'completed',
              text: 'proposal',
              createdAt,
            },
          ],
          createdAt,
        },
        {
          id: 'msg-direct',
          role: 'assistant',
          agent: 'dsh',
          mode: 'direct',
          status: 'completed',
          text: 'Direct answer',
          createdAt,
        },
      ],
    },
  ];
}

test('RunStore create/get/update/listBySession/listRecent', (t) => {
  const dataDir = makeDataDir(t);
  const store = new RunStore(dataDir);

  const lead = store.create({
    sessionId: 's1',
    messageId: 'm-lead',
    kind: 'lead',
    primaryAgent: 'anti',
    expectedAgents: ['dsh', 'codex'],
    round: 1,
    maxRounds: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T03:00:00.000Z',
  });
  assert.match(lead.runId, /^run-lead-/);
  assert.equal(lead.status, 'running');
  assert.equal(lead.trackCount, 2);
  assert.equal(lead.activeTrackCount, 2);

  const council = store.create({
    sessionId: 's1',
    messageId: 'm-council',
    kind: 'council',
    primaryAgent: 'anti',
    participants: ['anti', 'codex', 'dsh'],
    chairAgent: 'anti',
    round: 1,
    maxRounds: 3,
    createdAt: '2026-01-01T01:00:00.000Z',
    updatedAt: '2026-01-01T02:00:00.000Z',
  });
  assert.equal(council.trackCount, 3);
  assert.equal(council.activeTrackCount, 3);
  assert.deepEqual(council.participants, ['anti', 'codex', 'dsh']);
  assert.equal(council.chairAgent, 'anti');

  const direct = store.create({
    sessionId: 's2',
    messageId: 'm-direct',
    kind: 'direct',
    primaryAgent: 'dsh',
    createdAt: '2026-01-01T02:00:00.000Z',
    updatedAt: '2026-01-01T01:00:00.000Z',
  });
  assert.equal(direct.trackCount, 1);
  assert.equal(direct.activeTrackCount, 1);

  const fetched = store.get(lead.runId);
  assert.deepEqual(fetched, lead);
  assert.notEqual(fetched, lead, 'get returns a defensive copy');
  assert.equal(store.get('run-missing'), null);

  assert.deepEqual(
    store.listBySession('s1').map((record) => record.runId),
    [council.runId, lead.runId],
  );
  assert.deepEqual(store.listBySession('missing'), []);
  assert.deepEqual(
    store.listRecent().map((record) => record.runId),
    [lead.runId, council.runId, direct.runId],
  );
  assert.deepEqual(
    store.listRecent(2).map((record) => record.runId),
    [lead.runId, council.runId],
  );
  assert.deepEqual(store.listRecent(0), []);

  const updated = store.update(lead.runId, (record) => {
    record.status = 'completed';
    record.finishedAt = '2026-01-01T04:00:00.000Z';
    record.updatedAt = '2026-01-01T04:00:00.000Z';
    record.durationMs = 4 * 60 * 60 * 1000;
    record.activeTrackCount = 0;
  });
  assert.equal(updated.status, 'completed');
  assert.equal(updated.finishedAt, '2026-01-01T04:00:00.000Z');
  assert.equal(updated.durationMs, 14_400_000);
  assert.equal(store.get(lead.runId).activeTrackCount, 0);
  assert.equal(store.update('run-missing', () => {}), null);

  const autoTimestamped = store.update(lead.runId, (record) => {
    record.error = 'boom';
  });
  assert.equal(autoTimestamped.error, 'boom');
  assert.notEqual(autoTimestamped.updatedAt, '2026-01-01T04:00:00.000Z');
});

test('RunStore scopes getByMessageId by session and rejects duplicate messages', (t) => {
  const store = new RunStore(makeDataDir(t));

  const run = store.create({
    sessionId: 's1',
    messageId: 'm1',
    kind: 'council',
    primaryAgent: 'anti',
    participants: ['anti', 'codex', 'dsh'],
    chairAgent: 'anti',
  });

  assert.equal(store.getByMessageId('s1', 'm1').runId, run.runId);
  assert.equal(store.getByMessageId('s2', 'm1'), null);
  assert.equal(store.getByMessageId('s1', 'm2'), null);

  assert.throws(
    () =>
      store.create({
        sessionId: 's1',
        messageId: 'm1',
        kind: 'direct',
        primaryAgent: 'dsh',
      }),
    /already exists/,
  );

  const otherSession = store.create({
    sessionId: 's2',
    messageId: 'm1',
    kind: 'direct',
    primaryAgent: 'dsh',
  });
  assert.notEqual(otherSession.runId, run.runId);
  assert.equal(store.getByMessageId('s2', 'm1').runId, otherSession.runId);
});

test('RunStore persists records across restart, including optional fields', (t) => {
  const dataDir = makeDataDir(t);
  const store = new RunStore(dataDir);
  const input = {
    runId: 'run-lead-custom-1',
    sessionId: 's1',
    messageId: 'm1',
    kind: 'lead',
    status: 'completed',
    primaryAgent: 'anti',
    participants: ['anti', 'codex'],
    chairAgent: 'anti',
    parentRunId: 'run-parent-1',
    expectedAgents: ['codex', 'dsh'],
    round: 2,
    maxRounds: 3,
    trackCount: 5,
    activeTrackCount: 0,
    createdAt: '2026-02-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:10:00.000Z',
    finishedAt: '2026-02-01T00:10:00.000Z',
    durationMs: 600_000,
    error: 'partial failure',
  };
  const created = store.create(input);
  assert.equal(created.runId, input.runId);

  const persisted = readIndex(dataDir);
  assert.equal(persisted.length, 1);
  assert.deepEqual(persisted[0], created);

  const reopened = new RunStore(dataDir);
  assert.deepEqual(reopened.get(created.runId), created);
  assert.deepEqual(reopened.listBySession('s1'), [created]);
  assert.deepEqual(reopened.listRecent(1), [created]);

  reopened.update(created.runId, (record) => {
    record.status = 'running';
    record.finishedAt = undefined;
    record.error = undefined;
  });

  const reopenedAgain = new RunStore(dataDir);
  assert.equal(reopenedAgain.get(created.runId).status, 'failed');
  assert.ok(reopenedAgain.get(created.runId).finishedAt);
  assert.equal(reopenedAgain.get(created.runId).error, '应用重启，上次执行已中断');
});

test('RunStore deleteBySession removes only that session and persists the index', (t) => {
  const dataDir = makeDataDir(t);
  const store = new RunStore(dataDir);

  const first = store.create({
    sessionId: 's1',
    messageId: 'm1',
    kind: 'lead',
    primaryAgent: 'anti',
  });
  const second = store.create({
    sessionId: 's1',
    messageId: 'm2',
    kind: 'council',
    primaryAgent: 'anti',
    participants: ['anti', 'codex'],
    chairAgent: 'anti',
  });
  const survivor = store.create({
    sessionId: 's2',
    messageId: 'm3',
    kind: 'direct',
    primaryAgent: 'dsh',
  });

  assert.equal(store.deleteBySession('s1'), 2);
  assert.deepEqual(store.listBySession('s1'), []);
  assert.equal(store.get(first.runId), null);
  assert.equal(store.get(second.runId), null);
  assert.equal(store.getByMessageId('s1', 'm1'), null);
  assert.equal(store.get(survivor.runId).runId, survivor.runId);
  assert.equal(store.deleteBySession('missing'), 0);

  const reopened = new RunStore(dataDir);
  assert.equal(reopened.listRecent().length, 1);
  assert.equal(reopened.get(survivor.runId).runId, survivor.runId);
  assert.equal(reopened.get(first.runId), null);
});

test('RunStore backfillFromSessions builds lead/council runs idempotently', (t) => {
  const dataDir = makeDataDir(t);
  const store = new RunStore(dataDir);

  assert.equal(store.backfillFromSessions(historySessions()), 2);

  const lead = store.getByMessageId('s1', 'msg-lead');
  assert.equal(lead.kind, 'lead');
  assert.equal(lead.status, 'completed');
  assert.equal(lead.primaryAgent, 'anti');
  assert.equal(lead.round, 2);
  assert.equal(lead.maxRounds, 2);
  assert.deepEqual(lead.expectedAgents, ['dsh', 'codex']);
  assert.equal(lead.participants, undefined);
  assert.equal(lead.trackCount, 2);
  assert.equal(lead.activeTrackCount, 1);
  assert.equal(lead.createdAt, '2026-03-01T09:00:00.000Z');
  assert.equal(lead.updatedAt, '2026-03-01T09:05:00.000Z');
  assert.equal(lead.finishedAt, '2026-03-01T09:05:00.000Z');
  assert.equal(lead.durationMs, 300_000);
  assert.equal(lead.runId, 'run-lead-msg-lead');

  const council = store.getByMessageId('s1', 'msg-council');
  assert.equal(council.kind, 'council');
  assert.equal(council.status, 'running');
  assert.equal(council.primaryAgent, 'anti');
  assert.deepEqual(council.participants, ['anti', 'codex', 'dsh']);
  assert.equal(council.chairAgent, 'anti');
  assert.deepEqual(council.expectedAgents, ['anti', 'codex', 'dsh']);
  assert.equal(council.round, 1);
  assert.equal(council.maxRounds, 3);
  assert.equal(council.trackCount, 3);
  assert.equal(council.activeTrackCount, 1);
  assert.equal(council.finishedAt, undefined);

  // Direct turns are intentionally not backfilled as runs.
  assert.equal(store.getByMessageId('s1', 'msg-direct'), null);

  assert.equal(store.backfillFromSessions(historySessions()), 0);
  assert.equal(store.listRecent().length, 2);

  const reopened = new RunStore(dataDir);
  assert.equal(reopened.backfillFromSessions(historySessions()), 0);
  assert.equal(reopened.listRecent().length, 2);
  assert.deepEqual(reopened.get(lead.runId), lead);
  const interrupted = reopened.get(council.runId);
  assert.ok(interrupted.finishedAt);
  assert.deepEqual(interrupted, {
    ...council,
    status: 'failed',
    activeTrackCount: 0,
    error: '应用重启，上次执行已中断',
    finishedAt: interrupted.finishedAt,
    updatedAt: interrupted.finishedAt,
  });
});

test('RunStore backfillFromSessions never overwrites an existing run', (t) => {
  const store = new RunStore(makeDataDir(t));

  const existing = store.create({
    runId: 'run-existing-lead',
    sessionId: 's1',
    messageId: 'msg-lead',
    kind: 'lead',
    status: 'failed',
    primaryAgent: 'codex',
    error: 'original failure',
    createdAt: '2025-12-01T00:00:00.000Z',
    updatedAt: '2025-12-01T00:01:00.000Z',
  });

  assert.equal(store.backfillFromSessions(historySessions()), 1);

  const untouched = store.get(existing.runId);
  assert.equal(untouched.status, 'failed');
  assert.equal(untouched.primaryAgent, 'codex');
  assert.equal(untouched.error, 'original failure');
  assert.equal(store.getByMessageId('s1', 'msg-lead').runId, existing.runId);
  assert.equal(store.getByMessageId('s1', 'msg-council').kind, 'council');
  assert.equal(store.listRecent().length, 2);

  assert.equal(store.backfillFromSessions(historySessions()), 0);
  assert.equal(store.listRecent().length, 2);
});
