import { RefreshDetails } from './RefreshDetails';
import { expiredQuota, quotaWindow, hasAlternateQuota } from '../../shared/quota-display';
import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Activity, GitBranch, Globe, TerminalSquare, X, Settings2 } from 'lucide-react';
import type { AgentId, ChatSession, EngineStatusSnapshot, HealthProbeResult } from '../../shared/types';
import type { DesktopOperation, DesktopResult } from '../../shared/desktop-tools';
import { useLocale } from '../utils/locale';
import GitPanel from './GitPanel';

const Console = lazy(()=>import('./WorkspaceConsole'));
export type Invoke = (op: DesktopOperation)=>Promise<DesktopResult>;
interface Props {
  session:ChatSession;
  engines:EngineStatusSnapshot[];
  onClose:()=>void;
  onChat:(id:string)=>void;
  onGit:()=>void;
  onSettings:()=>void;
}

export default function DeveloperTools(props:Props) {
  const {t}=useLocale();
  const {session,onClose}=props;
  const ref=useRef<HTMLDialogElement>(null);
  const [tab,setTab]=useState(0);
  const [error,setError]=useState('');
  const invoke:Invoke=useCallback(async op=>{
    setError('');
    try { return await window.agentHub.desktop(session.id,session.workspacePath,op); }
    catch(e) { setError(String(e).replace(/^Error invoking remote method.*?: Error: /,''));throw e; }
  },[session.id,session.workspacePath]);
  useEffect(()=>{
    const node=ref.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  const tabs=[t('运行与恢复','Runs'),t('版本管理','Git'),t('终端','Terminal'),t('网页验收','Browser')];
  return <dialog className="dev-tools" ref={ref} aria-label={t('开发工具','Developer tools')} onCancel={onClose}
    onKeyDown={event=>event.stopPropagation()}>
    <header><div><strong>{session.title || t('开发工具','Developer tools')}</strong><small>{session.workspacePath}</small></div>
      <button aria-label={t('关闭','Close')} onClick={onClose}><X size={16}/></button></header>
    <nav>{[Activity,GitBranch,TerminalSquare,Globe].map((Icon,i)=>
      <button key={i} aria-pressed={tab===i} onClick={()=>{setTab(i);setError('');}}><Icon size={15}/>{tabs[i]}</button>)}</nav>
    {error && <div role="alert">{error}</div>}
    <section key={tab} className="dev-body">
      {tab===0 && <Runs {...props} invoke={invoke}/>}
      {tab===1 && <GitPanel invoke={invoke} onChat={props.onChat} onGit={props.onGit}/>}
      {tab===2 && <Suspense fallback="…"><Console invoke={invoke} sessionId={session.id}/></Suspense>}
      {tab===3 && <Browser invoke={invoke}/>}
    </section>
  </dialog>;
}

function Runs({session,engines,invoke,onChat,onSettings}:Props & {invoke:Invoke}) {
  const {t}=useLocale();
  const [probes,setProbes]=useState<Partial<Record<AgentId,HealthProbeResult>>>({});
  const [pending,setPending]=useState('');
  const [checkpoint,setCheckpoint]=useState<DesktopResult>();
  const [selected,select]=useState('');
  const [agent,setAgent]=useState<AgentId>(session.activeAgent);
  const [model,setModel]=useState('');
  const runs=session.messages.filter(m=>m.role==='assistant').reverse();
  const active=runs.find(m=>m.id===selected) ?? runs[0];
  const chosen=engines.find(e=>e.agent===agent);
  const cmd=active?.workspaceCommand;
  const events=active?.toolEvents ?? [];
  const verified=events.slice().reverse().find(e=>e.isCommand || e.exitCode!==undefined);
  const status=(key?:string)=>({
    completed:t('已完成','Completed'),failed:t('失败','Failed'),rate_limited:t('额度受限','Limited'),
    applied:t('已执行','Applied'),running:t('运行中','Running'),queued:t('排队中','Queued'),
    canceled:t('已取消','Canceled'),partial:t('部分完成','Partial'),deny:t('拒绝','Denied'),
  } as Record<string,string>)[key??''] ?? (key || '—');
  const probe=async (id:AgentId)=>{
    setPending(id);
    try { const result=await window.agentHub.probeEngine(id,'account');setProbes(p=>({...p,[id]:result})); }
    catch(e){setProbes(p=>({...p,[id]:{agent:id,ok:false,detail:String(e)}}));}
    finally{setPending('');}
  };
  useEffect(()=>setCheckpoint(undefined),[active?.id,session.updatedAt]);
  useEffect(()=>{
    const original=active?.agent ?? session.activeAgent;
    const provider=engines.find(e=>e.agent===original);
    setAgent(original);
    setModel(provider?.models?.some(m=>m.id===active?.model) ? active?.model || '' : '');
  },[active?.id]);
  const recover=async (send=false)=>{
    if (!active) return;
    setPending('resume');
    try {
      const result=await invoke(send && checkpoint?.fingerprint
        ? {kind:'resume',messageId:active.id,fingerprint:checkpoint.fingerprint,agent,model:model || undefined}
        : {kind:'checkpoint',messageId:active.id});
      if(result.sessionId) onChat(result.sessionId); else setCheckpoint(result);
    } catch {setCheckpoint(undefined);}
    finally{setPending('');}
  };
  return <>
    {active && <article>
      <div className="dev-row"><b>{t('执行回执','Run receipts')}</b>
        <select aria-label={t('选择任务','Choose run')} value={active.id} onChange={e=>select(e.target.value)}>
          {runs.map((m,i)=><option key={m.id} value={m.id}>#{runs.length-i} · {m.agent} · {status(m.status)} · {(m.text || m.error)?.slice(0,40)}</option>)}
        </select></div>
      {active.error && <p className="dev-error">{active.error.slice(0,750)}</p>}
      {active.approvals?.map(a=><div className="dev-line" key={a.id}>
        <b>{status(a.outcome?.status || (a.decision==='deny'?'deny':t('待确认','Unconfirmed')))}</b>
        <span>{a.command?.command || a.title} {a.outcome?.paths?.join(', ')} {a.outcome?.exitCode!=null && (t('退出码 ','Exit ')+a.outcome.exitCode)} {a.outcome?.error}</span>
      </div>)}
      {active.subtasks?.map((task,i)=><div key={i} className="dev-line"><b>{status(task.status)}</b>{task.title}</div>)}
      {(cmd || verified) && <div className="dev-line"><b>{t('最近命令','Last command')}</b>
        <span>{cmd?.command || verified?.label} · {status(cmd?.status || verified?.status)} · {t('退出码','Exit')} {cmd ? cmd.exitCode ?? '—' : verified?.exitCode ?? '—'}</span></div>}
      {events.length>0 && <details><summary>{t('工具记录','Tool events')} · {events.length}</summary>
        {events.map((event,i)=><div className="dev-line" key={i}><b>{status(event.status)}</b>{event.label}</div>)}</details>}
      {active.text && <details><summary>{t('查看原答复','Original reply')}</summary><pre>{active.text}</pre></details>}
      {(active.status==='failed'||active.status==='rate_limited'||cmd?.status==='failed') &&
        !active.interruptionReason && !active.sourceUntrusted && cmd?.status!=='canceled' && !active.approvals?.some(a=>a.decision==='deny'||a.deniedTaskIds?.length||a.outcome?.status==='canceled') &&
        (active.mode==='direct'||active.mode==='lead'||!active.mode) && <>
        {!checkpoint ? <button disabled={!!pending} onClick={()=>void recover()}>{t('核对检查点并换模型续跑','Review checkpoint & switch model')}</button> :
          <><pre>{checkpoint.prompt}</pre><small>{t('在此对话继续，按需审批。恢复会调用模型。','Continue here with on-request approvals. This calls a model.')}</small>
          {(!chosen?.configured || chosen.enabled===false || (chosen.state==='rate_limited' && !hasAlternateQuota(chosen,model,active.model))) &&
            <small className="dev-error">{t('请选择有可用额度的模型或切换引擎。','Choose a model with available quota or change engines.')}</small>}
          <div className="dev-row">
            <select aria-label={t('恢复引擎','Engine')} value={agent} onChange={e=>{setAgent(e.target.value as AgentId);setModel('');}}>
              {engines.map(item=><option key={item.agent} value={item.agent} disabled={!item.configured || item.enabled===false}>{item.displayName}</option>)}</select>
            <select aria-label={t('恢复模型','Model')} value={model} onChange={e=>setModel(e.target.value)}>
              <option value="">{t('默认模型','Default model')}</option>
              {chosen?.models?.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select>
            <button className="dev-primary" disabled={!!pending||!chosen?.configured||chosen.enabled===false||(chosen.state==='rate_limited' && !hasAlternateQuota(chosen,model,active.model))} onClick={()=>void recover(true)}>{t('确认续跑','Resume')}</button>
          </div></>}
      </>}
    </article>}
    <div className="dev-row"><b>{t('引擎状态','Engine health')}</b>
      <button onClick={onSettings}><Settings2 size={14}/>{t('账号设置','Accounts')}</button></div>
    <small>{t('检查账号不会发起推理。模型列表仅代表已发现的选项，近期成功记录不保证当前额度。','Account checks do not run inference. Model discovery and past success do not guarantee quota.')}</small>
    {engines.map(e=>{
      const p=probes[e.agent];
      const last=runs.find(m=>m.agent===e.agent && m.status==='completed' && !m.sourceUntrusted && m.model);
      const limited=e.state==='rate_limited' || (e.rateLimitUntil && Date.parse(e.rateLimitUntil)>Date.now());
      return <article key={e.agent}>
        <div className="dev-row"><b>{e.displayName}</b>
          <span>{e.enabled===false?t('已禁用','Disabled'):e.installed || p?.version?t('已检测','Detected'):t('未检测','Not detected')}</span>
          <span>{p?.authStatus==='credential-stored'?t('已检测到登录凭据','Credentials detected'):p?.authStatus==='signed-out'?t('待登录','Sign in'):t('账号未确认','Account unknown')}</span>
          <button disabled={!!pending} onClick={()=>void probe(e.agent)}>{pending===e.agent?'…':t('检查账号','Check account')}</button>
        </div>
        <small>{limited?t('额度受限','Rate limited'):e.quotaLines?.filter(q=>!expiredQuota(q)).map(q=>q.group+' '+quotaWindow(q.window)+' '+q.remaining).join(' · ') || e.balanceText || t('额度未知','Quota unknown')}
          {' · '}{e.models?.length || 0} {t('个模型','models')} · {last?t('最近成功 ','Last success ')+last.model:t('推理未验证','Inference unverified')}</small>
        <RefreshDetails engine={e} />
        {(p?.detail || e.lastError) && <small className={p && !p.ok || !p && e.lastError?'dev-error':''}>{p?.detail || e.lastError}</small>}
      </article>;
    })}
  </>;
}

function Browser({invoke}:{invoke:Invoke}) {
  const {t}=useLocale();
  const [url,setUrl]=useState('http://localhost:5173/');
  const [selector,setSelector]=useState('body');
  const [contains,setContains]=useState('');
  const [result,setResult]=useState<DesktopResult>();
  const [busy,setBusy]=useState(false);
  const run=async (op:DesktopOperation)=>{
    setBusy(true);
    try {setResult(await invoke(op));} catch {setResult(undefined);} finally{setBusy(false);}
  };
  useEffect(()=>{void run({kind:'pageSnapshot'});},[]);
  return <>
    <div className="dev-row"><input aria-label="URL" value={url} onChange={e=>setUrl(e.target.value)}/>
      <button className="dev-primary" disabled={busy} onClick={()=>void run({kind:'pageOpen',url})}>{t('打开预览','Open preview')}</button></div>
    <small>{t('请先启动本地服务。独立窗口仅访问该本地来源，关闭窗口后清空网页会话。','Start a local server first. The separate window permits only that local origin and discards the session on close.')}</small>
    {result?.running && <article>
      <div className="dev-row"><input placeholder={t('CSS 选择器','CSS selector')} value={selector} onChange={e=>setSelector(e.target.value)}/>
        <input placeholder={t('应包含文字（可选）','Expected text (optional)')} value={contains} onChange={e=>setContains(e.target.value)}/>
        <button disabled={busy} onClick={()=>void run({kind:'pageCheck',selector,contains})}>{t('检查','Check')}</button>
        <button disabled={busy} onClick={()=>void run({kind:'pageCheck',selector,contains,click:true})}>{t('点击元素','Click')}</button></div>
      <div className="dev-row"><b>{result.note}</b><button disabled={busy} onClick={()=>void run({kind:'pageSnapshot'})}>{t('刷新截图','Capture')}</button>
        {result.image && <button onClick={()=>void fetch(result.image!).then(r=>r.blob()).then(blob=>navigator.clipboard.write([new ClipboardItem({'image/png':blob})])).catch(()=>setResult({...result,note:t('复制失败','Copy failed')}))}>{t('复制截图','Copy image')}</button>}
        <button disabled={busy} onClick={()=>void run({kind:'pageClose'})}>{t('结束预览','Close preview')}</button></div>
      {!!result.logs?.length && <pre className="dev-error">{result.logs.join('\n')}</pre>}
      {result.image && <img alt={t('网页截图','Page snapshot')} src={result.image}/>}
    </article>}
  </>;
}
