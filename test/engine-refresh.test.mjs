import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  RefreshTracker, UsageStore, ClientUpdates, clientKind, managedReplacement, AgentRunner,
  newerCodexVersion, discoverManagedCodex, ConfigStore, modelSearchTerms, matchesModelName,
  readEngineLimit, nativeLimits, parseCatalog, apiCatalog, queryCodexCatalog,
  mainQuota, quotaWindow, countdown, nextRefreshDeadline, EngineManager, engineProfilePath, hasAlternateQuota, recentDshModels,
} from '../dist-electron/core.mjs';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tape-refresh-'));
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return dir;
}
test('model search handles compact, reversed, normalized names and IDs', () => {
  const list = parseCatalog([
    {model:'gpt-6.3-astra',displayName:'GPT-6.3-Astra'},
    {model:'gpt-6.2-astra'}, {model:'gpt-6.3-sol'},
    {model:'gpt-6.3-astra-internal',hidden:true}, {model:'review',visibility:'hide'},
  ]);
  for (const query of ['Astra6.3','6.3 ASTRA','ＧＰＴ-６.３-Astra','gpt-6.3-astra']) {
    assert.deepEqual(list.filter(m=>matchesModelName(m,modelSearchTerms(query))).map(m=>m.id),['gpt-6.3-astra']);
  }
  assert.equal(list.filter(m=>matchesModelName(m,modelSearchTerms(''))).length,3);
  assert.equal(matchesModelName({id:'provider/other-model',label:'Other name'}, modelSearchTerms('provider/other')),true);
});

test('Codex compares CLI versions numerically and treats releases ahead of prereleases', () => {
  const latest = 'codex-cli 0.177.1', old = 'codex-cli 0.167.0-alpha.4.1';
  assert.ok(newerCodexVersion(latest, old));
  assert.ok(newerCodexVersion(latest, latest + '-alpha.1'));
  assert.ok(newerCodexVersion('codex-cli 1.10.0', 'codex-cli 1.9.0'));
  assert.ok(!newerCodexVersion(old, latest));
  assert.ok(!newerCodexVersion(latest, latest));
  assert.ok(!newerCodexVersion('unrecognized', latest));
});

test('automatic Codex discovery preserves custom, pinned and concurrently edited paths',
  {skip:process.platform!=='win32'},async t=>{
  const dir=temp(t), previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=dir;
  t.after(()=>{if(previous) process.env.LOCALAPPDATA=previous; else delete process.env.LOCALAPPDATA;});
  const custom=join(dir,'private','codex.exe');
  const first=join(dir,'OpenAI','Codex','bin','old','codex.exe');
  const second=join(dir,'OpenAI','Codex','bin','new','codex.exe');
  for(const path of [first, second, custom]) {mkdirSync(dirname(path),{recursive:true});writeFileSync(path,'fixture');}
  assert.equal(await discoverManagedCodex(custom),custom);
  assert.equal(managedReplacement('codex',first,custom),first);
  const config=new ConfigStore(dir,dir);
  const update=(exePath,autoDiscover)=>{
    const draft=config.get();
    Object.assign(draft.engines.codex,{exePath,autoDiscover});
    config.save(draft);
  };
  update(first,false);
  config.followCodexUpdate(first,second);
  assert.equal(config.autoDetect().engines.codex.exePath,first);
  update(custom,true);
  config.followCodexUpdate(first,second);
  assert.equal(config.get().engines.codex.exePath,custom);
  update(first,true);
  const old=config.get().engines.codex.exePath;
  const alternative=old===first?second:first;
  config.followCodexUpdate(old,alternative);
  assert.equal(config.get().engines.codex.exePath,alternative);
});

const now = Date.parse('2026-12-12T01:00:00Z');
const later = ms => new Date(now + ms).toISOString();
test('Codex primary is not necessarily weekly and additional buckets remain separate', () => {
  const p = {limitId:'codex',primary:{windowDurationMins:300,usedPercent:23,resetsAt:(now+20000)/1000},
    secondary:{windowDurationMins:10080,usedPercent:98,resetsAt:now+45000}};
  const q = nativeLimits({rateLimits:p, rateLimitsByLimitId:{codex:p,spark:{limitName:'Spark',primary:{windowDurationMins:30,usedPercent:100}}}});
  assert.deepEqual(q.quotaLines.map(l=>quotaWindow(l.window)),['5h','7d','30m']);
  assert.equal(q.balanceText,undefined);
  const engine={agent:'codex',quotaLines:q.quotaLines};
  assert.equal(mainQuota(engine,now).remaining,'2%');
  assert.equal(nextRefreshDeadline([engine],now),now+20000);
  assert.equal(nextRefreshDeadline([engine],now+20000),now+45000);
  assert.equal(nextRefreshDeadline([engine],now+45000),Infinity);
  assert.equal(mainQuota({...engine,quotaLines:q.quotaLines.slice(0,2)},now+45000),undefined);
  assert.equal(nextRefreshDeadline([{...engine,enabled:false}],now),Infinity);
  assert.equal(nextRefreshDeadline([{rateLimitUntil:later(400)}],now),now+400);
  assert.equal(quotaWindow('Usage Limit Remaining'),'');
});

test('Anti shows the tightest window within the group and retains other groups', () => {
  const quotaLines = [{group:'Gemini Models',window:'Five Hour Limit Remaining',remaining:'100%',resetAt:''},
    {group:'Gemini Models',window:'Weekly Limit Remaining',remaining:'1%',resetAt:later(5000)},
    {group:'Claude and GPT models',window:'Weekly Limit Remaining',remaining:'0%',resetAt:''}];
  assert.equal(mainQuota({agent:'anti',quotaLines},now).remaining,'1%');
  assert.equal(mainQuota({agent:'anti',quotaLines},now+5001).remaining,'100%');
  assert.equal(countdown(later(1500),now),'2s');
  assert.equal(countdown(later(13*60000+3000),now),'13m 3s');
  assert.equal(countdown(later(26*3600000),now),'1d 2h');
  assert.equal(countdown(later(26*3600000),now,true),'1d');
  assert.equal(countdown(later(-1),now),'');
});

test('real reset windows override estimated cooldowns and roll across midnight', t => {
  const dir=temp(t);
  const store = new UsageStore(dir);
  const error='Individual quota reached. Resets in 93h40m24s.';
  assert.equal(readEngineLimit(error,now).resetAt,later(337224000));
  const entry=store.recordError('anti',error,true);
  assert.ok(Date.parse(entry.rateLimitUntil)-Date.now()>93*3600000);
  assert.equal(entry.estimatedReset,false);
  const guess=store.recordError('codex','429 Too many requests',true);
  assert.equal(guess.estimatedReset,true);
  assert.equal(readEngineLimit('429 Retry-After: 12',now).resetAt,later(12000));
  const file=join(dir,'usage-daily.json');
  const day=Object.values(JSON.parse(readFileSync(file,'utf8')))[0];
  writeFileSync(file,JSON.stringify({'2001-01-01':day}));
  const restored=new UsageStore(dir);
  assert.equal(restored.getToday('anti').rateLimitUntil,entry.rateLimitUntil);
  assert.equal(restored.getToday('anti').calls,0);
  restored.recordCompletion('anti',45);
  assert.equal(restored.getToday('anti').rateLimitUntil,undefined);
  store.recordError('dsh','429 resets at 2001-01-01T00:00:00Z',true);
  assert.equal(store.getToday('dsh').lastError,undefined);
});

test('metadata tasks deduplicate, retain last sample time on error and invalidate on profile changes',async()=>{
  const r=new RefreshTracker();
  let count=0;
  await Promise.all([1,2,3].map(()=>r.once('codex',async()=>++count)));
  assert.equal(count,1);
  r.mark('codex','quota','native',undefined,later(0));
  r.mark('codex','quota','unavailable','offline');
  assert.equal(r.info('codex','quota').updatedAt,later(0));
  assert.equal(r.info('codex','quota').stale,true);
  r.mark('codex','models','cache','offline');
  assert.equal(r.info('codex','models').updatedAt,undefined);
  const signal=r.signal;
  r.reset();
  assert.equal(signal.aborted,true);
  assert.equal(r.info('codex','quota'),undefined);
});

test('catalogues reject hidden, duplicate, or malformed model IDs and accept API pagination',async t=>{
  assert.deepEqual(parseCatalog([{model:'gpt',displayName:'Alpha'},{id:'gpt'},{id:'x',hidden:true},{id:'e\nd'},null]),[{id:'gpt',label:'Alpha'}]);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls.push(String(url));
    assert.equal(init.redirect,'error');
    if(calls.length===3){
      assert.equal(init.headers.Authorization,'Bearer fixture');
      return Response.json({data:[{id:'deepseek-next'}]});
    }
    if(calls.length>3)return new Response('',{status:401});
    assert.equal(init.headers['x-api-key'],'fixture');
    return Response.json({data:[{id:'claude-'+calls.length}],last_id:'cursor',has_more:calls.length===1});
  });
  assert.equal((await apiCatalog('claude','fixture')).length,2);
  assert.match(calls[1],/after_id=cursor/);
  assert.equal((await apiCatalog('dsh','fixture'))[0].id,'deepseek-next');
  assert.equal(calls[2],'https://api.deepseek.com/models');
  await assert.rejects(apiCatalog('dsh','fixture'),/credentials/);
});

test('missing app-server and pre-canceled calls do not create an engine conversation',async t=>{
  const dir=temp(t);
  assert.deepEqual(await queryCodexCatalog(join(dir,'missing.exe'),dir),{});
  assert.deepEqual(await queryCodexCatalog(process.execPath,dir,AbortSignal.abort()),{});
});

test('isolated cache fallback does not clear a real error or synthesize live quota',async t=>{
  const dir=temp(t);
  const manager=new EngineManager({appRoot:dir,dataDir:dir,defaultWorkspace:dir,disableBackgroundServices:true});
  t.after(()=>manager.shutdown());
  const cfg=manager.getConfig();
  for(const [id,engine] of Object.entries(cfg.engines)) engine.enabled=id==='codex';
  cfg.engines.codex.exePath=process.execPath;
  manager.saveConfig(cfg);
  const home=engineProfilePath(dir,'codex');
  mkdirSync(home,{recursive:true});
  writeFileSync(join(home,'models_cache.json'),JSON.stringify({models:[{slug:'cached-v2',display_name:'Cached'}]}));
  manager.usageStore.recordError('codex','fixture failure',false);
  const status=(await manager.refreshAllQuotasAndModels()).find(s=>s.agent==='codex');
  assert.equal(status.lastError,'fixture failure');
  assert.equal(status.modelRefresh.source,'cache');
  assert.equal(status.modelRefresh.stale,true);
  assert.equal(status.quotaRefresh.updatedAt,undefined);
  assert.equal(status.quotaRefresh.source,'unavailable');
  assert.equal(manager.listSessions().length,0);
});

test('runner pauses new work during an update and drains it on unlock',()=>{
  let prepared=0;
  const runner=new AgentRunner({agent:'anti',maxConcurrent:1,maxRuntimeMs:10000,
    logger:{error(){}},store:{create:()=>({jobId:'job'}),get:()=>({}),finish:()=>({})},
    callbacks:{prepare(){prepared++;throw Error('fixture stops before spawn');}}});
  runner.setMaintenance(true);
  runner.submit({label:'fixture'});
  assert.deepEqual(runner.getStats(),{activeJobs:0,queuedJobs:1});
  runner.setMaintenance(false);
  assert.equal(prepared,1);
  assert.equal(runner.getStats().queuedJobs,0);
});

test('non-standalone executables never self-upgrade',async t=>{
  const dir=temp(t);
  const service=new ClientUpdates(dir,async()=>assert.fail('must not run'));
  for (const id of ['codex','opencode','claude','dsh','anti']){
    const file=join(dir,id+'.exe');
    assert.equal(service.due(id,file),false);
    assert.throws(()=>service.setAutomatic(id,file,true));
    await assert.rejects(service.execute(id,file,true));
  }
});

test('opt-in client upgrade is bound to a known install, verified and rate limited',{skip:process.platform!=='win32'},async t=>{
  const dir=temp(t);
  const previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=dir;
  t.after(()=>{ if(previous) process.env.LOCALAPPDATA=previous; else delete process.env.LOCALAPPDATA; });
  const path=join(dir,'agy','bin','agy.exe');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,'fixture, not executable');
  const calls=[];
  const run=async(file,args,opts)=>{
    assert.equal(file,path);
    assert.ok(opts.cwd.startsWith(dir));
    assert.equal(opts.env.GOOGLE_API_KEY,undefined);
    calls.push(args);
    return {code:0,stdout:calls.length===1?'v1.2.3':'v1.2.4',stderr:''};
  };
  const service=new ClientUpdates(dir,run);
  assert.equal(clientKind('anti',path),'standalone');
  assert.equal(service.due('anti',path),false);
  service.setAutomatic('anti',path,true);
  assert.equal(service.due('anti',path),true);
  const result=await service.execute('anti',path,true);
  assert.equal(result.result,'updated');
  assert.deepEqual(calls,[['--version'],['update'],['--version']]);
  const restored=new ClientUpdates(dir,run);
  assert.equal(restored.due('anti',path),false);
  assert.equal(restored.due('anti',path,Date.now()+86401000),true);
  restored.setAutomatic('anti',path,false);
  assert.equal(restored.due('anti',path,Date.now()+86401000),false);
  const codex=join(dir,'OpenAI','Codex','bin','new','codex.exe');
  mkdirSync(dirname(codex),{recursive:true});
  writeFileSync(codex,'fixture');
  assert.equal(managedReplacement('codex',join(dir,'OpenAI','Codex','bin','old','codex.exe'),codex),codex);
  assert.equal(managedReplacement('codex',path,codex),path);
});

test('only a different explicitly selected Anti model with current group capacity can resume',()=>{
  const e={agent:'anti',models:[{id:'sonnet',label:'Claude Sonnet'},{id:'gemini',label:'Gemini'}],
    quotaRefresh:{source:'native'},quotaLines:[{group:'Gemini Models',remaining:'0%',resetAt:''},
      {group:'Claude and GPT models',remaining:'17%',resetAt:''}]};
  assert.equal(hasAlternateQuota(e,'sonnet','gemini'),true);
  assert.equal(hasAlternateQuota(e,'gemini','sonnet'),false);
  assert.equal(hasAlternateQuota(e,'sonnet','sonnet'),false);
  assert.equal(hasAlternateQuota(e,'unknown','gemini'),false);
  e.quotaRefresh.stale=true;
  assert.equal(hasAlternateQuota(e,'sonnet','gemini'),false);
});
test('DeepSeek catalog fallback reads only bounded private session metadata',async t=>{
  const home=temp(t);
  const dir=join(home,'storages','session_projcache','sessions');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'broken.json'),'{');
  writeFileSync(join(dir,'current.json'),JSON.stringify({record:{identity:{profile:'headless'},rows:{modelSelection:{val:{lastUsed:{model:'deepseek-fixture'}}}}}}));
  const catalog=await recentDshModels(home);
  assert.equal(catalog.history,true);
  assert.equal(catalog.models[0].id,'deepseek-fixture');
  assert.equal((await recentDshModels(home,AbortSignal.abort())).history,false);
});
