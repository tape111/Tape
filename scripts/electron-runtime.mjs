import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const expectedVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies.electron;

export function resolveElectronRuntime() {
  const override = process.env.TAPE_ELECTRON_EXECUTABLE?.trim();
  const executable = resolve(override || require('electron'));
  const probe = spawnSync(executable, ['-p', 'JSON.stringify({ version: process.versions.electron, arch: process.arch })'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  let runtime;
  if (probe.status === 0) {
    try {
      runtime = JSON.parse(probe.stdout);
    } catch { /* Invalid runtime output is reported below. */ }
  }
  if (runtime?.version !== expectedVersion || runtime.arch !== process.arch) {
    const detected = runtime?.version ? `${runtime.version} (${runtime.arch})` : probe.error?.message || 'unavailable';
    throw new Error(`Expected Electron ${expectedVersion} (${process.arch}), found ${detected} at ${executable}. Run npm ci or set TAPE_ELECTRON_EXECUTABLE to the verified executable.`);
  }
  return { executable, ...runtime };
}
