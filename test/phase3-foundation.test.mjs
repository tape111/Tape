import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConfigStore,
  MEETING_INITIAL_WINDOW,
  buildContextHandoffCapsule,
  buildDiagnosticsBundle,
  createLogger,
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  readRecentLogLines,
  resolveLogsDir,
} from '../dist-electron/core.mjs';

// NOTE: dist-electron/core.mjs is generated. Run `npm run build:electron` (or
// the full `npm test`) before running this file directly with `node --test`.

test('calendar rules and legacy schedules round-trip without changing scheduler timing', async () => {
  const { transformSync } = await import('esbuild');
  const { SchedulerService, computeNextCronRun, matchesCron } = await import('../dist-electron/core.mjs');
  const source = readFileSync(new URL('../src/shared/schedule-recurrence.ts', import.meta.url), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'esm' });
  const { decodeCalendarCron, encodeCalendarCron, previewSchedule, readScheduleTiming } =
    await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const baseDraft = { kind: 'cron', intervalMinutes: '60', runAt: '' };
  const start = new Date(2026, 0, 31, 9);
  const cases = [
    ['0 18 * * *', { mode: 'daily', time: '18:00' }],
    ['0 10 * * 1', { mode: 'weekly', time: '10:00', weekdays: [1] }],
    ['0 9 * * 1-5', { mode: 'weekly', time: '09:00', weekdays: [1, 2, 3, 4, 5] }],
    ['30 7 * * 7,3', { mode: 'weekly', time: '07:30', weekdays: [0, 3] }],
    ['0 9 31 * *', { mode: 'monthly', time: '09:00', day: 31 }],
  ];
  for (const [cron, repeat] of cases) {
    assert.deepEqual(decodeCalendarCron(cron), repeat);
    const encoded = encodeCalendarCron(repeat);
    assert.deepEqual(decodeCalendarCron(encoded), repeat);
    assert.equal(previewSchedule(readScheduleTiming({ ...baseDraft, cron: encoded }), start), computeNextCronRun(cron, start));
  }
  assert.equal(computeNextCronRun('0 9 31 * *', start), new Date(2026, 2, 31, 9).toISOString());
  assert.equal(encodeCalendarCron({ mode: 'weekly', time: '09:00', weekdays: [] }), undefined);
  assert.equal(encodeCalendarCron({ mode: 'monthly', time: '09:00', day: 32 }), undefined);
  assert.equal(decodeCalendarCron('0 * * * *'), undefined);
  assert.equal(decodeCalendarCron('*/15 8-18 * 2,8 *'), undefined);
  const legacy = '0 9 1 * 1';
  assert.equal(decodeCalendarCron(legacy), undefined);
  assert.equal(matchesCron(legacy, new Date(2026, 0, 1, 9)), true);
  assert.equal(matchesCron(legacy, new Date(2026, 0, 5, 9)), true);
  assert.equal(matchesCron(legacy, new Date(2026, 0, 6, 9)), false);

  const localInput = '2027-01-31T09:05';
  const onceDraft = { ...baseDraft, kind: 'once', cron: '', runAt: localInput };
  const original = new Date(2027, 0, 31, 9, 5, 42).toISOString();
  assert.equal(readScheduleTiming(onceDraft).runAt, new Date(2027, 0, 31, 9, 5).toISOString());
  assert.equal(previewSchedule(readScheduleTiming(onceDraft, original), start), original);
  const interval = readScheduleTiming({ ...baseDraft, kind: 'interval', cron: '', intervalMinutes: '45' });
  assert.equal(previewSchedule(interval, start), new Date(start.getTime() + 45 * 60_000).toISOString());

  const dir = makeTmpDir();
  try {
    const callbacks = { onTrigger: async () => ({}) };
    const scheduler = new SchedulerService(dir, callbacks);
    const input = { name: 'Calendar', prompt: 'Check status', workspacePath: dir, agent: 'codex', mode: 'direct', approvalMode: 'ask' };
    for (const cron of [legacy, ...cases.map(([value]) => value)]) {
      const saved = scheduler.save({ ...input, kind: 'cron', cron });
      const timing = readScheduleTiming({ ...baseDraft, cron: saved.cron });
      const updated = scheduler.save({ ...input, ...timing, id: saved.id, name: 'Renamed' });
      assert.equal(updated.cron, cron);
      assert.equal(matchesCron(updated.cron, new Date(updated.nextRunAt)), true);
    }
    const savedOnce = scheduler.save({ ...input, ...readScheduleTiming(onceDraft, original) });
    assert.equal(savedOnce.runAt, original);
    assert.equal(savedOnce.nextRunAt, original);
    assert.deepEqual(new SchedulerService(dir, callbacks).list(), scheduler.list());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'agent-hub-phase3-'));
}

function makeCipher() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`sealed:${plain}`, 'utf8'),
    decryptString: (buffer) => {
      const text = buffer.toString('utf8');
      if (!text.startsWith('sealed:')) throw new Error('invalid ciphertext');
      return text.slice('sealed:'.length);
    },
  };
}

function readDiskConfig(configPath) {
  return JSON.parse(readFileSync(configPath, 'utf8'));
}

test('rotation logs redact secrets and carry runId context', (t) => {
  const dir = makeTmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const logDir = resolveLogsDir(dir);
  assert.equal(logDir, join(dir, 'logs'));
  mkdirSync(logDir, { recursive: true });

  // A dated file far outside the retention window must be pruned on first write.
  const oldLog = join(logDir, 'tape-2020-01-01.log');
  writeFileSync(oldLog, 'stale\n', 'utf8');

  const logger = createLogger('phase3', { logDir, maxDays: 2, mirrorStderr: false });
  logger.info('provider key sk-1234567890abcdef ready', {
    runId: 'run-42',
    sessionId: 's-1',
    agent: 'dsh',
  });

  assert.equal(existsSync(oldLog), false, 'expired dated log was not rotated away');

  const logFiles = readdirSync(logDir).filter(
    (name) => name.startsWith('tape-') && name.endsWith('.log'),
  );
  assert.equal(logFiles.length, 1, `expected one live log file, got ${logFiles.join(', ')}`);

  const content = readFileSync(join(logDir, logFiles[0]), 'utf8');
  assert.match(content, /\[run=run-42\]/);
  assert.equal(content.includes('sk-1234567890abcdef'), false, 'plaintext API key reached the log');
  assert.match(content, /sk-\*\*\*REDACTED\*\*\*/);

  const recent = readRecentLogLines(logDir, 20);
  assert.ok(recent.some((line) => line.includes('[run=run-42]')));
  assert.ok(recent.every((line) => !line.includes('sk-1234567890abcdef')));
});

test('safeStorage migrates legacy plaintext keys and never writes plaintext again', (t) => {
  const dir = makeTmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const configPath = join(dir, 'config.json');
  const legacyKey = 'sk-plain-secret-key-999';
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        defaultWorkspace: dir,
        recentWorkspaces: [dir],
        engines: {
          dsh: {
            exePath: '',
            cliPath: '',
            profile: 'headless',
            patchPath: '',
            apiKey: legacyKey,
            maxConcurrent: 5,
            timeoutMs: 60000,
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  const cipher = makeCipher();
  const store = new ConfigStore(dir, dir, cipher);

  // In memory the caller keeps the usable plaintext key.
  assert.equal(store.get().engines.dsh.apiKey, legacyKey);

  // On disk the first load already rewrote it as ciphertext.
  const migrated = readDiskConfig(configPath);
  assert.ok(isEncryptedSecret(migrated.engines.dsh.apiKey), 'migrated key is not enc:v1:');
  assert.match(migrated.engines.dsh.apiKey, /^enc:v1:/);
  assert.equal(
    readFileSync(configPath, 'utf8').includes(legacyKey),
    false,
    'legacy plaintext key is still on disk',
  );

  // A later save encrypts the replacement key too.
  const nextKey = 'sk-second-secret-key-888';
  const snapshot = store.get();
  snapshot.engines.dsh.apiKey = nextKey;
  store.save(snapshot);

  const saved = readDiskConfig(configPath);
  assert.equal(store.get().engines.dsh.apiKey, nextKey);
  assert.ok(isEncryptedSecret(saved.engines.dsh.apiKey));
  assert.equal(readFileSync(configPath, 'utf8').includes(nextKey), false);

  const roundTrip = encryptSecret('sk-roundtrip-secret-0001', cipher);
  assert.equal(roundTrip.encrypted, true);
  assert.ok(isEncryptedSecret(roundTrip.value));
  assert.equal(decryptSecret(roundTrip.value, cipher).value, 'sk-roundtrip-secret-0001');
  assert.equal(decryptSecret('plain-value', cipher).wasEncrypted, false);
});

test('diagnostics bundle contains runtime data and logs but never real API keys', (t) => {
  const dir = makeTmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const logDir = resolveLogsDir(dir);
  const logger = createLogger('diagnostics', { logDir, maxDays: 7, mirrorStderr: false });
  logger.info('diagnostics probe sk-live-diagnostics-secret-0001', { runId: 'run-diag' });

  const secret = 'sk-live-diagnostics-secret-0001';
  const config = {
    defaultWorkspace: dir,
    recentWorkspaces: [dir],
    engines: {
      anti: {
        exePath: '',
        defaultModel: '',
        defaultEffort: '',
        defaultMode: 'auto',
        sandbox: false,
        maxConcurrent: 2,
        timeoutMs: 1000,
      },
      codex: {
        exePath: '',
        autoDiscover: true,
        defaultModel: '',
        defaultSandbox: 'read-only',
        maxConcurrent: 1,
        timeoutMs: 1000,
      },
      dsh: {
        exePath: '',
        cliPath: '',
        profile: 'headless',
        patchPath: '',
        apiKey: secret,
        maxConcurrent: 5,
        timeoutMs: 1000,
      },
    },
  };

  const { jsonText } = buildDiagnosticsBundle({
    runtimeInfo: { appVersion: '1.2.3', dataDir: dir, note: `runtime ${secret}` },
    config,
    engines: [{ agent: 'dsh', apiKey: secret, state: 'idle' }],
    recentJobs: [{ jobId: 'job-1', apiKey: secret }],
    recentRuns: [{ runId: 'run-diag', status: 'completed' }],
    approvalAudit: [{ id: 'audit-1', decision: 'allow_once' }],
    logDir,
  });

  // The document must stay valid JSON after both redaction passes.
  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.runtimeInfo.appVersion, '1.2.3');
  assert.equal(parsed.runtimeInfo.dataDir, dir);
  assert.ok(Array.isArray(parsed.recentLogs));
  assert.ok(parsed.recentLogs.some((line) => line.includes('[run=run-diag]')));
  assert.equal(parsed.config.engines.dsh.apiKey, '***CONFIGURED***');
  assert.equal(parsed.engines[0].apiKey, '***REDACTED***');
  assert.equal(jsonText.includes(secret), false, 'diagnostics leaked an API key');
});

test('long meeting handoff caps history at the watermark and explains the gap', (t) => {
  const dir = makeTmpDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const messages = Array.from({ length: 60 }, (_value, index) => ({
    id: `msg-${index + 1}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    agent: index % 2 === 0 ? undefined : 'anti',
    text: `第 ${index + 1} 条历史消息：记录了一个已经完成的工作项。`,
    status: 'completed',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  }));

  const result = buildContextHandoffCapsule({
    source: 'meeting',
    messages,
    targetAgent: 'codex',
    engineSessionId: null,
  });

  assert.ok(
    result.receipt.includedMessageIds.length <= MEETING_INITIAL_WINDOW,
    `handoff included ${result.receipt.includedMessageIds.length} messages, above the meeting window`,
  );
  assert.ok(result.receipt.includedMessageIds.length > 0);
  assert.ok(
    result.receipt.truncationReasons.some((reason) =>
      reason.startsWith('meeting_watermark_capped:'),
    ),
    `missing watermark reason: ${result.receipt.truncationReasons.join(', ')}`,
  );
  assert.match(result.capsuleText, /已由会话黑板与检查点承接/);
  assert.ok(result.receipt.omittedCount > 0);
});
