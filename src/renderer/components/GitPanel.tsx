import React,{useEffect,useState} from 'react';
import {GitBranch, RefreshCw} from 'lucide-react';
import type {Invoke} from './DeveloperTools';
import type {GitOperation, RepositoryState, DesktopResult} from '../../shared/desktop-tools';
import {useLocale} from '../utils/locale';

export default function GitPanel({invoke,onChat,onGit}:{invoke:Invoke;onChat:(id:string)=>void;onGit:()=>void}){
  const {t}=useLocale();
  const [repo,setRepo]=useState<RepositoryState>();
  const [busy,setBusy]=useState(false);
  const [name,setName]=useState('');
  const [title,setTitle]=useState('');
  const [branch,setBranch]=useState('');
  const [number,setNumber]=useState('');
  const [note,setNote]=useState('');
  const [preview,setPreview]=useState<(NonNullable<DesktopResult['preview']>&{id:string})>();
  const [selected,setSelected]=useState<string[]>([]);
  const run=async (op:GitOperation,question?:string)=>{
    if(busy || (question && !window.confirm(question)))return;
    setBusy(true);
    setNote('');
    setPreview(undefined);
    setSelected([]);
    try {
      const result=await invoke(op);
      if(result.sessionId){onChat(result.sessionId);return;}
      if(op.kind==='treePreview' && result.preview){setPreview({...result.preview,id:op.treeId});return;}
      if(result.note)setNote(result.note);
      if(op.kind==='commit')setTitle('');
      if(op.kind==='branch')setBranch('');
      if(op.kind==='git')setRepo(result.repo);
      else if(!['checks','comments','pullRequest'].includes(op.kind)) {
        onGit();
        setRepo((await invoke({kind:'git'})).repo);
      }
    }catch{if(op.kind==='git')setRepo(undefined);}
    finally{setBusy(false);}
  };
  useEffect(()=>{void run({kind:'git'});},[]);
  const files=(paths:string[],staged:boolean)=><details open>
    <summary>{staged?t('已暂存','Staged'):t('工作区改动','Changes')} · {paths.length}</summary>
    {paths.slice(0,200).map(path=><div key={path} className="dev-line"><span>{path}</span>
      <button onClick={()=>void run({kind:'file',action:staged?'unstage':'stage',path})}>{staged?t('取消暂存','Unstage'):t('暂存','Stage')}</button></div>)}
    {paths.length>200 && <small>{t('仅显示前 200 项','Showing the first 200 items')}</small>}
  </details>;
  return <fieldset disabled={busy}>
    <div className="dev-row"><GitBranch size={16}/><b>{repo?.branch || (busy?'…':t('没有当前分支','No current branch'))}</b>
      <code>{repo?.head.slice(0,9)}</code>
      <button onClick={()=>void run({kind:'git'})}><RefreshCw size={13}/>{t('刷新','Refresh')}</button></div>
    {note && <pre role="status">{note}</pre>}
    {!repo && !busy && <small>{t('请使用 Git 仓库根目录。普通对话共享工作区。','Open a Git repository root. Regular chats share the workspace.')}</small>}
    {repo && <>
      <article>
        <div className="dev-row"><input placeholder={t('新分支名称','New branch name')} value={branch} onChange={e=>setBranch(e.target.value)}/>
          <button disabled={!branch.trim()} onClick={()=>void run({kind:'branch',branch},t('切换分支将影响共享这个目录的所有对话。继续？','Switch branches for all chats in this folder?'))}>{t('创建并切换','Create & switch')}</button></div>
        {files(repo.changes,false)}
        {files(repo.staged,true)}
        <div className="dev-row"><input placeholder={t('提交说明','Commit message')} value={title} maxLength={500} onChange={e=>setTitle(e.target.value)}/>
          <button className="dev-primary" disabled={!title.trim() || !repo.tree} onClick={()=>void run({kind:'commit',title,head:repo.head,tree:repo.tree},
            t('仅提交暂存文件？','Commit staged files?')+'\n'+title+'\n'+repo.staged.slice(0,20).join('\n'))}>{t('提交','Commit')} · {repo.staged.length}</button></div>
      </article>
      <article>
        <b>{t('独立工作树','Isolated worktrees')}</b>
        <small>{t('从当前提交新建分支和对话。未提交的内容不会复制。可将独立目录用作定时任务工作区。','New branch and chat from HEAD. Uncommitted edits are excluded. The directory can also be used for schedules.')}</small>
        <div className="dev-row"><input value={name} placeholder={t('新对话名称','New chat title')} maxLength={120} onChange={e=>setName(e.target.value)}/>
          <button disabled={!name.trim()||!repo.head||!repo.branch} onClick={()=>void run({kind:'isolate',title:name})}>{t('新建独立对话','New isolated chat')}</button></div>
        {repo.trees.map(item=><div key={item.id}>
          <div className="dev-row"><code title={item.path}>{item.base} ← {item.branch.slice(0,13)}</code>
            <button onClick={()=>onChat(item.sessionId)}>{t('进入对话','Open chat')}</button>
            <button onClick={()=>void run({kind:'treePreview',treeId:item.id,head:repo.head})}>{t('预览合回','Preview merge')}</button></div>
          {preview?.id===item.id && <div>
            <small>{preview.tip.slice(0,9)} · {preview.fastForward?t('可快进','Fast-forward possible'):t('分支已分叉，重叠的文件请手动处理','Diverged. Review overlapping files manually.')}</small>
            {preview.files.map(path=><label className="dev-line" key={path}><input type="checkbox" checked={selected.includes(path)} disabled={preview.conflicts.includes(path)}
              onChange={e=>setSelected(e.target.checked?[...selected,path]:selected.filter(p=>p!==path))}/>{path} {preview.conflicts.includes(path)&&t('重叠','Overlap')}</label>)}
            <div className="dev-row">
              <button disabled={!preview.fastForward || preview.tip===repo.head} onClick={()=>void run({kind:'integrate',treeId:item.id,head:repo.head,tip:preview.tip},t('快进合并到当前分支？','Fast-forward the current branch?'))}>{t('全部合回','Merge all')}</button>
              <button disabled={!selected.length} onClick={()=>void run({kind:'integrate',treeId:item.id,head:repo.head,tip:preview.tip,paths:selected},t('将所选改动应用到主目录？','Apply selected files without committing?'))}>{t('应用所选','Apply selected')}</button>
              <button onClick={()=>void run({kind:'removeTree',treeId:item.id,head:repo.head,tip:preview.tip},t('移除已合并工作树并归档对应对话？保留分支。','Remove merged tree and archive the chat? Branch kept.'))}>{t('回收已合并目录','Remove merged tree')}</button>
            </div>
          </div>}
        </div>)}
      </article>
      <article><div className="dev-row"><b>GitHub</b><span>{repo.origin || t('未配置 GitHub origin','No GitHub origin')}</span></div>
        {repo.origin && <>
          <div className="dev-row">
            <button disabled={!repo.branch || !repo.head} onClick={()=>void run({kind:'push',head:repo.head,branch:repo.branch,origin:repo.origin!},
              t('推送本地提交到 GitHub？','Push local commits to GitHub?')+'\n'+repo.origin+' · '+repo.branch+' · '+repo.head)}>{t('推送','Push')}</button>
            <button onClick={()=>void run({kind:'pullRequest'})}>{t('在 GitHub 新建 PR ↗','Create PR on GitHub ↗')}</button>
            <button onClick={()=>void run({kind:'checks'})}>{t('查询公开 PR 与 CI','Public PRs & CI')}</button>
          </div>
          <div className="dev-row"><input type="number" min="1" placeholder="PR #" value={number} onChange={e=>setNumber(e.target.value)}/>
            <button disabled={!number} onClick={()=>void run({kind:'comments',number:Number(number)})}>{t('查看公开代码评论','Public review comments')}</button></div>
        </>}
      </article>
    </>}
  </fieldset>;
}
