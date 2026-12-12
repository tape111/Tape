import { AGENT_IDS } from '../../shared/agents';
import type { AppConfig } from '../../shared/types';

export function mergeDetectedEnginePaths(current: AppConfig, previous: AppConfig, detected: AppConfig): AppConfig {
  const engines = structuredClone(current.engines);
  for (const agent of AGENT_IDS) {
    const draft = engines[agent];
    const saved = previous.engines[agent];
    const fresh = detected.engines[agent];
    if (draft.exePath === saved.exePath) draft.exePath = fresh.exePath;
    if (draft.enabled === saved.enabled && fresh.enabled !== undefined) draft.enabled = fresh.enabled;
  }
  for (const key of ['cliPath', 'patchPath'] as const) {
    if (engines.dsh[key] === previous.engines.dsh[key]) engines.dsh[key] = detected.engines.dsh[key];
  }
  return { ...current, engines };
}
