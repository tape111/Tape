import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { listDesktopPayload } from '../scripts/package-payload.mjs';
import { verifyTapeResources, writeTapeResources } from '../scripts/windows-resources.mjs';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const script = join(root, 'scripts', 'build-electron.mjs');

test('Windows packaging replaces the default icon and rejects missing or altered sizes', (t) => {
  const build = mkdtempSync(join(tmpdir(), 'tape-icon-'));
  t.after(() => rmSync(build, { recursive: true, force: true }));
  const file = join(build, 'Tape.exe');
  const ico = readFileSync(join(root, 'assets', 'tape.ico'));
  const exe = NtExecutable.createEmpty(false, false);
  const res = NtExecutableResource.from(exe);
  const [small] = Data.IconFile.from(ico).icons;
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, [small.data]);
  Resource.VersionInfo.create(1033, {}, [
    { lang: 1033, codepage: 1200, values: { ProductName: 'Electron' } },
  ]).outputToResourceEntries(res.entries);
  res.outputResource(exe);
  writeFileSync(file, Buffer.from(exe.generate()));
  assert.throws(() => verifyTapeResources(file, ico), /icon group/);
  writeTapeResources(file, ico, '1.0.0');
  verifyTapeResources(file, ico);
  const altered = Buffer.from(ico);
  altered[ico.readUInt32LE(18)] ^= 1;
  assert.throws(() => verifyTapeResources(file, altered), /icon mismatch/);
});

test('desktop package includes only runtime entries and current Vite assets', (t) => {
  const build = mkdtempSync(join(tmpdir(), 'tape-package-'));
  t.after(() => rmSync(build, { recursive: true, force: true }));
  const put = (file, contents = '') => {
    const path = join(build, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  const expected = [
    'dist-electron/main.cjs', 'dist-electron/preload.cjs', 'assets/tape.ico', 'assets/tape.png',
    'dist-renderer/index.html', 'dist-renderer/assets/main.js', 'dist-renderer/assets/lazy.js',
    'dist-renderer/assets/theme.css',
  ];
  for (const path of [...expected, 'dist-electron/3b-baseline/source.tar', 'dist-electron/core.mjs',
    'dist-renderer/assets/old.js', 'dist-renderer/assets/lazy.js.map']) put(path);
  const manifest = (file) => put('dist-renderer/.vite/manifest.json', JSON.stringify({
    'index.html': { file: 'assets/main.js', isEntry: true, css: ['assets/theme.css'] },
    lazy: { file, isDynamicEntry: true },
  }));
  manifest('assets/lazy.js');
  assert.deepEqual(listDesktopPayload(build).sort(), expected.sort());
  manifest('assets/../../source.js');
  assert.throws(() => listDesktopPayload(build), /Unexpected renderer asset/);
  manifest('assets/absent.js');
  assert.throws(() => listDesktopPayload(build), { code: 'ENOENT' });
});

test('Windows Electron builds all bundles when the workspace parent cannot be listed', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const outdir = mkdtempSync(join(tmpdir(), 'tape-electron-build-'));
  t.after(() => rmSync(outdir, { recursive: true, force: true }));

  // Trigger the production fallback without changing filesystem permissions.
  const setup = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readdirSync;
    fs.readdirSync = function (dir, ...options) {
      if (dir === ${JSON.stringify(dirname(root))}) {
        throw Object.assign(new Error('Ancestor listing denied by test'), { code: 'EACCES' });
      }
      return read.call(this, dir, ...options);
    };
    syncBuiltinESMExports();
  `;
  const preload = 'data:text/javascript,' + encodeURIComponent(setup);
  const build = spawnSync(process.execPath, ['--import', preload, script, '--outdir', outdir], {
    cwd: root, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(build.status, 0, [build.error, build.stdout, build.stderr].filter(Boolean).join('\n'));
  assert.match(build.stdout, /\(esbuild-wasm\)/);

  const bundles = ['core.mjs', 'ipc-router.mjs', 'main.cjs', 'preload.cjs'];
  assert.deepEqual(readdirSync(outdir).sort(), bundles.flatMap((file) => [file, file + '.map']));
  for (const file of bundles) {
    assert.match(readFileSync(join(outdir, file), 'utf8'), /sourceMappingURL=/);
    const map = JSON.parse(readFileSync(join(outdir, file + '.map'), 'utf8'));
    assert.ok(map.sources.length, `${file} has mapped sources`);
  }
  const core = await import(pathToFileURL(join(outdir, 'core.mjs')));
  const ipc = await import(pathToFileURL(join(outdir, 'ipc-router.mjs')));
  assert.equal(typeof core.EngineManager, 'function');
  assert.ok(Object.keys(ipc).length);
});
