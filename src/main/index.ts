import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  safeStorage,
  shell,
  Tray,
} from 'electron';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describeComposerAttachments } from '../core/attachments';
import { redactText } from '../core/log';
import { buildDiagnosticsBundle } from '../core/diagnostics';
import { EngineManager } from '../core/engine-manager';
import { parseFileTarget, readFilePreview } from '../core/file-preview';
import { getFileDiff, getWorkspaceGitStatus, revertWorkspaceFile } from '../core/git-diff';
import { formatSessionTranscriptMarkdown } from '../core/transcript-export';
import { listWorkspaceFiles } from '../core/workspace-files';
import { createIpcRoutes } from './ipc-router';
import { migrateLegacyRuntimeData, readPackagedProfilePath } from './runtime-data';
import { AGENT_CATALOG } from '../shared/agents';

const appRoot = resolve(dirname(__dirname));
const rendererFile = resolve(appRoot, 'dist-renderer', 'index.html');
const rendererUrl = pathToFileURL(rendererFile).href;
const devUrl = app.isPackaged ? undefined : process.env.AGENT_HUB_DEV_URL;
const profileOverride = app.commandLine.getSwitchValue('user-data-dir').trim() ||
  (app.isPackaged ? readPackagedProfilePath(appRoot) : undefined);
const profilePath = resolve(profileOverride || resolve(app.getPath('appData'), 'Tape'));
mkdirSync(profilePath, { recursive: true });
app.setPath('userData', profilePath);
if (profileOverride && !process.env.TAPE_USER_HOME) process.env.TAPE_USER_HOME = profilePath;

const dataDirOverride = process.env.TAPE_DATA_DIR;
const dataDir = resolve(dataDirOverride || resolve(app.getPath('userData'), 'hub-data'));
const crashLogPath = resolve(dataDir, 'crash.log');

function isTapeRenderer(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    url.hash = '';
    return url.href === rendererUrl || Boolean(devUrl && url.origin === new URL(devUrl).origin);
  } catch {
    return false;
  }
}

function logCrash(kind: string, detail: unknown): void {
  try {
    mkdirSync(dirname(crashLogPath), { recursive: true });
    const text = redactText(detail instanceof Error ? detail.stack || detail.message : String(detail)).slice(0, 16000);
    appendFileSync(crashLogPath, `[${new Date().toISOString()}] [${kind}] ${text}\n`, 'utf8');
  } catch {
    // ignore logging failure
  }
}

process.on('uncaughtException', (err) => {
  logCrash('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  logCrash('unhandledRejection', reason);
});

const isSmoke = process.env.AGENT_HUB_SMOKE_TEST === '1';
const gotLock = isSmoke ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

import { TapeUpdates, tapeRepository } from '../core/tape-update';
import { DesktopTools } from './desktop-tools';
let desktop: DesktopTools | undefined;
let mainWindow: BrowserWindow | null = null;
let manager: EngineManager | null = null;
let tray: Tray | null = null;
let isQuitting = false;

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (app.isReady()) createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray(): void {
  if (isSmoke || tray) return;
  const icoPath = resolve(appRoot, 'assets', 'tape.ico');
  const pngPath = resolve(appRoot, 'assets', 'tape.png');
  const iconPath = existsSync(icoPath) ? icoPath : existsSync(pngPath) ? pngPath : '';
  if (!iconPath) return;
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath));
    tray.setToolTip('Tape');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开 Tape', click: () => showMainWindow() },
        { type: 'separator' },
        {
          label: '退出 Tape',
          click: () => {
            isQuitting = true;
            try {
              manager?.shutdown();
            } catch {
              // Shutdown is best-effort; quitting must never be blocked.
            }
            app.quit();
          },
        },
      ]),
    );
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch (error) {
    logCrash('tray', error);
    tray = null;
  }
}

async function makeAttachmentThumbnail(path: string): Promise<string | undefined> {
  const image =
    process.platform === 'linux'
      ? nativeImage.createFromPath(path)
      : await nativeImage
          .createThumbnailFromPath(path, { width: 240, height: 240 })
          .catch(() => nativeImage.createFromPath(path));
  if (image.isEmpty()) return undefined;
  const { width, height } = image.getSize();
  return (Math.max(width, height) <= 240
    ? image
    : image.resize(width >= height ? { width: 240 } : { height: 240 })
  ).toDataURL();
}

function setThemeOverlay(theme: 'dark' | 'light'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (typeof mainWindow.setTitleBarOverlay === 'function') {
    mainWindow.setTitleBarOverlay(
      theme === 'light'
        ? { color: '#00000000', symbolColor: '#6b7280', height: 40 }
        : { color: '#00000000', symbolColor: '#9ca3af', height: 40 },
    );
  }
}

function createWindow(): void {
  // The renderer marks setup as shown as soon as it opens the guide.
  const needsSetup = isSmoke && !manager?.getConfig().ui?.setupGuideShown && !manager?.listSessions().length;
  const iconPath = resolve(appRoot, 'assets', 'tape.ico');
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#0d0e11',
    title: 'Tape',
    icon: existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#9ca3af',
      height: 40,
    },
    autoHideMenuBar: true,
    webPreferences: {
      preload: resolve(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);

  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(rendererFile);
  }

  if (process.env.AGENT_HUB_SMOKE_TEST === '1') {
    mainWindow.webContents.on('console-message', (event) => {
      if (event.level === 'warning' || event.level === 'error') process.stderr.write(`[renderer-err] ${event.message}\n`);
    });
    mainWindow.webContents.on('did-finish-load', async () => {
      let stableSamples = 0;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 250));
        try {
          const result = await mainWindow!.webContents.executeJavaScript(`(async () => {
            const root = document.getElementById('root');
            const hasApi = Boolean(window.agentHub && typeof window.agentHub.getBootstrap === 'function');
            const textLen = root ? (root.innerText || '').trim().length : 0;
            const navigation = Boolean(document.querySelector('nav.nav-rail'));
            const composer = Boolean(document.querySelector('textarea.composer-textarea'));
            const boot = hasApi && await window.agentHub.getBootstrap();
            const bootstrap = Boolean(boot?.config);
            const canStart = Boolean(document.querySelector('button.welcome-start:enabled'));
            const guide = Boolean(document.querySelector('.guide-dialog'));
            const hasChats = bootstrap && boot.sessions.some(chat => !chat.archived &&
              chat.workspacePath === boot.config.defaultWorkspace);
            return { hasApi, bootstrap, textLen, navigation, composer, canStart, guide, hasChats,
              needsSetup: ${needsSetup} };
          })()`);
          // Don't quit during the first render, before setup and approval lookups settle.
          const rendered = result.bootstrap && result.textLen > 20 && result.navigation &&
            (result.needsSetup ? result.guide : !result.guide && (result.composer || (result.canStart && !result.hasChats)));
          stableSamples = rendered ? stableSamples+1 : 0;
          const ready = stableSamples >= 2;
          if (ready || i === 19) {
            console.log('ELECTRON_SMOKE_RESULT=' + JSON.stringify(result));
            app.exit(ready ? 0 : 1);
            return;
          }
        } catch (err) {
          console.error('ELECTRON_SMOKE_ERROR=' + (err as Error).message);
          app.exit(1);
          return;
        }
      }
    });
  }

  mainWindow.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => {
    if (main && !inPlace) desktop?.dispose();
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    desktop?.dispose();
    logCrash('render-process-gone', JSON.stringify(details));
    if (mainWindow && !mainWindow.isDestroyed() && details.reason !== 'clean-exit') {
        if (devUrl) void mainWindow.loadURL(devUrl);
        else void mainWindow.loadFile(rendererFile);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url).catch((error) => logCrash('open-external', error));
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isTapeRenderer(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url).catch((error) => logCrash('open-external', error));
    }
  });

  mainWindow.on('close', (event) => {
    if (isQuitting || isSmoke) return;
    // Keep schedules and bot polling alive in the background: hide the window
    // instead of destroying it unless the user explicitly disabled tray mode.
    if (manager?.getConfig().ui?.minimizeToTray !== false) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    desktop?.dispose();
    mainWindow = null;
  });
}

function registerIpc(mgr: EngineManager): void {
  desktop = new DesktopTools(mgr, dataDir, profileOverride || dataDirOverride
    ? resolve(profilePath,'worktrees') : resolve(app.getPath('documents'),'Tape Worktrees'), event => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('hub:terminal',event);
    });
  const updates = new TapeUpdates(resolve(dataDir,'tape-updates'), app.getVersion());
  const installed = app.isPackaged && process.platform === 'win32' && process.arch === 'x64' &&
    !profileOverride && !dataDirOverride && existsSync(resolve(dirname(process.execPath),'Uninstall Tape.exe'));
  const busy = () => isQuitting || desktop?.hasActiveTerminals() || mgr.approvalBroker.listPendingApprovals().length > 0 ||
    mgr.getEngineStatuses().some(e => e.activeJobs || e.queuedJobs || e.client?.busy);
  let confirming = false;
  const background = async () => {
    if (!installed || confirming || busy() || !updates.due()) return;
    const status = await updates.check(true);
    if (status.ready && status.automatic && !isQuitting && mgr.getConfig().notificationsEnabled && Notification.isSupported()) {
      const english = app.getLocale().startsWith('en');
      const notice = new Notification({title:'Tape '+status.ready,body:english
        ? 'Update ready. Open Settings → Diagnostics & data to install.' : '更新已就绪，可在设置 → 诊断与数据中安装。'});
      notice.on('click',showMainWindow);
      notice.show();
    }
  };
  if (installed && !isSmoke) {
    const check = () => { void background().catch(error => logCrash('check-update',error)); };
    const timer = setInterval(check, 60 * 60_000);
    const initial = setTimeout(check, 25_000);
    app.once('before-quit',()=>{clearInterval(timer); clearTimeout(initial);});
  }
  const routes = createIpcRoutes({
    updateTape: async (action, english) => {
      const status = updates.status();
      if (action === 'status') return status;
      if (action === 'releases' || action === 'feedback') {
        await shell.openExternal(tapeRepository+(action === 'feedback'?'/issues':'/releases'));
        return status;
      }
      if (action === 'disable') return updates.setAutomatic(false);
      if (confirming || status.busy) return {...status,busy:true};
      if (action === 'check') return updates.check();
      if (!installed) return {...status, issue:'manual'};
      if (action === 'enable') {
        updates.setAutomatic(true);
        return busy() ? updates.status() : updates.check(true);
      }
      if (action === 'download') return updates.check(true);
      const version = action === 'rollback' ? status.previous : status.ready;
      const window = mainWindow;
      if (!version || !window || window.isDestroyed()) return {...status,issue:'invalid'};
      if (busy()) return {...status,issue:'active'};
      confirming = true;
      try {
        const result = await dialog.showMessageBox(window, {
          type:'question', noLink:true, defaultId:1, cancelId:1,
          message:(english ? 'Close Tape and install version ' : '退出 Tape 并安装版本 ')+version+'?',
          detail: english ? 'The installer will run on this PC. Your workspace files will stay in place.' :
            '安装程序将在此电脑上启动，工作区文件会保留。请先保存未完成的工作。',
          buttons:english?['Install','Cancel']:['安装','取消'],
        });
        if (result.response !== 0 || window.isDestroyed()) return status;
        const installer = await updates.checkedFile(version);
        if (busy()) return {...status,issue:'active'};
        if (await shell.openPath(installer)) return {...status,issue:'handoff'};
        app.quit();
        return status;
      } catch { return {...status,issue:'invalid'}; }
      finally { confirming = false; }
    },
    desktop: (id,path,op) => desktop!.invoke(id,path,op),
    manager: mgr,
    appRoot,
    dataDir,
    crashLogPath,
    appVersion: app.getVersion(),
    getMainWindow: () => mainWindow,
    dialog,
    clipboard,
    shell,
    nativeImage,
    makeAttachmentThumbnail,
    setThemeOverlay,
    listWorkspaceFiles,
    getWorkspaceGitStatus,
    getFileDiff,
    revertWorkspaceFile,
    readFilePreview,
    parseFileTarget,
    describeComposerAttachments,
    formatSessionTranscriptMarkdown,
    buildDiagnosticsBundle,
    getDocumentsPath: () => app.getPath('documents'),
  });

  for (const route of routes) {
    ipcMain.handle(route.channel, (event, ...rawArgs) => {
      const frame = event.senderFrame;
      if (!mainWindow || event.sender !== mainWindow.webContents || frame !== event.sender.mainFrame) {
        throw new Error('IPC sender is not the Tape window');
      }
      if (!isTapeRenderer(frame.url)) {
        throw new Error('IPC sender is not the Tape page');
      }
      return route.impl(...route.validate(rawArgs));
    });
  }
}

if (gotLock) {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    if (!dataDirOverride && !profileOverride) {
      migrateLegacyRuntimeData(resolve(appRoot, 'data'), dataDir, (error) => logCrash('runtime-data-migration', error));
    }
    let defaultWorkspace: string | undefined;
    if (app.isPackaged) {
      defaultWorkspace = dataDirOverride || profileOverride
        ? resolve(profilePath, 'Workspace')
        : resolve(app.getPath('documents'), 'Tape Workspace');
      try {
        mkdirSync(defaultWorkspace, { recursive: true });
      } catch (error) {
        logCrash('default-workspace', error);
        defaultWorkspace = resolve(app.getPath('userData'), 'Workspace');
        mkdirSync(defaultWorkspace, { recursive: true });
      }
    }
    manager = new EngineManager({
      initialConnectionMode: isSmoke ? 'isolated' : 'local',
      appRoot, dataDir, defaultWorkspace, secretCipher: safeStorage, disableBackgroundServices: isSmoke,
    });
    registerIpc(manager);

    manager.subscribe((event) => {
      if (event.type === 'session_updated') desktop?.reconcile();
      if (!isSmoke && event.type === 'schedule_updated' && event.payload.failedSchedule &&
          manager?.getConfig().notificationsEnabled !== false && !mainWindow?.isFocused() && Notification.isSupported()) {
        try {
          const notice = new Notification({title:'Tape · 定时任务失败', body:String(event.payload.failedSchedule)});
          notice.on('click', () => { mainWindow?.show(); mainWindow?.focus(); });
          notice.show();
        } catch (error) { logCrash('schedule-notification',error); }
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('hub:event', event);
      }
      const approvalRequested = event.type === 'approval_requested';
      const turnFinished = event.type === 'message_status' &&
        (event.payload.status === 'completed' || event.payload.status === 'failed' || event.payload.status === 'rate_limited');
      if (
        !isSmoke &&
        manager?.getConfig().notificationsEnabled !== false &&
        (approvalRequested || turnFinished) &&
        event.sessionId &&
        mainWindow &&
        !mainWindow.isDestroyed() &&
        (!mainWindow.isFocused() || mainWindow.isMinimized()) &&
        Notification.isSupported()
      ) {
        try {
          const session = manager?.getSession(event.sessionId);
          const sessionTitle = session?.title || 'Tape 会话';
          const isFailed = event.payload.status === 'failed';
          const engineLabel = event.agent ? AGENT_CATALOG[event.agent].short : 'Tape';
          const n = new Notification({
            title: approvalRequested ? `${engineLabel} 等待审批` :
              event.payload.status === 'rate_limited' ? `${engineLabel} 受到额度限制` :
                isFailed ? `${engineLabel} 运行失败` : `${engineLabel} 已完成回复`,
            body: sessionTitle,
            silent: false,
          });
          n.on('click', () => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
            mainWindow.webContents.send('hub:event', {
              type: 'session_updated',
              sessionId: event.sessionId,
              ts: new Date().toISOString(),
              payload: { focusSessionId: event.sessionId },
            });
          });
          n.show();
        } catch {
          // Never fail event dispatch on notification error
        }
      }
    });

    createWindow();
    createTray();

    // Quietly warm live quota/model caches in the background (0 model tokens).
    if (!isSmoke) void manager.refreshAllQuotasAndModels().catch((err) => logCrash('refreshAllQuotasAndModels', err));

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('before-quit', () => {
  desktop?.dispose();
  isQuitting = true;
  try {
    manager?.shutdown();
  } catch {
    // Never block quit on shutdown errors.
  }
  if (tray) {
    try {
      tray.destroy();
    } catch {
      // ignore
    }
    tray = null;
  }
});

app.on('window-all-closed', () => {
  manager?.cancelAllJobs('All windows closed');
  if (process.platform !== 'darwin') app.quit();
});
