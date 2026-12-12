import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, toNamespacedPath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseFileTarget, readFilePreview } from '../dist-electron/core.mjs';
import { createIpcInvoker, createIpcRoutes } from '../dist-electron/ipc-router.mjs';

function makeTmpDir(prefix = 'tape-file-preview-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('parseFileTarget handles file:// URLs, Windows paths, line ranges, and relative paths', () => {
  const winUrl = parseFileTarget('file:///D:/agent-hub/src/core/foo.ts#L12-L28');
  assert.ok(winUrl);
  assert.equal(winUrl.path, resolve('D:/agent-hub/src/core/foo.ts'));
  assert.equal(winUrl.lineStart, 12);
  assert.equal(winUrl.lineEnd, 28);

  const colonLine = parseFileTarget('/D:/agent-hub/src/core/bar.ts:45');
  assert.ok(colonLine);
  assert.equal(colonLine.path, resolve('D:/agent-hub/src/core/bar.ts'));
  assert.equal(colonLine.lineStart, 45);

  const rel = parseFileTarget('src/index.ts#L3', 'D:\\agent-hub');
  assert.ok(rel);
  assert.equal(rel.path, resolve('D:\\agent-hub', 'src/index.ts'));
  assert.equal(rel.lineStart, 3);

  assert.equal(parseFileTarget('https://example.com/foo.png'), null);
});

test('readFilePreview previews image, svg, html, markdown, code, directory, binary, and missing targets', () => {
  const dir = makeTmpDir();
  try {
    mkdirSync(join(dir, 'sub'), { recursive: true });
    writeFileSync(join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg>', 'utf8');
    writeFileSync(join(dir, 'preview.html'), '<!doctype html><html><body><h1>Tape</h1></body></html>', 'utf8');
    writeFileSync(join(dir, 'notes.md'), '# Title\nHello', 'utf8');
    writeFileSync(join(dir, 'app.ts'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n', 'utf8');
    // Minimal PNG header bytes
    writeFileSync(join(dir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(join(dir, 'data.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

    const svgRes = readFilePreview(join(dir, 'logo.svg'));
    assert.equal(svgRes.ok, true);
    assert.equal(svgRes.kind, 'svg');
    assert.ok(svgRes.dataUrl?.startsWith('data:image/svg+xml;base64,'));
    assert.match(svgRes.content ?? '', /<svg/);

    const htmlRes = readFilePreview(join(dir, 'preview.html'));
    assert.equal(htmlRes.ok, true);
    assert.equal(htmlRes.kind, 'html');
    assert.match(htmlRes.content ?? '', /<h1>Tape<\/h1>/);

    const mdRes = readFilePreview(join(dir, 'notes.md'));
    assert.equal(mdRes.ok, true);
    assert.equal(mdRes.kind, 'markdown');

    const codeRes = readFilePreview(`${join(dir, 'app.ts')}#L2-L3`);
    assert.equal(codeRes.ok, true);
    assert.equal(codeRes.kind, 'code');
    assert.equal(codeRes.lineStart, 2);
    assert.equal(codeRes.lineEnd, 3);

    const pngRes = readFilePreview(join(dir, 'pic.png'));
    assert.equal(pngRes.ok, true);
    assert.equal(pngRes.kind, 'image');
    assert.ok(pngRes.dataUrl?.startsWith('data:image/png;base64,'));

    const binRes = readFilePreview(join(dir, 'data.bin'));
    assert.equal(binRes.ok, true);
    assert.equal(binRes.kind, 'binary');

    const dirRes = readFilePreview(dir);
    assert.equal(dirRes.ok, true);
    assert.equal(dirRes.kind, 'directory');
    assert.equal(dirRes.entries?.[0]?.name, 'sub');
    assert.equal(dirRes.entries?.[0]?.isDir, true);

    const missingRes = readFilePreview(join(dir, 'nope.txt'));
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.kind, 'missing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('File preview and reveal preserve hash characters in native paths and interpret explicit line links', async (t) => {
  const root = makeTmpDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, '#sandbox');
  const file = join(workspace, 'draft#notes.ts');
  const literalAnchor = join(workspace, 'literal#L3');
  mkdirSync(workspace);
  writeFileSync(file, 'first\nsecond\nthird\n');
  writeFileSync(literalAnchor, 'A literal filename');

  const revealed = [];
  const invoke = createIpcInvoker(createIpcRoutes({
    manager: {}, appRoot: root, dataDir: root,
    shell: { showItemInFolder: (path) => revealed.push(path) },
  }));
  const direct = await invoke('hub:readFilePreview', file);
  assert.equal(direct.path, file);
  assert.equal(direct.name, 'draft#notes.ts');
  assert.equal(direct.kind, 'code');
  assert.deepEqual(await invoke('hub:openExternalTarget', file, 'reveal'), { ok: true });
  assert.deepEqual(revealed, [file]);
  assert.equal(readFilePreview(workspace).kind, 'directory');

  const links = [
    readFilePreview(`${file}#L2-L3`),
    readFilePreview('draft#notes.ts:2-3', { workspacePath: workspace }),
    readFilePreview(`${pathToFileURL(file).href}?raw=1#L2-L3`),
  ];
  for (const preview of links) {
    assert.equal(preview.path, file);
    assert.equal(preview.kind, 'code');
    assert.equal(preview.lineStart, 2);
    assert.equal(preview.lineEnd, 3);
  }

  assert.deepEqual(parseFileTarget(`${pathToFileURL(file).href}#notes`), { path: file });
  assert.deepEqual(parseFileTarget(literalAnchor), { path: literalAnchor });
  assert.equal(readFilePreview(toNamespacedPath(file)).content, direct.content);
});

test('inline workspace previews load raster images within the selected workspace', async (t) => {
  const root = makeTmpDir();
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const workspace = join(root, 'project');
  mkdirSync(workspace);
  const name = '总结构图 a.png';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iMMsAAAAASUVORK5CYII=', 'base64');
  writeFileSync(join(workspace, name), png);
  writeFileSync(join(root, name), png);
  writeFileSync(join(workspace, 'notes.md'), '# Notes');
  const invoke = createIpcInvoker(createIpcRoutes({ manager: {}, appRoot: root, dataDir: root }));
  const opts = { workspacePath: workspace, workspaceImageOnly: true };
  for (const target of [encodeURI(name), join(workspace, name), pathToFileURL(join(workspace, name)).href]) {
    const result = await invoke('hub:readFilePreview', target, opts);
    assert.equal(result.kind, 'image');
    assert.equal(result.name, name);
    assert.equal(result.dataUrl, 'data:image/png;base64,' + png.toString('base64'));
  }
  for (const target of ['../' + name, join(root, name), 'notes.md', 'missing.png']) {
    assert.equal((await invoke('hub:readFilePreview', target, opts)).ok, false);
  }
  assert.equal(readFilePreview(join(root, name)).ok, true);
});
