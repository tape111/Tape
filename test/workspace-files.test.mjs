import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from '../scripts/esbuild-runtime.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tempRoots = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function makeWorkspace() {
  return makeTempDir('agent-hub-workspace-files-');
}

function touch(root, relativePath) {
  const absolutePath = join(root, ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, '', 'utf8');
}

after(() => {
  for (const dir of tempRoots) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup only.
    }
  }
});

async function loadListWorkspaceFiles() {
  // Prefer the shared core bundle. The Lead wires this module through
  // src/core/index.ts; until that export lands, compile the module directly
  // so this test file stays runnable on its own.
  const coreBundle = join(projectRoot, 'dist-electron', 'core.mjs');
  if (existsSync(coreBundle)) {
    try {
      const coreModule = await import(pathToFileURL(coreBundle).href);
      if (typeof coreModule.listWorkspaceFiles === 'function') {
        return coreModule.listWorkspaceFiles;
      }
    } catch {
      // Fall through to the direct module build.
    }
  }

  const bundleDir = makeTempDir('agent-hub-workspace-files-module-');
  const outfile = join(bundleDir, 'workspace-files.mjs');
  await build({
    entryPoints: [join(projectRoot, 'src', 'core', 'workspace-files.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'silent',
  });

  const module = await import(pathToFileURL(outfile).href);
  assert.equal(typeof module.listWorkspaceFiles, 'function');
  return module.listWorkspaceFiles;
}

const listWorkspaceFiles = await loadListWorkspaceFiles();

test('ignores common generated and dependency directories', () => {
  const root = makeWorkspace();
  const ignoredDirectories = [
    'node_modules',
    '.git',
    'dist',
    'dist-electron',
    'dist-renderer',
    'build',
    'out',
    '.next',
    'coverage',
    '__pycache__',
    '.venv',
    'data',
  ];

  for (const directory of ignoredDirectories) {
    touch(root, `${directory}/hidden.ts`);
  }
  touch(root, 'src/node_modules/nested/index.js');
  touch(root, 'src/main.ts');
  touch(root, 'src/core/app.ts');

  const entries = listWorkspaceFiles(root, '', 100);
  const paths = entries.map((entry) => entry.path);

  assert.ok(paths.includes('src/main.ts'));
  assert.ok(paths.includes('src/core/app.ts'));

  for (const directory of ignoredDirectories) {
    assert.ok(!paths.includes(directory), `${directory} should not be listed`);
    assert.ok(
      !paths.some((filePath) => filePath.startsWith(`${directory}/`)),
      `${directory}/ contents should not be listed`,
    );
  }
  assert.ok(!paths.some((filePath) => filePath.includes('/node_modules/')));
  assert.ok(paths.every((filePath) => !filePath.includes('\\')));
});

test('empty query prioritizes shallow directories and common source files', () => {
  const root = makeWorkspace();
  touch(root, 'package.json');
  touch(root, 'image.png');
  touch(root, 'src/index.ts');
  touch(root, 'src/core/deep.ts');
  touch(root, 'docs/guide.md');
  touch(root, 'assets/logo.bin');

  const entries = listWorkspaceFiles(root, '', 50);
  const paths = entries.map((entry) => entry.path);

  assert.deepEqual(paths.slice(0, 3), ['assets', 'docs', 'src']);
  assert.deepEqual(
    entries.slice(0, 3).map((entry) => entry.isDir),
    [true, true, true],
  );

  const depths = paths.map((filePath) => filePath.split('/').length);
  assert.deepEqual(depths, [...depths].sort((a, b) => a - b));

  const packageIndex = paths.indexOf('package.json');
  const imageIndex = paths.indexOf('image.png');
  assert.ok(packageIndex >= 0, 'package.json should be listed');
  assert.ok(imageIndex >= 0, 'image.png should be listed');
  assert.ok(packageIndex < imageIndex, 'common source files should sort first');

  assert.ok(entries.some((entry) => entry.path === 'src/index.ts' && !entry.isDir));
  assert.ok(paths.every((filePath) => !filePath.includes('\\')));
  assert.equal(listWorkspaceFiles(root, '', 2).length, 2);
  assert.deepEqual(listWorkspaceFiles(root, '', 0), []);
});

test('query ranks exact and prefix matches above path contains and fuzzy matches', () => {
  const root = makeWorkspace();
  touch(root, 'src/deep/core');
  touch(root, 'core-utils.ts');
  touch(root, 'src/core.ts');
  touch(root, 'src/legacy/core/helpers.ts');
  touch(root, 'src/common/ore.ts');

  const entries = listWorkspaceFiles(root, 'core', 50);
  const fileNames = entries
    .filter((entry) => !entry.isDir)
    .map((entry) => entry.name);

  assert.deepEqual(fileNames, ['core', 'core-utils.ts', 'core.ts', 'helpers.ts', 'ore.ts']);
  assert.equal(listWorkspaceFiles(root, 'core', 2).length, 2);
});

test('fuzzy matching is case-insensitive and supports subsequences', () => {
  const root = makeWorkspace();
  touch(root, 'src/core/workspace-files.ts');
  touch(root, 'src/core/other.ts');

  const lower = listWorkspaceFiles(root, 'wspf', 10)
    .filter((entry) => !entry.isDir)
    .map((entry) => entry.path);
  const upper = listWorkspaceFiles(root, 'WSPF', 10)
    .filter((entry) => !entry.isDir)
    .map((entry) => entry.path);

  assert.deepEqual(lower, ['src/core/workspace-files.ts']);
  assert.deepEqual(upper, lower);
  assert.deepEqual(listWorkspaceFiles(root, 'zzzzzzzz', 10), []);
});

test('stops recursing beyond depth 6', () => {
  const root = makeWorkspace();
  touch(root, 'a/b/c/d/e/f/file.ts');
  touch(root, 'a/b/c/d/e/f/g/too-deep.ts');

  const paths = listWorkspaceFiles(root, '', 100).map((entry) => entry.path);

  assert.ok(paths.includes('a/b/c/d/e/f/file.ts'));
  assert.ok(paths.includes('a/b/c/d/e/f/g'));
  assert.ok(!paths.includes('a/b/c/d/e/f/g/too-deep.ts'));
});

test('nonexistent or non-directory workspaces degrade safely', () => {
  const missing = join(
    tmpdir(),
    `agent-hub-missing-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  assert.deepEqual(listWorkspaceFiles(missing), []);
  assert.deepEqual(listWorkspaceFiles('   '), []);

  const root = makeWorkspace();
  const plainFile = join(root, 'plain.txt');
  writeFileSync(plainFile, 'not a directory', 'utf8');
  assert.deepEqual(listWorkspaceFiles(plainFile), []);
});
