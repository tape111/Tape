import { useEffect, useMemo, useState } from 'react';
import { Download, ScanLine, Search } from 'lucide-react';
import { AGENT_CATALOG, AGENT_IDS } from '../../shared/agents';
import type { AgentId, AppConfig, ExternalAgentThread, ExternalDiscoverySnapshot, ExternalImportOptions, HealthProbeResult } from '../../shared/types';
import { useEngineSignIn } from '../utils/engine-sign-in';
import { EngineSignInCodeField } from './EngineSignInCodeField';
import { useLocale, useUiCopy } from '../utils/locale';
import { AgentIcon } from './AgentIcon';
import './PlatformSetup.css';

const threadKey = (thread: ExternalAgentThread) => thread.agent + ':' + thread.id;
const searchable = (text: string) => text.normalize('NFKC').toLowerCase().replaceAll('\\', '/');

export function PlatformSetup({ workspace, detect, probe, onImported, onSignInConfirmed, section = 'all', onBusyChange }: {
  workspace: string;
  detect: () => Promise<AppConfig>;
  probe: (agent: AgentId, check?: 'account') => Promise<HealthProbeResult>;
  onImported?: (sessionId: string) => void;
  onSignInConfirmed?: (result: HealthProbeResult) => void;
  section?: 'all' | 'platforms' | 'history';
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useLocale();
  const ui = useUiCopy();
  const [results, setResults] = useState<HealthProbeResult[]>([]);
  const [localAgents, setLocalAgents] = useState<AgentId[]>([]);
  const [threads, setThreads] = useState<ExternalAgentThread[]>([]);
  const [agent, setAgent] = useState<AgentId | ''>('');
  const [query, setQuery] = useState('');
  const [destination, setDestination] = useState<NonNullable<ExternalImportOptions['destination']>>('tape-workspace');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [warnings, setWarnings] = useState<ExternalDiscoverySnapshot['warnings']>();
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [confirmImport, setConfirmImport] = useState(false);
  const [openingSignIn, setOpeningSignIn] = useState<AgentId>();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState<'setup' | 'history' | 'import'>();
  const [failures, setFailures] = useState<Array<{ title: string; detail: string }>>([]);
  const searchIndex = useMemo(() => threads.map((thread) => ({
    thread,
    text: searchable([thread.title, thread.cwd, AGENT_CATALOG[thread.agent].name].join(' ')),
  })), [threads]);
  const terms = searchable(query).trim().split(/\s+/).filter(Boolean);
  const visible = searchIndex.filter(({ thread, text }) =>
    (includeArchived || !thread.archived) && (!agent || thread.agent === agent) &&
    terms.every((term) => text.includes(term))).map(({ thread }) => thread);
  const groups = AGENT_IDS.filter((id) => threads.some((thread) => thread.agent === id));
  const selected = threads.filter((thread) => picked.has(threadKey(thread)));
  const hiddenSelected = selected.length - visible.filter((thread) => picked.has(threadKey(thread))).length;
  const destinationOf = (thread: ExternalAgentThread) => destination === 'source-workspace' ? thread.cwd?.trim() || workspace : workspace;
  const targetFolders = [...new Set(selected.map(destinationOf))];
  const showPlatforms = section !== 'history';
  const showHistory = section !== 'platforms';
  const signIn = useEngineSignIn((id) => probe(id, 'account'), (result) => {
    setResults((current) => current.map((row) => row.agent === result.agent ? result : row));
    setStatus(AGENT_CATALOG[result.agent].name + ' · ' + (result.agent === 'opencode'
      ? t('已连接提供商', 'Provider connected') : t('登录已确认', 'Sign-in confirmed')));
    onSignInConfirmed?.(result);
  }, showPlatforms && !busy);
  const { waiting } = signIn;

  useEffect(() => {
    onBusyChange?.(Boolean(busy));
  }, [busy, onBusyChange]);

  useEffect(() => {
    setThreads([]);
    setPicked(new Set());
    setAgent('');
    setQuery('');
  }, [workspace]);

  useEffect(() => setConfirmImport(false), [picked, destination, section, query, agent, includeArchived, threads]);

  async function openSignIn(id: AgentId) {
    setOpeningSignIn(id);
    try {
      const needsCode = await signIn.open(id);
      setStatus(needsCode ? '' : id === 'opencode'
        ? t('请在打开的窗口连接提供商，Tape 会自动确认。', 'Connect a provider in the opened window. Tape checks the connection automatically.')
        : t('请在打开的窗口登录。返回 Tape 后会自动确认。', 'Sign in in the opened window. Tape checks your sign-in when you return.'));
    } catch (error) {
      setStatus(ui((error as Error).message));
    } finally {
      setOpeningSignIn(undefined);
    }
  }

  async function refresh(setup: boolean) {
    setBusy(setup ? 'setup' : 'history');
    setFailures([]);
    setWarnings(undefined);
    setStatus('');
    try {
      if (setup) {
        const detected = await detect();
        setLocalAgents(AGENT_IDS.filter(id => detected.engines[id].connectionMode === 'local'));
        setResults(await Promise.all(AGENT_IDS.map(async (id) => {
          try { return await probe(id); }
          catch (error) { return { agent: id, ok: false, detail: (error as Error).message }; }
        })));
        setStatus(t('已完成平台检测。', 'Platform detection complete.'));
        if (!showHistory) return;
      }
      const snapshot = await window.agentHub.discoverExternalTasks(workspace || undefined);
      setThreads(snapshot.threads);
      setWarnings(snapshot.warnings);
      setPicked(new Set());
      setAgent('');
      setStatus(snapshot.threads.length === 1
        ? t('找到 1 条已有对话', 'Found 1 existing chat')
        : ui('找到 {0} 条已有对话', snapshot.threads.length));
    } catch (error) {
      setStatus(ui((error as Error).message));
    } finally {
      setBusy(undefined);
    }
  }

  async function importChats(selected: ExternalAgentThread[]) {
    setConfirmImport(false);
    setBusy('import');
    setFailures([]);
    let imported = 0;
    let lastId: string | undefined;
    const failed: Array<{ title: string; detail: string }> = [];
    const retry = new Set<string>();
    for (const thread of selected) {
      setStatus(ui('正在导入 {0} / {1}', imported + failed.length + 1, selected.length));
      try {
        const session = await window.agentHub.importExternalSession(thread.agent, thread.id, workspace, {
          title: thread.title, cwd: thread.cwd, mode: 'native', destination,
        });
        lastId = session.id;
        imported++;
      } catch (error) {
        failed.push({ title: thread.title, detail: (error as Error).message });
        retry.add(threadKey(thread));
      }
    }
    setFailures(failed);
    const importedKeys = new Set(selected.filter((thread) => !retry.has(threadKey(thread))).map(threadKey));
    setThreads((current) => current.filter((thread) => !importedKeys.has(threadKey(thread))));
    setPicked(retry);
    setStatus(ui('已导入 {0} 条，失败 {1} 条', imported, failed.length));
    setBusy(undefined);
    if (lastId) onImported?.(lastId);
  }

  return <section className="platform-setup" aria-label={t('接入与导入', 'Setup and import')}>
    <div className="platform-setup-actions">
      {showPlatforms && <button type="button" className="hub-btn" disabled={!!busy} onClick={() => void refresh(true)}>
        <ScanLine size={15} aria-hidden="true" />{t('自动检测并配置', 'Detect and configure')}
      </button>}
      {showHistory && <button type="button" className="hub-btn hub-btn--ghost" disabled={!!busy} onClick={() => void refresh(false)}>
        <Download size={15} aria-hidden="true" />{t('查找已有对话', 'Find existing chats')}
      </button>}
    </div>
    {showPlatforms && results.length > 0 && <ul className="platform-setup-results">
      {results.map((result) => <li className="platform-setup-engine" key={result.agent}>
        <div className="platform-setup-engine-main">
          <strong><AgentIcon agent={result.agent} size={16} />{AGENT_CATALOG[result.agent].name}</strong>
          <span className={result.authStatus === 'credential-stored' || (result.ok && result.authStatus !== 'signed-out') ? 'platform-setup-state is-ready' : 'platform-setup-state'}>{
            waiting.includes(result.agent) && result.authStatus !== 'credential-stored'
            ? t('等待登录确认', 'Waiting for sign-in')
            : result.authStatus === 'credential-stored'
            ? result.agent === 'claude' && !localAgents.includes(result.agent) ? t('密钥已配置', 'API key configured')
              : result.agent === 'opencode' ? t('已连接提供商', 'Provider connected') : t('已登录', 'Signed in')
            : result.ok && result.authStatus === 'signed-out'
            ? t('接口可用，未连接提供商', 'Interface ready · no provider connected')
            : result.ok
            ? t('接口可用', 'Interface ready')
            : result.authStatus === 'signed-out' ? t('需要登录', 'Sign-in required')
            : result.path ? t('需要检查', 'Needs attention') : t('未检测到', 'Unavailable')}
            {' · '}{localAgents.includes(result.agent) ? t('本机账号', 'Local account') : t('Tape 独立环境', 'Isolated Tape profile')}
            {result.version ? ' · ' + result.version : ''}</span>
          {localAgents.includes(result.agent) && result.authStatus === 'signed-out'
            ? <small>{t('请在本机客户端登录后重新检测。', 'Sign in through the local client, then check again.')}</small>
            : !result.ok && !waiting.includes(result.agent) && result.detail && <small>{ui(result.detail)}</small>}
        </div>
        {!localAgents.includes(result.agent) && result.path && result.agent !== 'claude' && result.authStatus !== 'credential-stored' &&
          <button type="button" className="hub-btn hub-btn--ghost" disabled={!!busy || !!openingSignIn}
            onClick={() => void openSignIn(result.agent)}>
            {result.agent === 'opencode'
              ? waiting.includes(result.agent) ? t('重新打开提供商页面', 'Reopen provider page') : t('连接提供商', 'Connect a provider')
              : waiting.includes(result.agent) || signIn.codeAgent === result.agent
                ? t('重新打开登录', 'Reopen sign-in') : t('在 Tape 登录', 'Sign in to Tape')}
          </button>}
        {signIn.codeAgent === result.agent && <EngineSignInCodeField onSubmit={(code) => signIn.submitCode(result.agent, code)} />}
      </li>)}
    </ul>}
    {showHistory && threads.length > 0 && <>
      <label className="platform-setup-search">
        <Search size={15} aria-hidden="true" />
        <input className="field-input" type="search" value={query} disabled={!!busy}
          aria-label={t('搜索已有对话', 'Search existing chats')}
          placeholder={t('搜索标题、原工作区或客户端', 'Search title, original workspace, or client')}
          onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="platform-setup-actions">
        <select className="field-input" aria-label={t('按客户端筛选', 'Filter by client')} value={agent}
          disabled={!!busy} onChange={(event) => setAgent(event.target.value as AgentId | '')}>
          <option value="">{t('全部客户端', 'All clients')}</option>
          {groups.map((id) => <option key={id} value={id}>{AGENT_CATALOG[id].name}</option>)}
        </select>
        {threads.some((thread) => thread.archived) && <label>
          <input type="checkbox" checked={includeArchived} disabled={!!busy} onChange={(event) => {
            const show = event.target.checked;
            setIncludeArchived(show);
            if (!show) setPicked((current) => new Set(threads.filter((thread) => !thread.archived && current.has(threadKey(thread))).map(threadKey)));
          }} />
          {t('包含归档', 'Include archived')}
        </label>}
        <button type="button" className="hub-btn hub-btn--ghost"
          disabled={!!busy || visible.every((thread) => picked.has(threadKey(thread)))}
          onClick={() => setPicked((current) => new Set([...current, ...visible.map(threadKey)]))}>
          {t('全选当前结果', 'Select all results')}
        </button>
        <button type="button" className="hub-btn hub-btn--ghost" disabled={!!busy || !selected.length}
          onClick={() => setPicked(new Set())}>{t('取消全选', 'Clear selection')}</button>
        <button type="button" className="hub-btn" disabled={!!busy || !selected.length || confirmImport}
          onClick={() => selected.length > 1 ? setConfirmImport(true) : void importChats(selected)}>
          {ui('导入所选（{0}）', selected.length)}
        </button>
      </div>
      <p className="settings-center-hint" role="status">
        {t(`显示 ${visible.length} 条 · 已选 ${selected.length} 条`, `${visible.length} shown · ${selected.length} selected`)}
        {hiddenSelected > 0 && t(`（其中 ${hiddenSelected} 条不在当前结果中）`, ` (${hiddenSelected} outside current results)`)}
      </p>
      <label className="settings-center-field"><span>{t('导入目标', 'Import destination')}</span>
        <select className="field-input" value={destination} disabled={!!busy}
          onChange={(event) => setDestination(event.target.value === 'source-workspace' ? 'source-workspace' : 'tape-workspace')}>
          <option value="tape-workspace">{t('当前 Tape 工作区', 'Current Tape workspace')}</option>
          <option value="source-workspace">{t('各对话的原工作区', 'Original workspace of each chat')}</option>
        </select>
      </label>
      {targetFolders.length === 1 && <p className="settings-center-hint" aria-live="polite">{targetFolders[0]}</p>}
      {targetFolders.length > 1 && <details className="settings-center-hint">
        <summary>{t(`将复制 ${selected.length} 条对话到 ${targetFolders.length} 个工作区`, `Copy ${selected.length} chats to ${targetFolders.length} workspaces`)}</summary>
        <ul>{targetFolders.map((folder) => <li key={folder}>{folder}</li>)}</ul>
      </details>}
      {confirmImport && <div className="platform-setup-confirm" role="group" aria-label={t('确认批量导入', 'Confirm bulk import')}>
        <p>{t(`导入选中的 ${selected.length} 条对话？`, `Import ${selected.length} selected chats?`)}</p>
        <button type="button" className="hub-btn hub-btn--ghost" onClick={() => setConfirmImport(false)}>{t('取消', 'Cancel')}</button>
        <button type="button" className="hub-btn" onClick={() => void importChats(selected)}>{t('确认导入', 'Confirm import')}</button>
      </div>}
      {visible.length ? <ul className="platform-setup-threads">
        {visible.map((thread) => {
          const key = threadKey(thread);
          return <li key={key}><label>
            <input type="checkbox" checked={picked.has(key)} disabled={!!busy}
              onChange={(event) => {
                const checked = event.target.checked;
                setPicked((current) => {
                  const next = new Set(current);
                  if (checked) next.add(key);
                  else next.delete(key);
                  return next;
                });
              }} />
            <span>{thread.title}{thread.archived ? ` · ${t('已归档', 'Archived')}` : ''}
              <small>{AGENT_CATALOG[thread.agent].name}{thread.cwd ? ' · ' + thread.cwd : ''}{' → '}{destinationOf(thread)}</small></span>
          </label></li>;
        })}
      </ul> : <p className="settings-center-hint">{t('没有符合当前筛选的对话。', 'No chats match the current filters.')}</p>}
    </>}
    <p role="status" className="settings-center-hint">{status ||
      (busy === 'setup' ? t('正在检测本机平台…', 'Detecting local platforms…')
        : busy === 'history' ? t('正在查找已有对话…', 'Looking for existing chats…')
          : t('按各引擎已保存的接入方式检测。历史对话可单独选择复制。', 'Check each engine using its saved connection mode. Choose which chats to copy separately.'))}</p>
    {failures.length > 0 && <ul className="platform-setup-results">
      {failures.map((failure, index) => <li key={index}><strong>{failure.title}</strong><small>{ui(failure.detail)}</small></li>)}
    </ul>}
    {!!warnings?.length && <ul className="platform-setup-results" role="status">
      {warnings.map(({ agent: id, detail }) => <li key={id}><strong>{AGENT_CATALOG[id].name}</strong><small>{ui(detail)}</small></li>)}
    </ul>}
  </section>;
}
