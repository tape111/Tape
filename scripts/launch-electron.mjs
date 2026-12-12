import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveElectronRuntime } from './electron-runtime.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
// Critical on Windows when launched from inside another Electron host (DSH / Antigravity / VS Code)
delete env.ELECTRON_RUN_AS_NODE;

const { executable } = resolveElectronRuntime();
const child = spawn(executable, [resolve(root, 'dist-electron/main.cjs')], {
  cwd: root,
  env,
  stdio: 'inherit',
  windowsHide: false,
});

child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code) => process.exit(code ?? 1));
