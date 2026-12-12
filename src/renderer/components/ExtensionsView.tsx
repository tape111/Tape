import { EXTENSION_AGENT_IDS as ENGINE_ORDER, AGENT_LABELS as AGENT_LABEL } from '../../shared/agents';
import { Localized, useLocale, useUiCopy } from '../utils/locale';
import { integrationDate, integrationDetail, type UiMessage } from '../utils/integration-copy';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock3,
  FolderPlus,
  Link2,
  Loader2,
  Package,
  Play,
  Puzzle,
  RefreshCw,
  Search,
  Server,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ExtensionsSnapshot,
  McpSyncResult,
  TapeMcpServer,
  TapePluginCommand,
  TapePluginItem,
  TapeSkillItem,
} from '../../shared/types';

const SOURCE_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'tape', label: 'Tape 共享' },
  { value: 'workspace', label: '工作区' },
  { value: 'engine', label: '引擎自带' },
] as const;

type ExtensionsTab = 'skills' | 'mcp' | 'plugins';
type SkillSourceFilter = 'all' | TapeSkillItem['source'];
type McpTransport = TapeMcpServer['transport'];

interface McpFormState {
  name: string;
  transport: McpTransport;
  description: string;
  command: string;
  args: string;
  url: string;
}

interface McpTestResult {
  ok: boolean;
  detail: string;
}

export interface ExtensionsViewProps {
  workspacePath: string;
  initialTab?: 'skills' | 'mcp' | 'plugins';
  onRunPluginCommand?: (command: TapePluginCommand) => void;
  onCreateScheduleFromTemplate?: (tpl: { name: string; cron: string; prompt: string }) => void;
}

function emptyMcpForm(): McpFormState {
  return {
    name: '',
    transport: 'stdio',
    description: '',
    command: '',
    args: '',
    url: '',
  };
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  const text = String(error ?? '').trim();
  return text || '操作失败，请稍后重试';
}

function engineLabel(engine?: TapeSkillItem['engine']): string {
  if (!engine) return '';
  if (engine === 'shared') return '共享';
  return AGENT_LABEL[engine] ?? '引擎';
}

function skillSourceLabel(source: TapeSkillItem['source']): string {
  if (source === 'tape') return 'Tape 共享';
  if (source === 'workspace') return '工作区';
  return '引擎';
}

function mcpServerId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `mcp-${Date.now().toString(36)}`;
}

function splitArgs(raw: string): string[] {
  return raw
    .split(/\s+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function mcpConnectionLine(server: TapeMcpServer): string {
  if (server.transport === 'http') return server.url?.trim() || '';
  return [server.command, ...(server.args ?? [])].filter(Boolean).join(' ').trim();
}

function matchesQuery(query: string, values: Array<string | undefined>): boolean {
  if (!query) return true;
  return values.some((value) => (value ?? '').toLowerCase().includes(query));
}

interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
  tone?: 'default' | 'error';
}

function EmptyState({ icon, title, description, action, tone = 'default' }: EmptyStateProps) {
  return (
    <div className={`hub-empty${tone === 'error' ? ' hub-empty--error' : ''}`} role={tone === 'error' ? 'alert' : undefined}>
      <span className="hub-empty-icon" aria-hidden="true">{icon}</span>
      <h3 className="hub-empty-title">{title}</h3>
      <p className="hub-empty-desc">{description}</p>
      {action && <div className="hub-empty-action">{action}</div>}
    </div>
  );
}

function LoadingState() {
  const ui = useUiCopy();
  return (
    <div className="extv-loading" role="status" aria-live="polite">
      <div className="extv-loading-head">
        <Loader2 size={17} className="hub-spin" aria-hidden="true" />
        <span>{ui("正在读取扩展…")}</span>
      </div>
      <div className="hub-skeleton-grid" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div className="hub-skeleton-card" key={index}>
            <span className="hub-skeleton-line hub-skeleton-line--title" />
            <span className="hub-skeleton-line" />
            <span className="hub-skeleton-line hub-skeleton-line--short" />
          </div>
        ))}
      </div>
    </div>
  );
}

function McpSyncBanner({ result }: { result: McpSyncResult }) {
  const ui = useUiCopy();
  const { locale } = useLocale();
  const synced = result.synced ?? [];
  const errors = result.errors ?? {};
  const failedEngines = ENGINE_ORDER.filter((agent) => Boolean(errors[agent]));
  const allSynced = ENGINE_ORDER.every((agent) => synced.includes(agent));
  const complete = result.ok && allSynced && failedEngines.length === 0;
  return (
    <div className={`extv-sync-banner${complete ? ' is-ok' : ' is-warn'}`} role="status" aria-live="polite">
      <div className="extv-sync-head">
        {complete ? (
          <CheckCircle2 size={16} aria-hidden="true" />
        ) : (
          <AlertCircle size={16} aria-hidden="true" />
        )}
        <div className="extv-sync-copy">
          <strong>{ui(complete ? 'MCP 同步完成' : 'MCP 同步未完全成功')}</strong>
          {result.syncedAt && <span className="extv-sync-time">{ui('同步时间')}{' '}{integrationDate(result.syncedAt, locale)}</span>}
        </div>
      </div>
      <div className="extv-sync-engines" aria-label={ui('引擎同步状态')}>
        {ENGINE_ORDER.map((agent) => {
          const isSynced = synced.includes(agent);
          const failure = errors[agent];
          const state = isSynced ? 'is-ok' : failure ? 'is-fail' : 'is-idle';
          return (
            <span className={`extv-sync-engine ${state}`} key={agent}>
              {isSynced ? (
                <Check size={11} aria-hidden="true" />
              ) : failure ? (
                <X size={11} aria-hidden="true" />
              ) : (
                <Clock3 size={11} aria-hidden="true" />
              )}
              <span>{AGENT_LABEL[agent]}</span>
              <em>{ui(isSynced ? '已同步' : failure ? '失败' : '未返回')}</em>
            </span>
          );
        })}
      </div>
      {failedEngines.map((agent) => (
        <p className="extv-sync-detail" key={agent}>
          {ui('{0}：{1}', AGENT_LABEL[agent], integrationDetail(ui, errors[agent] ?? ''))}
        </p>
      ))}
      {!complete && failedEngines.length === 0 && (
        <p className="extv-sync-detail">{ui("部分引擎未返回同步状态，可稍后重试。")}</p>
      )}
    </div>
  );
}

export const ExtensionsView: React.FC<ExtensionsViewProps> = ({
  workspacePath,
  initialTab,
  onRunPluginCommand,
  onCreateScheduleFromTemplate,
}) => {
  const ui = useUiCopy();
  const { locale, t } = useLocale();
  const [snapshot, setSnapshot] = useState<ExtensionsSnapshot | null>(null);
  const [tab, setTab] = useState<ExtensionsTab>(initialTab ?? 'skills');
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SkillSourceFilter>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState<[key: string, detail: string] | null>(null);
  const [notice, setNotice] = useState<UiMessage | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [skillUrl, setSkillUrl] = useState('');
  const [mcpFormOpen, setMcpFormOpen] = useState(false);
  const [mcpJsonOpen, setMcpJsonOpen] = useState(false);
  const [mcpJson, setMcpJson] = useState('');
  const [mcpJsonError, setMcpJsonError] = useState('');
  const [mcpForm, setMcpForm] = useState<McpFormState>(emptyMcpForm);
  const [mcpFormError, setMcpFormError] = useState('');
  const [mcpTestResults, setMcpTestResults] = useState<Record<string, McpTestResult>>({});
  const [mcpSyncResult, setMcpSyncResult] = useState<McpSyncResult | null>(null);

  const requestSeq = useRef(0);

  const flash = (...message: UiMessage) => {
    setNotice(message);
  };

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  const loadExtensions = useCallback(async (mode: 'initial' | 'refresh' | 'silent') => {
    const seq = ++requestSeq.current;
    setLoadError('');
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    try {
      const next = await window.agentHub.getExtensions(workspacePath.trim() || undefined);
      if (requestSeq.current !== seq) return;
      setSnapshot(next);
    } catch (error) {
      if (requestSeq.current !== seq) return;
      setLoadError(toErrorMessage(error));
    } finally {
      if (requestSeq.current === seq) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [workspacePath]);

  useEffect(() => {
    setSnapshot(null);
    setLoading(true);
    setLoadError('');
    setActionError(null);
    setNotice(null);
    setTab(initialTab ?? 'skills');
    setSearch('');
    setSourceFilter('all');
    setSkillUrl('');
    setMcpFormOpen(false);
    setMcpJsonOpen(false);
    setMcpJson('');
    setMcpJsonError('');
    setMcpForm(emptyMcpForm());
    setMcpFormError('');
    setMcpTestResults({});
    setMcpSyncResult(null);
    void loadExtensions('initial');
    // `initialTab` is intentionally only read when the workspace changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadExtensions]);

  const skills = snapshot?.skills ?? [];
  const mcpServers = snapshot?.mcpServers ?? [];
  const plugins = snapshot?.plugins ?? [];
  const query = search.trim().toLowerCase();

  const filteredSkills = useMemo(() => {
    return skills.filter((skill) => {
      if (sourceFilter !== 'all' && skill.source !== sourceFilter) return false;
      return matchesQuery(query, [skill.name, skill.description, skill.filePath, skill.dirPath]);
    });
  }, [skills, sourceFilter, query]);

  const filteredMcpServers = useMemo(() => {
    return mcpServers.filter((server) => matchesQuery(query, [
      server.name,
      server.description,
      server.command,
      server.url,
      server.transport,
      mcpConnectionLine(server),
      ...(server.args ?? []),
    ]));
  }, [mcpServers, query]);

  const filteredPlugins = useMemo(() => {
    return plugins.filter((plugin) => matchesQuery(query, [
      plugin.name,
      plugin.version,
      plugin.description,
      plugin.dirPath,
      ...(plugin.commands ?? []).flatMap((command) => [command.title, command.prompt]),
      ...(plugin.scheduleTemplates ?? []).flatMap((tpl) => [tpl.name, tpl.cron, tpl.prompt]),
    ]));
  }, [plugins, query]);

  const isSyncing = busy === 'sync';

  const clearFilters = () => {
    setSearch('');
    setSourceFilter('all');
  };

  const applySkillEnabled = (id: string, enabled: boolean) => {
    setSnapshot((current) => (current ? {
      ...current,
      skills: current.skills.map((skill) => (skill.id === id ? { ...skill, enabled } : skill)),
    } : current));
  };

  const applyMcpEnabled = (id: string, enabled: boolean) => {
    setSnapshot((current) => (current ? {
      ...current,
      mcpServers: current.mcpServers.map((server) => (server.id === id ? { ...server, enabled } : server)),
    } : current));
  };

  const applyPluginEnabled = (id: string, enabled: boolean) => {
    setSnapshot((current) => (current ? {
      ...current,
      plugins: current.plugins.map((plugin) => (plugin.id === id ? { ...plugin, enabled } : plugin)),
    } : current));
  };

  const handleRefresh = () => {
    if (busy !== null || refreshing) return;
    void loadExtensions('refresh');
  };

  const handleSyncMcp = async () => {
    if (busy !== null) return;
    setBusy('sync');
    setActionError(null);
    setNotice(null);
    setMcpSyncResult(null);
    try {
      const result = await window.agentHub.syncMcpToEngines();
      setMcpSyncResult(result);
      await loadExtensions('silent');
    } catch (error) {
      setActionError(['同步 MCP 失败：{0}', toErrorMessage(error)]);
    } finally {
      setBusy(null);
    }
  };

  const handleImportSkillFolder = async () => {
    if (busy !== null) return;
    setBusy('skill-folder');
    setActionError(null);
    try {
      const item = await window.agentHub.importSkillFolder(undefined, ui('选择技能文件夹'));
      if (!item) return;
      await loadExtensions('silent');
      flash('已导入技能「{0}」', item.name);
    } catch (error) {
      setActionError(['导入技能失败：{0}', toErrorMessage(error)]);
    } finally {
      setBusy(null);
    }
  };

  const handleImportSkillUrl = async () => {
    const url = skillUrl.trim();
    if (!url || busy !== null) return;
    setBusy('skill-url');
    setActionError(null);
    try {
      const item = await window.agentHub.importSkillUrl(url);
      setSkillUrl('');
      await loadExtensions('silent');
      flash('已从 URL 导入技能「{0}」', item.name);
    } catch (error) {
      setActionError(['导入技能 URL 失败：{0}', toErrorMessage(error)]);
    } finally {
      setBusy(null);
    }
  };

  const handleToggleSkill = async (id: string, enabled: boolean) => {
    if (busy !== null) return;
    applySkillEnabled(id, enabled);
    setBusy(`skill:${id}`);
    setActionError(null);
    try {
      await window.agentHub.toggleSkill(id, enabled);
      await loadExtensions('silent');
    } catch (error) {
      applySkillEnabled(id, !enabled);
      setActionError(['更新技能状态失败：{0}', toErrorMessage(error)]);
      await loadExtensions('silent');
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteSkill = async (skill: TapeSkillItem) => {
    if (busy !== null) return;
    setBusy(`skill:${skill.id}`);
    setActionError(null);
    try {
      await window.agentHub.deleteSkill(skill.id);
      await loadExtensions('silent');
      flash('已删除技能「{0}」', skill.name);
    } catch (error) {
      setActionError(['删除技能失败：{0}', toErrorMessage(error)]);
    } finally {
      setBusy(null);
    }
  };

  const updateMcpForm = (patch: Partial<McpFormState>) => {
    setMcpForm((current) => ({ ...current, ...patch }));
    setMcpFormError('');
  };

  const toggleMcpForm = () => {
    const next = !mcpFormOpen;
    setMcpFormOpen(next);
    setMcpFormError('');
    if (next) setMcpJsonOpen(false);
  };

  const toggleMcpJson = () => {
    const next = !mcpJsonOpen;
    setMcpJsonOpen(next);
    setMcpJsonError('');
    if (next) setMcpFormOpen(false);
  };

  const handleSaveMcpServer = async () => {
    if (busy !== null) return;
    const name = mcpForm.name.trim();
    setMcpFormError('');
    if (!name) {
      setMcpFormError('请填写 MCP 服务名称');
      return;
    }
    if (mcpForm.transport === 'stdio' && !mcpForm.command.trim()) {
      setMcpFormError('请填写 stdio 启动命令');
      return;
    }
    if (mcpForm.transport === 'http' && !mcpForm.url.trim()) {
      setMcpFormError('请填写 HTTP URL');
      return;
    }

    const baseId = mcpServerId(name);
    const existingIds = new Set(mcpServers.map((server) => server.id));
    const id = existingIds.has(baseId)
      ? `${baseId}-${Date.now().toString(36).slice(-4)}`
      : baseId;
    const description = mcpForm.description.trim();
    const args = splitArgs(mcpForm.args);
    const input: TapeMcpServer = {
      id,
      name,
      enabled: true,
      transport: mcpForm.transport,
      ...(description ? { description } : {}),
      ...(mcpForm.transport === 'stdio'
        ? {
            command: mcpForm.command.trim(),
            ...(args.length > 0 ? { args } : {}),
          }
        : { url: mcpForm.url.trim() }),
      updatedAt: new Date().toISOString(),
    };

    setBusy('mcp-save');
    try {
      await window.agentHub.saveMcpServer(input);
      setMcpForm(emptyMcpForm());
      setMcpFormOpen(false);
      await loadExtensions('silent');
      flash('已添加 MCP 服务器「{0}」', name);
    } catch (error) {
      setMcpFormError(toErrorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const handleImportMcpJson = async () => {
    const raw = mcpJson.trim();
    if (!raw || busy !== null) return;
    setBusy('mcp-json');
    setMcpJsonError('');
    try {
      const servers = await window.agentHub.importMcpJson(mcpJson);
      setMcpJson('');
      setMcpJsonOpen(false);
      await loadExtensions('silent');
      flash('已导入 {0} 个 MCP 服务器', servers.length);
    } catch (error) {
      setMcpJsonError(toErrorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleMcpServer = async (id: string, enabled: boolean) => {
    if (busy !== null) return;
    applyMcpEnabled(id, enabled);
    setBusy(`mcp:${id}`);
    setActionError(null);
    try {
      await window.agentHub.toggleMcpServer(id, enabled);
      await loadExtensions('silent');
    } catch (error) {
      applyMcpEnabled(id, !enabled);
      setActionError(['更新 MCP 状态失败：{0}', toErrorMessage(error)]);
      await loadExtensions('silent');
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteMcpServer = async (server: TapeMcpServer) => {
    if (busy !== null) return;
    setBusy(`mcp:${server.id}`);
    setActionError(null);
    try {
      await window.agentHub.deleteMcpServer(server.id);
      setMcpTestResults((current) => {
        const next = { ...current };
        delete next[server.id];
        return next;
      });
      await loadExtensions('silent');
      flash('已删除 MCP 服务器「{0}」', server.name);
    } catch (error) {
      setActionError(['删除 MCP 失败：{0}', toErrorMessage(error)]);
    } finally {
      setBusy(null);
    }
  };

  const handleTestMcpServer = async (server: TapeMcpServer) => {
    if (busy !== null) return;
    setBusy(`mcp-test:${server.id}`);
    setActionError(null);
    try {
      const result = await window.agentHub.testMcpServer(server.id);
      setMcpTestResults((current) => ({ ...current, [server.id]: result }));
    } catch (error) {
      setMcpTestResults((current) => ({
        ...current,
        [server.id]: { ok: false, detail: toErrorMessage(error) },
      }));
    } finally {
      setBusy(null);
    }
  };

  const handleImportPluginFolder = async () => {
    if (busy !== null) return;
    setBusy('plugin-folder');
    setActionError(null);
    try {
      const item = await window.agentHub.importPluginFolder(undefined, ui('选择插件文件夹'));
      if (!item) return;
      await loadExtensions('silent');
      flash('已导入插件「{0}」', item.name);
    } catch (error) {
      setActionError(['导入插件失败：{0}', toErrorMessage(error)]);
    } finally {
      setBusy(null);
    }
  };

  const handleTogglePlugin = async (id: string, enabled: boolean) => {
    if (busy !== null) return;
    applyPluginEnabled(id, enabled);
    setBusy(`plugin:${id}`);
    setActionError(null);
    try {
      await window.agentHub.togglePlugin(id, enabled);
      await loadExtensions('silent');
    } catch (error) {
      applyPluginEnabled(id, !enabled);
      setActionError(['更新插件状态失败：{0}', toErrorMessage(error)]);
      await loadExtensions('silent');
    } finally {
      setBusy(null);
    }
  };

  const handleDeletePlugin = async (plugin: TapePluginItem) => {
    if (busy !== null) return;
    setBusy(`plugin:${plugin.id}`);
    setActionError(null);
    try {
      await window.agentHub.deletePlugin(plugin.id);
      await loadExtensions('silent');
      flash('已删除插件「{0}」', plugin.name);
    } catch (error) {
      setActionError(['删除插件失败：{0}', toErrorMessage(error)]);
    } finally {
      setBusy(null);
    }
  };

  const tabLabel: Record<ExtensionsTab, string> = {
    skills: '技能',
    mcp: 'MCP 服务',
    plugins: '插件',
  };

  const tabCount: Record<ExtensionsTab, number> = {
    skills: skills.length,
    mcp: mcpServers.length,
    plugins: plugins.length,
  };

  return (
    <div className="hub-view extv-view">
      <Localized>{(t) => <>
      <header className="hub-header">
        <div className="hub-header-text">
          <h1 className="hub-title">{t("扩展中心", "Extensions")}</h1>
          <p className="hub-subtitle">{t("统一管理跨引擎共享 Skill、MCP 工具服务与 Tape 插件", "Manage shared skills, MCP servers, and Tape plugins.")}</p>
        </div>
        <div className="hub-header-actions">
          <button
            type="button"
            className="hub-btn hub-btn--ghost"
            onClick={handleRefresh}
            disabled={loading || refreshing || busy !== null}
            title={t("重新读取扩展", "Reload extensions")}
          >
            <RefreshCw size={14} className={loading || refreshing ? 'hub-spin' : undefined} aria-hidden="true" />
            <span>{t("刷新", "Refresh")}</span>
          </button>
        </div>
      </header>

      <div className="hub-toolbar">
        <div className="hub-segmented" role="tablist" aria-label={t("扩展分类", "Extension categories")}>
          {(['skills', 'mcp', 'plugins'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              className={`extv-segment${tab === value ? ' is-active' : ''}`}
              onClick={() => setTab(value)}
            >
              <span>{t(tabLabel[value], { skills: 'Skills', mcp: 'MCP servers', plugins: 'Plugins' }[value])}</span>{' '}
              <span className="hub-segment-count">({tabCount[value]})</span>
            </button>
          ))}
        </div>
        <div className="hub-search">
          <Search size={14} aria-hidden="true" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("搜索名称、描述、路径或命令…", "Search name, description, path, or command…")}
            aria-label={t("搜索扩展", "Search extensions")}
            spellCheck={false}
          />
          {search && (
            <button
              type="button"
              className="hub-search-clear"
              onClick={(event) => {
                event.currentTarget.parentElement?.querySelector('input')?.focus();
                setSearch('');
              }}
              aria-label={t("清空搜索", "Clear search")}
              title={t("清空搜索", "Clear search")}
            >
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      </>}</Localized>

      <div className="extv-body">
        {actionError && (
          <div className="extv-banner extv-banner--error" role="alert">
            <AlertCircle size={15} aria-hidden="true" />
            <span className="extv-banner-text">{ui(actionError[0], integrationDetail(ui, actionError[1]))}</span>
            <button
              type="button"
              className="extv-banner-close"
              onClick={() => setActionError(null)}
              aria-label={ui("关闭错误提示")}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        )}

        {notice && (
          <div className="extv-banner extv-banner--ok" role="status" aria-live="polite">
            <CheckCircle2 size={15} aria-hidden="true" />
            <span className="extv-banner-text">{ui(...notice)}</span>
            <button
              type="button"
              className="extv-banner-close"
              onClick={() => setNotice(null)}
              aria-label={ui("关闭提示")}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        )}

        {loadError && snapshot && (
          <div className="extv-banner extv-banner--error" role="alert">
            <AlertCircle size={15} aria-hidden="true" />
            <span className="extv-banner-text">{ui('刷新扩展失败：{0}', integrationDetail(ui, loadError))}</span>
            <button type="button" className="extv-banner-action" onClick={() => void loadExtensions('refresh')}>
              {ui("重试")}{' '}</button>
          </div>
        )}

        {mcpSyncResult && <McpSyncBanner result={mcpSyncResult} />}

        {loading && !snapshot ? (
          <LoadingState />
        ) : !snapshot ? (
          <EmptyState
            icon={<AlertCircle size={22} />}
            title={ui(loadError ? '读取扩展失败' : '暂时没有扩展数据')}
            description={loadError ? integrationDetail(ui, loadError) : ui('请稍后重试，或检查扩展目录是否可访问。')}
            tone="error"
            action={(
              <button type="button" className="hub-btn hub-btn--subtle" onClick={() => void loadExtensions('initial')}>
                <RefreshCw size={13} aria-hidden="true" />
                <span>{ui("重新加载")}</span>
              </button>
            )}
          />
        ) : (
          <>
            {tab === 'skills' && (
              <section className="extv-section" role="tabpanel" aria-label={ui("Skills 技能")}>
                <div className="extv-actionbar">
                  <div className="extv-source-pills" role="group" aria-label={ui("按技能来源筛选")}>
                    {SOURCE_FILTERS.map((filter) => (
                      <button
                        key={filter.value}
                        type="button"
                        aria-pressed={sourceFilter === filter.value}
                        className={`hub-pill${sourceFilter === filter.value ? ' is-active' : ''}`}
                        onClick={() => setSourceFilter(filter.value)}
                      >
                        {ui(filter.label)}
                      </button>
                    ))}
                  </div>
                  <div className="extv-actionbar-group">
                    <button
                      type="button"
                      className="hub-btn hub-btn--subtle"
                      onClick={() => void handleImportSkillFolder()}
                      disabled={busy !== null}
                    >
                      <FolderPlus size={14} aria-hidden="true" />
                      <span>{ui(busy === 'skill-folder' ? '导入中…' : '导入本地目录')}</span>
                    </button>
                    <div className="extv-url-import">
                      <input
                        className="hub-input"
                        value={skillUrl}
                        onChange={(event) => setSkillUrl(event.target.value)}
                        placeholder={ui("粘贴技能 URL…")}
                        aria-label={ui("技能 URL")}
                        spellCheck={false}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void handleImportSkillUrl();
                        }}
                      />
                      <button
                        type="button"
                        className="hub-btn hub-btn--subtle"
                        onClick={() => void handleImportSkillUrl()}
                        disabled={!skillUrl.trim() || busy !== null}
                      >
                        <Link2 size={13} aria-hidden="true" />
                        <span>{ui(busy === 'skill-url' ? '导入中…' : '导入 URL')}</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="extv-hint-bar">
                  <span className="extv-hint-label">{ui("技能目录")}</span>
                  <code className="extv-hint-path" title={snapshot.skillsDir}>{snapshot.skillsDir || ui("未配置")}</code>
                  <span className="extv-hint-meta">{ui("Tape 共享技能会在此统一维护")}</span>
                </div>

                {filteredSkills.length === 0 ? (
                  <EmptyState
                    icon={<Puzzle size={22} />}
                    title={ui(skills.length === 0 ? '还没有技能' : '没有找到匹配的技能')}
                    description={ui(skills.length === 0
                      ? '从本地目录或 URL 导入技能。'
                      : '试试清空搜索，或切换其他来源筛选。')}
                    action={skills.length === 0 ? (
                      <button
                        type="button"
                        className="hub-btn hub-btn--subtle"
                        onClick={() => void handleImportSkillFolder()}
                        disabled={busy !== null}
                      >
                        <FolderPlus size={13} aria-hidden="true" />
                        <span>{ui("导入第一个技能")}</span>
                      </button>
                    ) : (
                      <button type="button" className="hub-btn hub-btn--subtle" onClick={clearFilters}>
                        {ui("清除筛选")}{' '}</button>
                    )}
                  />
                ) : (
                  <div className="hub-card-grid">
                    {filteredSkills.map((skill) => (
                      <article
                        className={`hub-card extv-card${skill.enabled ? '' : ' is-disabled'}`}
                        key={skill.id}
                      >
                        <div className="hub-card-head">
                          <div className="extv-card-titlewrap">
                            <div className="extv-title-row">
                              <h3 className="hub-card-title" title={skill.name}>{skill.name}</h3>
                              <span className={`hub-badge hub-badge--${skill.source}`}>
                                {ui(skillSourceLabel(skill.source))}
                              </span>
                              {skill.engine && (
                                <span className="hub-badge hub-badge--engine">
                                  {ui(engineLabel(skill.engine))}
                                </span>
                              )}
                            </div>
                            <p className="hub-card-desc">{skill.description || ui('暂无描述')}</p>
                          </div>
                          <label className="hub-switch" title={ui(skill.enabled ? '停用技能' : '启用技能')}>
                            <input
                              type="checkbox"
                              checked={skill.enabled}
                              disabled={busy !== null}
                              onChange={(event) => void handleToggleSkill(skill.id, event.target.checked)}
                              aria-label={ui(skill.enabled ? '停用技能 {0}' : '启用技能 {0}', skill.name)}
                            />
                            <span className="hub-switch-track" aria-hidden="true">
                              <span className="hub-switch-thumb" />
                            </span>
                          </label>
                        </div>
                        <code className="hub-card-path" title={skill.filePath || skill.dirPath}>
                          {skill.filePath || skill.dirPath || ui('未提供路径')}
                        </code>
                        <div className="hub-card-footer">
                          <span className="extv-card-meta">
                            {skill.updatedAt
                              ? ui('更新于 {0}', integrationDate(skill.updatedAt, locale))
                              : skill.source === 'tape'
                                ? ui('Tape 共享技能')
                                : skill.source === 'workspace'
                                  ? ui('工作区技能')
                                  : ui('引擎技能')}
                          </span>
                          {skill.source === 'tape' && (
                            <button
                              type="button"
                              className="hub-icon-btn hub-icon-btn--danger"
                              title={ui("删除技能")}
                              aria-label={ui('删除技能 {0}', skill.name)}
                              disabled={busy !== null}
                              onClick={() => void handleDeleteSkill(skill)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              <span>{ui("删除")}</span>
                            </button>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {tab === 'mcp' && (
              <section className="extv-section" role="tabpanel" aria-label={ui("MCP 服务")}>
                <div className="extv-actionbar">
                  <div className="extv-actionbar-group">
                    <button
                      type="button"
                      className={`hub-btn hub-btn--subtle${mcpFormOpen ? ' is-active' : ''}`}
                      onClick={toggleMcpForm}
                      aria-expanded={mcpFormOpen}
                    >
                      <span>{ui(mcpFormOpen ? '收起添加表单' : '+ 添加 MCP')}</span>
                    </button>
                    <button
                      type="button"
                      className={`hub-btn hub-btn--subtle${mcpJsonOpen ? ' is-active' : ''}`}
                      onClick={toggleMcpJson}
                      aria-expanded={mcpJsonOpen}
                    >
                      <Upload size={14} aria-hidden="true" />
                      <span>{ui("粘贴 JSON 导入")}</span>
                    </button>
                    <button
                      type="button"
                      className="hub-btn hub-btn--primary"
                      onClick={() => void handleSyncMcp()}
                      disabled={busy !== null}
                      aria-busy={isSyncing}
                      title={t('将已启用的 MCP 服务同步到 Antigravity、Codex 和 DSH', 'Sync enabled MCP servers to Antigravity, Codex, and DSH')}
                    >
                      <RefreshCw size={14} className={isSyncing ? 'hub-spin' : undefined} aria-hidden="true" />
                      <span>{ui(isSyncing ? '同步中…' : '同步 MCP')}</span>
                    </button>
                  </div>
                  <span className="extv-actionbar-note">
                    {ui("已启用")}{' '}{mcpServers.filter((server) => server.enabled).length} / {mcpServers.length} {ui("个服务")}{' '}</span>
                </div>

                {snapshot.mcpFilePath && <details className="extv-config-details">
                  <summary>{t('查看 MCP 配置文件', 'Show MCP configuration file')}</summary>
                  <code className="extv-hint-path">{snapshot.mcpFilePath}</code>
                </details>}

                {mcpFormOpen && (
                  <div className="extv-panel extv-form-panel">
                    <div className="extv-panel-head">
                      <div>
                        <h3>{ui("添加 MCP 服务")}</h3>
                        <p>{ui("填写连接信息后保存，再同步到三个引擎。")}</p>
                      </div>
                      <button
                        type="button"
                        className="extv-panel-close"
                        onClick={() => setMcpFormOpen(false)}
                        aria-label={ui("关闭添加 MCP 表单")}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </div>
                    <div className="extv-form-grid">
                      <label className="extv-field">
                        <span>{ui("名称")}</span>
                        <input
                          className="hub-input"
                          value={mcpForm.name}
                          onChange={(event) => updateMcpForm({ name: event.target.value })}
                          placeholder={ui("如 filesystem")}
                          spellCheck={false}
                        />
                      </label>
                      <label className="extv-field">
                        <span>{ui("传输方式")}</span>
                        <select
                          className="hub-input hub-select"
                          value={mcpForm.transport}
                          onChange={(event) => updateMcpForm({ transport: event.target.value as McpTransport })}
                        >
                          <option value="stdio">stdio</option>
                          <option value="http">HTTP</option>
                        </select>
                      </label>
                      <label className="extv-field extv-field--wide">
                        <span>{ui("描述（可选）")}</span>
                        <input
                          className="hub-input"
                          value={mcpForm.description}
                          onChange={(event) => updateMcpForm({ description: event.target.value })}
                          placeholder={ui("一句话说明这个 MCP 服务做什么")}
                        />
                      </label>
                      {mcpForm.transport === 'stdio' ? (
                        <>
                          <label className="extv-field">
                            <span>{ui("启动命令")}</span>
                            <input
                              className="hub-input"
                              value={mcpForm.command}
                              onChange={(event) => updateMcpForm({ command: event.target.value })}
                              placeholder="npx"
                              spellCheck={false}
                            />
                          </label>
                          <label className="extv-field">
                            <span>{ui("参数（空格分隔）")}</span>
                            <input
                              className="hub-input"
                              value={mcpForm.args}
                              onChange={(event) => updateMcpForm({ args: event.target.value })}
                              placeholder="-y @modelcontextprotocol/server-filesystem ."
                              spellCheck={false}
                            />
                          </label>
                        </>
                      ) : (
                        <label className="extv-field extv-field--wide">
                          <span>HTTP URL</span>
                          <input
                            className="hub-input"
                            value={mcpForm.url}
                            onChange={(event) => updateMcpForm({ url: event.target.value })}
                            placeholder="https://example.com/mcp"
                            spellCheck={false}
                          />
                        </label>
                      )}
                    </div>
                    {mcpFormError && (
                      <div className="extv-form-error" role="alert">
                        <AlertCircle size={13} aria-hidden="true" />
                        <span>{integrationDetail(ui, mcpFormError)}</span>
                      </div>
                    )}
                    <div className="extv-form-actions">
                      <button type="button" className="hub-btn hub-btn--ghost" onClick={() => setMcpFormOpen(false)}>
                        {ui("取消")}{' '}</button>
                      <button
                        type="button"
                        className="hub-btn hub-btn--primary"
                        onClick={() => void handleSaveMcpServer()}
                        disabled={busy !== null}
                      >
                        {ui(busy === 'mcp-save' ? '保存中…' : '保存 MCP')}
                      </button>
                    </div>
                  </div>
                )}

                {mcpJsonOpen && (
                  <div className="extv-panel extv-json-panel">
                    <div className="extv-panel-head">
                      <div>
                        <h3>{ui("粘贴 JSON 导入")}</h3>
                        <p>{ui("支持 Claude / Cursor / Codex 的 mcpServers 配置，可一次导入多个服务。")}</p>
                      </div>
                      <button
                        type="button"
                        className="extv-panel-close"
                        onClick={() => setMcpJsonOpen(false)}
                        aria-label={ui("关闭 JSON 导入面板")}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </div>
                    <textarea
                      className="hub-textarea"
                      rows={8}
                      value={mcpJson}
                      onChange={(event) => {
                        setMcpJson(event.target.value);
                        setMcpJsonError('');
                      }}
                      placeholder={'{\n  "mcpServers": {\n    "filesystem": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]\n    }\n  }\n}'}
                      aria-label={ui("MCP JSON 配置")}
                      spellCheck={false}
                    />
                    {mcpJsonError && (
                      <div className="extv-form-error" role="alert">
                        <AlertCircle size={13} aria-hidden="true" />
                        <span>{integrationDetail(ui, mcpJsonError)}</span>
                      </div>
                    )}
                    <div className="extv-form-actions">
                      <button type="button" className="hub-btn hub-btn--ghost" onClick={() => setMcpJsonOpen(false)}>
                        {ui("取消")}{' '}</button>
                      <button
                        type="button"
                        className="hub-btn hub-btn--primary"
                        onClick={() => void handleImportMcpJson()}
                        disabled={!mcpJson.trim() || busy !== null}
                      >
                        {ui(busy === 'mcp-json' ? '导入中…' : '导入 JSON')}
                      </button>
                    </div>
                  </div>
                )}

                {filteredMcpServers.length === 0 ? (
                  <EmptyState
                    icon={<Server size={22} />}
                    title={ui(mcpServers.length === 0 ? '还没有 MCP 服务' : '没有找到匹配的 MCP 服务')}
                    description={ui(mcpServers.length === 0
                      ? '添加一个 stdio 或 HTTP MCP 服务，然后一键同步到 Antigravity / Codex / DSH。'
                      : '试试清空搜索，或换一个关键词。')}
                    action={mcpServers.length === 0 ? (
                      <button type="button" className="hub-btn hub-btn--subtle" onClick={toggleMcpForm}>
                        {ui("创建第一个 MCP 服务")}{' '}</button>
                    ) : (
                      <button type="button" className="hub-btn hub-btn--subtle" onClick={clearFilters}>
                        {ui("清除筛选")}{' '}</button>
                    )}
                  />
                ) : (
                  <div className="hub-card-grid">
                    {filteredMcpServers.map((server) => {
                      const connection = mcpConnectionLine(server);
                      const test = mcpTestResults[server.id];
                      const syncedEngines = Array.from(new Set(server.syncedEngines ?? []));
                      return (
                        <article
                          className={`hub-card extv-card${server.enabled ? '' : ' is-disabled'}`}
                          key={server.id}
                        >
                          <div className="hub-card-head">
                            <div className="extv-card-titlewrap">
                              <div className="extv-title-row">
                                <h3 className="hub-card-title" title={server.name}>{server.name}</h3>
                                <span className={`hub-badge hub-badge--transport hub-badge--${server.transport}`}>
                                  {server.transport === 'stdio' ? 'stdio' : 'HTTP'}
                                </span>
                              </div>
                              <p className="hub-card-desc">
                                {server.description
                                  || ui(server.transport === 'stdio' ? '本地 stdio 进程' : 'HTTP 远程服务')}
                              </p>
                            </div>
                            <label className="hub-switch" title={ui(server.enabled ? '停用 MCP' : '启用 MCP')}>
                              <input
                                type="checkbox"
                                checked={server.enabled}
                                disabled={busy !== null}
                                onChange={(event) => void handleToggleMcpServer(server.id, event.target.checked)}
                                aria-label={ui(server.enabled ? '停用 MCP {0}' : '启用 MCP {0}', server.name)}
                              />
                              <span className="hub-switch-track" aria-hidden="true">
                                <span className="hub-switch-thumb" />
                              </span>
                            </label>
                          </div>

                          <code className="hub-code-pill" title={connection}>
                            {connection || ui('未配置连接信息')}
                          </code>

                          <div className="extv-engine-row">
                            <span className="extv-meta-label">{ui("已同步引擎")}</span>
                            {syncedEngines.length > 0 ? (
                              syncedEngines.map((agent) => (
                                <span className="hub-badge hub-badge--engine" key={agent}>
                                  {AGENT_LABEL[agent] ?? ui('引擎')}
                                </span>
                              ))
                            ) : (
                              <span className="extv-muted">{ui("尚未同步")}</span>
                            )}
                          </div>

                          {test && (
                            <div
                              className={`extv-test-note ${test.ok ? 'is-ok' : 'is-fail'}`}
                              role="status"
                            >
                              {test.ok
                                ? <CheckCircle2 size={12} aria-hidden="true" />
                                : <AlertCircle size={12} aria-hidden="true" />}
                              <span>{test.detail ? integrationDetail(ui, test.detail) : ui(test.ok ? '连接成功' : '连接失败')}</span>
                            </div>
                          )}

                          <div className="hub-card-footer">
                            <button
                              type="button"
                              className="hub-btn hub-btn--subtle hub-btn--sm"
                              onClick={() => void handleTestMcpServer(server)}
                              disabled={busy !== null}
                            >
                              {ui(busy === `mcp-test:${server.id}` ? '测试中…' : '测试连接')}
                            </button>
                            <button
                              type="button"
                              className="hub-icon-btn hub-icon-btn--danger"
                              title={ui("删除 MCP 服务")}
                              aria-label={ui('删除 MCP 服务 {0}', server.name)}
                              disabled={busy !== null}
                              onClick={() => void handleDeleteMcpServer(server)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              <span>{ui("删除")}</span>
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {tab === 'plugins' && (
              <section className="extv-section" role="tabpanel" aria-label={ui("插件 Plugins")}>
                <div className="extv-actionbar">
                  <button
                    type="button"
                    className="hub-btn hub-btn--subtle"
                    onClick={() => void handleImportPluginFolder()}
                    disabled={busy !== null}
                  >
                    <FolderPlus size={14} aria-hidden="true" />
                    <span>{ui(busy === 'plugin-folder' ? '导入中…' : '导入插件目录')}</span>
                  </button>
                  <div className="extv-manifest-note">
                    <Package size={14} aria-hidden="true" />
                    <span>
                      <code>manifest.json</code> {ui("需包含 name、version、description，可选 commands 与 scheduleTemplates。")}{' '}</span>
                  </div>
                </div>

                <div className="extv-hint-bar">
                  <span className="extv-hint-label">{ui("插件目录")}</span>
                  <code className="extv-hint-path" title={snapshot.pluginsDir}>{snapshot.pluginsDir || ui("未配置")}</code>
                </div>

                {filteredPlugins.length === 0 ? (
                  <EmptyState
                    icon={<Puzzle size={22} />}
                    title={ui(plugins.length === 0 ? '还没有插件' : '没有找到匹配的插件')}
                    description={ui(plugins.length === 0
                      ? '从本地目录导入 Tape 插件，快捷指令与定时模板会显示在插件卡片中。'
                      : '试试清空搜索，或换一个关键词。')}
                    action={plugins.length === 0 ? (
                      <button
                        type="button"
                        className="hub-btn hub-btn--subtle"
                        onClick={() => void handleImportPluginFolder()}
                        disabled={busy !== null}
                      >
                        <FolderPlus size={13} aria-hidden="true" />
                        <span>{ui("导入第一个插件")}</span>
                      </button>
                    ) : (
                      <button type="button" className="hub-btn hub-btn--subtle" onClick={clearFilters}>
                        {ui("清除筛选")}{' '}</button>
                    )}
                  />
                ) : (
                  <div className="hub-card-grid">
                    {filteredPlugins.map((plugin) => (
                      <article
                        className={`hub-card extv-card${plugin.enabled ? '' : ' is-disabled'}`}
                        key={plugin.id}
                      >
                        <div className="hub-card-head">
                          <div className="extv-card-titlewrap">
                            <div className="extv-title-row">
                              <h3 className="hub-card-title" title={plugin.name}>{plugin.name}</h3>
                              <span className="hub-badge hub-badge--version">v{plugin.version || '0.0.0'}</span>
                            </div>
                            <p className="hub-card-desc">{plugin.description || ui('暂无描述')}</p>
                          </div>
                          <label className="hub-switch" title={ui(plugin.enabled ? '停用插件' : '启用插件')}>
                            <input
                              type="checkbox"
                              checked={plugin.enabled}
                              disabled={busy !== null}
                              onChange={(event) => void handleTogglePlugin(plugin.id, event.target.checked)}
                              aria-label={ui(plugin.enabled ? '停用插件 {0}' : '启用插件 {0}', plugin.name)}
                            />
                            <span className="hub-switch-track" aria-hidden="true">
                              <span className="hub-switch-thumb" />
                            </span>
                          </label>
                        </div>

                        {plugin.commands && plugin.commands.length > 0 && (
                          <div className="extv-chip-group">
                            <span className="extv-chip-label">{ui("快捷指令")}</span>
                            <div className="extv-chip-row">
                              {plugin.commands.map((command) => (
                                <button
                                  key={command.id}
                                  type="button"
                                  className="hub-chip hub-chip--command"
                                  title={command.prompt}
                                  onClick={() => onRunPluginCommand?.(command)}
                                >
                                  <Play size={10} aria-hidden="true" />
                                  <span>{command.title}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        <Localized>{(t) => <>
                          {plugin.scheduleTemplates && plugin.scheduleTemplates.length > 0 && (
                            <div className="extv-chip-group">
                              <span className="extv-chip-label">{t('计划模板', 'Schedule templates')}</span>
                              <div className="extv-chip-row">
                                {plugin.scheduleTemplates.map((tpl) => (
                                  <button
                                    key={`${tpl.name}:${tpl.cron}`}
                                    type="button"
                                    className="hub-chip hub-chip--schedule"
                                    title={tpl.prompt || t('使用此模板创建计划任务', 'Create a scheduled task from this template')}
                                    onClick={() => onCreateScheduleFromTemplate?.(tpl)}
                                  >
                                    <Clock3 size={10} aria-hidden="true" />
                                    <span>{t(`使用模板：${tpl.name}`, `Use template: ${tpl.name}`)}</span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          <div className="hub-card-footer">
                            <code className="hub-card-path" title={plugin.dirPath}>
                              {plugin.dirPath || t('未提供路径', 'No path provided')}
                            </code>
                            <button
                              type="button"
                              className="hub-icon-btn hub-icon-btn--danger"
                              title={t('删除插件', 'Delete plugin')}
                              aria-label={t(`删除插件 ${plugin.name}`, `Delete plugin ${plugin.name}`)}
                              disabled={busy !== null}
                              onClick={() => void handleDeletePlugin(plugin)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              <span>{t('删除', 'Delete')}</span>
                            </button>
                          </div>
                        </>}</Localized>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

          </>
        )}
      </div>
    </div>
  );
};

export default ExtensionsView;
