import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Download, FolderOpen, Radio, X } from 'lucide-react';
import type { AgentId, AppConfig, HealthProbeResult } from '../../shared/types';
import { useLocale } from '../utils/locale';
import { useOverlayLayer } from '../utils/overlay-stack';
import { PlatformSetup } from './PlatformSetup';
import { TapeLogo } from './TapeLogo';
import './GettingStarted.css';

type Props = {
  defaultWorkspace: string;
  activeWorkspace?: string;
  onDetect: () => Promise<AppConfig>;
  onProbe: (agent: AgentId, check?: 'account') => Promise<HealthProbeResult>;
  onPickWorkspace: () => Promise<string | null>;
  onClose: () => void;
  onFinish: (workspace: string, importedId?: string, defer?: boolean) => Promise<void>;
};

export function GettingStarted({ defaultWorkspace, activeWorkspace, onDetect, onProbe, onPickWorkspace, onClose, onFinish }: Props) {
  const { t } = useLocale();
  const [step, setStep] = useState(0);
  const [workspace, setWorkspace] = useState(activeWorkspace ?? defaultWorkspace);
  const [importedId, setImportedId] = useState<string>();
  const [platformBusy, setPlatformBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const busy = pending || platformBusy;
  const steps = [
    { label: t('工作区', 'Workspace'), icon: FolderOpen },
    { label: t('连接引擎', 'Connect engines'), icon: Radio },
    { label: t('导入对话', 'Import chats'), icon: Download },
  ];

  useOverlayLayer(true, 120, () => { if (!busy) onClose(); }, dialog);

  async function apply(action: () => Promise<void>) {
    setPending(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setPending(false); }
  }

  return <div className="guide-backdrop">
    <div className="guide-dialog" role="dialog" aria-modal="true" aria-labelledby="guide-title" ref={dialog} tabIndex={-1}>
      <header className="guide-head">
        <TapeLogo size={24} />
        <h2 id="guide-title">{t('开始使用 Tape', 'Get started with Tape')}</h2>
        <button className="chrome-icon-btn" type="button" disabled={busy}
          aria-label={t('关闭新手引导', 'Close setup guide')} onClick={onClose}><X size={17} /></button>
      </header>
      <ol className="guide-steps" aria-label={t('接入步骤', 'Setup steps')}>
        {steps.map(({ label, icon: Icon }, index) => <li key={label} aria-current={step === index ? 'step' : undefined}>
          <Icon size={17} aria-hidden="true" />{label}
        </li>)}
      </ol>
      <div className="guide-content">
        {step === 0 && <section aria-labelledby="guide-workspace">
          <h3 id="guide-workspace">{t('选择工作区', 'Choose a workspace')}</h3>
          <p>{t('选择要打开的项目文件夹。Tape 在这个目录中读取文件、应用修改和运行项目命令。',
            'Choose a project folder. Tape reads files, applies edits, and runs project commands in this folder.')}</p>
          <div className="guide-folder">
            <span title={workspace}>{workspace || t('尚未选择文件夹', 'No folder selected')}</span>
            <button type="button" className="pill-btn" disabled={busy} onClick={() => void apply(async () => {
              const selected = await onPickWorkspace();
              if (selected && selected !== workspace) { setWorkspace(selected); setImportedId(undefined); }
            })}>{t('选择文件夹', 'Choose folder')}</button>
          </div>
        </section>}
        <section hidden={step === 0} aria-labelledby="guide-platforms">
          <h3 id="guide-platforms">{step === 1 ? t('检测本机引擎', 'Detect local engines') : t('复制已有对话', 'Copy existing chats')}</h3>
          <p>{step === 1 ? t('新安装默认沿用本机账号，可能共用客户端历史。可在设置的「引擎与账户」中为每个引擎选择独立环境。',
            'New installs use local accounts and may share client history. Choose an isolated profile for each engine in Settings under Engines & accounts.')
            : t('查找其他客户端的对话并选择要复制的条目。也可以直接开始新会话。',
              'Find chats from other clients and choose which ones to copy. You can also start a new chat.')}</p>
          <PlatformSetup key={workspace} workspace={workspace} detect={onDetect} probe={onProbe} onImported={setImportedId}
            section={step === 2 ? 'history' : 'platforms'} onBusyChange={setPlatformBusy} />
        </section>
      </div>
      <footer className="guide-footer">
        <span role={error ? 'alert' : 'status'}>{error}</span>
        {step > 0 && <button type="button" className="pill-btn" disabled={busy} onClick={() => { setError(''); setStep(step - 1); }}>
          <ArrowLeft size={14} />{t('上一步', 'Back')}
        </button>}
        <button type="button" className="pill-btn" disabled={busy} onClick={() => {
          if (workspace && (workspace !== (activeWorkspace ?? defaultWorkspace) || importedId)) {
            void apply(() => onFinish(workspace, importedId, true));
          } else onClose();
        }}>{t('稍后设置', 'Set up later')}</button>
        <button type="button" className="primary-btn" disabled={busy || !workspace} onClick={() => {
          if (step < 2) { setError(''); setStep(step + 1); return; }
          void apply(() => onFinish(workspace, importedId));
        }}>
          {step < 2 ? t('继续', 'Continue') : importedId ? t('打开导入的对话', 'Open imported chat') : t('开始新会话', 'Start a chat')}
          <ArrowRight size={14} />
        </button>
      </footer>
    </div>
  </div>;
}
