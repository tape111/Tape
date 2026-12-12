import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

function canUseNative(directory) {
  if (process.platform !== 'win32') return true;
  for (let parent = dirname(directory); parent !== directory; parent = dirname(directory)) {
    try {
      readdirSync(parent);
    } catch (error) {
      if (error.code === 'EACCES' || error.code === 'EPERM') return false;
      throw error;
    }
    directory = parent;
  }
  return true;
}

// Native esbuild aborts when Windows denies enumeration of an ancestor.
const native = canUseNative(root);
export const esbuildBackend = native ? 'esbuild' : 'esbuild-wasm';
const runtime = native ? await import('esbuild') : await import('esbuild-wasm');
let pending = Promise.resolve();

export function build(options) {
  if (native) return runtime.build(options);

  // The WASM service caches its Windows detection before its first filesystem
  // probe returns. Serialize calls so other builds can't see the initial value.
  const result = pending.then(() => runtime.build(options));
  pending = result.catch(() => {});
  return result;
}
