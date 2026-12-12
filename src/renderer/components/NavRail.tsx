import {
  Bot,
  CalendarClock,
  MessageSquare,
  Moon,
  Puzzle,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { useLocale } from '../utils/locale';
import { TaskSignal } from './TaskSignal';

export type AppMainView = 'chat' | 'automations' | 'extensions' | 'bots';

export interface NavRailProps {
  activeView: AppMainView;
  onSelectView: (view: AppMainView) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  anyRunning: boolean;
  unread?: 'failed' | 'unread';
  enabledScheduleCount: number;
  botOnline: boolean;
  botError: boolean;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
}

/**
 * Leftmost fixed navigation rail. Keeps the primary app views one click away
 * while the session sidebar can collapse independently.
 */
function NavigationRail({
  activeView,
  onSelectView,
  sidebarCollapsed,
  onToggleSidebar,
  anyRunning,
  unread,
  enabledScheduleCount,
  botOnline,
  botError,
  theme,
  onToggleTheme,
  onOpenCommandPalette,
  onOpenSettings,
}: NavRailProps) {
  const { locale, setLocale, t } = useLocale();
  const themeAction = theme === 'dark'
    ? t('切换到浅色模式', 'Switch to light mode')
    : t('切换到深色模式', 'Switch to dark mode');
  const languageAction = t('切换到英文', 'Switch to Simplified Chinese');
  const chatActive = activeView === 'chat';
  const scheduleBadge = enabledScheduleCount > 99 ? '99+' : String(enabledScheduleCount);

  return (
    <nav className="nav-rail" aria-label={t("主导航", "Main navigation")}>
      <div className="nav-rail-primary">
        <button
          type="button"
          className={`nav-rail-btn${chatActive ? ' is-active' : ''}`}
          title={t("对话会话 (Ctrl+1) · 再次点击折叠会话栏", "Chat (Ctrl+1) · Click again to toggle the sidebar")}
          aria-label={t("对话", "Chat")}
          aria-current={chatActive ? 'page' : undefined}
          aria-expanded={chatActive ? !sidebarCollapsed : undefined}
          onClick={() => {
            if (chatActive) onToggleSidebar();
            else onSelectView('chat');
          }}
        >
          <MessageSquare size={17} aria-hidden="true" />
          {(unread || anyRunning) && (
            <TaskSignal state={unread ?? 'running'} />
          )}
          <span className="nav-rail-label">{t("对话", "Chat")}</span>
        </button>

        <button
          type="button"
          className={`nav-rail-btn${activeView === 'automations' ? ' is-active' : ''}`}
          title={t("定时计划 (Ctrl+2)", "Scheduled tasks (Ctrl+2)")}
          aria-label={t("定时计划", "Scheduled tasks")}
          aria-current={activeView === 'automations' ? 'page' : undefined}
          onClick={() => onSelectView('automations')}
        >
          <CalendarClock size={17} aria-hidden="true" />
          {enabledScheduleCount > 0 && (
            <span className="nav-rail-badge" aria-hidden="true">
              {scheduleBadge}
            </span>
          )}
          <span className="nav-rail-label">{t("定时", "Tasks")}</span>
        </button>

        <button
          type="button"
          className={`nav-rail-btn${activeView === 'extensions' ? ' is-active' : ''}`}
          title={t("Skills / MCP / 插件扩展 (Ctrl+3)", "Skills, MCP and plugins (Ctrl+3)")}
          aria-label={t("扩展", "Extensions")}
          aria-current={activeView === 'extensions' ? 'page' : undefined}
          onClick={() => onSelectView('extensions')}
        >
          <Puzzle size={17} aria-hidden="true" />
          <span className="nav-rail-label">{t("扩展", "Add-ons")}</span>
        </button>

        <button
          type="button"
          className={`nav-rail-btn${activeView === 'bots' ? ' is-active' : ''}`}
          title={t("机器人远程接入与通知 (Ctrl+4)", "Bot access and notifications (Ctrl+4)")}
          aria-label={t("机器人远程接入与通知", "Bot access and notifications")}
          aria-current={activeView === 'bots' ? 'page' : undefined}
          onClick={() => onSelectView('bots')}
        >
          <Bot size={17} aria-hidden="true" />
          {botError ? (
            <span className="nav-rail-dot is-danger" aria-hidden="true" />
          ) : botOnline ? (
            <span className="nav-rail-dot is-online" aria-hidden="true" />
          ) : null}
          <span className="nav-rail-label">{t('机器人', 'Bots')}</span>
        </button>
      </div>

      <div className="nav-rail-utilities">
        <button
          type="button"
          className="nav-rail-util-btn"
          title={languageAction}
          aria-label={languageAction}
          onClick={() => setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')}
        >
          {locale === 'zh-CN' ? 'EN' : '中'}
        </button>
        <button
          type="button"
          className="nav-rail-util-btn"
          title={t("命令面板 (Ctrl+K)", "Command palette (Ctrl+K)")}
          aria-label={t("命令面板", "Command palette")}
          onClick={onOpenCommandPalette}
        >
          <Search size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="nav-rail-util-btn"
          title={themeAction}
          aria-label={themeAction}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? (
            <Sun size={15} aria-hidden="true" />
          ) : (
            <Moon size={15} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="nav-rail-util-btn"
          title={t("打开 Tape 设置中心", "Open Tape settings")}
          aria-label={t("打开 Tape 设置中心", "Open Tape settings")}
          onClick={onOpenSettings}
        >
          <Settings size={15} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

export const NavRail = Object.assign(NavigationRail, { useLocale });
