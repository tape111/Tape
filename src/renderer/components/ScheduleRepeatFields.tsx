import { useEffect, useMemo, useState } from 'react';
import {
  decodeCalendarCron,
  encodeCalendarCron,
  previewSchedule,
  readScheduleTiming,
} from '../../shared/schedule-recurrence';
import type { CalendarRepeat, ScheduleTimingDraft } from '../../shared/schedule-recurrence';
import { useLocale } from '../utils/locale';

type Translate = (zh: string, en: string) => string;
type RepeatMode = CalendarRepeat['mode'] | 'once' | 'interval' | 'legacy';

const LABELS: Record<RepeatMode, [string, string]> = {
  once: ['仅一次', 'One time'],
  daily: ['每天', 'Daily'],
  weekly: ['每周', 'Weekly'],
  monthly: ['每月', 'Monthly'],
  interval: ['固定间隔', 'Fixed interval'],
  legacy: ['原有自定义规则', 'Existing custom rule'],
};
const MODES = ['once', 'daily', 'weekly', 'monthly', 'interval'] as const;
const DAYS: [string, string][] = [
  ['周日', 'Sun'], ['周一', 'Mon'], ['周二', 'Tue'], ['周三', 'Wed'],
  ['周四', 'Thu'], ['周五', 'Fri'], ['周六', 'Sat'],
];
const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => index + 1);

export function describeCalendarCron(cron: string, t: Translate): string {
  const repeat = decodeCalendarCron(cron);
  if (!repeat) return t(...LABELS.legacy);
  const detail = repeat.mode === 'weekly' ? `${repeat.weekdays.map((day) => t(...DAYS[day])).join(t('、', ', '))} · `
    : repeat.mode === 'monthly' ? `${t(`${repeat.day} 日`, `Day ${repeat.day}`)} · ` : '';
  return `${t(...LABELS[repeat.mode])} · ${detail}${repeat.time}`;
}

interface Props {
  value: ScheduleTimingDraft & { enabled: boolean };
  originalRunAt?: string;
  onChange: (patch: Partial<ScheduleTimingDraft>) => void;
}

export function ScheduleRepeatFields({ value, originalRunAt, onChange }: Props) {
  const { kind, cron, intervalMinutes, runAt, enabled } = value;
  const { locale, t } = useLocale();
  const repeat = useMemo(() => decodeCalendarCron(cron), [cron]);
  const mode = kind === 'cron' ? repeat?.mode ?? 'legacy' : kind;
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [enabled]);
  const preview = useMemo(() => {
    const now = new Date(Math.max(clock, Date.now()));
    const next = enabled ? previewSchedule(readScheduleTiming({ kind, cron, intervalMinutes, runAt }, originalRunAt), now) : undefined;
    return { next, overdue: kind === 'once' && next !== undefined && Date.parse(next) <= now.getTime() };
  }, [clock, cron, enabled, intervalMinutes, kind, originalRunAt, runAt]);
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale]);

  const setCalendar = (next: CalendarRepeat) => {
    const expression = encodeCalendarCron(next);
    if (expression !== undefined) onChange({ kind: 'cron', cron: expression });
  };
  const setMode = (next: RepeatMode) => {
    if (next === 'once' || next === 'interval') return onChange({ kind: next });
    if (next === 'legacy') return onChange({ kind: 'cron' });
    const time = repeat?.time ?? '09:00';
    if (next === 'daily') setCalendar({ mode: next, time });
    else if (next === 'weekly') setCalendar({ mode: next, time, weekdays: [1] });
    else setCalendar({ mode: next, time, day: 1 });
  };

  return (
    <div className="auto-wide auto-fields-group auto-repeat">
      <div className="auto-fields">
        <label>{t('重复频率', 'Repeat frequency')}
          <select className="hub-select" value={mode} onChange={(event) => setMode(event.target.value as RepeatMode)}>
            {MODES.map((option) => <option key={option} value={option}>{t(...LABELS[option])}</option>)}
            {!repeat && <option value="legacy">{t(...LABELS.legacy)}</option>}
          </select>
        </label>
        {mode === 'once' && <label>{t('运行日期和时间（本地）', 'Run date and time (local)')}
          <input className="hub-input" type="datetime-local" value={runAt} onChange={(event) => onChange({ runAt: event.target.value })} />
        </label>}
        {mode === 'interval' && <label>{t('间隔（分钟）', 'Interval (minutes)')}
          <input className="hub-input" type="number" min={1} value={intervalMinutes} onChange={(event) => onChange({ intervalMinutes: event.target.value })} />
        </label>}
        {kind === 'cron' && repeat && <label>{t('运行时间（本地）', 'Run time (local)')}
          <input className="hub-input" type="time" value={repeat.time} onChange={(event) => setCalendar({ ...repeat, time: event.target.value })} />
        </label>}
        {kind === 'cron' && repeat?.mode === 'monthly' && <label>{t('每月日期', 'Day of the month')}
          <select className="hub-select" value={repeat.day} onChange={(event) => setCalendar({ ...repeat, day: Number(event.target.value) })}>
            {MONTH_DAYS.map((day) => <option key={day} value={day}>{day}</option>)}
          </select>
        </label>}
      </div>
      {kind === 'cron' && repeat?.mode === 'weekly' && <div className="auto-row" role="group" aria-label={t('运行星期（至少选一天）', 'Run on (choose at least one day)')}>
        {DAYS.map((label, day) => {
          const selected = repeat.weekdays.includes(day);
          const last = selected && repeat.weekdays.length === 1;
          return <button key={day} className="hub-btn hub-btn--ghost" type="button" aria-pressed={selected} aria-disabled={last}
            onClick={() => {
              if (!last) setCalendar({ ...repeat, weekdays: selected ? repeat.weekdays.filter((item) => item !== day) : [...repeat.weekdays, day] });
            }}>{t(...label)}</button>;
        })}
      </div>}
      {kind === 'cron' && repeat?.mode === 'monthly' && repeat.day > 28 && <p className="auto-meta">
        {t('没有这一天的月份会跳过。', 'Months without this day are skipped.')}
      </p>}
      {mode === 'legacy' && <p className="auto-meta">{t(
        '修改其他字段会保留原频率。选择并保存另一种频率才会替换此规则。',
        'Editing other fields keeps this rule. Save a different frequency to replace it.',
      )}</p>}
      <p className="auto-meta" role="status">
        {t('保存后下次运行（本地）', 'Next run after saving (local)')} · {!enabled ? t('已停用', 'Paused')
          : preview.overdue ? t('已到期，等待下次调度检查', 'Due at the next scheduler check')
          : preview.next ? date.format(Date.parse(preview.next)) : t('暂无安排', 'Unscheduled')}
      </p>
    </div>
  );
}
