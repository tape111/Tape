import { matchesModelName, modelSearchTerms } from '../../shared/model-search';
import { RefreshDetails } from './RefreshDetails';
import { AGENT_CATALOG, AGENT_IDS as AGENTS, isAgentId } from '../../shared/agents';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Bell, Check, ChevronDown, Cpu, FolderOpen, Network, Search, ShieldCheck, Sliders, Terminal, UsersRound, X } from 'lucide-react';
import type { AgentId, AppConfig, AppDefaultsConfig, AppUiConfig, ApprovalAuditEntry, ApprovalRule,
  ChatMode, EngineConnectionMode, EngineStatusSnapshot, HealthProbeResult, MeetingConfig, RuntimeInfoSnapshot } from '../../shared/types';
import { MAX_AUTO_MEETING_TURNS, MAX_RELAY_ROUNDS, normalizeMeetingConfig } from '../../core/meeting-protocol';
import { desktopApprovalMode, type DesktopApprovalMode } from '../../shared/approval-access';
import { interfaceText, useLocale } from '../utils/locale';
import { useOverlayLayer } from '../utils/overlay-stack';
import { mergeDetectedEnginePaths } from '../utils/engine-settings';
import { useEngineSignIn } from '../utils/engine-sign-in';
import { EngineSignInCodeField } from './EngineSignInCodeField';
import { CodexSessionMode } from './CodexSessionMode';
import { AGENT_META, AgentIcon } from './AgentIcon';
import { PlatformSetup } from './PlatformSetup';
import './SettingsCenter.css';

export type SettingsTab = 'general' | 'workspace' | 'collaboration' | 'engines' | 'approvals' | 'integrations' | 'data';
type IntegrationView = 'bots' | 'extensions' | 'automations';
interface Props {
  config: AppConfig;
  engines: EngineStatusSnapshot[];
  theme: 'dark' | 'light';
  workspacePath?: string;
  approvalRules: ApprovalRule[];
  approvalAudit: ApprovalAuditEntry[];
  initialTab?: SettingsTab;
  onRemoveApprovalRule: (ruleId: string) => Promise<void>;
  onClearApprovalRules: () => Promise<void>;
  onChangeTheme: (next: 'dark' | 'light') => void;
  onClose: () => void;
  onOpenGettingStarted: () => void;
  onSave: (next: AppConfig) => Promise<void>;
  onResetConfig: () => Promise<AppConfig>;
  onAutoDetect: () => Promise<AppConfig>;
  onImported?: (sessionId: string) => void;
  onProbe: (agent: AgentId, check?: 'account') => Promise<HealthProbeResult>;
  onPickWorkspace: () => Promise<string | null>;
  onOpenIntegration: (view: IntegrationView) => void;
  onRefreshAllQuotasAndModels: () => Promise<void>;
}

const NAV = [
  ['general', '外观与通知', 'Appearance & notifications', Bell],
  ['workspace', '工作区与会话', 'Workspace & chats', FolderOpen],
  ['collaboration', '统筹与会议', 'Lead & meetings', UsersRound],
  ['engines', '引擎与账户', 'Engines & accounts', Cpu],
  ['approvals', '权限与审批', 'Permissions & approvals', ShieldCheck],
  ['integrations', '扩展与集成', 'Extensions & integrations', Network],
  ['data', '诊断与数据', 'Diagnostics & data', Terminal],
] as const;
const DEFAULT_APPROVALS: NonNullable<AppConfig['approvals']> = {
  defaultMode: 'workspace', requireLeadWriteApproval: true, autoPromptOnBlocked: true,
};
const CONCURRENCY_LIMIT: Record<AgentId, number> = { anti: 4, codex: 12, dsh: 10, opencode: 12, claude: 12 };

function matches(text: string, terms: string[]): boolean {
  const searchable = text.normalize('NFKC').toLowerCase();
  return terms.every((term) => searchable.includes(term));
}

function ModelPicker({ name, value, models, change }: {
  name: string;
  value: string;
  models: ReadonlyArray<{ id: string; label: string }>;
  change: (value: string) => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(-1);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const defaultLabel = t('默认模型', 'Default model');
  const selectedLabel = models.find((model) => model.id === value)?.label || value || defaultLabel;
  const search = query.trim();
  const terms = modelSearchTerms(search);
  const visibleModels = models.filter(model => matchesModelName(model, terms));
  const canUseCustom = search && !/\s/.test(search) && !models.some(({ id }) => id === search);
  const options = [
    ...(!search || matches('默认模型 Default model', terms) ? [{ id: '', label: defaultLabel }] : []),
    ...visibleModels,
    ...(canUseCustom ? [{ id: search, label: t(`使用 ${search}`, `Use ${search}`) }] : []),
  ];
  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };
  const select = (model: string) => {
    change(model);
    close(true);
  };

  useLayoutEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || highlight < 0) return;
    list.current?.children.item(highlight)?.scrollIntoView({ block: 'nearest' });
  }, [open, highlight]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return (
    <div className="settings-model-picker" ref={root} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) close(false);
    }}>
      <button ref={trigger} type="button" className="field-input settings-model-trigger"
        aria-label={`${name} · ${defaultLabel}: ${selectedLabel}`}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        title={selectedLabel} onClick={() => {
          if (open) { close(false); return; }
          setQuery('');
          setHighlight(-1);
          setOpen(true);
        }}>
        <span>{selectedLabel}</span><ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="settings-model-panel">
          <input ref={input} className="field-input" role="combobox"
            aria-label={t('搜索或输入模型 ID', 'Search or enter a model ID')}
            placeholder={t('搜索或输入模型 ID', 'Search or enter a model ID')}
            aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
            aria-activedescendant={options[highlight] ? `${listId}-${highlight}` : undefined}
            value={query} onChange={(event) => { setQuery(event.target.value); setHighlight(-1); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close(true);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                const option = options[highlight] ?? (search ? options[0] : undefined);
                if (option) select(option.id);
              } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length) {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setHighlight((index) => index < 0 && step < 0 ? options.length - 1 : (index + step + options.length) % options.length);
              }
            }} />
          <div id={listId} ref={list} className="settings-model-options" role="listbox" aria-label={t('可用模型', 'Available models')}>
            {options.map(({ id, label }, index) => (
              <div key={id} id={`${listId}-${index}`} role="option" aria-selected={id === value}
                className={highlight === index ? 'is-highlighted' : undefined}
                onPointerDown={(event) => { if (event.pointerType === 'mouse') event.preventDefault(); }}
                onClick={() => select(id)}>
                <span>{label}{id && label !== id && <small>{id}</small>}</span>
                {id === value && <Check size={14} aria-hidden="true" />}
              </div>
            ))}
          </div>
          {!options.length && <p role="status">{t('没有匹配的模型。', 'No matching models.')}</p>}
        </div>
      )}
    </div>
  );
}

function Row({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return <div className="settings-line">
    <div className="settings-line-label"><strong>{title}</strong>{detail && <small>{detail}</small>}</div>
    <div className="settings-line-control">{children}</div>
  </div>;
}
function Toggle({ title, detail, value, change }: {
  title: string; detail?: string; value: boolean; change: (value: boolean) => void;
}) {
  return <label className="settings-line settings-line-toggle">
    <span className="settings-line-label"><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
    <input type="checkbox" role="switch" checked={value} onChange={(event) => change(event.target.checked)} />
  </label>;
}
function Choice<T extends string>({ title, value, options, change, detail }: {
  title: string; value: T; options: ReadonlyArray<readonly [T, string]>; change: (value: T) => void; detail?: string;
}) {
  return <Row title={title} detail={detail}>
    <select className="field-input" aria-label={title} value={value} onChange={(event) => change(event.target.value as T)}>
      {options.map(([key,label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </Row>;
}
function TextField({ title, value, change, detail, placeholder, type = 'text' }: {
  title: string; value: string; change: (value: string) => void; detail?: string; placeholder?: string; type?: 'text' | 'password';
}) {
  return <Row title={title} detail={detail}>
    <input className="field-input" type={type} aria-label={title} value={value} placeholder={placeholder}
      autoComplete={type === 'password' ? 'new-password' : 'off'} onChange={(event) => change(event.target.value)} />
  </Row>;
}
function NumberField({ title, value, min, max, change, detail }: {
  title: string; value: number; min: number; max: number; change: (value: number) => void; detail?: string;
}) {
  const [input, setInput] = useState<string>();
  return <Row title={title} detail={detail}>
    <input className="field-input settings-number" type="number" aria-label={title} value={input ?? value}
      min={min} max={max} step={1} onBlur={() => setInput(undefined)} onChange={(event) => {
        const raw = event.target.value;
        setInput(raw);
        const number = Number(raw);
        if (raw !== '' && Number.isInteger(number) && number >= min && number <= max) change(number);
      }} />
  </Row>;
}

type Group = { page: SettingsTab; title: string; keywords: string; content: ReactNode };
const codexSessionKeywords = 'Codex 会话模式 主线程续接 全部临时 临时线程 原生历史 上下文 长期记忆 session mode resume main thread ephemeral temporary only native history';
const accountKeywords = '连接与账户 引擎 Antigravity Codex DSH DeepSeek OpenCode Claude 设置 CLI 路径 登录 凭据 模型 并发 推理 超时 自动更新 额度 版本 接入方式 本机账号 独立环境 local isolated connection mode update version quota Connections accounts executable path sign-in credentials reasoning concurrency timeout ' + codexSessionKeywords;

function TapeUpdatePanel({ dirty }: { dirty: boolean }) {
  const { t, locale } = useLocale();
  const [status, setStatus] = useState<import('../../shared/tape-update').TapeUpdateState>();
  const [operation, setOperation] = useState<string>();
  const [unreachable, setUnreachable] = useState(false);
  useEffect(() => {
    if (operation) return;
    let alive = true;
    const load = () => window.agentHub.updateTape('status').then(state => {
      if (alive) setStatus(state);
    }).catch(() => { if (alive) setUnreachable(true); });
    if (!status) void load();
    const timer = status?.busy ? setInterval(load,1200) : undefined;
    return () => { alive = false; clearInterval(timer); };
  }, [operation, status?.busy]);
  const submit = async (action: import('../../shared/tape-update').TapeUpdateAction) => {
    if (operation) return;
    setOperation(action);
    setUnreachable(false);
    try { setStatus(await window.agentHub.updateTape(action, locale === 'en-US')); }
    catch { setUnreachable(true); }
    finally { setOperation(undefined); }
  };
  const messages = {
    offline: t('无法连接 GitHub，请检查网络后重试。','Cannot connect to GitHub. Check your network.'),
    unpublished: t('尚无可访问的正式发布包或更新清单。','No public release or update manifest is available.'),
    invalid: t('更新校验未通过，已停止安装。','Verification failed. Installation stopped.'),
    active: t('请先结束任务、审批和运行中的终端。','Finish jobs, approvals and running terminals first.'),
    manual: t('便携版或开发环境请从发布页下载。','For portable and development builds, use the releases page.'),
    handoff: t('安装程序未启动，当前版本已保留。','Installer could not start. Current version kept.'),
  };
  const busy = !!operation || status?.busy;
  const result = unreachable ? messages.offline : busy ? t('正在检查或下载更新…','Checking or downloading…')
    : status?.issue ? messages[status.issue]
    : status?.ready ? t('已校验，可以安装','Verified and ready') + ' · ' + status.ready
    : status?.available ? t('发现新版本','Available') + ' · ' + status.available
    : status?.checkedAt ? t('已是最新版本','Up to date') : t('尚未检查','Not checked yet');
  return <>
    <Row title={t('Tape 软件更新','Tape updates')} detail={result}>
      <button type="button" className="pill-btn" disabled={busy} onClick={()=> void submit('check')}>{t('检查更新','Check for updates')}</button>
    </Row>
    <Toggle title={t('自动检查并下载更新','Check and download automatically')}
      detail={t('每天空闲时检查一次。安装前会请你确认，保留上一版安装包。','Checks daily when idle. Installation needs confirmation. A recovery installer is kept.')}
      value={status?.automatic === true} change={value => void submit(value?'enable':'disable')} />
    <div className="settings-inline-actions" aria-live="polite">
      {status?.available && !status.ready && <button type="button" className="primary-btn" disabled={busy} onClick={()=>void submit('download')}>{t('下载并校验','Download and verify')}</button>}
      {status?.ready && <button type="button" className="primary-btn" disabled={busy || dirty} onClick={()=>void submit('install')}>{t('安装更新','Install update')}</button>}
      {status?.previous && <button type="button" className="pill-btn" disabled={busy || dirty} onClick={()=>void submit('rollback')}>{t('回退至','Roll back to')} {status.previous}</button>}
      <button type="button" className="pill-btn" disabled={busy} onClick={()=>void submit('releases')}>{t('版本记录','Releases')} ↗</button>
      <button type="button" className="pill-btn" disabled={busy} onClick={()=>void submit('feedback')}>{t('反馈问题','Report an issue')} ↗</button>
    </div>
    <p className="settings-secondary">{t('反馈前请检查诊断包中的路径和日志。Tape 不会自动上传。','Review paths and logs before sharing. Tape never uploads diagnostics automatically.')}</p>
  </>;
}

export function SettingsCenter(props: Props) {
  const { locale, setLocale, t } = useLocale();
  const [draft, setDraft] = useState(() => structuredClone(props.config));
  const [localeDraft, setLocaleDraft] = useState(locale);
  const [themeDraft, setThemeDraft] = useState(props.theme);
  const [page, setPage] = useState<SettingsTab>(props.initialTab ?? 'general');
  const [search, setSearch] = useState('');
  const [selectedEngine, selectEngine] = useState<AgentId>(props.config.defaults?.activeAgent ?? 'codex');
  const [accounts, setAccounts] = useState<Record<string, HealthProbeResult>>({});
  const [checkingAccount, setCheckingAccount] = useState<string>();
  const [runtime, setRuntime] = useState<RuntimeInfoSnapshot>();
  const [runtimeError, setRuntimeError] = useState(false);
  const [confirm, setConfirm] = useState<'reset' | 'rules'>();
  const [busy, setBusy] = useState<string>();
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const pendingAccounts = useRef(new Map<string, Promise<HealthProbeResult>>());
  const dialog = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const previousCodexPath = useRef(props.config.engines.codex.exePath);
  useEffect(() => {
    const previous = previousCodexPath.current;
    const next = props.config.engines.codex.exePath;
    previousCodexPath.current = next;
    if (next === previous) return;
    setDraft(current => {
      const cli = current.engines.codex;
      if (!cli.autoDiscover || cli.exePath !== previous) return current;
      return { ...current, engines: { ...current.engines, codex: { ...cli, exePath: next } } };
    });
  }, [props.config.engines.codex.exePath]);
  const configDirty = JSON.stringify(draft) !== JSON.stringify(props.config);
  const dirty = configDirty || localeDraft !== locale || themeDraft !== props.theme;
  const defaults = draft.defaults ?? {};
  const approvals = draft.approvals ?? DEFAULT_APPROVALS;
  const meeting = normalizeMeetingConfig(defaults.meetingConfig);
  const terms = search.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const accountKey = useCallback((agent: AgentId) => agent + ':' + JSON.stringify(props.config.engines[agent]), [props.config.engines]);
  const checkAccount = useCallback((agent: AgentId) => {
    const key = accountKey(agent);
    const pending = pendingAccounts.current.get(key);
    if (pending) return pending;
    const check = props.onProbe(agent, 'account').then((result) => {
      setAccounts((current) => ({ ...current, [key]: result }));
      return result;
    }).finally(() => pendingAccounts.current.delete(key));
    pendingAccounts.current.set(key, check);
    return check;
  }, [accountKey, props.onProbe]);
  const engineSignIn = useEngineSignIn(checkAccount, confirmSignIn, !busy);
  function confirmSignIn(result: HealthProbeResult) {
    const key = accountKey(result.agent);
    setAccounts((current) => ({ ...current, [key]: result }));
    setFeedback({ error: false, text: AGENT_META[result.agent].short + ' · ' + (result.agent === 'opencode'
      ? t('已连接提供商', 'Provider connected') : t('登录已确认', 'Sign-in confirmed')) });
  }
  const updateUi = (patch: Partial<AppUiConfig>) => setDraft((current) => ({ ...current, ui: { ...current.ui, ...patch } }));
  const updateDefaults = (patch: Partial<AppDefaultsConfig>) =>
    setDraft((current) => ({ ...current, defaults: { ...current.defaults, ...patch } }));
  const updateMeeting = (patch: Partial<MeetingConfig>) => updateDefaults({ meetingConfig: { ...meeting, ...patch } });
  const updateApprovals = (patch: Partial<NonNullable<AppConfig['approvals']>>) => setDraft((current) => ({
    ...current, approvals: { ...DEFAULT_APPROVALS, ...current.approvals, ...patch },
  }));
  const updateEngine = <A extends AgentId,>(agent: A, patch: Partial<AppConfig['engines'][A]>) =>
    setDraft((current) => ({ ...current, engines: { ...current.engines, [agent]: { ...current.engines[agent], ...patch } } }));

  useEffect(() => {
    setPage(props.initialTab ?? 'general');
    setSearch('');
  }, [props.initialTab]);

  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [page, search]);

  useOverlayLayer(true, 100, () => {
    if (confirm) setConfirm(undefined);
    else if (search && document.activeElement === searchInput.current) setSearch('');
    else if (!busyRef.current) props.onClose();
  }, dialog);

  const run = async (action: string, fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(action);
    setFeedback(undefined);
    try { await fn(); }
    catch (error) { setFeedback({ error: true, text: error instanceof Error ? error.message : String(error) }); }
    finally {
      busyRef.current = false;
      setBusy(undefined);
    }
  };
  const save = () => run('save', async () => {
    if (configDirty) await props.onSave(draft);
    if (themeDraft !== props.theme) props.onChangeTheme(themeDraft);
    if (localeDraft !== locale) setLocale(localeDraft);
    props.onClose();
  });
  const chooseWorkspace = () => run('folder', async () => {
    const path = await props.onPickWorkspace();
    if (path) setDraft((current) => ({ ...current, defaultWorkspace: path,
      recentWorkspaces: [path, ...current.recentWorkspaces.filter((entry) => entry.toLowerCase() !== path.toLowerCase())].slice(0, 12),
    }));
  });
  const detect = async () => {
    const next = await props.onAutoDetect();
    setDraft((current) => mergeDetectedEnginePaths(current, props.config, next));
    return next;
  };
  const runtimeKeywords = '诊断与数据 Diagnostics & data 运行信息与诊断 Runtime & diagnostics 日志 日志目录 数据目录 配置文件 路径 导出 脱敏 版本 Windows Electron Node logs paths export redacted version diagnostics';
  const showRuntime = terms.length
    ? matches(runtimeKeywords, terms)
    : page === 'data';
  useEffect(() => {
    if (!showRuntime) return;
    let current = true;
    setRuntimeError(false);
    void window.agentHub.getRuntimeInfo().then(
      (value) => { if (current) setRuntime(value); },
      () => { if (current) setRuntimeError(true); },
    );
    return () => { current = false; };
  }, [showRuntime]);

  const agentOptions = AGENTS.map((id) => [id, AGENT_META[id].name] as const);
  const snapshot = props.engines.find(({ agent }) => agent === selectedEngine);
  const engine = draft.engines[selectedEngine];
  const local = engine.connectionMode === 'local';
  const modeChanged = local !== (props.config.engines[selectedEngine].connectionMode === 'local');
  const localHelp = {
    codex: t('沿用本机 Codex 登录，无需再次登录。下方可选择会话保存方式。',
      'Reuse your local Codex sign-in. Choose how to keep chat history below.'),
    anti: t('尝试沿用 agy 的系统凭据。会话写入 Tape 专用目录。若检测不到登录，请检查系统凭据或切换独立环境。',
      'Uses agy system credentials if available. Sessions stay in a Tape directory. If sign-in fails, check the keyring or switch to an isolated profile.'),
    dsh: t('默认沿用 DeepSeek Harness 登录，另存会话。自定义启动配置可能共用历史。',
      'Stock DeepSeek Harness reuses sign-in and stores sessions separately. Custom launch settings may share history.'),
    opencode: t('沿用本机提供商和数据库。结束时删除本轮新会话。运行中或异常退出后，原客户端可能显示记录。',
      'Uses local providers and database. Removes the new session on completion. It may be visible while running or after interruption.'),
    claude: t('沿用 Claude Code 登录，关闭会话保存和自动记忆，不传入 ANTHROPIC_API_KEY。真实账户待验证。',
      'Reuses Claude Code sign-in with session storage and auto memory off. No ANTHROPIC_API_KEY is passed. Live verification pending.'),
  }[selectedEngine];
  const client = snapshot?.client;
  const maintain = (action: import('../../shared/types').ClientAction) => run('maintenance', async () => {
    const result = await window.agentHub.maintainClient(selectedEngine,action,locale === 'en-US');
    if (!result) return;
    if (action === 'enable' || action === 'disable') return;
    const deferred = result.result === 'deferred';
    const error = deferred || result.result === 'failed';
    setFeedback({ error, text: deferred ? t('客户端正忙，请稍后重试。','Client busy. Try again shortly.')
      : error ? t('操作未完成，无法确认当前版本。','Could not verify the installed version.')
      : result.result === 'updated' ? t('客户端已更新至 ', 'Client updated to ') + result.version
      : result.result === 'unchanged' ? t('已运行更新程序，版本未变化。','Updater finished. Version unchanged.')
      : t('当前版本 ', 'Installed version ') + result.version });
  });
  const engineChanged = JSON.stringify(engine) !== JSON.stringify(props.config.engines[selectedEngine]);
  const showAccount = terms.length ? matches(accountKeywords + ' 引擎与账户 Engines', terms) : page === 'engines';
  const selectedAccountKey = accountKey(selectedEngine);
  const probe = accounts[selectedAccountKey];
  const waiting = engineSignIn.waiting.includes(selectedEngine);
  const confirmedAccount = probe?.authStatus === 'credential-stored' && !engineChanged && !waiting;
  const accountLabel = engineChanged ? t('有未保存的引擎配置', 'Unsaved engine settings')
    : waiting ? t('等待登录确认', 'Waiting for sign-in')
      : confirmedAccount ? selectedEngine === 'opencode' ? t('已连接提供商', 'Provider connected')
        : selectedEngine === 'claude' && !local ? t('密钥已配置', 'API key configured') : t('已登录', 'Signed in')
        : checkingAccount === selectedAccountKey ? t('正在检查账户…', 'Checking account…')
          : probe?.authStatus === 'signed-out' ? selectedEngine === 'opencode' ? t('未连接提供商', 'No provider connected')
            : selectedEngine === 'claude' && !local ? t('未配置密钥', 'API key needed') : t('未登录', 'Signed out')
            : probe && !probe.path && probe.authStatus !== 'unknown' ? t('未检测到引擎', 'Engine unavailable') : t('账户状态未确认', 'Account unconfirmed');
  useEffect(() => {
    if (!showAccount || engineChanged) return;
    let current = true;
    setCheckingAccount(selectedAccountKey);
    void checkAccount(selectedEngine).catch(() => {
      if (current) setAccounts((previous) => ({
        ...previous, [selectedAccountKey]: {
          agent: selectedEngine, ok: false, authStatus: 'unknown', detail: '',
        },
      }));
    }).finally(() => { if (current) setCheckingAccount(undefined); });
    return () => { current = false; };
  }, [showAccount, engineChanged, checkAccount, selectedAccountKey, selectedEngine]);
  const modeLabels = [
    ['workspace', t('要审批', 'Ask when needed')],
    ['ai-auto', t('帮我审批', 'Review for me')],
    ['full-access', t('完全权限', 'Full access')],
  ] as const;
  const reviewer = approvals.aiGuardianAgent ?? 'dsh';
  const reviewerModels = props.engines.find(({ agent }) => agent === reviewer)?.models ?? [];
  const reasoningOptions = [
    ['', t('默认', 'Default')], ['low', t('低', 'Low')], ['medium', t('中', 'Medium')],
    ['high', t('高', 'High')], ['xhigh', t('极高', 'Very high')],
  ] as const;
  const group = (id: SettingsTab, zh: string, en: string, keywords: string, children: ReactNode): Group =>
    ({ page: id, title: t(zh, en), keywords: `${zh} ${en} ${keywords}`, content: children });

  const groups: Group[] = [
    group('general', '界面', 'Interface', '语言 中文 English 主题 深色 light dark theme language', <>
      <Choice title={t('界面语言', 'Language')} value={localeDraft}
        options={ [['zh-CN','简体中文'], ['en-US','English']] } change={setLocaleDraft} />
      <Choice title={t('界面主题', 'Theme')} value={themeDraft}
        options={ [['light',t('浅色','Light')], ['dark',t('深色','Dark')]] } change={setThemeDraft} />
    </>),
    group('general','阅读与动效','Reading & motion','字号 字体 紧凑 动画 font compact motion',<>
      <Choice title={t('对话字号','Chat font size')} value={String(draft.ui?.chatFontSize ?? 15)}
        options={[[ '14','14 px'],['15',t('默认 · 15 px','Default · 15 px')],['16','16 px'],['17','17 px'],['18','18 px']]}
        change={value=>updateUi({chatFontSize:Number(value)})}/>
      <Toggle title={t('紧凑布局','Compact layout')} value={!!draft.ui?.compactLayout} change={compactLayout=>updateUi({compactLayout})}/>
      <Toggle title={t('减弱动效','Reduce motion')} value={!!draft.ui?.reduceMotion} change={reduceMotion=>updateUi({reduceMotion})}/>
      <Row title={t('阅读与快捷键','Reading and shortcuts')}><button className="pill-btn" type="button"
        onClick={()=>updateUi({chatFontSize:15,compactLayout:false,reduceMotion:false,keyboardShortcuts:true})}>{t('恢复默认','Restore defaults')}</button></Row>
    </>),
    group('general', '窗口与通知', 'Window & notifications', '关闭 窗口 后台 托盘 tray 弹窗 notifications', <>
      <Toggle title={t('桌面通知', 'Desktop notifications')} value={draft.notificationsEnabled !== false}
        change={(notificationsEnabled) => setDraft((current) => ({ ...current, notificationsEnabled }))} />
      <Toggle title={t('关闭窗口后留在系统托盘', 'Keep Tape in the system tray after closing')}
        detail={t('后台任务可以继续运行。', 'Background tasks can keep running.')}
        value={draft.ui?.minimizeToTray !== false} change={(minimizeToTray) => updateUi({ minimizeToTray })} />
    </>),
    group('general', '快捷键', 'Keyboard shortcuts', '快捷键 键盘 shortcuts keyboard', <>
      <Toggle title={t('启用窗口快捷键','Enable window shortcuts')} value={draft.ui?.keyboardShortcuts!==false} change={keyboardShortcuts=>updateUi({keyboardShortcuts})}/>
      <Row title={t('开发工具','Developer tools')}><kbd>Ctrl + `</kbd></Row>
      <Row title={t('新会话', 'New chat')}><kbd>Ctrl + N</kbd></Row>
      <Row title={t('命令面板', 'Command palette')}><kbd>Ctrl + K</kbd></Row>
      <Row title={t('搜索当前会话', 'Search this chat')}><kbd>Ctrl + F</kbd></Row>
      <Row title={t('发送消息 / 换行', 'Send / insert a line break')}><kbd>Enter / Shift + Enter</kbd></Row>
      <Row title={t('关闭当前浮层', 'Close the current overlay')}><kbd>Esc</kbd></Row>
    </>),
    group('general', '新手引导', 'Setup guide', '首次 自动检测 对话导入 setup onboarding import', <>
      <Row title={t('接入步骤', 'Setup steps')}
        detail={t('选择工作区、检测引擎并导入已有对话。', 'Choose a workspace, detect engines, and copy existing chats.')}>
        <button type="button" className="pill-btn" disabled={dirty || Boolean(busy)} onClick={props.onOpenGettingStarted}>
          {t('打开新手引导', 'Open setup guide')}
        </button>
      </Row>
    </>),
    group('workspace', '新会话默认值', 'New chat defaults', '默认工作区 目录 路径 新会话 直聊 引擎 default workspace folder', <>
      <Row title={t('默认工作区', 'Default workspace')}>
        <div className="settings-inline-input">
          <input className="field-input" aria-label={t('默认工作区', 'Default workspace')} value={draft.defaultWorkspace}
            onChange={(event) => { const defaultWorkspace = event.target.value; setDraft((current) => ({ ...current, defaultWorkspace })); }} />
          <button type="button" className="pill-btn" disabled={Boolean(busy)} onClick={() => void chooseWorkspace()}>
            {t('选择', 'Browse')}
          </button>
        </div>
      </Row>
      <Choice title={t('默认会话模式', 'Default chat mode')} value={defaults.chatMode === 'council' ? 'meeting' : defaults.chatMode ?? 'direct'}
        options={ [['direct',t('直聊','Direct')],['lead',t('统筹','Lead')],['meeting',t('会议','Meeting')]] }
        change={(chatMode: ChatMode) => updateDefaults({ chatMode })} />
      <Choice title={t('默认主引擎', 'Default primary engine')} value={defaults.activeAgent ?? 'codex'}
        options={agentOptions} change={(activeAgent) => updateDefaults({ activeAgent })} />
      {draft.recentWorkspaces.length > 0 && <Row title={t('最近工作区', 'Recent workspaces')}>
        <details className="settings-list-expand">
          <summary>{t(`查看 ${draft.recentWorkspaces.length} 个目录`, `View ${draft.recentWorkspaces.length} folders`)}</summary>
          <ul className="settings-path-list">
            {draft.recentWorkspaces.map((path) => <li key={path}><span title={path}>{path}</span>
              <button type="button" className="pill-btn" aria-label={t(`移除 ${path}`, `Remove ${path}`)}
                onClick={() => setDraft((current) => ({ ...current, recentWorkspaces: current.recentWorkspaces.filter((item) => item !== path) }))}>
                {t('移除', 'Remove')}
              </button></li>)}
          </ul>
        </details>
      </Row>}
    </>),
    group('workspace', '对话与工作台', 'Timeline & workbench', '追问 途中引导 队列 轨道 自动收起 steer queue tracks collapse', <>
      <Choice title={t('运行中发送新消息', 'When sending during a run')} value={draft.ui?.followUpBehavior ?? 'queue'}
        options={ [['queue',t('排队发送','Queue')], ['redirect',t('优先引导本轮','Steer the active turn')]] }
        change={(followUpBehavior) => updateUi({ followUpBehavior })} />
      <Toggle title={t('自动打开运行轨道', 'Open run tracks automatically')} value={draft.ui?.autoOpenTracks !== false}
        change={(autoOpenTracks) => updateUi({ autoOpenTracks })} />
      <Toggle title={t('收起已完成的工具动作', 'Collapse completed tool actions')} value={draft.ui?.autoCollapseActions !== false}
        change={(autoCollapseActions) => updateUi({ autoCollapseActions })} />
    </>),
    group('workspace', '上下文', 'Context', '跨引擎 缓存 检查点 自动压缩 compact checkpoint handoff budget', <>
      <Toggle title={t('自动创建上下文检查点', 'Create context checkpoints automatically')} value={defaults.autoCheckpoint !== false}
        change={(autoCheckpoint) => updateDefaults({ autoCheckpoint })} />
      <Toggle title={t('自动压缩长对话', 'Compact long chats automatically')} value={defaults.autoCompactThread !== false}
        change={(autoCompactThread) => updateDefaults({ autoCompactThread })} />
      {defaults.autoCompactThread !== false && <NumberField title={t('压缩触发阈值（%）', 'Compaction threshold (%)')}
        min={55} max={95} value={defaults.autoCompactThresholdPct ?? 80} change={(autoCompactThresholdPct) => updateDefaults({ autoCompactThresholdPct })} />}
      <NumberField title={t('跨引擎交接预算（字符）', 'Cross-engine handoff budget (characters)')}
        min={2000} max={16000} value={defaults.handoffBudgetChars ?? 4800} change={(handoffBudgetChars) => updateDefaults({ handoffBudgetChars })} />
    </>),
    group('collaboration', '统筹', 'Lead', '轮次 子任务 派发 并行 lead delegation rounds', <>
      <NumberField title={t('最多轮次', 'Maximum rounds')} min={1} max={3} value={defaults.leadMaxRounds ?? 2}
        change={(leadMaxRounds) => updateDefaults({ leadMaxRounds })} />
      <NumberField title={t('子任务上限', 'Maximum delegated tasks')} min={1} max={12} value={defaults.leadMaxDelegations ?? 6}
        change={(leadMaxDelegations) => updateDefaults({ leadMaxDelegations })} />
    </>),
    group('collaboration', '会议', 'Meeting', '会议 主持 成员 发言 rounds host members, relay pacing', <>
      <Row title={t('默认成员', 'Default members')}>
        <div className="settings-choice-list">
          {agentOptions.map(([id, name]) => <label key={id}>
            <input type="checkbox" checked={meeting.members.includes(id)} disabled={meeting.members.includes(id) && meeting.members.length === 1}
              onChange={(event) => { const members = event.target.checked ? [...meeting.members, id] : meeting.members.filter((member) => member !== id);
                updateMeeting({ members, ...(meeting.host === id && !members.includes(id) ? { host: null } : {}) }); }} />
            {name}
          </label>)}
        </div>
      </Row>
      <Choice title={t('默认主持', 'Default host')} value={meeting.host ?? ''}
        options={ [['',t('自动','Automatic')], ...agentOptions.filter(([id]) => meeting.members.includes(id))] }
        change={(host) => updateMeeting({ host: isAgentId(host) ? host : null })} />
      <Choice title={t('发言顺序', 'Turn order')} value={meeting.pacing}
        options={ [['relay',t('依次接续','Relay')],['blind',t('分别作答','Independent')],['auto',t('自动讨论','Automatic discussion')]] }
        change={(pacing) => updateMeeting({ pacing })} />
      {meeting.pacing === 'relay' && <NumberField title={t('默认接力轮数', 'Default relay rounds')}
        value={meeting.relayRounds ?? 1} min={1} max={MAX_RELAY_ROUNDS} change={(relayRounds) => updateMeeting({ relayRounds })} />}
      {meeting.pacing === 'auto' && <NumberField title={t('自动讨论发言上限', 'Automatic discussion turn limit')}
        value={meeting.autoMaxTurns} min={1} max={MAX_AUTO_MEETING_TURNS} change={(autoMaxTurns) => updateMeeting({ autoMaxTurns })} />}
      <Toggle title={t('简洁发言', 'Concise replies')} value={meeting.conciseMode}
        change={(conciseMode) => updateMeeting({ conciseMode })} />
    </>),
    group('engines', '连接与账户', 'Connections & accounts', accountKeywords, <>
      <div className="settings-engine-list" role="group" aria-label={t('选择引擎', 'Select an engine')}>
        {agentOptions.map(([id,name]) => <button className="settings-engine-choice" aria-pressed={id === selectedEngine}
          type="button" key={id} onClick={() => selectEngine(id)}>
          <AgentIcon agent={id} size={16} /><span>{name}</span>
        </button>)}
      </div>
      <div className="settings-engine-current">
        <strong>{AGENT_META[selectedEngine].name}</strong>
        <span role="status" className={confirmedAccount ? 'settings-engine-status is-confirmed' : 'settings-engine-status'}>
          {confirmedAccount && <Check size={13} aria-hidden="true" />}{accountLabel}
        </span>
      </div>
      <Toggle title={t('启用此引擎', 'Enable this engine')} value={engine.enabled ?? AGENT_CATALOG[selectedEngine].defaultEnabled}
        change={(enabled) => updateEngine(selectedEngine, { enabled })} />
      <Choice<EngineConnectionMode> title={t('接入方式', 'Connection mode')} value={local ? 'local' : 'isolated'}
        options={[[ 'local', t('本机账号（推荐）', 'Local account (recommended)') ],
          [ 'isolated', t('Tape 独立环境', 'Isolated Tape profile') ]]}
        change={(connectionMode) => updateEngine(selectedEngine, { connectionMode })}
        detail={local ? localHelp : selectedEngine === 'claude'
          ? t('使用 ANTHROPIC_API_KEY，历史单独保存在 Tape。', 'Uses ANTHROPIC_API_KEY with separate history in Tape.')
          : selectedEngine === 'codex'
          ? t('在 Tape 单独登录，历史与 Codex 分开保存。切换到本机账号可选择会话模式。',
            'Sign in separately in Tape for independent history. Switch to a local account to choose a session mode.')
          : t('在 Tape 单独登录。引擎配置和历史与原客户端分开保存。', 'Sign in separately in Tape. Engine settings and history stay separate from the original client.')} />
      {modeChanged && <p className="settings-secondary" role="status">{t(
        '保存后将断开此引擎的旧线程。Tape 聊天保留，继续对话时可能将已有上下文发给新账号。',
        'Saving detaches old threads for this engine. Tape keeps the chat. Continuing may send prior context to the new account.')}</p>}
      {selectedEngine === 'codex' && local && <CodexSessionMode value={draft.engines.codex.localSessionMode}
        changed={!modeChanged && (draft.engines.codex.localSessionMode ?? 'ephemeral') !== (props.config.engines.codex.localSessionMode ?? 'ephemeral')}
        disabled={Boolean(busy)} onChange={(localSessionMode) => updateEngine('codex', { localSessionMode })} />}
      <TextField title={t('可执行文件路径', 'Executable path')} value={engine.exePath} placeholder={snapshot?.detectedPath}
        change={(exePath) => updateEngine(selectedEngine, { exePath })} />
      <Row title={t('默认模型', 'Default model')}>
        <ModelPicker name={AGENT_META[selectedEngine].short} value={engine.defaultModel ?? ''}
          models={snapshot?.models ?? []} change={(defaultModel) => updateEngine(selectedEngine, { defaultModel })} />
      </Row>
      {selectedEngine === 'anti' && <Choice title={t('默认推理强度', 'Default reasoning effort')} value={draft.engines.anti.defaultEffort}
        options={[...reasoningOptions, ['max', t('最高', 'Maximum')]]}
        change={(defaultEffort) => updateEngine('anti', { defaultEffort })} />}
      {selectedEngine === 'codex' && <Choice title={t('默认推理强度', 'Default reasoning effort')} value={draft.engines.codex.defaultReasoningEffort ?? ''}
        options={reasoningOptions} change={(defaultReasoningEffort) => updateEngine('codex', { defaultReasoningEffort })} />}
      <details className="settings-technical">
        <summary>{t('运行参数与客户端路径', 'Runtime and client paths')}</summary>
        <NumberField title={t('最大并发', 'Maximum concurrency')} value={engine.maxConcurrent} min={1} max={CONCURRENCY_LIMIT[selectedEngine]}
          change={(maxConcurrent) => updateEngine(selectedEngine, { maxConcurrent })} />
        <p className="settings-note">{t('同一引擎同时运行的任务数。超出上限的任务会排队，空出名额后自动开始。', 'Concurrent tasks for this engine. Extra tasks start automatically as slots become available.')}</p>
        <NumberField title={t('运行超时（分钟）', 'Run timeout (minutes)')} value={Math.round(engine.timeoutMs / 60000)} min={1} max={120}
          change={(minutes) => updateEngine(selectedEngine, { timeoutMs: minutes * 60000 })} />
        {selectedEngine === 'codex' && <Toggle title={t('自动寻找 Codex CLI', 'Discover Codex CLI automatically')}
          value={draft.engines.codex.autoDiscover} change={(autoDiscover) => updateEngine('codex', { autoDiscover })} />}
        {selectedEngine === 'dsh' && <>
          <TextField title={t('DSH 脚本路径', 'DSH CLI script')} value={draft.engines.dsh.cliPath} change={(cliPath) => updateEngine('dsh', { cliPath })} />
          <TextField title={t('运行配置名称', 'Profile name')} value={draft.engines.dsh.profile}
            change={(profile) => updateEngine('dsh', { profile })} />
          <TextField title={t('本地补丁路径', 'Local patch path')} value={draft.engines.dsh.patchPath} change={(patchPath) => updateEngine('dsh', { patchPath })} />
          <TextField title={t('余额查询接口', 'Balance API URL')} value={draft.engines.dsh.balanceApiBase ?? ''} change={(balanceApiBase) => updateEngine('dsh', { balanceApiBase })} />
          <TextField title={t('模型与余额查询密钥', 'Model and balance API key')} type="password" value={draft.engines.dsh.apiKey ?? ''}
            change={(apiKey) => updateEngine('dsh', { apiKey })} />
        </>}
        {selectedEngine === 'opencode' && <Row title={t('允许读取的凭据变量名', 'Allowed credential variable names')}
          detail={t('只填变量名。留空时使用所选环境的提供商登录。', 'Enter variable names only. Leave blank to use the selected profile’s providers.')}>
          <input className="field-input" aria-label={t('凭据变量名', 'Credential variable names')}
            defaultValue={draft.engines.opencode.credentialEnv?.join(', ') ?? ''} placeholder="OPENAI_API_KEY, ANTHROPIC_API_KEY"
            onChange={(event) => updateEngine('opencode', { credentialEnv: event.target.value.split(/[\s,]+/).filter(Boolean) })} />
        </Row>}
        {selectedEngine === 'claude' && !local && <p className="settings-secondary">{t('启动 Tape 的环境需包含 ANTHROPIC_API_KEY。', 'Set ANTHROPIC_API_KEY before launching Tape.')}</p>}
      </details>
      <div className="settings-inline-actions">
        <button type="button" className="pill-btn" disabled={Boolean(busy) || engineChanged} onClick={() => void run('probe', async () => {
          const key = accountKey(selectedEngine);
          const result = await props.onProbe(selectedEngine);
          setAccounts((current) => ({ ...current, [key]: result }));
          setFeedback({ error: !result.ok, text: interfaceText(locale, result.detail) });
        })}>{busy === 'probe' ? t('检测中…', 'Checking…') : t('检测连接', 'Check connection')}</button>
        {!local && selectedEngine !== 'claude' && (snapshot?.detectedPath || engine.exePath || probe?.path) && <button type="button" className="pill-btn"
          disabled={Boolean(busy) || engineChanged} onClick={() => void run('signin', async () => {
            const needsCode = await engineSignIn.open(selectedEngine);
            if (!needsCode) setFeedback({ error: false, text: selectedEngine === 'opencode'
              ? t('请在打开的窗口连接提供商，Tape 会自动确认。', 'Connect a provider in the opened window. Tape checks the connection automatically.')
              : t('请在打开的窗口登录。返回 Tape 后会自动确认。', 'Sign in in the opened window. Tape checks your sign-in when you return.') });
          })}>{selectedEngine === 'opencode'
            ? waiting ? t('重新打开提供商页面', 'Reopen provider page')
              : confirmedAccount ? t('管理提供商', 'Manage providers') : t('连接提供商', 'Connect a provider')
            : waiting || engineSignIn.codeAgent === selectedEngine ? t('重新打开登录', 'Reopen sign-in') : t('在 Tape 登录', 'Sign in to Tape')}</button>}
        <button type="button" className="pill-btn" disabled={Boolean(busy)} onClick={() => void run('quotas', async () => {
          await props.onRefreshAllQuotasAndModels();
          setFeedback({ error: false, text: t('已完成检查，各项来源和状态见下方。', 'Check finished. See the sources and status below.') });
        })}>{t('刷新模型与配额', 'Refresh models & usage')}</button>
      </div>
      {snapshot && !engineChanged && <RefreshDetails engine={snapshot} />}
      {snapshot?.installed && !engineChanged && client && <>
        <div className="settings-engine-current">
          <strong>{t('客户端版本', 'Client version')} {client.version || probe?.version?.match(/\bv?\d+\.\d+\.\d+[\w.-]*/i)?.[0] || '—'}</strong>
          <button type="button" className="pill-btn" disabled={Boolean(busy) || client.busy}
            onClick={() => void maintain('check')}>{t('读取版本', 'Read version')}</button>
        </div>
        {client.kind === 'standalone' ? <>
          <Toggle title={t('空闲时自动更新客户端','Update client when idle')}
            detail={t('每天最多一次。此开关立即生效，更新会影响本机的独立客户端。','Once daily at most. Applies immediately and affects the installed CLI.')}
            value={client.automatic} change={value => {if (!busy && !client.busy) void maintain(value ? 'enable' : 'disable');}} />
          <button type="button" className="pill-btn" disabled={Boolean(busy) || client.busy || !snapshot.enabled || !!snapshot.activeJobs || !!snapshot.queuedJobs}
            onClick={() => void maintain('update')}>{client.busy ? t('正在处理…','Working…') : t('立即更新客户端','Update client now')}</button>
        </> : <p className="settings-secondary">{t('请通过原安装渠道更新客户端。模型列表由 Tape 自动刷新。','Update through the original installer. Tape refreshes the model catalog automatically.')}</p>}
        {client.checkedAt && <p className="settings-secondary">{client.result === 'failed' ? t('上次操作失败','Last attempt failed')
          : client.result === 'updated' ? t('上次更新','Last update') : client.result === 'unchanged' ? t('版本未变化','Version unchanged')
          : t('上次读取','Last checked')} · {new Date(client.checkedAt).toLocaleString(locale)}</p>}
      </>}
      {!local && engineSignIn.codeAgent === selectedEngine && <EngineSignInCodeField onSubmit={(code) => engineSignIn.submitCode(selectedEngine, code)} />}
      {engineChanged ? <p className="settings-secondary">{t('保存后可检测连接。', 'Save to check the connection.')}</p>
        : local && probe?.authStatus === 'signed-out' && <p className="settings-secondary">{t('请在本机客户端登录后重新检测。', 'Sign in through the local client, then check again.')}</p>}
    </>),
    group('engines', '自动接入与会话导入', 'Setup & import', '自动检测 已有对话 导入登录 setup auto detect import history', <>
      <PlatformSetup key={draft.defaultWorkspace + AGENTS.map(id => props.config.engines[id].connectionMode).join()} workspace={draft.defaultWorkspace} probe={props.onProbe} detect={detect}
        onImported={props.onImported} onSignInConfirmed={confirmSignIn} />
    </>),
    group('approvals', '执行权限', 'Execution permissions', '安全 类型 默认策略 AI 审核引擎 审核模型 沙箱 safety approvals permissions guardian reviewer sandbox', <>
      <Choice title={t('默认桌面权限', 'Default desktop permissions')}
        value={approvals.desktopFullAccessByDefault ? 'full-access' : desktopApprovalMode(approvals.defaultMode)} options={modeLabels}
        detail={approvals.desktopFullAccessByDefault
          ? t('新桌面对话中的任务可用当前系统用户权限运行。', 'Tasks in new desktop chats can run with your current OS user permissions.')
          : t('常规工作区操作可以直接执行。超出范围时申请审批。', 'Routine work stays within the workspace. Actions outside those bounds require approval.')}
        change={(mode: DesktopApprovalMode) => updateApprovals({
          defaultMode: mode === 'ai-auto' ? 'ai-auto' : 'workspace', desktopFullAccessByDefault: mode === 'full-access',
        })} />
      <Choice title={t('AI 审核引擎', 'AI review engine')} value={reviewer} options={agentOptions}
        detail={t('在输入框也可以为单个任务指定审核引擎。', 'You can also select a reviewer for a single task in the composer.')}
        change={(aiGuardianAgent) => updateApprovals({ aiGuardianAgent, aiGuardianModel: undefined })} />
      <Row title={t('AI 审核模型', 'AI review model')}>
        <ModelPicker name={AGENT_META[reviewer].short} value={approvals.aiGuardianModel ?? ''}
          models={reviewerModels} change={(aiGuardianModel) => updateApprovals({ aiGuardianModel: aiGuardianModel || undefined })} />
      </Row>
      <ExecutorReadiness key={JSON.stringify([props.config.defaultWorkspace, props.config.engines.codex.exePath, props.config.engines.codex.autoDiscover])} />
    </>),
    group('approvals', '规则与历史', 'Rules & history', '回执 授权 撤销 审计 audit receipts rules revoke history', <>
      <Row title={t('工作区规则', 'Workspace rules')} detail={props.workspacePath}>
        {props.approvalRules.length ? <div className="settings-inline-actions">
          <button type="button" className="pill-btn" onClick={() => setConfirm('rules')}>{t('清空规则', 'Clear rules')}</button>
        </div> : <span className="settings-secondary">{t('暂无规则', 'No saved rules')}</span>}
      </Row>
      {confirm === 'rules' && <div className="settings-confirm">
        <span>{t('清空当前工作区的已记住规则？', 'Clear saved rules for this workspace?')}</span>
        <button type="button" className="pill-btn" onClick={() => setConfirm(undefined)}>{t('取消', 'Cancel')}</button>
        <button type="button" className="pill-btn" disabled={Boolean(busy)} onClick={() => void run('rules', async () => {
          await props.onClearApprovalRules(); setConfirm(undefined);
        })}>{t('确认清空', 'Confirm clear')}</button>
      </div>}
      {props.approvalRules.length > 0 && <ul className="settings-path-list">
        {props.approvalRules.map((rule) => <li key={rule.id}>
          <span>{rule.label}{rule.inactive && <small> · {t('未启用', 'Inactive')}</small>}</span>
          <button type="button" className="pill-btn" disabled={Boolean(busy)}
            onClick={() => void run('rules', () => props.onRemoveApprovalRule(rule.id))}>{t('撤销', 'Revoke')}</button>
        </li>)}
      </ul>}
      <details className="settings-technical">
        <summary>{t('最近审批记录', 'Recent approvals')}</summary>
        <ul className="settings-approval-history">
          {props.approvalAudit.slice(0, 25).map((entry) => <li key={entry.id}>
            <strong>{AGENT_META[entry.agent]?.short} · {({
              workspace_write: t('文件修改','File edits'), command_exec: t('命令执行','Command'), native_tool: t('原生工具','Native tool'),
              lead_write_dispatch: t('子任务写入','Worker writes'), permission_escalation: t('权限请求','Permission request'),
            })[entry.kind]}</strong>
            <small>{new Date(entry.decidedAt).toLocaleString(locale)}
              {entry.actor && <> · {({
                desktop: t('桌面确认', 'Desktop'), ai: t('AI 审核', 'AI review'), workspace: t('工作区权限', 'Workspace permissions'),
                'full-access': t('完全权限自动放行', 'Full access'),
                task: t('任务授权', 'Task permission'), rule: t('已记住的规则', 'Saved rule'), telegram: 'Telegram',
              })[entry.actor.channel]}</>} · {entry.decision === 'deny' ? t('已拒绝','Denied') :
              entry.outcome?.status === 'applied' ? t('已应用','Applied') : entry.outcome?.status === 'failed' ? t('执行失败','Failed') :
              entry.outcome?.status === 'canceled' ? t('已取消','Canceled') : entry.outcome?.status === 'partial' ? t('部分应用','Partially applied') : t('已允许','Allowed')}</small>
            {entry.command?.command && <code>{entry.command.command}</code>}
            {!!entry.outcome?.paths.length && <small>{entry.outcome.paths.join(' · ')}</small>}
            {entry.outcome?.error && <small>{entry.outcome.error}</small>}
            {entry.aiReview?.reason && <small>{entry.aiReview.reason}</small>}
          </li>)}
        </ul>
        {!props.approvalAudit.length && <p className="settings-secondary">{t('暂无审批记录', 'No approvals recorded')}</p>}
      </details>
    </>),
    group('integrations', '管理扩展与连接', 'Manage extensions and connections', '拓展 Skills MCP Plugins Bot Telegram 飞书 Webhook 定时 自动化 extensions schedule automations', <>
      {([
        ['extensions', t('扩展', 'Extensions'), t('管理技能、MCP 服务和插件。', 'Manage skills, MCP servers, and plugins.')],
        ['bots', t('Bot 与通知渠道', 'Bots & notification channels'), t('管理远程接入和外部通知。', 'Manage remote access and external notifications.')],
        ['automations', t('定时任务', 'Automations'), t('设置执行计划和查看运行记录。', 'Configure schedules and see past runs.')],
      ] as const).map(([view,title,detail]) => <Row key={view} title={title} detail={detail}>
        <button type="button" className="pill-btn" aria-label={t(`打开${title}`, `Open ${title}`)}
          disabled={dirty || Boolean(busy)} onClick={() => props.onOpenIntegration(view)}>
          {t('打开', 'Open')}
        </button>
      </Row>)}
      {dirty && <p className="settings-secondary">{t('保存或取消当前更改后再打开其他页面。', 'Save or discard your changes before opening another page.')}</p>}
    </>),
    group('data', '版本与反馈', 'Updates & feedback', 'Tape 软件更新 版本 下载 校验 自动更新 回退 反馈问题 诊断 release update rollback feedback', <TapeUpdatePanel dirty={dirty} />),
    group('data', '运行信息与诊断', 'Runtime & diagnostics', runtimeKeywords, <>
      {runtime ? <>
        <Row title={t('版本', 'Version')}><span>Tape {runtime.appVersion} · Electron {runtime.electronVersion}</span></Row>
        <Row title={t('数据目录', 'Data folder')}><code className="settings-runtime-path">{runtime.dataDir}</code></Row>
        <Row title={t('配置文件', 'Configuration file')}><code className="settings-runtime-path">{runtime.configPath}</code></Row>
      </> : <p role="status" className="settings-secondary">{runtimeError
        ? t('无法读取运行信息。', 'Could not load runtime information.') : t('正在读取运行信息…', 'Loading runtime information…')}</p>}
      <div className="settings-inline-actions">
        {([
          ['logsDir', t('打开日志目录', 'Open logs')],
          ['dataDir', t('打开数据目录', 'Open data folder')],
          ...(runtime?.crashLogExists ? [['crashLog', t('打开崩溃日志', 'Open crash log')] as const] : []),
        ] as const).map(([kind,label]) => <button key={kind} type="button" className="pill-btn" disabled={Boolean(busy)}
          onClick={() => void run(kind, async () => { const result = await window.agentHub.openRuntimePath(kind);
            if (!result.ok) throw new Error(result.error ?? t('无法打开路径', 'Could not open path')); })}>{label}</button>)}
        <button type="button" className="pill-btn" disabled={Boolean(busy)} onClick={() => void run('export', async () => {
          const result = await window.agentHub.exportDiagnostics();
          if (result.canceled) return;
          if (!result.ok) throw new Error(result.error ?? t('无法导出诊断包', 'Could not export diagnostics'));
          setFeedback({ error: false, text: result.filePath ?? t('诊断包已导出', 'Diagnostics exported') });
        })}>{t('导出脱敏诊断包', 'Export redacted diagnostics')}</button>
      </div>
    </>),
    group('data', '恢复默认设置', 'Restore defaults', '重置 reset restore', <>
      <Row title={t('恢复应用配置', 'Restore application configuration')}
        detail={t('会话、运行记录、接入方式与 Codex 会话模式会保留。',
          'Chats, run history, connection modes and the Codex session mode are retained.')}>
        <button type="button" className="pill-btn" onClick={() => setConfirm('reset')}>{t('恢复默认', 'Restore defaults')}</button>
      </Row>
      {confirm === 'reset' && <div className="settings-confirm">
        <span>{t('恢复默认配置并丢弃此设置页的未保存改动？', 'Restore the defaults and discard unsaved edits on this page?')}</span>
        <button type="button" className="pill-btn" onClick={() => setConfirm(undefined)}>{t('取消', 'Cancel')}</button>
        <button type="button" className="pill-btn" disabled={Boolean(busy)} onClick={() => void run('reset', async () => {
          setDraft(structuredClone(await props.onResetConfig())); setConfirm(undefined);
          setThemeDraft(props.theme); setLocaleDraft(locale);
          setFeedback({ error: false, text: t('应用配置已恢复默认。', 'Application configuration restored.') });
        })}>{t('确认恢复', 'Confirm restore')}</button>
      </div>}
    </>),
  ];
  const pages = terms.length ? groups.filter((entry) => {
    const nav = NAV.find(([key]) => key === entry.page);
    return matches(`${entry.keywords} ${nav?.[1]} ${nav?.[2]}`, terms);
  }) : groups.filter((entry) => entry.page === page);
  const currentPage = NAV.find(([id]) => id === page) ?? NAV[0];

  return <div className="settings-center-backdrop" onClick={(event) => {
    if (event.target === event.currentTarget && !busyRef.current) props.onClose();
  }}>
    <div className="tape-settings-center" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true"
      aria-label={t('设置', 'Settings')}>
      <header className="settings-center-head">
        <h2><Sliders size={17} aria-hidden="true" />{t('设置', 'Settings')}</h2>
        <div className="settings-center-search" role="search"><Search size={16} aria-hidden="true" />
          <input ref={searchInput} className="field-input" aria-label={t('搜索设置', 'Search settings')}
            placeholder={t('搜索设置', 'Search settings')} value={search} onChange={(event) => {
              const next = event.target.value;
              setSearch(next);
              const words = next.normalize('NFKC').toLowerCase().trim().split(/\s+/);
              const found = AGENTS.find((agent) => words.includes(agent) || words.includes(AGENT_META[agent].short.toLowerCase()))
                ?? (words.some(word => word.length >= 2) && matches(codexSessionKeywords, words) ? 'codex' : undefined);
              if (found && found !== selectedEngine) selectEngine(found);
            }} />
        </div>
        <button type="button" className="chrome-icon-btn" aria-label={t('关闭设置', 'Close settings')}
          disabled={Boolean(busy)} onClick={props.onClose}><X size={17} /></button>
      </header>
      <div className="settings-center-body">
        <nav className="settings-center-nav" aria-label={t('设置分类', 'Settings categories')}>
          {NAV.map(([id,zh,en,Icon]) => <button key={id} type="button" aria-current={!terms.length && id === page ? 'page' : undefined}
            onClick={() => { setPage(id); setSearch(''); setConfirm(undefined); }}>
            <Icon size={16} aria-hidden="true" /><span>{t(zh,en)}</span>
          </button>)}
        </nav>
        <main className="settings-center-content" ref={content} inert={busy === 'save' || busy === 'reset' || undefined}>
          <h3 className="settings-page-heading">{terms.length ? t('搜索结果', 'Search results') : t(currentPage[1],currentPage[2])}</h3>
          {pages.length === 0 && <p role="status" className="settings-secondary">{t('没有匹配的设置。', 'No matching settings.')}</p>}
          {pages.map(({ page: resultPage,title,content }) => <section key={title} className="settings-group">
            {terms.length > 0 && <button type="button" className="settings-search-source" onClick={() => { setPage(resultPage); setSearch(''); }}>
              {t(NAV.find(([id]) => id === resultPage)![1], NAV.find(([id]) => id === resultPage)![2])}
            </button>}
            <h4>{title}</h4>
            <div className="settings-group-body">{content}</div>
          </section>)}
        </main>
      </div>
      <footer className="settings-center-footer">
        <span role={feedback?.error ? 'alert' : 'status'}>{feedback?.text || (dirty ? t('有未保存的更改', 'Unsaved changes') : '')}</span>
        <button type="button" className="pill-btn" disabled={Boolean(busy)} onClick={props.onClose}>{t('取消', 'Cancel')}</button>
        <button type="button" className="primary-btn" disabled={!dirty || Boolean(busy)} onClick={() => void save()}>
          {busy === 'save' ? t('保存中…', 'Saving…') : t('保存设置', 'Save settings')}
        </button>
      </footer>
    </div>
  </div>;
}

function ExecutorReadiness() {
  const { t } = useLocale();
  type Result = Awaited<ReturnType<typeof window.agentHub.probeWorkspaceCommand>>;
  const [result, setResult] = useState<Result>();
  const [checking, setChecking] = useState(false);
  const pending = useRef(false);
  const check = async () => {
    if (pending.current) return;
    pending.current = true;
    setChecking(true);
    setResult(undefined);
    try {
      setResult(await window.agentHub.probeWorkspaceCommand());
    } catch {
      setResult({ status: 'unverified', reason: 'probe' });
    } finally {
      pending.current = false;
      setChecking(false);
    }
  };
  const status = checking ? t('正在探测离线沙箱…', 'Checking the offline sandbox…')
    : result?.status === 'ready' ? t('就绪：沙箱内的测试命令成功。', 'Ready: the sandboxed test command passed.')
    : result?.status === 'blocked' ? (result.reason === 'platform'
      ? t('缺少前置条件：执行器需要 Windows。', 'Prerequisite missing: the executor requires Windows.')
      : t('缺少前置条件：请检查已保存的工作区、Codex CLI 和 PowerShell。', 'Prerequisite missing: check the saved workspace, Codex CLI, and PowerShell.'))
    : result?.status === 'unverified' ? (result.reason === 'timeout'
      ? t('尚未验证：探测超时。', 'Unverified: the check timed out.')
      : t('尚未验证：未能确认测试命令成功。', 'Unverified: the test command could not be confirmed.'))
    : t('尚未探测。', 'Not checked yet.');
  return (
    <div className="settings-center-evidence" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <strong>{t('构建命令执行器', 'Build command executor')}</strong>
      <p role="status">{status}</p>
      <button type="button" className="pill-btn" disabled={checking} onClick={() => void check()}>
        {checking ? t('探测中…', 'Checking…') : t('探测执行器', 'Check executor')}
      </button>
      {result && 'detail' in result && result.detail && <details>
        <summary>{t('原始诊断信息', 'Raw diagnostics')}</summary>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{result.detail}</pre>
      </details>}
    </div>
  );
}
