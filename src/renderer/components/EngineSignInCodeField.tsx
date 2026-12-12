import { useState } from 'react';
import { useLocale } from '../utils/locale';

export function EngineSignInCodeField({ onSubmit }: { onSubmit: (value: string) => Promise<void> }) {
  const { t } = useLocale();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit() {
    const code = value.trim();
    if (!code || busy) return;
    setBusy(true);
    setFailed(false);
    setValue('');
    try { await onSubmit(code); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <div className="engine-sign-in-code">
    <p>{t('在浏览器完成 Google 授权，再把返回的授权码粘贴到这里。', 'Authorize in your browser, then paste the Google authorization code here.')}</p>
    <div className="engine-sign-in-code-input">
      <input className="field-input" type="password" autoComplete="off" spellCheck={false} maxLength={8192}
        placeholder={t('Google 授权码', 'Google authorization code')} aria-label={t('Google 授权码', 'Google authorization code')}
        value={value} disabled={busy} onChange={(event) => { setValue(event.target.value); setFailed(false); }}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
      <button type="button" className="pill-btn" disabled={!value.trim() || busy} onClick={() => void submit()}>
        {busy ? t('验证中…', 'Verifying…') : t('确认登录', 'Confirm sign-in')}
      </button>
    </div>
    {failed && <p role="alert">{t('未完成授权。请核对授权码，必要时重新打开登录。', 'Authorization did not finish. Check the code or reopen sign-in.')}</p>}
  </div>;
}
