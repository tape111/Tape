/// <reference types="vite/client" />
import type { AgentHubApi } from '../shared/types';

declare global {
  interface Window {
    agentHub: AgentHubApi;
  }
}
