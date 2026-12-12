import { AGENT_IDS as AGENT_ORDER, AGENT_LABELS as ENGINE_LABEL } from '../../shared/agents';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  FileText,
  FolderOpen,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sunrise,
  Timer,
} from 'lucide-react';
import type {
  AgentId,
  ApprovalMode,
  ScheduledTask,
  ScheduledTaskInput,
  ScheduledTaskKind,
} from '../../shared/types';
import { AgentIcon } from './AgentIcon';

export interface AutomationsViewProps {
  workspacePath: string;
  recentWorkspaces: string[];
  minimizeToTray: boolean;
  prefillTemplate?: { name: string; cron: string; prompt: string; agent?: AgentId } | null;
  onConsumePrefill?: () => void;
  onOpenSession?: (sessionId: string, messageId?:string) => void;
  onEnableMinimizeToTray?: () => void;
  onNotify?: (message: string) => void;
}

interface ScheduleFormState {
  resetResult?: boolean;
  id?: string;
  name: string;
  kind: ScheduledTaskKind;
  cron: string;
  intervalMinutes: string;
  runAt: string;
  agent: AgentId;
  mode: 'direct' | 'lead';
  approvalMode: ApprovalMode;
  workspacePath: string;
  prompt: string;
  enabled: boolean;
  /** Preserved across edits even though the form does not expose a model picker. */
  model?: string;
}

interface AutomationPreset {
  id: string;
  name: string;
  hint: string;
  prompt: string;
  kind: ScheduledTaskKind;
  cron?: string;
  intervalMinutes?: number;
  agent: AgentId;
  icon: React.ReactNode;
}

type BusyAction = 'toggle' | 'run' | 'delete';





const APPROVAL_LABEL: Record<ApprovalMode, string> = {
  workspace: '工作区内自动执行',
  'ai-auto': 'AI 自动审核',
  ask: '按需报批',
  'read-only': '只读',
  'full-access': '按需报批（旧设置）',
  'trust-task': '按需报批',
};

const APPROVAL_OPTIONS: Array<{ value: ApprovalMode; label: string }> = [
  { value: 'workspace', label: '工作区内自动执行' },
  { value: 'ai-auto', label: 'AI 自动审核' },
  { value: 'ask', label: '按需报批' },
  { value: 'read-only', label: '只读' },
];



const PRESETS: AutomationPreset[] = [
  {
    id: 'weekday-morning',
    name: '工作日晨间巡检',
    hint: 'Cron · 0 9 * * 1-5',
    prompt:
      '对当前项目做一次晨间巡检：汇总昨日变更与未完成事项，检查构建、测试与类型检查状态，指出优先级最高的风险，并给出今天建议优先推进的工作。',
    kind: 'cron',
    cron: '0 9 * * 1-5',
    agent: 'anti',
    icon: <Sunrise size={16} />,
  },
  {
    id: 'weekly-security',
    name: '每周安全与依赖检查',
    hint: 'Cron · 0 10 * * 1',
    prompt:
      '检查项目依赖与已知安全漏洞：运行依赖安全审计，梳理过期依赖与升级风险，输出需要处理的问题清单、影响范围与建议的处理顺序。',
    kind: 'cron',
    cron: '0 10 * * 1',
    agent: 'codex',
    icon: <ShieldCheck size={16} />,
  },
  {
    id: 'daily-summary',
    name: '每日项目进度总结',
    hint: 'Cron · 0 18 * * *',
    prompt:
      '汇总今天的工作进展：已完成事项、进行中任务、遇到的阻塞与风险，并列出明天建议优先推进的事项。请按项目模块归类，保持简洁。',
    kind: 'cron',
    cron: '0 18 * * *',
    agent: 'dsh',
    icon: <FileText size={16} />,
  },
  {
    id: 'hourly-health',
    name: '每小时状态检查',
    hint: '固定间隔 · 每 60 分钟',
    prompt:
      '快速检查项目当前状态：最近一次构建与测试结果、未提交变更、正在运行的后台任务以及异常日志。仅在发现异常时展开说明，否则用一句话汇报正常。',
    kind: 'interval',
    intervalMinutes: 60,
    agent: 'dsh',
    icon: <Timer size={16} />,
  },
];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}



function toLocalDateTimeInput(ms: number): string {
  const date = new Date(Number.isFinite(ms) ? ms : Date.now() + 10 * 60_000);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function workspaceShortName(raw?: string): string {
  if (!raw) return '未标注工作区';
  const parts = raw.trim().replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : raw.trim();
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  const text = String(error);
  return text && text !== '[object Object]' ? text : '操作失败，请稍后重试。';
}

function createDefaultForm(workspace: string): ScheduleFormState {
  return {
    name: '',
    kind: 'cron',
    cron: '0 9 * * *',
    intervalMinutes: '60',
    runAt: toLocalDateTimeInput(Date.now() + 10 * 60_000),
    agent: 'anti',
    mode: 'direct',
    approvalMode: 'ai-auto',
    workspacePath: workspace,
    prompt: '',
    enabled: true,
  };
}

function formFromTask(task: ScheduledTask): ScheduleFormState {
  return {
    id: task.id,
    name: task.name,
    kind: task.kind,
    cron: task.cron ?? '0 9 * * *',
    intervalMinutes: String(task.intervalMinutes ?? 60),
    runAt: toLocalDateTimeInput(task.runAt ? Date.parse(task.runAt) : Date.now() + 10 * 60_000),
    agent: task.agent,
    mode: task.mode,
    approvalMode: task.approvalMode,
    workspacePath: task.workspacePath,
    prompt: task.prompt,
    enabled: task.enabled,
    model: task.model,
  };
}

function formFromPreset(preset: AutomationPreset, workspace: string): ScheduleFormState {
  const base = createDefaultForm(workspace);
  return {
    ...base,
    name: preset.name,
    kind: preset.kind,
    cron: preset.cron ?? base.cron,
    intervalMinutes:
      preset.intervalMinutes !== undefined ? String(preset.intervalMinutes) : base.intervalMinutes,
    prompt: preset.prompt,
    agent: preset.agent,
  };
}

function formFromPrefill(
  template: NonNullable<AutomationsViewProps['prefillTemplate']>,
  workspace: string,
): ScheduleFormState {
  const base = createDefaultForm(workspace);
  return {
    ...base,
    name: template.name,
    kind: 'cron',
    cron: template.cron,
    prompt: template.prompt,
    agent: template.agent ?? base.agent,
  };
}



function lastStatusLabel(status?: ScheduledTask['lastStatus']): string {
  if (status === 'running') return '运行中';
  if (status === 'completed') return '已完成';
  if (status === 'failed') return '失败';
  return '未运行';
}

import { useLayoutEffect } from 'react';
import { useLocale } from '../utils/locale';
import './AutomationsView.css';

const APPROVAL_EN: Record<ApprovalMode, string> = {
  workspace: 'Workspace access',
  'ai-auto': 'AI approval',
  ask: 'Ask when needed',
  'read-only': 'Read-only',
  'full-access': 'Ask when needed (legacy)',
  'trust-task': 'Ask when needed (legacy task trust)',
};
const STATUS_EN = { running: 'Running', completed: 'Completed', failed: 'Failed' };
const PRESET_EN: Record<string, { name: string; prompt: string }> = {
  'weekday-morning': {
    name: 'Weekday morning check',
    prompt: 'Summarize yesterday’s changes and open work. Check build, test and type-check status, identify the highest-priority risks and suggest what to work on today.',
  },
  'weekly-security': {
    name: 'Weekly dependency and security check',
    prompt: 'Audit project dependencies for known vulnerabilities and outdated versions. Summarize affected areas, upgrade risks and priorities for remediation.',
  },
  'daily-summary': {
    name: 'Daily project summary',
    prompt: 'Summarize completed work, work in progress, blockers and risks. List tomorrow’s priorities. Group the summary by project module and keep it brief.',
  },
  'hourly-health': {
    name: 'Hourly health check',
    prompt: 'Check the latest build and test results, uncommitted changes, running background tasks and unusual logs. Explain any issues or report normal status in one sentence.',
  },
};

type Copy = [zh: string, en: string];

export const AutomationsView: React.FC<AutomationsViewProps> = ({
  workspacePath, recentWorkspaces, minimizeToTray, prefillTemplate,
  onConsumePrefill, onOpenSession, onEnableMinimizeToTray, onNotify,
}) => {
  const { locale, t } = useLocale();
  const workspaces = recentWorkspaces.filter((path) => path.trim());
  const baseWorkspace = workspacePath.trim() || workspaces[0]?.trim() || '';
  const [schedules, setSchedules] = useState<ScheduledTask[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<{ id: string; action: BusyAction } | null>(null);
  const [actionError, setActionError] = useState<Copy | null>(null);
  const [notice, setNotice] = useState<Copy | null>(null);
  const [form, setForm] = useState<ScheduleFormState | null>(null);
  const [formError, setFormError] = useState<Copy | null>(null);
  const [saving, setSaving] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const handledPrefill = useRef<AutomationsViewProps['prefillTemplate']>(null);
  const loadSeq = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const focusHeading = useRef(false);

  const date = useMemo(() => new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short',
  }), [locale]);

  const dateTime = (raw: string) => {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? date.format(ms) : raw;
  };
  const approval = (value: ApprovalMode) => t(APPROVAL_LABEL[value], APPROVAL_EN[value]);
  const interval = (minutes: number) =>
    t(`每 ${minutes} 分钟`, `Every ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  const details = (error: unknown) => error == null || error === '' || String(error) === '[object Object]'
    ? ''
    : errorMessage(error);
  const failure = (zh: string, en: string, error?: unknown): Copy => {
    const detail = details(error);
    return detail ? [`${zh}：${detail}`, `${en}: ${detail}`] : [zh, en];
  };

  const loadSchedules = useCallback(async (silent = false) => {
    const seq = ++loadSeq.current;
    if (!silent) setRefreshing(true);
    try {
      const list = await window.agentHub.listSchedules();
      if (seq !== loadSeq.current) return;
      setSchedules(list);
      setLoadError(null);
    } catch (error) {
      if (seq === loadSeq.current) setLoadError(error instanceof Error ? error.message : String(error ?? ''));
    } finally {
      if (seq === loadSeq.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadSchedules();
    return window.agentHub.onEvent((event) => {
      if (event.type === 'schedule_updated') void loadSchedules(true);
    });
  }, [loadSchedules]);

  const showForm = useCallback((draft: ScheduleFormState) => {
    focusHeading.current = true;
    setFormError(null);
    setActionError(null);
    setForm(draft);
  }, []);

  useEffect(() => {
    if (!prefillTemplate) {
      handledPrefill.current = null;
    } else if (!saving && !browsing && handledPrefill.current !== prefillTemplate) {
      handledPrefill.current = prefillTemplate;
      showForm(formFromPrefill(prefillTemplate, baseWorkspace));
      onConsumePrefill?.();
    }
  }, [prefillTemplate, baseWorkspace, onConsumePrefill, saving, browsing, showForm]);

  useLayoutEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, [form]);

  useLayoutEffect(() => {
    errorRef.current?.focus();
  }, [formError]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const notify = (message: Copy) => {
    setNotice(message);
    onNotify?.(t(...message));
  };
  const returnToList = () => {
    focusHeading.current = true;
    setFormError(null);
    setForm(null);
  };
  const updateForm = (patch: Partial<ScheduleFormState>) => {
    setForm((current) => current && { ...current, ...patch });
    setFormError(null);
  };

  const handleAction = async (task: ScheduledTask, action: BusyAction, enabled = task.enabled) => {
    if (busy) return;
    setBusy({ id: task.id, action });
    setActionError(null);
    const name = task.name;
    const errors: Record<BusyAction, Copy> = {
      toggle: [`切换「${name}」失败`, `Could not change the status of “${name}”`],
      run: [`运行「${name}」失败`, `Could not run “${name}”`],
      delete: [`删除「${name}」失败`, `Could not delete “${name}”`],
    };
    try {
      if (action === 'toggle') {
        const updated = await window.agentHub.toggleSchedule(task.id, enabled);
        if (updated) setSchedules((current) => current?.map((item) => item.id === updated.id ? updated : item) ?? null);
        notify(enabled ? [`已启用「${name}」`, `Enabled “${name}”`] : [`已停用「${name}」`, `Paused “${name}”`]);
      } else if (action === 'run') {
        const result = await window.agentHub.runScheduleNow(task.id);
        if (!result.ok) {
          setActionError(failure(...errors.run, result.error));
          return;
        }
        notify([`已触发「${name}」`, `Started “${name}”`]);
      } else {
        const result = await window.agentHub.deleteSchedule(task.id);
        if (!result.ok) {
          setActionError(errors.delete);
          return;
        }
        setSchedules((current) => current?.filter((item) => item.id !== task.id) ?? null);
        notify([`已删除「${name}」`, `Deleted “${name}”`]);
      }
      await loadSchedules(true);
    } catch (error) {
      setActionError(failure(...errors[action], error));
    } finally {
      setBusy(null);
    }
  };

  const browseWorkspace = async () => {
    if (!form || browsing || saving) return;
    setBrowsing(true);
    setFormError(null);
    try {
      const path = await window.agentHub.pickDirectory({
        title: t('选择工作区', 'Choose a workspace'),
        defaultPath: form.workspacePath.trim() || baseWorkspace || undefined,
      });
      if (path) updateForm({ workspacePath: path });
    } catch (error) {
      setFormError(failure('选择目录失败', 'Could not choose a folder', error));
    } finally {
      setBrowsing(false);
    }
  };

  const originalRunAt = form?.id ? schedules?.find((task) => task.id === form.id && task.kind === 'once')?.runAt : undefined;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form || saving || browsing) return;
    const prompt = form.prompt.trim();
    const path = form.workspacePath.trim() || baseWorkspace;
    if (!prompt) return setFormError(['请填写任务提示词。', 'Enter a task prompt.']);
    if (!path) return setFormError(['请选择或填写工作区路径。', 'Choose or enter a workspace path.']);
    const timing = readScheduleTiming(form, originalRunAt);
    if (!timing) return setFormError(form.kind === 'interval'
      ? ['请输入有效的间隔（至少 1 分钟）。', 'Enter a valid interval of at least one minute.']
      : ['请选择有效的运行日期、时间或频率。', 'Choose a valid run date, time, or frequency.']);
    const input: ScheduledTaskInput = {
      id: form.id, name: form.name.trim(), enabled: form.enabled,
      agent: form.agent, mode: form.mode, approvalMode: form.approvalMode,
      workspacePath: path, prompt, model: form.model,
      ...(form.resetResult ? {sessionId:''} : {}),
      ...timing,
    };
    setSaving(true);
    setFormError(null);
    try {
      const saved = await window.agentHub.saveSchedule(input);
      setLoadError(null);
      setSchedules((current) => current?.some((item) => item.id === saved.id)
        ? current.map((item) => item.id === saved.id ? saved : item)
        : [...(current ?? []), saved]);
      returnToList();
      notify(form.id
        ? [`已更新「${saved.name}」`, `Updated “${saved.name}”`]
        : [`已创建「${saved.name}」`, `Created “${saved.name}”`]);
      await loadSchedules(true);
    } catch (error) {
      setFormError(failure('保存失败', 'Could not save the schedule', error));
    } finally {
      setSaving(false);
    }
  };

  const enabledCount = schedules?.filter((task) => task.enabled).length ?? 0;

  return (
    <div className="hub-view auto-view" ref={scrollRef} tabIndex={0} role="region"
      aria-labelledby="auto-title" lang={locale}>
      <header className="auto-row auto-header">
        <h1 id="auto-title" ref={headingRef} tabIndex={-1}>
          {form ? form.id ? t('编辑计划', 'Edit schedule') : t('新建计划', 'New schedule') : t('定时计划', 'Automations')}
        </h1>
        {form ? (
          <button className="hub-btn hub-btn--ghost" type="button" disabled={saving || browsing} onClick={returnToList}>
            {t('返回列表', 'Back to schedules')}
          </button>
        ) : (
          <div className="auto-row">
            <button className="hub-btn hub-btn--ghost" type="button" disabled={refreshing} onClick={() => void loadSchedules()}>
              <RefreshCw size={14} aria-hidden="true" className={refreshing ? 'spin' : undefined} />
              {t('刷新', 'Refresh')}
            </button>
            <button className="hub-btn hub-btn--primary" type="button" onClick={() => showForm(createDefaultForm(baseWorkspace))}>
              <Plus size={14} aria-hidden="true" />{t('新建计划', 'New schedule')}
            </button>
          </div>
        )}
      </header>

      {form ? (
        <form className="hub-form-panel" aria-labelledby="auto-title" noValidate
          aria-busy={saving} onSubmit={(event) => void handleSubmit(event)}>
          {formError && <div className="auto-feedback auto-error" role="alert" ref={errorRef} tabIndex={-1}>{t(...formError)}</div>}
          <fieldset className="auto-fields" disabled={saving || browsing}>
            <label>{t('任务名称', 'Task name')}
              <input className="hub-input" value={form.name} onChange={(e) => updateForm({ name: e.target.value })} />
            </label>
            <ScheduleRepeatFields value={form} originalRunAt={originalRunAt} onChange={updateForm} />
            <label>{t('执行引擎', 'Engine')}
              <select className="hub-select" value={form.agent} onChange={(e) => updateForm({ agent: e.target.value as AgentId })}>
                {AGENT_ORDER.map((agent) => <option key={agent} value={agent}>{ENGINE_LABEL[agent]}</option>)}
              </select>
            </label>
            <label>{t('运行模式', 'Run mode')}
              <select className="hub-select" value={form.mode} onChange={(e) => updateForm({ mode: e.target.value as ScheduleFormState['mode'] })}>
                <option value="direct">{t('直聊', 'Direct')}</option><option value="lead">{t('统筹', 'Lead')}</option>
              </select>
            </label>
            <label>{t('审批策略', 'Approval policy')}
              <select className="hub-select" value={form.approvalMode}
                onChange={(e) => updateForm({ approvalMode: e.target.value as ApprovalMode })}>
                {APPROVAL_OPTIONS.map(({ value }) => <option key={value} value={value}>{approval(value)}</option>)}
                {!APPROVAL_OPTIONS.some(({ value }) => value === form.approvalMode) &&
                  <option value={form.approvalMode}>{approval(form.approvalMode)}</option>}
              </select>
            </label>
            <div className="auto-wide auto-fields-group">
              <label>{t('工作区路径', 'Workspace path')}
                <input className="hub-input" value={form.workspacePath} placeholder={baseWorkspace}
                  spellCheck={false} onChange={(e) => updateForm({ workspacePath: e.target.value })} />
              </label>
              <div className="auto-row">
                <button className="hub-btn hub-btn--ghost" type="button" onClick={() => void browseWorkspace()}>
                  <FolderOpen size={14} aria-hidden="true" />{t('浏览目录', 'Browse folders')}
                </button>
                {workspaces.length > 0 && <select className="hub-select auto-recent" value=""
                  aria-label={t('最近工作区', 'Recent workspaces')} onChange={(e) => updateForm({ workspacePath: e.target.value })}>
                  <option value="" disabled>{t('选择最近工作区…', 'Choose a recent workspace…')}</option>
                  {workspaces.map((path) => <option key={path} value={path}>{path}</option>)}
                </select>}
              </div>
            </div>
            {form.id && <label className="auto-wide"><input type="checkbox" checked={!!form.resetResult}
              onChange={e=>updateForm({resetResult:e.target.checked})}/> {t('下次运行时新建结果对话','Start a new results chat next time')}</label>}
            <label className="auto-wide">{t('任务提示词', 'Task prompt')}
              <textarea className="hub-textarea" rows={4} value={form.prompt} onChange={(e) => updateForm({ prompt: e.target.value })} />
            </label>
          </fieldset>
          <div className="auto-row auto-save">
            <button type="button" className="hub-btn hub-btn--ghost" disabled={saving || browsing} onClick={returnToList}>{t('取消', 'Cancel')}</button>
            <button type="submit" className="hub-btn hub-btn--primary" disabled={saving || browsing}>
              <Check size={14} aria-hidden="true" />{saving ? t('保存中…', 'Saving…') : t('保存计划', 'Save schedule')}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="auto-row auto-meta">
            {schedules && <span>{t(
              `已启用 ${enabledCount} / ${schedules.length}`,
              `${enabledCount} of ${schedules.length} enabled`,
            )}</span>}
            <span>{minimizeToTray ? t('关闭窗口后仍在托盘运行', 'Keeps running in the tray when closed')
              : t('关闭窗口将退出应用', 'Closing the window quits the app')}</span>
            {!minimizeToTray && onEnableMinimizeToTray && <button type="button" className="hub-btn hub-btn--ghost"
              onClick={onEnableMinimizeToTray}>{t('开启托盘常驻', 'Enable tray mode')}</button>}
          </div>
          <details open={templatesOpen} onToggle={(e) => setTemplatesOpen(e.currentTarget.open)}>
            <summary>{t('快捷模板', 'Templates')}</summary>
            <div className="auto-row auto-templates">
              {PRESETS.map((preset) => {
                const en = PRESET_EN[preset.id];
                return <button key={preset.id} className="hub-btn hub-btn--ghost" type="button" onClick={() => showForm(
                  formFromPreset({ ...preset, name: t(preset.name, en.name), prompt: t(preset.prompt, en.prompt) }, baseWorkspace),
                )}>{preset.icon}{t(preset.name, en.name)}</button>;
              })}
            </div>
          </details>
          {notice && <div className="auto-feedback" role="status">{t(...notice)}</div>}
          {actionError && <div className="auto-row auto-feedback auto-error" role="alert">
            <span>{t(...actionError)}</span>
            <button type="button" className="hub-btn hub-btn--ghost" onClick={() => setActionError(null)}>{t('关闭提示', 'Dismiss')}</button>
          </div>}
          {loadError !== null && <div className="auto-row auto-feedback auto-error" role="alert">
            <span>{t(...failure('读取计划失败', 'Could not load schedules', loadError))}</span>
            <button type="button" className="hub-btn hub-btn--ghost" disabled={refreshing} onClick={() => void loadSchedules()}>{t('重试', 'Retry')}</button>
          </div>}
          {!schedules && loadError === null && <p role="status">{t('正在读取计划…', 'Loading schedules…')}</p>}
          {schedules?.length === 0 && <p>{t('还没有定时计划。', 'No schedules yet.')}</p>}
          {schedules?.map((task) => {
            const plan = task.kind === 'interval' ? interval(task.intervalMinutes ?? 60)
              : task.kind === 'once' ? `${t('单次运行', 'One time')}${task.runAt ? ` · ${dateTime(task.runAt)}` : ''}`
              : describeCalendarCron(task.cron ?? '', t);
            const next = !task.enabled ? t('已停用', 'Paused') : task.nextRunAt
              ? dateTime(task.nextRunAt) : t('暂无安排', 'Unscheduled');
            const status = t(lastStatusLabel(task.lastStatus), task.lastStatus ? STATUS_EN[task.lastStatus] : 'Never run');
            const switchName = task.enabled ? t(`停用「${task.name}」`, `Pause “${task.name}”`) : t(`启用「${task.name}」`, `Enable “${task.name}”`);
            return (
              <article className="auto-plan" key={task.id} aria-busy={busy?.id === task.id}>
                <div className="auto-row auto-header">
                  <h2>{task.name}</h2>
                  <label className="auto-switch" title={switchName}>
                    <input type="checkbox" checked={task.enabled} disabled={busy !== null} aria-label={switchName}
                      onChange={(e) => void handleAction(task, 'toggle', e.target.checked)} />
                    <span className="auto-switch-track" aria-hidden="true"><span className="auto-switch-thumb" /></span>
                  </label>
                </div>
                <div className="auto-row auto-meta">
                  <span>{plan}</span>
                  <span><AgentIcon agent={task.agent} size={14} /> {ENGINE_LABEL[task.agent]}</span>
                  <span title={task.workspacePath}>{task.workspacePath
                    ? workspaceShortName(task.workspacePath) : t('未标注工作区', 'No workspace')}</span>
                </div>
                <div className="auto-row">
                  <span>{t('下次运行', 'Next run')} · {next}</span>
                  <span className={task.lastStatus === 'failed' ? 'auto-error' : 'auto-meta'}
                    title={task.lastRunAt ? `${t('上次运行', 'Last run')} · ${dateTime(task.lastRunAt)}` : undefined}>{status}</span>
                </div>
                {!!task.history?.length && <details className="run-history"><summary>{t('运行记录','Run history')} · {task.history.length}</summary>
                  {task.history.map((run,i)=><div className="auto-row" key={run.startedAt+i}>
                    <time>{new Date(run.startedAt).toLocaleString()}</time>
                    <span className={run.status==='failed'?'auto-error':''}>{t(lastStatusLabel(run.status),STATUS_EN[run.status])}</span>
                    {run.error && <span className="auto-error">{run.error}</span>}
                    {run.sessionId && onOpenSession && <button type="button" className="auto-action" onClick={()=>onOpenSession(run.sessionId!,run.messageId)}>{t('查看结果','View result')}</button>}
                  </div>)}
                </details>}
                {task.lastError && <div className="auto-error">{task.lastError}</div>}
                <div className="auto-row">
                  <button className="auto-action auto-action--run" type="button" disabled={busy !== null || task.lastStatus==='running'}
                    onClick={() => void handleAction(task, 'run')}>{t('立即运行', 'Run now')}</button>
                  {task.sessionId && onOpenSession && <button className="auto-action" type="button"
                    onClick={() => onOpenSession(task.sessionId!,task.history?.[0]?.messageId)}>{t('最近结果', 'Latest result')}</button>}
                  <button className="auto-action" type="button" disabled={busy !== null}
                    onClick={() => showForm(formFromTask(task))}>{t('编辑', 'Edit')}</button>
                  <button className="auto-action auto-action--danger" type="button" disabled={busy !== null}
                    onClick={() => void handleAction(task, 'delete')}>{t('删除', 'Delete')}</button>
                </div>
              </article>
            );
          })}
        </>
      )}
    </div>
  );
};

import { readScheduleTiming } from '../../shared/schedule-recurrence';
import { describeCalendarCron, ScheduleRepeatFields } from './ScheduleRepeatFields';

export default AutomationsView;
