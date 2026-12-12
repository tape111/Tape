import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {workspaceReadFacts,TapeUpdates,compareVersions,verifyTapeRelease,tapeRepository} from '../dist-electron/core.mjs';

test('release metadata, feedback and update URLs use the same project and license', () => {
  const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const pkg = JSON.parse(read('package.json'));
  const locked = JSON.parse(read('package-lock.json')).packages[''];
  assert.equal(tapeRepository, 'https://github.com/tape111/Tape');
  assert.equal(pkg.repository.url, tapeRepository + '.git');
  assert.equal(pkg.bugs, tapeRepository + '/issues');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(locked.license, pkg.license);
  assert.equal(locked.version, pkg.version);
  assert.ok(pkg.private, 'guard against unintended npm publication');
  assert.match(read('NOTICE'), /Tape contributors/);
  const license = read('LICENSE').replace(/\r\n/g, '\n');
  assert.equal(createHash('sha256').update(license).digest('hex'), 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30');
});

function root(t) {
  const path=mkdtempSync(join(tmpdir(),'tape-rc-'));
  t.after(()=>rmSync(path,{recursive:true,force:true,maxRetries:4}));
  return path;
}
test('read-only plans return consistent facts and reject partially recognized operations',t=>{
  const dir=root(t);
  mkdirSync(join(dir,'work'));mkdirSync(join(dir,'work','private'));
  const protectedDir=join(dir,'work','private');
  writeFileSync(join(dir,'work','package.json'),'{"name":"demo"}');
  writeFileSync(join(dir,'work','.env'),'sensitive');
  const ask=command=>workspaceReadFacts(command,dir,'work',protectedDir);
  assert.deepEqual(ask('Test-Path package.json; (Get-ChildItem -Name | Measure-Object).Count; Get-ChildItem -Name'),
    {path:'work/package.json',exists:true,count:1,entries:['package.json']});
  assert.deepEqual(ask('test-path package.json; TEST-PATH future.md'),{paths:[
    {path:'work/package.json',exists:true},{path:'work/future.md',exists:false}]});
  for(const text of ['Get-ChildItem .. -Name','Test-Path ../file','Test-Path .env','Test-Path private',
    'Test-Path x; Set-Content f value','Test-Path x; (Get-ChildItem -Name | Write-Output).Count',
    'Get-ChildItem -Recurse','(Get-ChildItem -Force).Count','Test-Path *.json','Test-Path x;'.repeat(20)]) {
    assert.equal(ask(text),undefined,text);
  }
});
test('the listing cap does not produce a false count',t=>{
  const dir=root(t);
  for(let i=0;i<44;i++)writeFileSync(join(dir,i+'.txt'),'');
  const info=workspaceReadFacts('(Get-ChildItem -Name).Count; Get-ChildItem -Name',dir);
  assert.equal(info.count,44);assert.equal(info.entries.length,40);assert.ok(info.truncated);
  for(let i=44;i<513;i++)writeFileSync(join(dir,i+'.txt'),'');
  assert.deepEqual(workspaceReadFacts('(Get-ChildItem -Name).Count',dir),{truncated:true});
});
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const file=Buffer.from('test-only update bytes');
function envelope(version,changes={}) {
  const bytes=Buffer.from(JSON.stringify({version,file:'Tape-'+version+'-win-x64-setup.exe',
    size:file.length,sha256:createHash('sha256').update(file).digest('hex'),...changes}));
  return JSON.stringify({message:bytes.toString('base64'),signature:sign('sha256',bytes,privateKey).toString('base64')});
}
function source(version,corrupt=false) {
  return async (url,limit,write)=>{
    assert.ok(url.startsWith('https://github.com/tape111/Tape/releases/'));
    if(url.endsWith('.json')) {
      const requested=url.match(/download\/v([\d.]+)\//)?.[1]||version;
      await write(Buffer.from(envelope(requested)));
    } else {
      assert.equal(limit,file.length);
      await write(file.subarray(0,4));
      await write(corrupt?Buffer.from('bad'):file.subarray(4));
    }
  };
}
test('update is pinned to the publisher, stable version, platform, size and exact filename',()=>{
  assert.ok(compareVersions('1.10.0','1.9.99')>0);
  assert.throws(()=>compareVersions('1.2.0-beta','1.1.1'));
  const valid=envelope('1.3.0');
  assert.equal(verifyTapeRelease(valid,publicKey).version,'1.3.0');
  assert.throws(()=>verifyTapeRelease(valid));
  for(const change of [{file:'other.exe'},{size:0},{size:2**31},{sha256:'invalid'}]) {
    assert.throws(()=>verifyTapeRelease(envelope('1.3.0',change),publicKey));
  }
  assert.throws(()=>verifyTapeRelease(JSON.stringify({...JSON.parse(valid),message:JSON.parse(envelope('2.0.0')).message}),publicKey));
});
test('an upgrade keeps a signed fallback and rechecks both installers before use',async t=>{
  const dir=root(t), u=new TapeUpdates(dir,'1.2.0',source('1.3.0'),publicKey);
  assert.equal(u.due(),false);
  u.setAutomatic(true);assert.equal(u.due(),true);
  assert.equal((await u.check()).available,'1.3.0');
  assert.equal((await u.check(true)).ready,'1.3.0');assert.equal(u.due(),false);
  assert.equal(u.due(Date.now()+86400100),true);
  const previous=await u.checkedFile('1.2.0');
  const resumed=new TapeUpdates(dir,'1.3.0',source('1.2.0'),publicKey);
  assert.equal(resumed.status().previous,'1.2.0');
  assert.equal((await resumed.check(true)).ready,undefined);
  assert.deepEqual(readFileSync(previous),file);
  const current=await u.checkedFile('1.3.0');
  writeFileSync(current,Buffer.alloc(file.length));await assert.rejects(u.checkedFile('1.3.0'));
  writeFileSync(previous+'.json',envelope('1.2.1'));await assert.rejects(resumed.checkedFile('1.2.0'));
  await assert.rejects(u.checkedFile('../1.3.0'));
});
test('interrupted, forged, offline and unpublished releases never start an installer',async t=>{
  for(const [request,issue] of [[source('1.4.0',true),'invalid'],[async()=>{throw Error('offline')},'offline'],
    [async()=>{throw Error('unpublished')},'unpublished'],...[ 'broken','null','{}','{"message":[]}' ].map(body=>[async(_url,_size,write)=>write(Buffer.from(body)),'invalid'])]){
    const dir=root(t), u=new TapeUpdates(dir,'1.2.0',request,publicKey);
    const result=await u.check(true);assert.equal(result.issue,issue);assert.equal(result.ready,undefined);
    assert.equal(new TapeUpdates(dir,'1.2.0',request,publicKey).status().issue,issue);
  }
});
