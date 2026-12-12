import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {ConfigStore,workbenchGit,taskCheckpoint,getFileDiff,SchedulerService} from '../dist-electron/core.mjs';

test('Reading preferences persist, validate font sizes and reset to defaults',t=>{
  const dir=mkdtempSync(join(tmpdir(),'tape-reader-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new ConfigStore(dir,dir);
  store.save({...store.get(),ui:{chatFontSize:18,compactLayout:true,keyboardShortcuts:false,reduceMotion:true}});
  const next=new ConfigStore(dir,dir);
  const ui=next.get().ui;
  assert.equal(ui.chatFontSize,18);
  assert.equal(ui.compactLayout,true);
  assert.equal(ui.keyboardShortcuts,false);
  assert.equal(ui.reduceMotion,true);
  const reset=next.save({...next.get(),ui:{chatFontSize:40,compactLayout:false,keyboardShortcuts:true,reduceMotion:false}});
  assert.equal(reset.ui.chatFontSize,undefined);
  assert.equal(reset.ui.reduceMotion,undefined);
  assert.notEqual(reset.ui.keyboardShortcuts,false);
});

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'tape-dev-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));
  const root=join(dir,'测试 repo');
  mkdirSync(root);
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:'pipe'}).trim();
  const file='note file.txt';
  const initial=Array.from({length:40},(_,i)=>'sample '+i+'\n').join('');
  const ctx={dataDir:dir,inUse:()=>false,createChat:()=> 'chat',open:async()=>assert.fail('unexpected network')};
  const call=op=>workbenchGit(root,op,ctx);
  git(root,'init','-b','main');
  git(root,'config','user.name','Local test');
  git(root,'config','user.email','fixture@example.test');
  git(root,'config','core.autocrlf','false');
  git(root,'config','commit.gpgsign','false');
  writeFileSync(join(root,file),initial);
  git(root,'add','.');
  git(root,'commit','-m','baseline');
  return {dir,root,git,call,initial,file,ctx};
}

test('Hunks preserve adjacent user changes, reject stale diffs and support unstaging and discard',async t=>{
  const {root,call,file,initial,git}=fixture(t);
  const actual=join(root,file);
  writeFileSync(actual,initial.replace('sample 2\n','ONE\n').replace('sample 35','TWO'));
  const diff=(await getFileDiff(root,file,'unstaged')).diff;
  const op={kind:'hunk',action:'stage',path:file,diff,index:1};
  await assert.rejects(call({...op,diff:diff+'changed'}));
  await call(op);
  assert.match(git(root,'diff','--cached'),/TWO/);
  assert.doesNotMatch(git(root,'diff','--cached'),/ONE/);
  await assert.rejects(call(op));
  await call({...op,action:'unstage',index:0,diff:(await getFileDiff(root,file,'staged')).diff});
  assert.equal(git(root,'diff','--cached'),'');
  await call({...op,action:'discard',index:0});
  assert.equal(readFileSync(actual,'utf8'),initial.replace('sample 35','TWO'));
});

test('Stage, commit and branch require valid paths and unchanged staged content',async t=>{
  const {root,call,file,git}=fixture(t);
  await assert.rejects(call({kind:'file',action:'stage',path:'../a'}));
  await assert.rejects(call({kind:'branch',branch:'-f'}));
  await call({kind:'branch',branch:'test/feature'});
  writeFileSync(join(root,file),'hi');
  await call({kind:'file',action:'stage',path:file});
  const {repo}=await call({kind:'git'});
  assert.deepEqual(repo.staged,[file]);
  await assert.rejects(call({kind:'commit',title:'test',tree:'changed',head:repo.head}));
  await call({kind:'commit',title:'test',tree:repo.tree,head:repo.head});
  assert.equal(git(root,'log','-1','--format=%s'),'test');
  await assert.rejects(call({kind:'push',branch:repo.branch,head:repo.head}));
  git(root,'remote','add','origin','https://github.com/test/fixture.git');
  const current=(await call({kind:'git'})).repo;
  assert.equal(current.origin,'test/fixture');
  git(root,'remote','set-url','--push','origin','https://github.com/test/different.git');
  await assert.rejects(call({kind:'push',branch:current.branch,head:current.head,origin:current.origin}),/origin/);
});

test('Public repository PR, checks and inline comments use the selected branch with no automatic post',async t=>{
  const {ctx,call,git,root}=fixture(t);
  git(root,'remote','add','origin','https://github.com/test/fixture.git');
  await call({kind:'branch',branch:'feature/preview'});
  let url;
  ctx.open=async value=>{url=value;};
  await call({kind:'pullRequest'});
  assert.equal(url,'https://github.com/test/fixture/compare/feature%2Fpreview?expand=1');
  const requests=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    requests.push(url);
    assert.equal(options.method || 'GET','GET');
    assert.equal(options.redirect,'error');
    const body=url.endsWith('/check-runs') ? {total_count:1,check_runs:[{name:'tests',conclusion:'success'}]} :
      url.includes('/comments?')?[{path:'README',line:2,body:'sample review',user:{login:'fixture'}}]:[{number:3,title:'sample PR'}];
    return {ok:true,json:async()=>body};
  });
  const {note}=await call({kind:'checks'});
  assert.match(note,/tests · success/);
  assert.match(note,/PR #3/);
  assert.match((await call({kind:'comments',number:3})).note,/sample review/);
  assert.equal(requests.length,3);
  assert.ok(requests.every(url=>url.startsWith('https://api.github.com/repos/test/fixture/')));
});

test('Worktrees prevent dirty, stale, busy, unmerged and ignored-file removal',async t=>{
  const {ctx,root,git,call,file,initial}=fixture(t);
  await call({kind:'isolate',title:'separate'});
  const {repo}=await call({kind:'git'});
  const tree=repo.trees[0];
  writeFileSync(join(tree.path,file),'other');
  assert.equal(readFileSync(join(root,file),'utf8'),initial);
  const base={treeId:tree.id,head:repo.head};
  await assert.rejects(call({...base,kind:'treePreview'}));
  git(tree.path,'add','.');
  git(tree.path,'commit','-m','new');
  const {preview}=await call({...base,kind:'treePreview'});
  assert.deepEqual(preview.files,[file]);
  const op={...base,tip:preview.tip};
  await assert.rejects(call({...op,kind:'removeTree'}));
  await assert.rejects(call({...op,kind:'integrate',tip:repo.head}));
  ctx.inUse=()=>true;
  await assert.rejects(call({...op,kind:'integrate'}));
  ctx.inUse=()=>false;
  await call({...op,kind:'integrate'});
  assert.equal(readFileSync(join(root,file),'utf8'),'other');
  const remove={...op,head:op.tip,kind:'removeTree'};
  writeFileSync(join(root,'.git','info','exclude'),'*.log\n');
  writeFileSync(join(tree.path,'local.log'),'keep');
  await assert.rejects(call(remove));
  rmSync(join(tree.path,'local.log'));
  await call(remove);
  assert.equal(existsSync(tree.path),false);
});

test('Divergence shows overlapping paths and allows non-overlapping file import without commit',async t=>{
  const {root,git,call,file}=fixture(t);
  await call({kind:'isolate',title:'isolated'});
  const {repo}=await call({kind:'git'});
  const tree=repo.trees[0];
  for(const cwd of [root,tree.path]) {
    writeFileSync(join(cwd,file),cwd);
    if(cwd!==root) writeFileSync(join(cwd,'extra.md'),'ok\n');
    git(cwd,'add','.');
    git(cwd,'commit','-m','edit');
  }
  const base={treeId:tree.id,head:git(root,'rev-parse','HEAD')};
  const {preview}=await call({...base,kind:'treePreview'});
  assert.deepEqual(preview.conflicts,[file]);
  assert.equal(preview.fastForward,false);
  const op={kind:'integrate',...base,tip:preview.tip};
  await assert.rejects(call({...op,paths:[file]}));
  await call({...op,paths:['extra.md']});
  assert.equal(readFileSync(join(root,file),'utf8'),root);
  assert.equal(readFileSync(join(root,'extra.md'),'utf8'),'ok\n');
  assert.equal(git(root,'rev-parse','HEAD'),base.head);
});

test('Schedule execution waits for matching terminal result and never replays a crash',async t=>{
  const {dir,root}=fixture(t);
  let count=0;
  const callbacks={onTrigger:async()=>({sessionId:'s',messageId:'m'+(++count)})};
  const service=new SchedulerService(dir,callbacks);
  const task=service.save({name:'test',workspacePath:root,prompt:'test',agent:'codex',kind:'interval',intervalMinutes:60,enabled:true});
  await service.runNow(task.id);
  assert.equal(service.list()[0].lastStatus,'running');
  assert.equal((await service.runNow(task.id)).ok,false);
  service.settle('s','another','failed');
  assert.equal(service.list()[0].runCount,0);
  service.settle('s','m1','failed','expected');
  service.settle('s','m1','completed');
  assert.equal(service.list()[0].lastError,'expected');
  await service.runNow(task.id);
  const next=new SchedulerService(dir,callbacks);
  assert.equal(count,2);
  assert.deepEqual(next.list()[0].history.map(h=>h.status),['failed','failed']);
  const rebound=next.save({...next.list()[0],sessionId:''});
  assert.equal(rebound.sessionId,undefined);
  await next.runNow(task.id);
  next.settle('s','m3','completed');
  assert.equal(next.list()[0].runCount,3);
  assert.equal(next.list()[0].history[0].status,'completed');
});

test('Recovery tracks evidence, retains steering and never resumes denial or untrusted imports',async t=>{
  const {root,file}=fixture(t);
  const reply={id:'m',role:'assistant',status:'failed',approvals:[{decision:'allow_once',kind:'edit',outcome:{status:'applied',paths:[file]}}]};
  const session={workspacePath:root,messages:[{role:'user',text:'initial'},reply,{role:'user',nativeGuidance:{messageId:'m'},text:'guidance'}]};
  const receipt=await taskCheckpoint(session,'m');
  assert.match(receipt.prompt,/guidance/);
  writeFileSync(join(root,file),'external');
  assert.notEqual((await taskCheckpoint(session,'m')).fingerprint,receipt.fingerprint);
  reply.sourceUntrusted=true;
  await assert.rejects(taskCheckpoint(session,'m'));
  reply.sourceUntrusted=false;
  reply.approvals[0].decision='deny';
  await assert.rejects(taskCheckpoint(session,'m'));
});
