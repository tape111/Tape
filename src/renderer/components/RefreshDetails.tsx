import { useEffect, useState } from 'react';
import type { EngineStatusSnapshot, RefreshInfo } from '../../shared/types';
import { countdown } from '../../shared/quota-display';
import { useLocale } from '../utils/locale';

export function ResetClock({ at, short = false }: { at: string; short?: boolean }) {
  const { t } = useLocale();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const ms = Date.parse(at) - Date.now();
    if (!(ms > 0)) return;
    const tick = setTimeout(() => setNow(Date.now()), Math.min(ms + 5, ms <= 60000 || !short && ms < 3600000 ? 1000 : 30000));
    return () => clearTimeout(tick);
  }, [at, now, short]);
  return <>{countdown(at, now, short) || t('待刷新', 'Due')}</>;
}

export function RefreshDetails({ engine }: { engine: EngineStatusSnapshot }) {
  const { t, locale } = useLocale();
  const stamp = (value?: string) => value && Number.isFinite(Date.parse(value)) ?
    new Date(value).toLocaleString(locale === 'en-US' ? 'en-GB' : 'zh-CN', {
      month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false
    }) : '';
  const row = (name: string, data?: RefreshInfo) => {
    const sources = {
      native: t('客户端', 'Client'), api: 'API', history: t('历史记录', 'History'),
      builtin: t('内置列表', 'Built-in'), cache: t('本地缓存', 'Local cache'),
      unavailable: t('未获取', 'Unavailable'), unsupported: t('无统一额度接口', 'No shared quota API')
    };
    const reason = data?.issue === 'credentials' ? t('需要有效密钥','Valid key required')
      : data?.issue === 'offline' ? t('查询失败','Check failed')
      : data?.issue === 'unsupported' && data.source !== 'unsupported' ? t('自定义地址','Custom endpoint') : '';
    return <div className="refresh-detail">
      <span>{name}</span>
      <span>{data ? sources[data.source] : t('暂未查询', 'Not checked')}
        {data?.updatedAt && ' · ' + stamp(data.updatedAt)}
        {reason && <small>{reason}{data?.checkedAt && ' · ' + stamp(data.checkedAt)}
          {data?.stale && t('，仅供参考', ' · stale')}</small>}
      </span>
    </div>;
  };
  return <div className="refresh-details">
    {row(t('模型', 'Models') + ' · ' + (engine.models?.length ?? 0), engine.modelRefresh)}
    {row(t('额度', 'Quota'), engine.quotaRefresh)}
    {engine.rateLimitUntil && <div className="refresh-detail">
      <span>{engine.estimatedReset ? t('预计重试', 'Estimated retry') : t('限流重置', 'Limit reset')}</span>
      <span>{stamp(engine.rateLimitUntil)} · <ResetClock at={engine.rateLimitUntil} /></span>
    </div>}
  </div>;
}
