import { hasAlternateQuota } from '../shared/quota-display';
import { BrowserWindow, shell } from 'electron';
import type { IPty } from 'node-pty';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { statSync } from 'node:fs';
import type { EngineManager } from '../core/engine-manager';
import { isAgentId } from '../shared/agents';
import { taskCheckpoint } from '../core/task-checkpoint';
import { workbenchGit } from '../core/workbench-git';
import type { DesktopOperation, DesktopResult, TerminalUpdate } from '../shared/desktop-tools';

interface ConsoleTab { path:string; handle?:IPty; text:string; exit?:number }
interface Preview { window:BrowserWindow; logs:string[]; path:string }

export function localPageUrl(value: string) {
  if (typeof value !== 'string' || value.length > 2048) throw Error('Invalid URL');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) ||
      url.username || url.password || !url.port) throw Error('请使用带端口的本地预览地址 / Enter a loopback URL with a port');
  return url;
}

export class DesktopTools {
  private terminals = new Map<string, ConsoleTab>();
  private previews = new Map<string,Preview>();
  private resuming = new Set<string>();
  constructor(private manager: EngineManager, private dataDir:string, private workspaceDir:string,
    private publish:(event:TerminalUpdate)=>void) {}

  hasActiveTerminals() {
    return [...this.terminals.values()].some(tab => Boolean(tab.handle));
  }
  close(id:string) {
    const tab=this.terminals.get(id);
    this.terminals.delete(id);
    try { tab?.handle?.kill(); } catch { /* already stopped */ }
    this.previews.get(id)?.window.destroy();
    this.previews.delete(id);
  }
  dispose() {
    for (const id of new Set([...this.terminals.keys(), ...this.previews.keys()])) this.close(id);
  }
  reconcile() {

    for (const [id,tab] of [...this.terminals,...this.previews]) {
      if (!this.manager.isActiveWorkspace(id,tab.path)) this.close(id);
    }
  }

  private terminal(id:string, path:string, op:DesktopOperation):DesktopResult {
    let tab=this.terminals.get(id);
    if (tab && tab.path!==path) { this.close(id); tab=undefined; }
    if (op.kind==='termStart') {
      if (tab?.handle) return {terminal:tab.text,running:true};
      if (!tab && this.terminals.size>=8) {
        const ended=[...this.terminals].find(([,item])=>!item.handle);
        if(ended)this.terminals.delete(ended[0]);
        else throw Error('请先关闭其他终端 / Close another terminal first');
      }
      const pty:typeof import('node-pty')=require('node-pty');
      const env={...process.env};
      for (const key of Object.keys(env)) if (/^(TAPE_|AGENT_HUB_|ELECTRON_|NODE_OPTIONS|NODE_PATH)/i.test(key)) delete env[key];
      const win=process.platform==='win32';
      const file=win ? join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe') : '/bin/sh';
      const handle=pty.spawn(file,win ? ['-NoLogo','-NoProfile'] : [],{cwd:path,env,cols:88,rows:22,name:'xterm-256color'});
      const instance:ConsoleTab={handle,path,text:''};
      this.terminals.set(id,instance);
      let queue='', timer: ReturnType<typeof setTimeout> | undefined;
      const flush=()=>{
        timer=undefined;
        if (this.terminals.get(id)!==instance || !queue) return;
        instance.text=(instance.text+queue).slice(-128000);
        this.publish({sessionId:id,data:queue});
        queue='';
      };
      handle.onData(data=>{
        queue=(queue+data).slice(-128000);
        timer ??=setTimeout(flush,20);
      });
      handle.onExit(({exitCode})=>{
        clearTimeout(timer);flush();
        if (this.terminals.get(id)!==instance) return;
        instance.handle=undefined;
        instance.exit=exitCode;
        this.publish({sessionId:id,exit:exitCode});
      });
      return {terminal:'',running:true};
    }
    if (op.kind==='termStop') {
      this.terminals.delete(id);
      tab?.handle?.kill();
      return {running:false};
    }
    if (op.kind==='termRead') return {terminal:tab?.text,running:!!tab?.handle,exit:tab?.exit};
    if (!tab?.handle) throw Error('终端已退出 / Terminal exited');
    if (op.kind==='termResize' && Number.isInteger(op.cols) && Number.isInteger(op.rows)) {
      tab.handle.resize(Math.min(400,Math.max(10,op.cols)),Math.min(160,Math.max(3,op.rows)));
    } else if (op.kind==='termWrite' && typeof op.data==='string' && op.data.length<=65536) {
      tab.handle.write(op.data);
    } else throw Error('Invalid terminal operation');
    return {};
  }

  private async preview(id:string,path:string,op:DesktopOperation):Promise<DesktopResult> {
    let tab=this.previews.get(id);
    if (op.kind==='pageOpen') {
      const target=localPageUrl(op.url);
      if (tab) tab.window.destroy();
      const win=new BrowserWindow({width:1060,height:740,autoHideMenuBar:true,title:'Tape · Local preview',
        webPreferences:{partition:'tape-preview-'+randomUUID(),sandbox:true,contextIsolation:true,nodeIntegration:false,
          webSecurity:true,webviewTag:false,devTools:false}});
      const current:Preview={window:win,logs:[],path};
      this.previews.set(id,current);
      tab=current;
      const wc=win.webContents;
      const allowed=(value:string)=>{
        try {
          const u=new URL(value);
          return !u.username && !u.password && (u.origin===target.origin ||
            u.origin===target.origin.replace(/^http/,'ws'));
        } catch { return false; }
      };
      wc.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
      wc.session.setPermissionCheckHandler(()=>false);
      wc.session.webRequest.onBeforeRequest((details, callback)=>callback({cancel:!allowed(details.url)}));
      wc.session.on('will-download',event=>event.preventDefault());
      wc.setWindowOpenHandler(()=>({action:'deny'}));
      wc.on('will-navigate',(e,url)=>{if (!allowed(url)) e.preventDefault();});
      wc.on('console-message',event=>{
        if (event.level!=='error' && event.level!=='warning') return;
        current.logs.push(event.level+' · '+event.message.slice(0,600));
        if(current.logs.length>40) current.logs.shift();
      });
      win.on('closed',()=>{ if (this.previews.get(id)===current) this.previews.delete(id); });
      try { await win.loadURL(target.href); }
      catch(error) { if (!win.isDestroyed()) win.destroy(); throw error; }
    }
    if (!tab || tab.window.isDestroyed() || tab.path!==path) return {running:false};
    if(op.kind==='pageClose'){tab.window.destroy();return {running:false};}
    const wc=tab.window.webContents;
    let note=wc.getTitle();
    if (op.kind==='pageCheck') {
      if (typeof op.selector!=='string'||!op.selector.trim()||op.selector.length>300||
        typeof op.contains!=='string'||op.contains.length>500) throw Error('Invalid selector');
      const args=JSON.stringify([op.selector,op.contains,op.click===true]);
      const result=await wc.executeJavaScriptInIsolatedWorld(322,[{code:`(([selector, text, click]) => {
        const items=document.querySelectorAll(selector);
        const node=items[0];
        if(!node || (click && items.length!==1))return 'No unique target · '+items.length;
        if(node.getClientRects().length===0 || node.matches(':disabled')) return 'Hidden or disabled';
        if(text && !(node.textContent||'').includes(text)) return 'Text mismatch';
        if(click) node.click();
        return click ? 'Clicked' : 'Passed · '+items.length;
      })(${args})`}]);
      note=String(result);
      if(op.click) await new Promise(r=>setTimeout(r,300));
    }
    // A navigation can finish before the first composited frame on Windows.
    let image: Electron.NativeImage | undefined;
    for (const ms of [0,80,200,450,750]) {
      if (ms) await new Promise(resolve=>setTimeout(resolve,ms));
      if (wc.isDestroyed()) return {running:false};
      try { image=await wc.capturePage(undefined,{stayHidden:true}); } catch { continue; }
      if (!image.isEmpty()) break;
    }
    if(!image || image.isEmpty()) return {note:note+' · 截图未就绪 / Capture unavailable',running:true,logs:tab.logs};
    return {note,running:true,logs:tab.logs,image:(image.getSize().width>1280 ? image.resize({width:1280}) : image).toDataURL()};
  }

  async invoke(id:string, path:string, op:DesktopOperation):Promise<DesktopResult> {
    if (!this.manager.isActiveWorkspace(id,path)) throw Error('Workspace changed');
    if (op.kind.startsWith('term') && op.kind!=='termStart') return this.terminal(id,path,op);
    const session=this.manager.getSession(id);
    if (!session || session.archived || session.workspacePath!==path || !statSync(path).isDirectory()) {
      throw Error('请打开有效对话和工作区 / Open an active workspace chat');
    }
    if (op.kind.startsWith('term')) return this.terminal(id,path,op);
    if (['pageOpen','pageSnapshot','pageClose','pageCheck'].includes(op.kind)) return this.preview(id,path,op);
    const busy=(root:string)=> {
      const samePath=(path:string)=> process.platform==='win32' ? resolve(path).toLowerCase()===resolve(root).toLowerCase() : resolve(path)===resolve(root);
      return this.manager.listSessions().some(s=>samePath(s.workspacePath) &&
        (s.hasRunning || (!['commit','file','hunk'].includes(op.kind) && (!!this.terminals.get(s.id)?.handle || this.previews.has(s.id))))) ||
        this.manager.approvalBroker.listPendingApprovals().some(r=>!!r.workspacePath && samePath(r.workspacePath)) ||
        (op.kind==='removeTree' && this.manager.listSchedules().some(task=>task.enabled && samePath(task.workspacePath)));
    };
    if (op.kind==='resume'||op.kind==='checkpoint') {
      const receipt=await taskCheckpoint(session,op.messageId);
      if(op.kind==='checkpoint') return receipt;
      const fresh=this.manager.getSession(id);
      if(!fresh || fresh.updatedAt!==session.updatedAt || fresh.workspacePath!==path || fresh.archived ||
        receipt.fingerprint!==op.fingerprint || this.resuming.has(op.fingerprint) ||
        fresh.messages.some(m=>m.status==='running'||m.status==='queued') ||
        this.manager.approvalBroker.listPendingApprovals().some(r=>r.sessionId===id))
        throw Error('对话或文件有变化，请刷新检查点 / Refresh checkpoint');
      if(!isAgentId(op.agent) || (op.model!==undefined && (typeof op.model!=='string'||op.model.length>160))) throw Error('Invalid engine selection');
      this.resuming.add(op.fingerprint);
      try {
        const engine=this.manager.getEngineStatuses().find(e=>e.agent===op.agent);
        const original=session.messages.find(m=>m.id===op.messageId)!;
        if(!engine?.configured || engine.enabled===false ||
           (engine.state==='rate_limited' && !hasAlternateQuota(engine,op.model,original.model)) ||
           (op.model && !engine.models?.some(m=>m.id===op.model))) throw Error('请重新选择可用引擎与模型 / Check engine and model');
        const common={sessionId:id,model:op.model,prompt:receipt.prompt,approvalMode:'ask' as const,freshEngineSession:true};
        if(original.mode==='lead') this.manager.sendLeadTask({...common,leadAgent:op.agent},'recovery');
        else this.manager.sendMessage({...common,agent:op.agent},'recovery');
        return {sessionId:id};
      } finally { this.resuming.delete(op.fingerprint); }
    }
    if (['integrate','removeTree','branch','commit','file','hunk'].includes(op.kind) && busy(path)) throw Error('请先结束运行中的任务、终端与预览 / Stop active tasks, terminals and previews');
    return workbenchGit(path,op as import('../shared/desktop-tools').GitOperation,{
      dataDir:this.dataDir,workspaceDir:this.workspaceDir,inUse:busy,
      createChat:(folder,title)=>this.manager.createWorktreeSession(folder,session.activeAgent,title).id,
      preventRemoval:(item)=>this.manager.listSessions().some(s=>!s.archived && s.id!==item.sessionId &&
        resolve(s.workspacePath).toLowerCase()===resolve(item.path).toLowerCase()) ||
        resolve(this.manager.getConfig().defaultWorkspace).toLowerCase()===resolve(item.path).toLowerCase(),
      archive:(chatId,folder)=>{
        if (this.manager.isActiveWorkspace(chatId,folder)) this.manager.updateSessionMeta(chatId,{archived:true});
      },
      open:(url)=>shell.openExternal(url),
    });
  }
}
