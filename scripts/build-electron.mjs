import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, esbuildBackend } from './esbuild-runtime.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: { outdir: { type: 'string', default: 'dist-electron' } },
});
const outdir = resolve(root, values.outdir);

const common = {
  absWorkingDir: root,
  bundle: true,
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  external: ['electron', 'node-pty'],
  write: false,
};

const entries = [
  { source: 'src/main/index.ts', file: 'main.cjs', format: 'cjs' },
  { source: 'src/preload/index.ts', file: 'preload.cjs', format: 'cjs' },
  { source: 'src/core/index.ts', file: 'core.mjs', format: 'esm' },
  { source: 'src/main/ipc-router.ts', file: 'ipc-router.mjs', format: 'esm' },
];
const buildEntry = ({ source, file, format }) => build({
  ...common,
  format,
  entryPoints: [resolve(root, source)],
  outfile: resolve(outdir, file),
});
const bundles = await Promise.all(entries.map(buildEntry));

// Only publish the outputs after all four entry points have compiled.
mkdirSync(outdir, { recursive: true });
for (const { outputFiles } of bundles) {
  for (const { path, contents } of outputFiles) writeFileSync(path, contents);
}

console.log(`Built Electron main, preload, core, and IPC router bundles (${esbuildBackend}).`);
