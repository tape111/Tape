import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Only the app entry points are loaded at runtime. Build directories may also
// contain test bundles, old checkouts, source archives and source maps.
export function listDesktopPayload(root) {
  const files = new Set([
    'dist-electron/main.cjs', 'dist-electron/preload.cjs',
    'dist-renderer/index.html', 'assets/tape.ico', 'assets/tape.png',
  ]);
  const manifest = JSON.parse(readFileSync(join(root, 'dist-renderer/.vite/manifest.json'), 'utf8'));
  if (!manifest['index.html']?.isEntry) throw new Error('Missing renderer entry. Rebuild Tape before packaging.');
  for (const chunk of Object.values(manifest)) {
    for (const asset of [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])]) {
      if (typeof asset !== 'string' || !/^assets\/[\w.-]+\.(?:js|css|woff2?|svg|png|webp|ico)$/.test(asset)) {
        throw new Error('Unexpected renderer asset: ' + asset);
      }
      files.add('dist-renderer/' + asset);
    }
  }
  for (const file of files) {
    const parts = file.split('/');
    let path = root;
    for (const [i, part] of parts.entries()) {
      path = join(path, part);
      const info = lstatSync(path);
      if (i === parts.length - 1 ? !info.isFile() : !info.isDirectory()) {
        throw new Error('Invalid build path: ' + file);
      }
    }
  }
  return [...files];
}
