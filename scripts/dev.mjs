import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveElectronRuntime } from './electron-runtime.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { executable } = resolveElectronRuntime();

// 1. Build main & preload
await new Promise((res, rej) => {
  const b = spawn(process.execPath, [resolve(root, 'scripts/build-electron.mjs')], {
    cwd: root,
    stdio: 'inherit',
  });
  b.on('error', rej);
  b.on('exit', (code) => (code === 0 ? res() : rej(new Error(`build failed: ${code}`))));
});

// 2. Start Vite dev server
const viteBin = resolve(root, 'node_modules/vite/bin/vite.js');
const vite = spawn(process.execPath, [viteBin], {
  cwd: root,
  stdio: 'inherit',
});

// 3. Wait for Vite
const url = 'http://127.0.0.1:5178';
let ready = false;
let viteError;
vite.on('error', (error) => { viteError = error; });
for (let i = 0; i < 60 && !viteError && vite.exitCode === null; i++) {
  try {
    const r = await fetch(url);
    if (r.ok) {
      ready = true;
      break;
    }
  } catch { /* waiting */ }
  await new Promise((r) => setTimeout(r, 250));
}
if (!ready || vite.exitCode !== null) {
  vite.kill();
  throw viteError ?? new Error(`Vite did not start at ${url}`);
}

// 4. Launch Electron pointing to dev server
const env = { ...process.env, AGENT_HUB_DEV_URL: url };
delete env.ELECTRON_RUN_AS_NODE;

const app = spawn(executable, [resolve(root, 'dist-electron/main.cjs')], {
  cwd: root,
  env,
  stdio: 'inherit',
});

app.on('error', (error) => {
  vite.kill();
  console.error(error.message);
  process.exitCode = 1;
});
app.on('exit', (code) => {
  try { vite.kill(); } catch { /* ignore */ }
  process.exit(code ?? 1);
});
