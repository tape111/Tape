import { cpSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveElectronRuntime } from './electron-runtime.mjs';
import { thirdPartyNotices } from './third-party.mjs';
import { listDesktopPayload } from './package-payload.mjs';
import { verifyTapeResources, writeTapeResources } from './windows-resources.mjs';
import { readFile } from 'node:fs/promises';

if (process.platform !== 'win32') throw new Error('Run this packaging command on Windows.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runtime = resolveElectronRuntime();
const destination = resolve(process.argv[2] ?? join(root, 'dist-release', `Tape-win32-${runtime.arch}`));
if (existsSync(destination)) throw new Error(`Choose a new output folder: ${destination}`);
const app = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const payload = listDesktopPayload(root);
const notices = thirdPartyNotices(root);

mkdirSync(destination, { recursive: true });
cpSync(dirname(runtime.executable), destination, { recursive: true });
if (basename(runtime.executable).toLowerCase() !== 'tape.exe') {
  renameSync(join(destination, basename(runtime.executable)), join(destination, 'Tape.exe'));
}
const resourceEditor = process.env.TAPE_RCEDIT_EXECUTABLE?.trim();
const executable = join(destination, 'Tape.exe');
const icon = join(root, 'assets', 'tape.ico');
const ico = await readFile(icon);
if (resourceEditor) {
  const result = spawnSync(resourceEditor, [executable, '--set-icon', icon,
    '--set-version-string', 'ProductName', 'Tape', '--set-version-string', 'FileDescription', 'Tape',
    '--set-version-string', 'InternalName', 'Tape', '--set-version-string', 'OriginalFilename', 'Tape.exe',
    '--set-file-version', app.version, '--set-product-version', app.version],
  { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (result.status !== 0) {
    throw new Error('Could not write Tape executable resources: ' + (result.error?.message || result.stderr || result.status));
  }
} else {
  writeTapeResources(executable, ico, app.version);
}
verifyTapeResources(executable, ico);
// Electron ships its own LICENSE at the distribution root.
cpSync(join(root, 'LICENSE'), join(destination, 'LICENSE-Tape.txt'));
cpSync(join(root, 'NOTICE'), join(destination, 'NOTICE-Tape.txt'));
cpSync(join(root, 'docs', 'UNINSTALL.txt'), join(destination, 'UNINSTALL.txt'));
writeFileSync(join(destination,'THIRD-PARTY-NOTICES.txt'), notices);
for (const name of ['privacy','terms']) cpSync(join(root,'docs',name+'.md'),join(destination,name+'.txt'));
const resources = join(destination, 'resources');
const defaultApp = join(resources, 'default_app.asar');
if (existsSync(defaultApp)) unlinkSync(defaultApp);
const packaged = join(resources, 'app');
mkdirSync(packaged);
for (const file of payload) cpSync(join(root, file), join(packaged, file));
// Ship only the Windows runtime, worker and notices. Keep source, maps and tests out.
for (const file of [
  '@xterm/xterm/LICENSE', '@xterm/addon-fit/LICENSE', 'node-pty/package.json', 'node-pty/LICENSE',
  ...['index','utils','types','interfaces','terminal','eventEmitter2','conpty_console_list_agent',
      'windowsConoutConnection','windowsPtyAgent','windowsTerminal','worker/conoutSocketWorker','shared/conout']
    .map(name => 'node-pty/lib/'+name+'.js'),
  ...['conpty.node','conpty_console_list.node','pty.node','winpty-agent.exe','winpty.dll']
    .map(name => 'node-pty/prebuilds/win32-'+runtime.arch+'/'+name)
]) cpSync(join(root,'node_modules',file),join(packaged,'node_modules',file));
writeFileSync(join(packaged, 'package.json'), JSON.stringify({
  name: 'tape', productName: 'Tape', version: app.version, description: app.description, main: app.main,
  license: app.license, repository: app.repository,
}, null, 2) + '\n');
console.log(`Unsigned Windows build: ${destination}`);
