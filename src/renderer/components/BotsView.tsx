import { AGENT_IDS, AGENT_LABELS } from '../../shared/agents';
import { useLocale, useUiCopy } from '../utils/locale';
import { integrationDate, integrationDetail } from '../utils/integration-copy';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  FolderOpen,
  MessageSquare,
  RefreshCw,
  Save,
  Send,
  Terminal,
  Webhook,
} from 'lucide-react';
import type {
  AgentId,
  AppConfig,
  ApprovalMode,
  BotStatusSnapshot,
  FeishuBotConfig,
  GenericWebhookBotConfig,
  TelegramBotConfig,
} from '../../shared/types';

export interface BotsViewProps {
  config: AppConfig;
  workspacePath: string;
  onSaveConfig: (next: AppConfig) => Promise<void>;
  onPickWorkspace?: () => Promise<string | null>;
}

type BotChannel = 'telegram' | 'feishu' | 'genericWebhook';
type BotBusy = BotChannel | 'restart' | null;
type BotNotice = { kind: 'ok' | 'error'; text: string; detail?: string };

const AGENT_OPTIONS = AGENT_IDS.map((value) => ({ value, label: AGENT_LABELS[value] }));

const APPROVAL_OPTIONS: Array<{ value: ApprovalMode; label: string }> = [
  { value: 'workspace', label: '工作区内自动执行' },
  { value: 'ask', label: '逐项审批' },
  { value: 'ai-auto', label: 'AI 自动审核' },
  { value: 'read-only', label: '只读' },
];

const CHEATSHEET: Array<{ command: string; description: string }> = [
  { command: '/status', description: '查看当前会话与运行状态' },
  { command: '/new', description: '开启一个全新的远程会话' },
  { command: '/lead <任务>', description: '派发统筹任务并跟踪子任务' },
  { command: '/approve <id>', description: '批准指定的待审批请求' },
  { command: '/deny <id>', description: '拒绝指定的待审批请求' },
];

function telegramStateText(status: BotStatusSnapshot | null, ui: ReturnType<typeof useUiCopy>): string {
  if (!status) return ui('读取中…');
  const state = status.telegram.state;
  if (state === 'connected') {
    return status.telegram.botUsername ? ui('已连接 @{0}', status.telegram.botUsername) : ui('已连接');
  }
  if (state === 'connecting') return ui('连接中');
  if (state === 'error') return ui('连接异常');
  return ui('未运行');
}

export function BotsView({
  config,
  workspacePath,
  onSaveConfig,
  onPickWorkspace,
}: BotsViewProps) {
  const ui = useUiCopy();
  const { locale, t } = useLocale();
  const [draft, setDraft] = useState<AppConfig>(() => structuredClone(config));
  const [status, setStatus] = useState<BotStatusSnapshot | null>(null);
  const [statusError, setStatusError] = useState('');
  const [notice, setNotice] = useState<BotNotice | null>(null);
  const [busy, setBusy] = useState<BotBusy>(null);
  const [saving, setSaving] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [allowedChatIdsText, setAllowedChatIdsText] = useState(() =>
    (config.bots?.telegram?.allowedChatIds ?? []).join(', '),
  );

  const telegramBot: TelegramBotConfig = draft.bots?.telegram ?? { enabled: false };
  const feishuBot: FeishuBotConfig = draft.bots?.feishu ?? { enabled: false };
  const webhookBot: GenericWebhookBotConfig = draft.bots?.genericWebhook ?? { enabled: false };
  const lastSentText = (value?: string) => value
    ? ui('最近推送 {0}', integrationDate(value, locale)) : ui('暂无推送记录');

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(config),
    [draft, config],
  );

  const refreshStatus = useCallback(async () => {
    setStatusError('');
    try {
      const next = await window.agentHub.getBotStatus();
      setStatus(next);
      return next;
    } catch (error) {
      setStatusError((error as Error).message || '读取 Bot 状态失败');
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    const unsubscribe = window.agentHub.onEvent((event) => {
      if (event.type === 'bot_status') void refreshStatus();
    });
    return unsubscribe;
  }, [refreshStatus]);

  // Only adopt external config updates while the local draft has no unsaved edits.
  useEffect(() => {
    if (isDirty) return;
    setDraft(structuredClone(config));
  }, [config, isDirty]);

  const normalizedChatIds = (draft.bots?.telegram?.allowedChatIds ?? []).join(', ');

  useEffect(() => {
    setAllowedChatIdsText((current) => {
      const normalizedCurrent = current
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
        .join(', ');
      return normalizedCurrent === normalizedChatIds ? current : normalizedChatIds;
    });
  }, [normalizedChatIds]);

  function updateTelegram(patch: Partial<TelegramBotConfig>) {
    setDraft((current) => ({
      ...current,
      bots: {
        ...current.bots,
        telegram: { enabled: false, ...current.bots?.telegram, ...patch },
      },
    }));
  }

  function updateFeishu(patch: Partial<FeishuBotConfig>) {
    setDraft((current) => ({
      ...current,
      bots: {
        ...current.bots,
        feishu: { enabled: false, ...current.bots?.feishu, ...patch },
      },
    }));
  }

  function updateWebhook(patch: Partial<GenericWebhookBotConfig>) {
    setDraft((current) => ({
      ...current,
      bots: {
        ...current.bots,
        genericWebhook: { enabled: false, ...current.bots?.genericWebhook, ...patch },
      },
    }));
  }

  const handleRefresh = async () => {
    setNotice(null);
    await refreshStatus();
  };

  const handleSave = async () => {
    if (saving || busy !== null) return;
    setSaving(true);
    setNotice(null);
    try {
      await onSaveConfig(draft);
      setNotice({ kind: 'ok', text: 'Bot 配置已保存' });
    } catch (error) {
      setNotice({ kind: 'error', text: '保存失败：{0}', detail: (error as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleRestart = async () => {
    if (busy !== null || saving) return;
    setBusy('restart');
    setNotice(null);
    try {
      if (isDirty) await onSaveConfig(draft);
      const next = await window.agentHub.restartBotBridge();
      setStatus(next);
      setStatusError('');
      setNotice({ kind: 'ok', text: 'Bot 远程网关已重启，新配置已生效' });
    } catch (error) {
      setNotice({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const handleTestConnection = async (channel: BotChannel) => {
    if (busy !== null || saving) return;
    setBusy(channel);
    setNotice(null);
    try {
      if (isDirty) await onSaveConfig(draft);
      const result = await window.agentHub.testBotConnection(channel);
      setNotice({ kind: result.ok ? 'ok' : 'error', text: result.detail });
      await refreshStatus();
    } catch (error) {
      setNotice({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const handlePickWorkspace = async () => {
    try {
      const picked = onPickWorkspace
        ? await onPickWorkspace()
        : await window.agentHub.pickWorkspaceFolder(ui('选择项目工作区文件夹'));
      if (!picked) return;
      updateTelegram({ defaultWorkspace: picked });
    } catch (error) {
      setNotice({ kind: 'error', text: '选择目录失败：{0}', detail: (error as Error).message });
    }
  };

  const telegramState = status?.telegram.state ?? 'stopped';
  const telegramText = telegramStateText(status, ui);
  const telegramError = status?.telegram.lastError ? integrationDetail(ui, status.telegram.lastError) : '';
  const feishuError = status?.feishu.lastError ? integrationDetail(ui, status.feishu.lastError) : '';
  const webhookError = status?.genericWebhook.lastError ? integrationDetail(ui, status.genericWebhook.lastError) : '';
  const tokenToggle = ui(showToken ? '隐藏 Bot Token' : '显示 Bot Token');
  const secretToggle = ui(showSecret ? '隐藏 Secret' : '显示 Secret');
  const controlsDisabled = busy !== null || saving;

  return (
    <div className="hub-view botv-view">
      <header className="hub-header">
        <div className="hub-header-copy">
          <h1 className="hub-title">{t("机器人远程接入", "Remote bot access")}</h1>
          <p className="hub-subtitle">
            {t("免公网 IP，通过 Telegram 双向远程下发指令与审批，通过飞书与 Webhook 接收任务推送", "Send instructions and approvals through Telegram. Receive task notifications via Feishu or webhooks. No public IP needed.")}
          </p>
        </div>
        <div className="hub-header-actions">
          <button
            type="button"
            className="hub-btn"
            disabled={controlsDisabled}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={12} />
            <span>{t("刷新状态", "Refresh status")}</span>
          </button>
          <button
            type="button"
            className="hub-btn"
            disabled={controlsDisabled}
            onClick={() => void handleRestart()}
          >
            <RefreshCw size={12} className={busy === 'restart' ? 'botv-spin' : undefined} />
            <span>{busy === 'restart' ? t('重启中…', 'Restarting…') : t('重启网关', 'Restart gateway')}</span>
          </button>
          <button
            type="button"
            className={`hub-btn hub-btn--primary botv-save-btn${isDirty ? ' is-dirty' : ''}`}
            disabled={controlsDisabled}
            onClick={() => void handleSave()}
            title={isDirty ? t('有未保存的修改', 'Unsaved changes') : t('当前配置已保存', 'Settings saved')}
          >
            <Save size={13} />
            <span>{saving ? t('保存中…', 'Saving…') : t('保存配置', 'Save settings')}</span>
            {isDirty && <span className="botv-dirty-dot" aria-label={t("有未保存的修改", "Unsaved changes")} />}
          </button>
        </div>
      </header>

      <section className="hub-kpi-grid" aria-label={ui("通道实时状态")}>
        <article className={`hub-kpi botv-kpi${telegramBot.enabled ? ' is-enabled' : ''}`}>
          <div className="hub-kpi-head botv-kpi-head">
            <span className="hub-kpi-label"><MessageSquare size={13} /> Telegram Bot</span>
            <label className="botv-switch" title={ui("快捷启用 Telegram Bot")}>
              <input
                type="checkbox"
                className="botv-checkbox"
                checked={telegramBot.enabled}
                onChange={(event) => updateTelegram({ enabled: event.target.checked })}
              />
              <span>{ui(telegramBot.enabled ? '已启用' : '未启用')}</span>
            </label>
          </div>
          <div className="hub-kpi-value botv-status-line">
            <span className={`hub-status-dot is-${telegramState}`} aria-hidden="true" />
            <span className={`botv-status-text is-${telegramState}`}>{telegramText}</span>
          </div>
          <div className="botv-kpi-meta">
            {telegramError
              ? <span className="botv-inline-error" title={telegramError}>{telegramError}</span>
              : status?.telegram.lastActivityAt
                ? ui('最近活动 {0}', integrationDate(status.telegram.lastActivityAt, locale))
                : ui('通过长轮询接收远程指令')}
          </div>
        </article>

        <article className={`hub-kpi botv-kpi${feishuBot.enabled ? ' is-enabled' : ''}`}>
          <div className="hub-kpi-head botv-kpi-head">
            <span className="hub-kpi-label"><Bot size={13} /> {ui("飞书机器人")}</span>
            <label className="botv-switch" title={ui("快捷启用飞书机器人")}>
              <input
                type="checkbox"
                className="botv-checkbox"
                checked={feishuBot.enabled}
                onChange={(event) => updateFeishu({ enabled: event.target.checked })}
              />
              <span>{ui(feishuBot.enabled ? '已启用' : '未启用')}</span>
            </label>
          </div>
          <div className="hub-kpi-value botv-status-line">
            <span className={`hub-status-dot is-${feishuBot.enabled ? 'connected' : 'stopped'}`} aria-hidden="true" />
            <span>{ui(feishuBot.enabled ? '已启用' : '未启用')}</span>
          </div>
          <div className="botv-kpi-meta">
            {feishuError
              ? <span className="botv-inline-error" title={feishuError}>{feishuError}</span>
              : lastSentText(status?.feishu.lastSentAt)}
          </div>
        </article>

        <article className={`hub-kpi botv-kpi${webhookBot.enabled ? ' is-enabled' : ''}`}>
          <div className="hub-kpi-head botv-kpi-head">
            <span className="hub-kpi-label"><Webhook size={13} /> {ui("通用 Webhook")}</span>
            <label className="botv-switch" title={ui("快捷启用通用 Webhook")}>
              <input
                type="checkbox"
                className="botv-checkbox"
                checked={webhookBot.enabled}
                onChange={(event) => updateWebhook({ enabled: event.target.checked })}
              />
              <span>{ui(webhookBot.enabled ? '已启用' : '未启用')}</span>
            </label>
          </div>
          <div className="hub-kpi-value botv-status-line">
            <span className={`hub-status-dot is-${webhookBot.enabled ? 'connected' : 'stopped'}`} aria-hidden="true" />
            <span>{ui(webhookBot.enabled ? '已启用' : '未启用')}</span>
          </div>
          <div className="botv-kpi-meta">
            {webhookError
              ? <span className="botv-inline-error" title={webhookError}>{webhookError}</span>
              : lastSentText(status?.genericWebhook.lastSentAt)}
          </div>
        </article>
      </section>

      {(statusError || notice) && (
        <div className="hub-notice-stack botv-notice-stack" aria-live="polite">
          {statusError && (
            <div className="botv-banner is-error" role="status">
              <AlertTriangle size={13} />
              <span>{ui('读取 Bot 状态失败：{0}', integrationDetail(ui, statusError))}</span>
            </div>
          )}
          {notice && (
            <div className={`botv-banner is-${notice.kind}`} role="status">
              {notice.kind === 'ok' ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
              <span>{notice.detail !== undefined
                ? ui(notice.text, integrationDetail(ui, notice.detail))
                : integrationDetail(ui, notice.text)}</span>
            </div>
          )}
        </div>
      )}

      <section className="hub-card botv-card">
        <div className="hub-card-head">
          <div className="hub-card-heading">
            <h2><MessageSquare size={15} /> {ui("Telegram 双向控制")}</h2>
            <p>{ui("在 Telegram 中下指令、查看进度并完成远程审批")}</p>
          </div>
          <span className={`botv-chip is-${telegramState}`}>
            <span className={`hub-status-dot is-${telegramState}`} aria-hidden="true" />
            {telegramText}
          </span>
        </div>

        <div className="botv-form-grid">
          <label className="botv-field">
            <span className="botv-field-label">{t('Bot 令牌', 'Bot token')}</span>
            <div className="hub-input-with-btn botv-input-with-btn">
              <input
                className="field-input"
                type={showToken ? 'text' : 'password'}
                value={telegramBot.botToken ?? ''}
                placeholder="123456789:AA..."
                spellCheck={false}
                onChange={(event) => updateTelegram({ botToken: event.target.value })}
              />
              <button
                type="button"
                className="botv-icon-toggle"
                title={tokenToggle}
                aria-label={tokenToggle}
                onClick={() => setShowToken((visible) => !visible)}
              >
                {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </label>

          <label className="botv-field">
            <span className="botv-field-label">{t('允许的聊天 ID（逗号分隔）', 'Allowed chat IDs (comma-separated)')}</span>
            <input
              className="field-input"
              value={allowedChatIdsText}
              placeholder="123456789, -1001234567890"
              spellCheck={false}
              onChange={(event) => {
                const text = event.target.value;
                setAllowedChatIdsText(text);
                updateTelegram({
                  allowedChatIds: text
                    .split(',')
                    .map((id) => id.trim())
                    .filter(Boolean),
                });
              }}
            />
          </label>

          <label className="botv-field">
            <span className="botv-field-label">{ui("默认工作区")}</span>
            <div className="hub-input-with-btn botv-input-with-btn">
              <input
                className="field-input"
                value={telegramBot.defaultWorkspace ?? ''}
                placeholder={workspacePath || ui('选择或输入默认工作区路径')}
                spellCheck={false}
                onChange={(event) => updateTelegram({ defaultWorkspace: event.target.value })}
              />
              <button
                type="button"
                className="hub-btn botv-pick-btn"
                onClick={() => void handlePickWorkspace()}
              >
                <FolderOpen size={12} />
                <span>{ui("选择目录")}</span>
              </button>
            </div>
            {!telegramBot.defaultWorkspace?.trim() && workspacePath && (
              <span className="botv-field-hint">{ui('留空时使用当前工作区：{0}', workspacePath)}</span>
            )}
          </label>

          <label className="botv-field">
            <span className="botv-field-label">{ui("默认执行引擎")}</span>
            <select
              className="field-input"
              value={telegramBot.defaultAgent ?? 'anti'}
              onChange={(event) => updateTelegram({ defaultAgent: event.target.value as AgentId })}
            >
              {AGENT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>

          <label className="botv-field">
            <span className="botv-field-label">{ui("默认审批策略")}</span>
            <select
              className="field-input"
              value={telegramBot.approvalMode ?? 'ai-auto'}
              onChange={(event) => updateTelegram({ approvalMode: event.target.value as ApprovalMode })}
            >
              {APPROVAL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {ui(option.value === 'ai-auto' ? 'AI 自动审核（推荐）' : option.label)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="hub-bot-cheatsheet">
          <div className="hub-bot-cheatsheet-head">
            <Terminal size={13} />
            <span>{ui("指令速查")}</span>
          </div>
          <div className="hub-bot-cheatsheet-list">
            {CHEATSHEET.map((item) => (
              <div className="hub-bot-cheatsheet-item" key={item.command}>
                <code>{ui(item.command)}</code>
                <span>{ui(item.description)}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="hub-card-actions botv-actions">
          <button
            type="button"
            className="hub-btn"
            disabled={controlsDisabled}
            onClick={() => void handleTestConnection('telegram')}
          >
            <Send size={12} />
            <span>{ui(busy === 'telegram' ? '测试中…' : '测试连接')}</span>
          </button>
        </div>
      </section>

      <div className="hub-card-grid">
        <section className="hub-card botv-push-card">
          <div className="hub-card-head">
            <div className="hub-card-heading">
              <h2><Bot size={15} /> {ui("飞书自定义机器人")}</h2>
              <p>{ui("通过群机器人推送任务与审批提醒")}</p>
            </div>
            <label className="botv-switch">
              <input
                type="checkbox"
                className="botv-checkbox"
                checked={feishuBot.enabled}
                onChange={(event) => updateFeishu({ enabled: event.target.checked })}
              />
              <span>{ui(feishuBot.enabled ? '已启用' : '未启用')}</span>
            </label>
          </div>

          <div className="botv-push-body">
            <label className="botv-field">
              <span className="botv-field-label">Webhook URL</span>
              <input
                className="field-input"
                value={feishuBot.webhookUrl ?? ''}
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                spellCheck={false}
                onChange={(event) => updateFeishu({ webhookUrl: event.target.value })}
              />
            </label>

            <label className="botv-field">
              <span className="botv-field-label">{ui("加签 Secret（可选）")}</span>
              <div className="hub-input-with-btn botv-input-with-btn">
                <input
                  className="field-input"
                  type={showSecret ? 'text' : 'password'}
                  value={feishuBot.secret ?? ''}
                  placeholder={ui("签名校验 Secret")}
                  spellCheck={false}
                  onChange={(event) => updateFeishu({ secret: event.target.value })}
                />
                <button
                  type="button"
                  className="botv-icon-toggle"
                  title={secretToggle}
                  aria-label={secretToggle}
                  onClick={() => setShowSecret((visible) => !visible)}
                >
                  {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </label>

            <div className="botv-notify-row" role="group" aria-label={ui("飞书通知事件")}>
              <label>
                <input
                  type="checkbox"
                  className="botv-checkbox"
                  checked={feishuBot.notifyOnComplete !== false}
                  onChange={(event) => updateFeishu({ notifyOnComplete: event.target.checked })}
                />
                <span>{ui("任务完成")}</span>
              </label>
              <label>
                <input
                  type="checkbox"
                  className="botv-checkbox"
                  checked={feishuBot.notifyOnApproval !== false}
                  onChange={(event) => updateFeishu({ notifyOnApproval: event.target.checked })}
                />
                <span>{ui("待审批提醒")}</span>
              </label>
              <label>
                <input
                  type="checkbox"
                  className="botv-checkbox"
                  checked={feishuBot.notifyOnSchedule !== false}
                  onChange={(event) => updateFeishu({ notifyOnSchedule: event.target.checked })}
                />
                <span>{ui("定时任务完成")}</span>
              </label>
            </div>

            <div className="hub-card-actions botv-actions">
              <button
                type="button"
                className="hub-btn"
                disabled={controlsDisabled}
                onClick={() => void handleTestConnection('feishu')}
              >
                <Send size={12} />
                <span>{ui(busy === 'feishu' ? '发送中…' : '测试推送')}</span>
              </button>
            </div>
          </div>
        </section>

          <section className="hub-card botv-push-card">
            <div className="hub-card-head">
              <div className="hub-card-heading">
                <h2><Webhook size={15} /> {t('通用 Webhook', 'Generic webhook')}</h2>
                <p>{t('将通知事件转发到任意 HTTP 端点', 'Forward notifications to an HTTP endpoint')}</p>
              </div>
              <label className="botv-switch">
                <input
                  type="checkbox"
                  className="botv-checkbox"
                  checked={webhookBot.enabled}
                  aria-label={t('启用通用 Webhook', 'Enable generic webhook')}
                  onChange={(event) => updateWebhook({ enabled: event.target.checked })}
                />
                <span>{webhookBot.enabled ? t('已启用', 'Enabled') : t('未启用', 'Disabled')}</span>
              </label>
            </div>

            <div className="botv-push-body">
              <label className="botv-field">
                <span className="botv-field-label">URL</span>
                <input
                  className="field-input"
                  value={webhookBot.url ?? ''}
                  placeholder="https://example.com/tape-hook"
                  spellCheck={false}
                  onChange={(event) => updateWebhook({ url: event.target.value })}
                />
              </label>

              <div className="botv-notify-row" role="group" aria-label={t('Webhook 通知事件', 'Webhook notification events')}>
                <label>
                  <input type="checkbox" className="botv-checkbox" checked={webhookBot.notifyOnComplete !== false}
                    onChange={(event) => updateWebhook({ notifyOnComplete: event.target.checked })} />
                  <span>{t('任务完成', 'Task completed')}</span>
                </label>
                <label>
                  <input type="checkbox" className="botv-checkbox" checked={webhookBot.notifyOnApproval !== false}
                    onChange={(event) => updateWebhook({ notifyOnApproval: event.target.checked })} />
                  <span>{t('待审批提醒', 'Approval requested')}</span>
                </label>
                <label>
                  <input type="checkbox" className="botv-checkbox" checked={webhookBot.notifyOnSchedule !== false}
                    onChange={(event) => updateWebhook({ notifyOnSchedule: event.target.checked })} />
                  <span>{t('定时任务完成', 'Scheduled task completed')}</span>
                </label>
              </div>

              <div className="hub-card-actions botv-actions">
                <button type="button" className="hub-btn" disabled={controlsDisabled}
                  onClick={() => void handleTestConnection('genericWebhook')}>
                  <Send size={12} />
                  <span>{busy === 'genericWebhook' ? t('发送中…', 'Sending…') : t('测试推送', 'Send test notification')}</span>
                </button>
              </div>
            </div>
          </section>
      </div>
    </div>
  );
}
