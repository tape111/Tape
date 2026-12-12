import { selectableAgents, AGENT_LABELS as AGENT_LABEL } from '../../shared/agents';
import { useUiCopy } from "../utils/locale";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bot,
  CalendarClock,
  Check,
  Download,
  Gauge,
  GitCompare,
  Layers,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Moon,
  OctagonX,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Sun,
  Users,
  X,
} from 'lucide-react';
import type { AgentId, ChatMode, EngineStatusSnapshot, SessionSummary } from '../../shared/types';
import { AGENT_META, AgentIcon } from './AgentIcon';
import { useOverlayLayer } from '../utils/overlay-stack';

export interface CommandPaletteProps {
  open: boolean;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  activeAgent: AgentId;
  engines?: EngineStatusSnapshot[];
  mode: ChatMode;
  theme: 'dark' | 'light';
  hasRunningInActiveSession: boolean;
  onClose: () => void;
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
  onSelectAgent: (agent: AgentId) => void;
  onChangeMode: (mode: ChatMode) => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenInspectorTab: (tab: 'tasks' | 'usage' | 'jobs' | 'context') => void;
  /** Switches the main shell to one of the dedicated wide views. */
  onNavigateView?: (view: 'chat' | 'automations' | 'extensions' | 'bots') => void;
  onRefreshAllQuotasAndModels: () => void;
  onStopCurrentSession: () => void;
  /** Optional workspace review action: open the git diff drawer. */
  onOpenDiffDrawer?: () => void;
  /** Optional in-session search action: open full-text session search. */
  onOpenSessionSearch?: () => void;
  /** Optional export action: save the current transcript as Markdown. */
  onExportMarkdown?: () => void;
  /** Number of changed files in the workspace, used for the diff action subtitle. */
  changedFileCount?: number;
}

/** Display labels: `anti` always renders as Antigravity; the internal id is never shown. */




const MODE_ORDER: readonly ChatMode[] = ['direct', 'lead', 'meeting'];

const MODE_META: Record<ChatMode, { label: string; description: string; keywords: string[] }> = {
  direct: {
    label: '直聊',
    description: '只与当前引擎一对一对话，不拆解、不派发',
    keywords: ['direct', 'chat', 'one to one', '直聊', '直连', '单聊', '一对一', '对话'],
  },
  lead: {
    label: 'Lead 统筹',
    description: '主控拆解目标、按需派发子任务并汇总结果',
    keywords: ['lead', 'orchestrate', 'orchestration', '主控', '统筹', '协作', '拆解', '派发'],
  },
  council: {
    label: 'Council 讨论',
    description: '多引擎独立提案、交叉质询，由主席汇总定稿',
    keywords: ['council', 'discussion', 'debate', '议会', '讨论', '圆桌', '质询', '多引擎'],
  },
  meeting: {
    label: '会议',
    description: '多引擎像群聊一样轮流发言、互相 @ 回应',
    keywords: ['meeting', 'group chat', '群聊', '会议', '多引擎', '接力'],
  },
};

type PaletteItem = {
  id: string;
  kind: 'action' | 'session';
  label: string;
  subtitle: string;
  keywords: string[];
  icon: React.ReactNode;
  active?: boolean;
  tone?: 'danger';
  shortcut?: string;
  session?: SessionSummary;
  run: () => void;
};

type PaletteGroup = {
  key: string;
  label: string;
  items: PaletteItem[];
  emptyText?: string;
};

function normalizeSearch(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Case-insensitive token matching over label + subtitle + bilingual keywords. */
function matchesQuery(item: PaletteItem, rawQuery: string): boolean {
  const query = normalizeSearch(rawQuery);
  if (!query) return true;
  const tokens = query.split(/[\s/\\|>]+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = normalizeSearch(
    [item.label, item.subtitle, ...item.keywords].join(' '),
  );
  return tokens.every((token) => haystack.includes(token));
}

function workspaceBasename(rawPath: string): string {
  const clean = rawPath.trim().replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '默认工作区';
}

function updatedRank(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Spotlight-style quick command palette.
 *
 * The parent owns the global Ctrl+K / Cmd+K binding and passes `open`; while open,
 * this component owns query state, filtering, focus and in-palette keyboard handling.
 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  sessions,
  activeSessionId,
  activeAgent,
  engines = [],
  mode,
  theme,
  hasRunningInActiveSession,
  onClose,
  onSelectSession,
  onNewSession,
  onSelectAgent,
  onChangeMode,
  onToggleTheme,
  onOpenSettings,
  onOpenInspectorTab,
  onNavigateView,
  onRefreshAllQuotasAndModels,
  onStopCurrentSession,
  onOpenDiffDrawer,
  onOpenSessionSearch,
  onExportMarkdown,
  changedFileCount = 0,
}) => {
  const ui = useUiCopy();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useOverlayLayer(open, 90, onClose, dialog);

  const orderedSessions = useMemo(
    () =>
      [...sessions]
        .filter((session) => !session.archived)
        .sort((a, b) => {
          if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
          return updatedRank(b.updatedAt) - updatedRank(a.updatedAt);
        }),
    [sessions],
  );

  useLayoutEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  /** Workspace review / search / export actions, shown only when wired up by the parent. */
  const workspaceQuickActions: PaletteItem[] = [
    ...(onOpenDiffDrawer
      ? [
          {
            id: 'action-open-diff',
            kind: 'action' as const,
            label: '查看代码变更 (Git Diff)',
            subtitle:
              changedFileCount > 0
                ? `当前工作区有 ${changedFileCount} 个变更文件`
                : '审阅未提交改动与单文件回退',
            keywords: ['git', 'diff', 'revert', '代码变更', '差异', '回退'],
            icon: <GitCompare size={15} />,
            run: onOpenDiffDrawer,
          },
        ]
      : []),
    ...(onOpenSessionSearch
      ? [
          {
            id: 'action-open-session-search',
            kind: 'action' as const,
            label: '搜索当前会话消息',
            subtitle: '全文检索当前对话全部历史（含已折叠消息）',
            keywords: ['search', 'find', '搜索', '查找', '消息'],
            icon: <Search size={15} />,
            shortcut: 'Ctrl F',
            run: onOpenSessionSearch,
          },
        ]
      : []),
    ...(onExportMarkdown
      ? [
          {
            id: 'action-export-markdown',
            kind: 'action' as const,
            label: '导出当前会话为 Markdown',
            subtitle: '将当前对话与黑板结论保存为 .md 文件',
            keywords: ['export', 'markdown', 'transcript', '导出', '备份'],
            icon: <Download size={15} />,
            run: onExportMarkdown,
          },
        ]
      : []),
  ];

  const actionItems: PaletteItem[] = [
    {
      id: 'action-new-session',
      kind: 'action',
      label: '新建会话',
      subtitle: '创建一个新的对话会话',
      keywords: ['new', 'new session', 'create', 'chat', 'thread', '新建', '新会话', '新对话', '创建'],
      icon: <Plus size={16} />,
      shortcut: 'Ctrl N',
      run: onNewSession,
    },
    ...workspaceQuickActions,
    ...selectableAgents(engines, activeAgent).map((agent): PaletteItem => {
      const isActive = activeAgent === agent;
      return {
        id: `action-agent-${agent}`,
        kind: 'action',
        label: ui("切换引擎 · {0}", AGENT_LABEL[agent]),
        subtitle: isActive
          ? ui('当前引擎 · {0}', ui(AGENT_META[agent].role))
          : ui('{0} · 切换当前对话使用的引擎', ui(AGENT_META[agent].role)),
        keywords: [
          'engine',
          'switch',
          'agent',
          'model',
          'engine switch',
          AGENT_LABEL[agent],
          agent === 'dsh' ? 'deepseek harness' : '',
          '引擎',
          '切换',
          '代理',
          '模型',
        ],
        icon: <AgentIcon agent={agent} size={16} />,
        active: isActive,
        run: () => onSelectAgent(agent),
      };
    }),
    ...MODE_ORDER.map((nextMode): PaletteItem => {
      const meta = MODE_META[nextMode];
      // Legacy sessions may still report `council`; surface it as Meeting.
      const isActive =
        nextMode === 'meeting' ? mode === 'meeting' || mode === 'council' : mode === nextMode;
      return {
        id: `action-mode-${nextMode}`,
        kind: 'action',
        label: ui("切换模式 · {0}", ui(meta.label)),
        subtitle: isActive ? `当前模式 · ${meta.description}` : meta.description,
        keywords: [
          'mode',
          'switch',
          'chat mode',
          'mode switch',
          ...meta.keywords,
          '模式',
          '切换',
          '对话',
        ],
        icon:
          nextMode === 'direct' ? (
            <MessageSquare size={15} />
          ) : nextMode === 'lead' ? (
            <Sparkles size={15} />
          ) : (
            <Users size={15} />
          ),
        active: isActive,
        run: () => onChangeMode(nextMode),
      };
    }),
    {
      id: 'action-open-context',
      kind: 'action',
      label: '打开总览面板',
      subtitle: '记忆、上下文、外部会话与用量',
      keywords: [
        'open',
        'overview',
        'dashboard',
        'workspace',
        'memory',
        'blackboard',
        'context',
        'workspace memory',
        'open workspace memory',
        'open blackboard',
        '工作区',
        '总览',
        '概览',
        '面板',
        '记忆',
        '黑板',
        '上下文',
        '规则',
        '决策',
      ],
      icon: <LayoutDashboard size={15} />,
      run: () => onOpenInspectorTab('context'),
    },
    {
      id: 'action-open-schedules',
      kind: 'action',
      label: '管理定时计划',
      subtitle: '按 cron、间隔或单次时间自动运行任务',
      keywords: [
        'schedules',
        'schedule',
        'cron',
        'interval',
        'timer',
        'automation',
        'open schedules',
        '定时',
        '计划',
        '定时任务',
        '调度',
        '间隔',
        '自动',
        '触发',
      ],
      icon: <CalendarClock size={15} />,
      run: () => onNavigateView?.('automations'),
    },
    {
      id: 'action-open-extensions',
      kind: 'action',
      label: '管理 MCP / Skill / 插件扩展',
      subtitle: '统一管理技能、MCP 服务与插件命令',
      keywords: [
        'extensions',
        'extension',
        'mcp',
        'skill',
        'skills',
        'plugin',
        'plugins',
        'tools',
        'open extensions',
        '扩展',
        '技能',
        '插件',
        '服务',
        '命令',
        '工具',
      ],
      icon: <Puzzle size={15} />,
      run: () => onNavigateView?.('extensions'),
    },
    {
      id: 'action-open-bots',
      kind: 'action',
      label: '管理 Bot 远程接入',
      subtitle: '接入 Telegram、飞书或 Webhook，远程派发与接收通知',
      keywords: [
        'bot',
        'telegram',
        'feishu',
        'webhook',
        'remote',
        'notifications',
        'bot bridge',
        'open bots',
        'bot telegram 飞书 webhook 机器人 远程 通知',
        '机器人',
        '远程',
        '通知',
        '接入',
        '网关',
      ],
      icon: <Bot size={15} />,
      run: () => onNavigateView?.('bots'),
    },
    {
      id: 'action-open-tasks',
      kind: 'action',
      label: '打开外部会话与任务',
      subtitle: '浏览外部引擎会话，导入任务板任务',
      keywords: [
        'open',
        'external',
        'sessions',
        'tasks',
        'task board',
        'external sessions',
        'open external sessions',
        'open tasks',
        '外部',
        '会话',
        '任务',
        '任务板',
        '任务中心',
        '导入',
      ],
      icon: <ListChecks size={15} />,
      run: () => onOpenInspectorTab('tasks'),
    },
    {
      id: 'action-open-usage',
      kind: 'action',
      label: '查看引擎用量与配额',
      subtitle: '查看令牌消耗、配额窗口与可用模型',
      keywords: [
        'open',
        'usage',
        'quota',
        'quotas',
        'models',
        'tokens',
        'open usage',
        '用量',
        '配额',
        '模型',
        '令牌',
        '消耗',
      ],
      icon: <Gauge size={15} />,
      run: () => onOpenInspectorTab('usage'),
    },
    {
      id: 'action-open-jobs',
      kind: 'action',
      label: '查看后台任务与队列',
      subtitle: '查看运行中、排队中与最近完成的任务',
      keywords: [
        'open',
        'jobs',
        'queue',
        'background',
        'job queue',
        'open jobs',
        '任务队列',
        '后台',
        '作业',
        '队列',
        '运行',
      ],
      icon: <Layers size={15} />,
      run: () => onOpenInspectorTab('jobs'),
    },
    {
      id: 'action-toggle-theme',
      kind: 'action',
      label: theme === 'dark' ? '切换到浅色主题' : '切换到深色主题',
      subtitle: `当前为${theme === 'dark' ? '深色' : '浅色'}主题`,
      keywords: [
        'theme',
        'appearance',
        'dark',
        'light',
        'toggle theme',
        '主题',
        '外观',
        '深色',
        '浅色',
        '暗色',
        '亮色',
        '切换',
      ],
      icon: theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />,
      run: onToggleTheme,
    },
    {
      id: 'action-open-settings',
      kind: 'action',
      label: '打开设置',
      subtitle: '配置引擎路径、模型与工作区偏好',
      keywords: [
        'open',
        'settings',
        'preferences',
        'config',
        'configuration',
        'open settings',
        '设置',
        '偏好',
        '配置',
        '引擎路径',
        '模型',
      ],
      icon: <Settings size={15} />,
      run: onOpenSettings,
    },
    {
      id: 'action-refresh-quotas',
      kind: 'action',
      label: '刷新配额与模型',
      subtitle: '重新拉取所有引擎的配额、余额与模型列表',
      keywords: [
        'refresh',
        'quota',
        'quotas',
        'models',
        'sync',
        '刷新',
        '配额',
        '模型',
        '余额',
        '同步',
        '更新',
      ],
      icon: <RefreshCw size={15} />,
      run: onRefreshAllQuotasAndModels,
    },
    ...(hasRunningInActiveSession
      ? [
          {
            id: 'action-stop-session',
            kind: 'action' as const,
            label: '停止当前会话',
            subtitle: '终止当前会话中正在运行的引擎任务',
            keywords: [
              'stop',
              'cancel',
              'current session',
              'running',
              '停止',
              '终止',
              '取消',
              '当前会话',
              '运行中',
              '任务',
            ],
            icon: <OctagonX size={15} />,
            tone: 'danger' as const,
            run: onStopCurrentSession,
          },
        ]
      : []),
  ];

  const sessionItems: PaletteItem[] = orderedSessions.map((session) => {
    const title = session.title.trim() || '未命名会话';
    const workspace = workspaceBasename(session.workspacePath);
    return {
      id: `session-${session.id}`,
      kind: 'session',
      label: title,
      subtitle: ui("{0} · {1} · {2} 条消息", AGENT_LABEL[session.activeAgent], workspace, session.messageCount),
      keywords: [
        'session',
        'chat',
        'thread',
        'conversation',
        '会话',
        '对话',
        '线程',
        workspace,
        session.workspacePath,
        AGENT_LABEL[session.activeAgent],
        session.pinned ? 'pinned 置顶' : '',
        session.hasRunning ? 'running 运行中' : '',
        session.lastStatus ?? '',
      ],
      icon: <AgentIcon agent={session.activeAgent} size={16} />,
      active: session.id === activeSessionId,
      session,
      run: () => onSelectSession(session.id),
    };
  });

  const filteredActions = actionItems.filter((item) => matchesQuery(item, query));
  const filteredSessions = sessionItems.filter((item) => matchesQuery(item, query));
  const flatItems = [...filteredActions, ...filteredSessions];
  const hasQuery = query.trim().length > 0;
  const boundedIndex = flatItems.length > 0 ? Math.min(selectedIndex, flatItems.length - 1) : 0;
  const selectedItem = flatItems[boundedIndex];

  const indexById = new Map<string, number>();
  flatItems.forEach((item, index) => indexById.set(item.id, index));

  const allGroups: PaletteGroup[] = [
    {
      key: 'actions',
      label: '快捷操作',
      items: filteredActions,
    },
    {
      key: 'sessions',
      label: '切换会话',
      items: filteredSessions,
      emptyText: !hasQuery ? '暂无未归档会话' : undefined,
    },
  ];
  const groups = allGroups.filter(
    (group) => group.items.length > 0 || group.emptyText !== undefined,
  );

  useEffect(() => {
    setSelectedIndex((current) => {
      if (flatItems.length === 0) return 0;
      return Math.min(current, flatItems.length - 1);
    });
  }, [flatItems.length]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-cmdk-index="${boundedIndex}"]`,
    );
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [open, boundedIndex, flatItems.length]);

  if (!open) return null;

  const activate = (item: PaletteItem | undefined) => {
    if (!item) return;
    item.run();
    onClose();
  };

  const moveSelection = (delta: number) => {
    if (flatItems.length === 0) return;
    setSelectedIndex((current) => {
      const base = Math.min(Math.max(current, 0), flatItems.length - 1);
      return (base + delta + flatItems.length) % flatItems.length;
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      moveSelection(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      moveSelection(-1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      activate(selectedItem);
      return;
    }
  };

  const renderItem = (item: PaletteItem) => {
    const itemIndex = indexById.get(item.id) ?? 0;
    const isSelected = itemIndex === boundedIndex;
    const session = item.session;
    const isCurrentSession = session !== undefined && session.id === activeSessionId;

    return (
      <button
        key={item.id}
        id={`cmdk-option-${itemIndex}`}
        type="button"
        role="option"
        aria-selected={isSelected}
        tabIndex={-1}
        data-cmdk-index={itemIndex}
        className={`cmdk-item${
          isSelected ? ' cmdk-item--selected' : ''
        }${item.active || isCurrentSession ? ' cmdk-item--active' : ''}${
          item.tone === 'danger' ? ' cmdk-item--danger' : ''
        }`}
        title={session ? session.workspacePath : item.subtitle}
        onMouseMove={() => {
          if (!isSelected) setSelectedIndex(itemIndex);
        }}
        onClick={() => activate(item)}
      >
        <span
          className={`cmdk-item-icon${
            item.tone === 'danger' ? ' cmdk-item-icon--danger' : ''
          }${session ? ` cmdk-item-icon--agent-${session.activeAgent}` : ''}`}
          aria-hidden="true"
        >
          {item.icon}
        </span>

        <span className="cmdk-item-main">
          <span className="cmdk-item-label-row">
            <span className="cmdk-item-label">{item.kind === 'session' ? item.label : ui(item.label)}</span>
            {session?.pinned && (
              <span className="cmdk-item-badge cmdk-item-badge--pinned">{ui("置顶")}</span>
            )}
            {session?.hasRunning && (
              <span className="cmdk-item-badge cmdk-item-badge--running">
                <span className="cmdk-running-dot" aria-hidden="true" />
                {ui("运行中")}{' '}</span>
            )}
            {(item.active || isCurrentSession) && (
              <span className="cmdk-item-badge cmdk-item-badge--current">{ui("当前")}</span>
            )}
          </span>
          <span className="cmdk-item-subtitle">{item.kind === 'session' ? item.subtitle : ui(item.subtitle)}</span>
        </span>

        <span className="cmdk-item-meta">
          {item.active && <Check size={13} className="cmdk-item-check" aria-hidden="true" />}
          {item.shortcut && <kbd className="cmdk-item-shortcut">{item.shortcut}</kbd>}
        </span>
      </button>
    );
  };

  return createPortal(
    <Localized>{(t) => (
      <div className={`cmdk-backdrop cmdk-theme-${theme}`} data-theme={theme}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}>
        <div className="cmdk-panel" role="dialog" ref={dialog} tabIndex={-1} aria-modal="true"
          aria-label={t('快捷命令面板', 'Command palette')} onKeyDown={handleKeyDown}>
          <div className="cmdk-search">
            <Search size={17} className="cmdk-search-icon" aria-hidden="true" />
            <input
              ref={inputRef}
              className="cmdk-search-input"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelectedIndex(0);
              }}
              type="text"
              placeholder={t('搜索命令、会话或关键词…', 'Search commands, conversations or keywords…')}
              aria-label={t('搜索命令、会话或关键词', 'Search commands, conversations or keywords')}
              role="combobox"
              aria-expanded="true"
              aria-controls="cmdk-results"
              aria-autocomplete="list"
              aria-activedescendant={flatItems.length > 0 ? `cmdk-option-${boundedIndex}` : undefined}
              autoComplete="off"
              spellCheck={false}
            />
            <kbd className="cmdk-search-hint">Esc</kbd>
            <button type="button" className="cmdk-close" tabIndex={-1}
              aria-label={t('关闭命令面板', 'Close command palette')}
              title={t('关闭（Esc）', 'Close (Esc)')} onClick={onClose}>
              <X size={15} />
            </button>
          </div>

          <div className="cmdk-body" id="cmdk-results" ref={listRef} role="listbox">
            {flatItems.length === 0 ? (
              <div className="cmdk-empty" role="status">
                <Search size={22} className="cmdk-empty-icon" aria-hidden="true" />
                <div className="cmdk-empty-title">{t('没有找到匹配项', 'No results found')}</div>
                <div className="cmdk-empty-hint">{t('试试「设置」「新会话」或工作区名称', 'Try “settings”, “new session” or a workspace name')}</div>
              </div>
            ) : (
              groups.map((group) => (
                <section className="cmdk-group" key={group.key} role="group" aria-labelledby={`cmdk-group-${group.key}-label`}>
                  <div className="cmdk-group-header">
                    <span className="cmdk-group-label" id={`cmdk-group-${group.key}-label`}>
                      {group.label === '快捷操作' ? t('快捷操作', 'Quick actions') : t('切换会话', 'Switch conversation')}
                    </span>
                    <span className="cmdk-group-count">{group.items.length}</span>
                  </div>
                  {group.items.length > 0 ? (
                    <div className="cmdk-group-items">{group.items.map(renderItem)}</div>
                  ) : (
                    <div className="cmdk-group-empty">{group.emptyText && t('暂无未归档会话', 'No active conversations')}</div>
                  )}
                </section>
              ))
            )}
          </div>

          <footer className="cmdk-footer">
            <div className="cmdk-footer-hints">
              <span className="cmdk-footer-hint">
                <kbd className="cmdk-key">↑</kbd>
                <kbd className="cmdk-key">↓</kbd>
                {t('选择', 'Select')}
              </span>
              <span className="cmdk-footer-hint">
                <kbd className="cmdk-key">↵</kbd>
                {t('执行', 'Run')}
              </span>
              <span className="cmdk-footer-hint">
                <kbd className="cmdk-key">Esc</kbd>
                {t('关闭', 'Close')}
              </span>
            </div>
            <div className="cmdk-footer-meta">
              <span className="cmdk-result-count">{t(`${flatItems.length} 项`, `${flatItems.length} ${flatItems.length === 1 ? 'result' : 'results'}`)}</span>
              <span className="cmdk-shortcut-hint">
                <kbd className="cmdk-key">Ctrl K</kbd>
                <span className="cmdk-shortcut-sep">/</span>
                <kbd className="cmdk-key">⌘K</kbd>
              </span>
            </div>
          </footer>
        </div>
      </div>
    )}</Localized>,
    document.body,
  );
};

import { Localized } from '../utils/locale';
