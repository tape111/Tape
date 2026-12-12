import { useEffect, useRef, useState } from 'react';
import type { AgentId, HealthProbeResult } from '../../shared/types';

export function useEngineSignIn(
  probe: (agent: AgentId) => Promise<HealthProbeResult>,
  onConfirmed: (result: HealthProbeResult) => void,
  active = true,
) {
  const [waiting, setWaiting] = useState<AgentId[]>([]);
  const [codeAgent, setCodeAgent] = useState<AgentId>();
  const handlers = useRef({ probe, onConfirmed });

  useEffect(() => {
    handlers.current = { probe, onConfirmed };
  }, [probe, onConfirmed]);

  useEffect(() => {
    if (!active || waiting.length === 0) return;
    let disposed = false;
    let checking = false;

    async function check() {
      if (checking || disposed || document.visibilityState === 'hidden') return;
      checking = true;
      try {
        const results = await Promise.allSettled(waiting.map((agent) => handlers.current.probe(agent)));
        if (disposed) return;
        const confirmed = new Set<AgentId>();
        for (const result of results) {
          if (result.status !== 'fulfilled' ||
              result.value.authStatus !== 'credential-stored') continue;
          confirmed.add(result.value.agent);
          handlers.current.onConfirmed(result.value);
        }
        if (confirmed.size) {
          setWaiting((current) => current.filter((agent) => !confirmed.has(agent)));
          void window.agentHub.refreshAllQuotasAndModels().catch(() => {});
        }
      } finally {
        checking = false;
      }
    }

    void check();
    // Credentials may be written after the first focus event, when the CLI
    // finishes its OAuth callback. Recheck only the engines just opened.
    const interval = window.setInterval(check, 4_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [active, waiting]);

  function watch(agent: AgentId) {
    setWaiting((current) => current.includes(agent) ? current : [...current, agent]);
  }

  async function open(agent: AgentId) {
    const result = await window.agentHub.openEngineSignIn(agent);
    if (result?.requiresCode) {
      setCodeAgent(agent);
      setWaiting((current) => current.filter((item) => item !== agent));
      return true;
    }
    setCodeAgent((current) => current === agent ? undefined : current);
    watch(agent);
    return false;
  }

  async function submitCode(agent: AgentId, code: string) {
    await window.agentHub.submitEngineSignInCode(agent, code);
    setCodeAgent((current) => current === agent ? undefined : current);
    watch(agent);
  }

  return { waiting, codeAgent, open, submitCode };
}
