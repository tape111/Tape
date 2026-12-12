/**
 * Runs the external-takeover regression tests against a private core bundle.
 *
 * The normal `npm test` builds into dist-electron/, which other work tracks may
 * be writing concurrently. This runner bundles src/core into a fresh temp dir,
 * points a copy of core.test.mjs at that bundle, and never touches dist-electron
 * or dist-renderer. The temp dir is printed and kept as evidence.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from './esbuild-runtime.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'agent-hub-takeover-'));
const corePath = join(outDir, 'core.mjs');

await build({
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: true,
  external: ['electron'],
  entryPoints: [resolve(root, 'src/core/index.ts')],
  outfile: corePath,
});

const original = readFileSync(resolve(root, 'test/core.test.mjs'), 'utf8');
const rewritten = original.replaceAll(
  "'../dist-electron/core.mjs'",
  JSON.stringify(pathToFileURL(corePath).href),
).replace(
  "'../scripts/esbuild-runtime.mjs'",
  JSON.stringify(pathToFileURL(resolve(root, 'scripts/esbuild-runtime.mjs')).href),
);
if (rewritten === original || rewritten.includes('../dist-electron/core.mjs')) {
  throw new Error('Could not redirect core.test.mjs to the isolated bundle');
}
const testPath = join(outDir, 'core.test.mjs');
writeFileSync(testPath, rewritten, 'utf8');

const pattern = process.argv[2] || 'attachExternalSession|readExternalThreadFullHistory';
console.log(`[takeover] isolated bundle: ${corePath}`);
console.log(`[takeover] test copy:       ${testPath}`);
console.log(`[takeover] name pattern:    ${pattern}`);

const child = spawn(
  process.execPath,
  ['--test', `--test-name-pattern=${pattern}`, testPath],
  { cwd: root, stdio: 'inherit' },
);
child.on('error', (err) => {
  console.error(`[takeover] failed to start test runner: ${err.message}`);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[takeover] test runner terminated by ${signal}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = code ?? 1;
});
