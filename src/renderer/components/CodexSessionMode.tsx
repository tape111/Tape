import { useId } from 'react';
import type { CodexLocalSessionMode } from '../../shared/types';
import { useLocale } from '../utils/locale';
import './CodexSessionMode.css';

interface Props {
  value?: CodexLocalSessionMode;
  changed: boolean;
  disabled?: boolean;
  onChange: (mode: CodexLocalSessionMode) => void;
}

export function CodexSessionMode({ value, changed, disabled, onChange }: Props) {
  const { t } = useLocale();
  const name = useId();
  const choices = [
    {
      mode: 'resume',
      title: t('主线程续接', 'Resume main thread'),
      detail: t('直聊和统筹主控可续接原生上下文，主线程可能出现在 Codex 历史中。',
        'Direct chats and the Lead can keep native context. Main threads may appear in Codex history.'),
    },
    {
      mode: 'ephemeral',
      title: t('全部临时', 'Temporary only'),
      detail: t('每轮新开临时线程，不新增 Codex 会话记录。续聊时由 Tape 补充有限的上下文。',
        'Each turn uses a temporary thread with no new Codex chat history. Tape supplies limited context.'),
    },
  ] as const;

  return <fieldset className="codex-session-mode" disabled={disabled}>
    <legend>{t('Codex 会话模式', 'Codex session mode')}</legend>
    <div className="codex-session-choices">
      {choices.map(({ mode, title, detail }) => <label key={mode}>
        <input type="radio" name={name} value={mode} checked={(value ?? 'ephemeral') === mode}
          aria-labelledby={name + mode} aria-describedby={name + mode + '-detail'} onChange={() => onChange(mode)} />
        <span id={name + mode}>{title}</span>
        <small id={name + mode + '-detail'}>{detail}</small>
      </label>)}
    </div>
    <small>{t('两种模式都保留 Tape 对话。协作成员使用临时线程，Tape 不读写 Codex 长期记忆。',
      'Both modes keep Tape chats. Collaborators use temporary threads. Tape neither reads nor writes Codex memory.')}</small>
    {changed && <small role="status">
      {t('请先结束任务、审批和登录流程。保存后将断开旧线程，保留两边的历史记录。',
        'Finish active tasks, approvals and sign-ins first. Saving detaches old threads and keeps both histories.')}
      {value === 'resume' && <span>{t('续聊时，部分临时对话内容可能进入新的 Codex 主线程。若不想接续旧对话，请新建 Tape 会话。',
        'Continuing a chat may carry past temporary messages into a new Codex thread. Start a new Tape chat to avoid this handoff.')}</span>}
    </small>}
  </fieldset>;
}
