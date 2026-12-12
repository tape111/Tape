import { ArrowUpRight, ChevronRight, FilePenLine, Globe, Image as ImageIcon } from 'lucide-react';
import type { ChatMessage } from '../../shared/types';
import { useLocale } from '../utils/locale';
import { collectTurnFiles, fileName } from '../utils/turn-files';

export function TurnFiles({ message, text, workspacePath, onPreview, onExternal, onReview }: {
  message: ChatMessage;
  text: string;
  workspacePath?: string;
  onPreview?: (path: string) => void;
  onExternal?: (path: string, mode: 'open' | 'reveal' | 'browser') => void;
  onReview?: (path?: string) => void;
}) {
  const { t } = useLocale();
  const { artifacts, edits } = collectTurnFiles(message, text, workspacePath);
  if (!artifacts.length && !edits.length) return null;
  return (
    <div className="turn-files">
      {artifacts.length > 0 && <section aria-label={t('可预览产物', 'Previewable outputs')} className="turn-artifacts">
        {artifacts.map((file) => {
          const Icon = file.kind === 'image' ? ImageIcon : Globe;
          const preview = file.remote ? onExternal : onPreview;
          return <button key={file.target} type="button" className="turn-artifact-card" data-kind={file.kind}
            title={file.target} disabled={!preview}
            onClick={() => file.remote ? onExternal?.(file.target, 'browser') : onPreview?.(file.target)}>
            <Icon size={19} aria-hidden="true" className="turn-artifact-icon" />
            <span className="turn-artifact-copy">
              <strong>{file.name}</strong>
              <span>{file.kind === 'image'
                ? t('图片', 'Image')
                : file.remote ? t('在线网站', 'Live website') : t('网页预览', 'Web preview')}</span>
            </span>
            <ArrowUpRight size={15} aria-hidden="true" />
          </button>;
        })}
      </section>}
      {edits.length > 0 && <details className="turn-edits">
        <summary><FilePenLine size={15} aria-hidden="true" />
          <strong>{t(`已编辑 ${edits.length} 个文件`, `${edits.length} ${edits.length === 1 ? 'file' : 'files'} edited`)}</strong>
          <ChevronRight size={14} aria-hidden="true" className="turn-edits-chevron" />
        </summary>
        <ul>
          {edits.map(({ path, created }) => <li key={path}>
            <span className="turn-edit-path" title={path}>{fileName(path)}<small>{path}</small></span>
            {created && <small className="turn-edit-created">{t('新增', 'New')}</small>}
            {onReview && <button type="button" onClick={() => onReview(path)} aria-label={t(`查看 ${path} 的改动`, `Review changes to ${path}`)}>
              {t('查看改动', 'Review')}
            </button>}
          </li>)}
        </ul>
      </details>}
    </div>
  );
}
