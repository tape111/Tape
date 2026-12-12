import test from 'node:test';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  assessWorker, workerEvidence, WorkspaceToolHost, readWorkspaceOption, describeWorkspaceRead,
  buildLeadSynthesisPrompt, parseCodexJsonEvent, parseDshJsonEvent, buildClaudeSpawnSpec,
  dshFailureDetail, computeWindowUsage, UsageStore, fileApprovalBatch, conversationReuseBlock, ApprovalBroker,
} from '../dist-electron/core.mjs';

const event = { id:'path', label:'workspace_action', status:'done',
  workspaceRead:{ operation:'listDirectory', source:'workspace_action', status:'completed', summary:'可见目录项共 0 个。' } };
const bad = { label:'process', status:'error', exitCode:1, detail:'secret stderr' };

test('Context is one inference, measured failed turns are kept and missing reports are distinct', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tape-usage-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const usage = { inputTokens:225456, cachedInputTokens:200448, outputTokens:1708, lastInputTokens:25950 };
  assert.equal(computeWindowUsage(usage,'codex').inputTokens,25950);
  const store = new UsageStore(dir);
  store.recordCompletion('codex',1,usage);
  store.recordError('codex','interrupted',false,4,{inputTokens:9});
  assert.equal(store.getToday('codex').inputTokens,225465);
  assert.equal(store.recordCompletion('anti',1).unreportedCalls,1);
});

test('Lead receives only the decision channel and execution outcome, never infers a manual approval', () => {
  const prompt = buildLeadSynthesisPrompt({ round:1,maxRounds:1,remainingDelegations:0,
    results:[{subtask:{id:'w',jobId:'1',agent:'codex',text:'done',status:'completed'},truncatedText:'done'}],
    operationReceipts:[{jobId:'1',actor:{channel:'workspace'},decision:'allow_once',kind:'workspace_write',
      outcome:{status:'applied',paths:['src/a.ts']}}, {jobId:'2',actor:{channel:'telegram',chatId:'private-id'}}] });
  assert.match(prompt,/"actor":"workspace","status":"applied"/);
  assert.doesNotMatch(prompt,/private-id|telegram".*chatId/);
});

test('DeepSeek Host extracts nested failure information without returning raw responses or tokens', () => {
  const detail = dshFailureDetail({kind:'error',error:{cause:{status:429,data:{error:{message:'quota exhausted'}}},
    message:'Bearer abcd https://example.test/path?token=fake',headers:{cookie:'private'}}});
  assert.match(detail,/429/);
  assert.match(detail,/quota exhausted/);
  assert.doesNotMatch(detail,/abcd|private|fake|example.test/);
  assert.equal(dshFailureDetail({kind:'error'}),'');
});

test('A file batch is scoped to disjoint, selected low-risk files in one workspace and turn', async t => {
  const dir = mkdtempSync(join(tmpdir(),'tape-batch-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const base = {sessionId:'s',messageId:'turn',workspacePath:dir,agent:'codex',kind:'workspace_write',risk:'low',
    ruleKey:'file',ruleLabel:'file',title:'edit',summary:'edit'};
  const file = path => ({networkAccess:'disabled',fileChanges:[{path,before:null,after:'ok'}],writeScopes:[path]});
  const one={...base,id:'1',details:file('a.txt')};
  const two={...base,id:'2',agent:'anti',details:file('b.txt')};
  for(const extra of [{sessionId:'other'},{messageId:'late'},{workspacePath:'different'},{risk:'high'},{risk:'medium'},
    {individualApproval:true},{aiReviewPending:true},{details:file('A.txt')},{details:{...two.details,requestedNetworkAccess:true}},
    {details:{...two.details,followUpCommand:{risk:'low'}}},{kind:'native_tool'},{kind:'permission_escalation'}]) {
    assert.deepEqual(fileApprovalBatch([one,{...two,...extra}],one),[]);
  }
  assert.deepEqual(fileApprovalBatch([one,two],one,{2:[]}),[]);
  assert.match(conversationReuseBlock({...one,individualApproval:true}),/单独确认/);
  const broker = new ApprovalBroker(dir,{});
  const jobs = [broker.request(one),broker.request(two)];
  const pending = broker.listPendingApprovals();
  const batch = fileApprovalBatch(pending,pending[0]);
  assert.equal(batch.length,2);
  const late = broker.request({...base,details:file('late.txt')});
  for(const r of batch) assert.ok(broker.resolve(r.id,'allow_once',undefined,{approvedFilePaths:r.details.writeScopes}).ok);
  const results = await Promise.all(jobs);
  assert.equal(new Set(results.map(r=>r.audit.id)).size,2);
  assert.ok(results.every(r=>r.audit.actor.channel==='desktop' && r.decision==='allow_once'));
  assert.equal(broker.listPendingApprovals().length,1);
  broker.resolve(broker.listPendingApprovals()[0].id,'deny');
  await late;
});

for (const agent of ['codex','anti','dsh','opencode','claude']) {
  test(agent + ' workers separate verified reads from blocked, partial, and reported goals', () => {
    const task = { agent, id:'s', kind:'review', status:'completed', title:'list', prompt:'必须使用 workspace_action 查看目录',
      text:'empty', toolEvents:[bad,event] };
    const result = extra => assessWorker({...task,...extra});
    for (const text of ['准备检查。','我先检查一下项目文件。','I will inspect the workspace.']) {
      assert.equal(result({text,prompt:'review',toolEvents:[]}).outcome,'blocked');
      assert.equal(result({text,prompt:'review'}).outcome,'partial');
    }
    assert.equal(result({text:'准备检查。',prompt:'请只回复准备检查。',toolEvents:[]}).outcome,'reported');
    assert.equal(result({text:'我先检查了文件，结果正常。',prompt:'review'}).outcome,'verified');
    assert.equal(result({}).outcome,'verified');
    const banner = '⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.';
    assert.equal(result({prompt:'inspect',toolEvents:[],text:banner}).outcome,'blocked');
    assert.equal(result({prompt:'inspect',toolEvents:[],text:'Explaining the log: '+banner}).outcome,'reported');
    assert.equal(result({prompt:'必须使用 workspace_action checkPath 和 listDirectory'}).outcome,'partial');
    const failure = { ...bad, workspaceRead:{ ...event.workspaceRead, status:'blocked' } };
    assert.equal(result({toolEvents:[failure,event]}).outcome,'verified');
    assert.equal(result({toolEvents:[event,failure]}).outcome,'partial');
    assert.equal(result({toolEvents:[],text:'done'}).outcome,'blocked');
    assert.equal(result({toolEvents:[],prompt:'read'}).outcome,'reported');
    assert.equal(result({toolEvents:[{status:'done',label:'native'}]}).outcome,'partial');
    assert.equal(result({text:'some\nTAPE_OUTCOME=PARTIAL'}).text,'some');
    assert.equal(result({text:'some\nTAPE_OUTCOME=PARTIAL'}).outcome,'partial');
    assert.equal(result({prompt:'review',text:'TAPE_OUTCOME=BLOCKED',toolEvents:[]}).outcome,'blocked');
    assert.equal(result({prompt:'review',status:'failed',failureKind:'approval_blocked',toolEvents:[]}).outcome,'blocked');
    assert.equal(result({prompt:'review',text:'',toolEvents:[]}).outcome,'blocked');
    const prompt = buildLeadSynthesisPrompt({round:1,maxRounds:1,remainingDelegations:0,
      results:[{subtask:{...task,outcome:'verified'},truncatedText:'denied'}]});
    assert.match(prompt,/可见目录项共 0 个/);
    assert.match(prompt,/Prefer current verified read receipts/);
    assert.doesNotMatch(prompt,/secret stderr/);
    assert.equal(workerEvidence(task.toolEvents).errors,1);
  });
}

test('read-only workspace endpoint filters schema, rejects writes and isolates job lifetimes', async t => {
  const host = new WorkspaceToolHost();
  t.after(()=>host.close());
  const root = mkdtempSync(join(tmpdir(),'tape-read-mcp-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const ws=join(root,'ws'), data=join(root,'private');
  mkdirSync(ws); mkdirSync(data);
  await delay(30);
  let calls=0;
  const run=async args=>{ calls++; const facts=readWorkspaceOption(args,ws,data);
    return {text:JSON.stringify(facts??{}),failed:!facts}; };
  let client = host.add('read',run,true);
  const call=async (args, endpoint=client) => {
    const r=await fetch(endpoint.url,{method:'POST',headers:{...endpoint.headers,'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:args?'tools/call':'tools/list',params:args?{name:'workspace_action',arguments:args}:{}})});
    return r.ok ? (await r.json()).result : r.status;
  };
  assert.deepEqual(Object.keys((await call()).tools[0].inputSchema.properties),['checkPath','listDirectory']);
  for(const args of [{command:{}},{edits:[]},{checkPath:'a',listDirectory:'.'},{listDirectory:'.',edits:[]}]){
    assert.equal((await call(args)).isError,true);
  }
  assert.equal(calls,0);
  const listing=JSON.parse((await call({listDirectory:'.'})).content[0].text);
  assert.equal(listing.count,0);
  assert.deepEqual(listing.entries,[]);
  assert.match(describeWorkspaceRead(listing),/0 个/);
  assert.equal(JSON.parse((await call({checkPath:'missing.txt'})).content[0].text).exists,false);
  assert.equal((await call({checkPath:'../private'})).isError,true);
  assert.equal((await call({listDirectory:'missing'})).isError,true);
  for(let i=0;i<45;i++)writeFileSync(join(ws,'example'+i),'');
  const bounded = readWorkspaceOption({listDirectory:'.'},ws,data);
  assert.equal(bounded.count,45);
  assert.equal(bounded.truncated,true);
  assert.equal(bounded.entries.length,40);
  const old=client;
  client=host.add('read',run,true);
  assert.ok([401,403,404].includes(await call(null,old)));
  host.remove('read');
  assert.ok([401,403,404].includes(await call()));
});

test('Claude read-only worker receives only a scoped MCP endpoint and the read instructions', t => {
  const root = mkdtempSync(join(tmpdir(), 'tape-claude-contract-'));
  const previous = process.env.ANTHROPIC_API_KEY;
  const probe = t.mock.method(childProcess, 'spawnSync', (_exe, args, opts) => {
    assert.deepEqual(args, ['--version']);
    assert.equal(opts.env.ANTHROPIC_API_KEY, undefined);
    return {status:0,stdout:'2.1.286 (Claude Code)'};
  });
  t.after(() => {
    probe.mock.restore();
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
    rmSync(root, {recursive:true,force:true});
  });
  syncBuiltinESMExports();
  process.env.ANTHROPIC_API_KEY = 'fixture-only';
  const workspaceTool={type:'http',url:'http://127.0.0.1:10001/mcp/fixture',headers:{Authorization:'Bearer test'},readOnly:true};
  const spec=buildClaudeSpawnSpec({enabled:true,exePath:process.execPath},{cwd:root,prompt:'check',workspaceTool},root);
  const args=spec.args;
  const mcp=JSON.parse(args[args.indexOf('--mcp-config')+1]).mcpServers.tape;
  assert.equal(mcp.readOnly,undefined);
  assert.equal(mcp.url,workspaceTool.url);
  assert.equal(args[args.indexOf('--permission-mode')+1],'dontAsk');
  assert.match(args[args.indexOf('--allowedTools')+1],/mcp__tape__workspace_action/);
  assert.doesNotMatch(args[args.indexOf('--tools')+1],/Bash|Write|Edit/);
  let request;
  const turn=spec.nativeTurn({write:value=>{request=value;}});
  turn.start();
  assert.match(request.message.content[0].text,/read-only.*checkPath.*listDirectory/);
  turn.close();
});

test('PowerShell errors are readable and DSH native errors cannot be counted as successes', () => {
  const out=[];
  const hooks={onToolEvent:(label,detail,status,meta)=>out.push({label,detail,status,meta})};
  const clm='�'.repeat(260)+' FullyQualifiedErrorId : ConversionSupportedOnlyToCoreTypes';
  parseCodexJsonEvent({type:'item.completed',item:{type:'command_execution',id:'a',command:'get',exitCode:1,
    aggregatedOutput:clm}},'j',{}, {},hooks);
  assert.equal(out.at(-1).status,'error');
  assert.match(out.at(-1).detail,/exit 1.*受限语言/);
  for(const fields of [{error:true},{exitCode:1},{status:'failed'}]){
    parseDshJsonEvent({type:'tool_result',tool:'shell',result:clm,...fields},'j',{}, {},hooks);
    assert.equal(out.at(-1).status,'error');
    assert.match(out.at(-1).detail,/受限语言/);
  }
  parseDshJsonEvent({type:'tool_result',tool:'read',result:'example: Error: test',exitCode:0},'j',{}, {},hooks);
  assert.equal(out.at(-1).status,'done');
});
