import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Single source of truth for the test suite. Keep this list authoritative:
 * package.json delegates both `test` and `test:all` here.
 */
const TEST_FILES = [
  'build-electron.test.mjs',
  'core.test.mjs',
  'worker-evidence.test.mjs',
  'engine-refresh.test.mjs',
  'release-readiness.test.mjs',
  'developer-tools.test.mjs',
  'main-ipc.test.mjs',
  'phase3-foundation.test.mjs',
  'm3-phase2.test.mjs',
  'cache-context-arch.test.mjs',
  'council-context-receipt.test.mjs',
  'meeting-group-chat.test.mjs',
  'adapters-context.test.mjs',
  'native-steer.test.mjs',
  'parallel-scheduler.test.mjs',
  'run-store.test.mjs',
  'workspace-files.test.mjs',
  'deepseek-balance.test.mjs',
  'lossless-continuity.test.mjs',
  'wave3-git-diff.test.mjs',
  'settings-config.test.mjs',
  'engine-connection.test.mjs',
  'native-local-profile.test.mjs',
  'wave4-tape-overhaul.test.mjs',
  'file-preview.test.mjs',
  'approval-system.test.mjs',
  'session-continuation.test.mjs',
  'phase12-upgrade.test.mjs',
  'platform-extensions.test.mjs',
];

const skipBuild = process.argv.includes('--skip-build');

if (!skipBuild) {
  const build = spawnSync(
    process.execPath,
    [resolve(root, 'scripts', 'build-electron.mjs')],
    { cwd: root, stdio: 'inherit' },
  );
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

const testHome = mkdtempSync(join(tmpdir(), 'tape-suite-home-'));
try {
  const result = spawnSync(
    process.execPath,
    ['--test', ...TEST_FILES.map((file) => resolve(root, 'test', file))],
    { cwd: root, stdio: 'inherit', env: { ...process.env, TAPE_USER_HOME: testHome } },
  );
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(testHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}
