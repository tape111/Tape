import React, {useEffect,useRef,useState} from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type {Invoke} from './DeveloperTools';
import {useLocale} from '../utils/locale';

export default function WorkspaceConsole({sessionId,invoke}:{sessionId:string;invoke:Invoke}) {
  const {t}=useLocale();
  const mount=useRef<HTMLDivElement>(null);
  const [running,setRunning]=useState(false);
  const [pending,setPending]=useState(true);
  const [exit,setExit]=useState<number>();
  const start=useRef<()=>void>(()=>{});
  useEffect(()=>{
    const term=new Terminal({fontFamily:'Cascadia Mono, Consolas, monospace',fontSize:14,scrollback:3000,
      theme:{background:'#151a1d',foreground:'#e3ebea',cursor:'#8dd7c0'},disableStdin:true});
    const fit=new FitAddon();
    term.loadAddon(fit);
    term.open(mount.current!);
    let open=true;
    const attach=async (create=false)=>{
      setPending(true);
      try {
        const result=await invoke({kind:create?'termStart':'termRead'});
        if(!open)return;
        term.reset();
        if(result.terminal)term.write(result.terminal);
        term.options.disableStdin=!result.running;
        setRunning(!!result.running);
        setExit(result.exit);
        if(result.running){
          fit.fit();term.focus();
          void invoke({kind:'termResize',cols:term.cols,rows:term.rows}).catch(()=>{});
        }
      } finally{if(open)setPending(false);}
    };
    start.current=()=>void attach(true).catch(()=>{});
    const off=window.agentHub.onTerminal(event=>{
      if(event.sessionId!==sessionId)return;
      if(event.data)term.write(event.data);
      if(event.exit!==undefined){setExit(event.exit);setRunning(false);term.options.disableStdin=true;}
    });
    term.onData(data=>{if(!term.options.disableStdin)void invoke({kind:'termWrite',data}).catch(()=>{});});
    term.onResize(({cols,rows})=>{if(!term.options.disableStdin)void invoke({kind:'termResize',cols,rows}).catch(()=>{});});
    const observer=new ResizeObserver(()=>{if(open)fit.fit();});
    observer.observe(mount.current!);
    void attach().catch(()=>{});
    return ()=>{open=false;off();observer.disconnect();term.dispose();};
  },[sessionId,invoke]);
  return <>
    <div className="dev-row"><b>{t('手动终端','Manual shell')} · PowerShell</b>
      <span>{running?t('运行中','Running'):exit!=null?t('退出码 ','Exit ')+exit:t('未启动','Stopped')}</span>
      <button className={running?'':'dev-primary'} disabled={pending} onClick={()=>{
        if(!running)return start.current();
        if(!window.confirm(t('终止此终端和正在运行的命令？','Terminate this shell and running command?')))return;
        setPending(true);
        void invoke({kind:'termStop'}).then(()=>setRunning(false)).catch(()=>{}).finally(()=>setPending(false));
      }}>{running?t('停止终端','Stop'):t('启动终端','Start terminal')}</button>
    </div>
    <small>{t('以本机用户身份执行，不走代理审批。切换对话后仍运行，停止或退出 Tape 后结束。','Runs as your OS user without agent approvals. Persists across chats until stopped or Tape quits.')}</small>
    <div className="dev-console" ref={mount}/>
  </>;
}
