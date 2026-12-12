import type { ModelEffortMetadata, ValueSource } from '../../shared/types';

const SOURCE_LABEL: Record<ValueSource, string> = {
  reported: '引擎回报', configured: '按配置', default: '默认', adaptive: '自适应', unknown: '未上报',
};

export function runtimeTitle(value: ModelEffortMetadata): string {
  const model = `模型 ${value.model ?? '—'}（${SOURCE_LABEL[value.modelSource ?? 'unknown']}）`;
  const effort = `思考强度 ${value.effort ?? '—'}（${SOURCE_LABEL[value.effortSource ?? 'unknown']}）`;
  const requested = [
    value.requestedModel && value.requestedModel !== value.model ? `请求模型 ${value.requestedModel}` : '',
    value.requestedEffort && value.requestedEffort !== value.effort ? `请求强度 ${value.requestedEffort}` : '',
  ];
  return [model, effort, ...requested].filter(Boolean).join(' · ');
}
