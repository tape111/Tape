import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, rename, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from './fsjson';
import type { TapeUpdateState } from '../shared/tape-update';
import { spki } from '../shared/update-key.json';
import { repository } from '../../package.json';

export const tapeRepository = repository.url.replace(/\.git$/, '');
const publisher = createPublicKey({key: Buffer.from(spki,'base64'), type:'spki', format:'der'});
const versionId = /^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}$/;
type Release = { version: string; file: string; size: number; sha256: string };
type Download = (url: string, max: number, write: (chunk: Uint8Array) => Promise<void>) => Promise<void>;

export function compareVersions(a: string, b: string) {
  if (!versionId.test(a) || !versionId.test(b)) throw Error('invalid');
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  return left[0]-right[0] || left[1]-right[1] || left[2]-right[2];
}

export function verifyTapeRelease(raw: string, key = publisher): Release {
  if (raw.length > 8192) throw Error('invalid');
  const packet = JSON.parse(raw);
  if (typeof packet?.message !== 'string' || typeof packet?.signature !== 'string') throw Error('invalid');
  const bytes = Buffer.from(packet.message,'base64');
  if (!verify('sha256', bytes, key, Buffer.from(packet.signature,'base64'))) throw Error('invalid');
  const {version, file, size, sha256} = JSON.parse(bytes.toString('utf8')) ?? {};
  if (typeof version !== 'string' || !versionId.test(version) || file !== 'Tape-'+version+'-win-x64-setup.exe' ||
      !Number.isSafeInteger(size) || size <= 0 || size > 512 * 1024 * 1024 ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('invalid');
  return {version, file, size, sha256};
}

// No URL, public key, filename, digest or installer arguments come from the renderer.
const download: Download = async (url, max, write) => {
  const signal = AbortSignal.timeout(max <= 8192 ? 15_000 : 300_000);
  for (let hop = 0; hop < 5; hop++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.port || target.username || target.password ||
        !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(target.hostname)) throw Error('invalid');
    const response = await fetch(target, {signal, redirect:'manual', credentials:'omit'});
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw Error('invalid');
      url = new URL(location, target).href;
      continue;
    }
    if (response.status === 404) throw Error('unpublished');
    if (response.status !== 200 || !response.body) throw Error('offline');
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const {done,value} = await reader.read();
        if (done) return;
        if ((size += value.byteLength) > max) throw Error('invalid');
        await write(value);
      }
    } finally { await reader.cancel().catch(()=>{}); }
  }
  throw Error('invalid');
};

async function fileMatches(file: string, release: Release) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size !== release.size || stat.nlink !== 1) return false;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex') === release.sha256;
  } catch { return false; }
}

export class TapeUpdates {
  private readonly file: string;
  private state: TapeUpdateState;
  private pending = false;

  constructor(private readonly folder: string, current: string, private readonly request: Download = download,
      private readonly key: KeyObject = publisher) {
    this.file = join(folder, 'state.json');
    const saved = readJson<Partial<TapeUpdateState>>(this.file, {}) ?? {};
    const valid = (value?: string) => typeof value === 'string' && versionId.test(value);
    const previous = saved.ready === current && valid(saved.current) && compareVersions(saved.current!,current)<0
      ? saved.current : saved.previous;
    const newer = (v?: string) => valid(v) && compareVersions(v!,current)>0 ? v : undefined;
    this.state = { current, automatic: saved.automatic === true,
      checkedAt: typeof saved.checkedAt === 'string' && Number.isFinite(Date.parse(saved.checkedAt)) ? saved.checkedAt : undefined,
      issue: saved.issue === 'offline' || saved.issue === 'unpublished' || saved.issue === 'invalid' ? saved.issue : undefined,
      available: newer(saved.available), ready: newer(saved.ready),
      previous: valid(previous) && compareVersions(previous!,current)<0 ? previous : undefined };
  }
  status(): TapeUpdateState { return {...this.state, busy: this.pending}; }
  due(now = Date.now()) {
    const last = Date.parse(this.state.checkedAt ?? '');
    return !this.pending && this.state.automatic && (!Number.isFinite(last) || last > now || now-last >= 86_400_000);
  }
  private save(next: Partial<TapeUpdateState>) {
    const merged = {...this.state,...next};
    writeJsonAtomic(this.file,merged);
    this.state = merged;
  }
  setAutomatic(automatic: boolean) { this.save({automatic}); return this.status(); }
  private async manifest(version?: string) {
    const prefix = version ? 'download/v'+version : 'latest/download';
    const chunks:Buffer[]=[];
    await this.request(tapeRepository+'/releases/'+prefix+'/tape-update.json',8192,async b=>{chunks.push(Buffer.from(b));});
    const raw = Buffer.concat(chunks).toString('utf8');
    const release = verifyTapeRelease(raw,this.key);
    if (version && release.version !== version) throw Error('invalid');
    return {release,raw};
  }
  private async stage({release,raw}: {release:Release;raw:string}) {
    await mkdir(this.folder,{recursive:true});
    const file = join(this.folder,release.file);
    if (!await fileMatches(file,release)) {
      const tmp = await mkdtemp(join(this.folder,'part-'));
      const part = join(tmp,'installer.part');
      try {
        const handle = await open(part,'wx');
        try {
          await this.request(tapeRepository+'/releases/download/v'+release.version+'/'+release.file,release.size,
            async b=>{await handle.writeFile(b);});
        } finally { await handle.close(); }
        if (!await fileMatches(part,release)) throw Error('invalid');
        await rename(part,file);
      } finally {
        await unlink(part).catch(()=>{});
        await rmdir(tmp).catch(()=>{});
      }
    }
    writeJsonAtomic(file+'.json', JSON.parse(raw));
  }
  async checkedFile(version: string) {
    if (!versionId.test(version)) throw Error('invalid');
    const file = join(this.folder,'Tape-'+version+'-win-x64-setup.exe');
    const info = await lstat(file+'.json');
    if (!info.isFile() || info.size > 8192) throw Error('invalid');
    const release = verifyTapeRelease(await readFile(file+'.json','utf8'),this.key);
    if (release.version !== version || !await fileMatches(file,release)) throw Error('invalid');
    return file;
  }
  async check(fetchInstaller = false) {
    if (this.pending) return this.status();
    this.pending = true;
    try {
      const info = await this.manifest();
      const version = info.release.version;
      const next = compareVersions(version,this.state.current)>0 ? version : undefined;
      this.save({ issue:undefined, checkedAt:new Date().toISOString(), available:next,
        ready: next && next===this.state.ready ? next : undefined });
      if (next && fetchInstaller) {
        // Keep an authenticated recovery installer for the current build before staging a replacement.
        try { await this.checkedFile(this.state.current); }
        catch { await this.stage(await this.manifest(this.state.current)); }
        await this.stage(info);
        this.save({ready:next});
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const issue = message==='unpublished' ? 'unpublished' : (error instanceof TypeError || message==='offline' ||
        (error instanceof Error && error.name==='TimeoutError')) ? 'offline' : 'invalid';
      this.save({issue,checkedAt:new Date().toISOString(),ready:undefined});
    } finally { this.pending = false; }
    return this.status();
  }
}
