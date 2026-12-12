import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AgentHubApi, HubStreamEvent } from '../shared/types';

const api: AgentHubApi = {
  desktop: (id, workspace, op) => ipcRenderer.invoke('hub:desktop', id, workspace, op),
  onTerminal: (listener) => {
    const callback = (_event: Electron.IpcRendererEvent, data: import('../shared/desktop-tools').TerminalUpdate) => listener(data);
    ipcRenderer.on('hub:terminal',callback);
    return () => ipcRenderer.removeListener('hub:terminal',callback);
  },
  getBootstrap: () => ipcRenderer.invoke('hub:getBootstrap'),
  listSessions: () => ipcRenderer.invoke('hub:listSessions'),
  reorderSessions: (orderedIds) => ipcRenderer.invoke('hub:reorderSessions', orderedIds),
  getSession: (sessionId) => ipcRenderer.invoke('hub:getSession', sessionId),
  createSession: (workspacePath, activeAgent) => ipcRenderer.invoke('hub:createSession', workspacePath, activeAgent),
  duplicateSession: (sessionId, beforeMessageId) => ipcRenderer.invoke('hub:duplicateSession', sessionId, beforeMessageId),
  deleteSession: (sessionId) => ipcRenderer.invoke('hub:deleteSession', sessionId),
  updateSessionMeta: (sessionId, patch) => ipcRenderer.invoke('hub:updateSessionMeta', sessionId, patch),
  updateSessionQueue: (sessionId, queue, expected) => ipcRenderer.invoke('hub:updateSessionQueue', sessionId, queue, expected),
  dispatchQueuedPrompt: (sessionId, itemId, redirect) => ipcRenderer.invoke('hub:dispatchQueuedPrompt', sessionId, itemId, redirect),
  resetEngineSession: (sessionId, agent) => ipcRenderer.invoke('hub:resetEngineSession', sessionId, agent),
  setPinnedContext: (sessionId, pinnedContext) =>
    ipcRenderer.invoke('hub:setPinnedContext', sessionId, pinnedContext),
  getWorkspaceMemory: (workspacePath) =>
    ipcRenderer.invoke('hub:getWorkspaceMemory', workspacePath),
  saveWorkspaceMemoryEntry: (workspacePath, entry) =>
    ipcRenderer.invoke('hub:saveWorkspaceMemoryEntry', workspacePath, entry),
  deleteWorkspaceMemoryEntry: (workspacePath, entryId) =>
    ipcRenderer.invoke('hub:deleteWorkspaceMemoryEntry', workspacePath, entryId),
  getUserPreferences: () => ipcRenderer.invoke('hub:getUserPreferences'),
  saveUserPreference: (entry) => ipcRenderer.invoke('hub:saveUserPreference', entry),
  deleteUserPreference: (entryId) => ipcRenderer.invoke('hub:deleteUserPreference', entryId),
  toggleExternalMemorySource: (workspacePath, source, enabled) =>
    ipcRenderer.invoke('hub:toggleExternalMemorySource', workspacePath, source, enabled),
  bootstrapWorkspaceMemory: (workspacePath) =>
    ipcRenderer.invoke('hub:bootstrapWorkspaceMemory', workspacePath),
  pruneWorkspaceMemory: (workspacePath) =>
    ipcRenderer.invoke('hub:prune-workspace-memory', workspacePath),
  updateSessionBlackboard: (sessionId, patch) =>
    ipcRenderer.invoke('hub:updateSessionBlackboard', sessionId, patch),
  compactSessionBlackboard: (sessionId) =>
    ipcRenderer.invoke('hub:compactSessionBlackboard', sessionId),
  compactEngineThread: (sessionId, agent) =>
    ipcRenderer.invoke('hub:compactEngineThread', sessionId, agent),
  dismissMemorySuggestion: (sessionId, messageId, suggestionId, accept) =>
    ipcRenderer.invoke('hub:dismissMemorySuggestion', sessionId, messageId, suggestionId, accept),
  saveAttachment: (input) => ipcRenderer.invoke('hub:saveAttachment', input),
  pickComposerAttachments: (opts) => ipcRenderer.invoke('hub:pickComposerAttachments', opts),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  describeDroppedAttachments: (paths) => ipcRenderer.invoke('hub:describeDroppedAttachments', paths),
  discoverCapabilities: (workspacePath) =>
    ipcRenderer.invoke('hub:discoverCapabilities', workspacePath),
  getGitStatus: (workspacePath) => ipcRenderer.invoke('hub:getGitStatus', workspacePath),
  getFileDiff: (workspacePath, relPath, scope) =>
    ipcRenderer.invoke('hub:getFileDiff', workspacePath, relPath, scope),
  revertWorkspaceFile: (workspacePath, relPath, opts) =>
    ipcRenderer.invoke('hub:revertWorkspaceFile', workspacePath, relPath, opts),
  exportSessionMarkdown: (sessionId, destination) =>
    ipcRenderer.invoke('hub:exportSessionMarkdown', sessionId, destination),
  sendMessage: (options) => ipcRenderer.invoke('hub:sendMessage', options),
  sendLeadTask: (options) => ipcRenderer.invoke('hub:sendLeadTask', options),
  steerActiveRun: (options) => ipcRenderer.invoke('hub:steerActiveRun', options),
  getNativeSteerTargets: (sessionId) => ipcRenderer.invoke('hub:getNativeSteerTargets', sessionId),
  steerNativeTurn: (options) => ipcRenderer.invoke('hub:steerNativeTurn', options),
  cancelLeadRun: (messageId) => ipcRenderer.invoke('hub:cancelLeadRun', messageId),
  sendCouncilTask: (options) => ipcRenderer.invoke('hub:sendCouncilTask', options),
  cancelCouncilRun: (messageId) => ipcRenderer.invoke('hub:cancelCouncilRun', messageId),
  sendMeetingMessage: (options) => ipcRenderer.invoke('hub:sendMeetingMessage', options),
  continueMeetingRound: (options) => ipcRenderer.invoke('hub:continueMeetingRound', options),
  pauseMeetingRun: (sessionId) => ipcRenderer.invoke('hub:pauseMeetingRun', sessionId),
  resumeMeetingRun: (sessionId) => ipcRenderer.invoke('hub:resumeMeetingRun', sessionId),
  cancelMeetingRun: (sessionId) => ipcRenderer.invoke('hub:cancelMeetingRun', sessionId),
  summarizeMeeting: (options) => ipcRenderer.invoke('hub:summarizeMeeting', options),
  insertMeetingDivider: (sessionId, label) =>
    ipcRenderer.invoke('hub:insertMeetingDivider', sessionId, label),
  cancelJob: (jobId) => ipcRenderer.invoke('hub:cancelJob', jobId),
  listPendingApprovals: () => ipcRenderer.invoke('hub:listPendingApprovals'),
  revokeConversationApprovals: (sessionId) => ipcRenderer.invoke('hub:revokeConversationApprovals', sessionId),
  getConversationFullAccess: (sessionId) => ipcRenderer.invoke('hub:getConversationFullAccess', sessionId),
  setConversationFullAccess: (sessionId, enabled, authorization) =>
    ipcRenderer.invoke('hub:setConversationFullAccess', sessionId, enabled, authorization),
  resolveApproval: (requestId, decision, note, options) =>
    ipcRenderer.invoke('hub:resolveApproval', requestId, decision, note, options),
  listApprovalRules: (workspacePath) => ipcRenderer.invoke('hub:listApprovalRules', workspacePath),
  removeApprovalRule: (ruleId) => ipcRenderer.invoke('hub:removeApprovalRule', ruleId),
  clearApprovalRules: (workspacePath) => ipcRenderer.invoke('hub:clearApprovalRules', workspacePath),
  listApprovalAudit: (limit) => ipcRenderer.invoke('hub:listApprovalAudit', limit),
  cancelAllJobs: () => ipcRenderer.invoke('hub:cancelAllJobs'),
  getEngines: () => ipcRenderer.invoke('hub:getEngines'),
  maintainClient: (agent, action, english) => ipcRenderer.invoke('hub:maintainClient', agent, action, english),
  probeEngine: (agent, liveCheck) => ipcRenderer.invoke('hub:probeEngine', agent, liveCheck),
  openEngineSignIn: (agent) => ipcRenderer.invoke('hub:openEngineSignIn', agent),
  submitEngineSignInCode: (agent, code) => ipcRenderer.invoke('hub:submitEngineSignInCode', agent, code),
  probeWorkspaceCommand: () => ipcRenderer.invoke('hub:probeWorkspaceCommand'),
  refreshAgyQuota: () => ipcRenderer.invoke('hub:refreshAgyQuota'),
  refreshAllQuotasAndModels: () => ipcRenderer.invoke('hub:refreshAllQuotasAndModels'),
  discoverExternalTasks: (workspacePath) => ipcRenderer.invoke('hub:discoverExternalTasks', workspacePath),
  attachExternalSession: (sessionId, agent, externalSessionId, meta) =>
    ipcRenderer.invoke('hub:attachExternalSession', sessionId, agent, externalSessionId, meta),
  importExternalSession: (agent, externalSessionId, workspacePath, options) =>
    ipcRenderer.invoke('hub:importExternalSession', agent, externalSessionId, workspacePath, options),
  listRuns: (sessionId, limit) => ipcRenderer.invoke('hub:listRuns', sessionId, limit),
  retryLeadSubtask: (sessionId, messageId, subtaskId, routing) =>
    ipcRenderer.invoke('hub:retryLeadSubtask', sessionId, messageId, subtaskId, routing),
  retryCouncilEntry: (sessionId, messageId, entryId, mode) =>
    ipcRenderer.invoke('hub:retryCouncilEntry', sessionId, messageId, entryId, mode),
  listWorkspaceFiles: (workspacePath, query, limit) =>
    ipcRenderer.invoke('hub:listWorkspaceFiles', workspacePath, query, limit),
  truncateSessionMessages: (sessionId, keepCount) =>
    ipcRenderer.invoke('hub:truncateSessionMessages', sessionId, keepCount),
  getConfig: () => ipcRenderer.invoke('hub:getConfig'),
  markSetupGuideShown: () => ipcRenderer.invoke('hub:markSetupGuideShown'),
  saveConfig: (config) => ipcRenderer.invoke('hub:saveConfig', config),
  resetConfig: () => ipcRenderer.invoke('hub:resetConfig'),
  autoDetectPaths: () => ipcRenderer.invoke('hub:autoDetectPaths'),
  pickWorkspaceFolder: (title) => ipcRenderer.invoke('hub:pickWorkspaceFolder', title),
  pickDirectory: (opts) => ipcRenderer.invoke('hub:pickDirectory', opts),
  createWorkspaceFolder: (options) => ipcRenderer.invoke('hub:createWorkspaceFolder', options),
  updateTape: (action, english) => ipcRenderer.invoke('hub:updateTape', action, english),
  getRuntimeInfo: () => ipcRenderer.invoke('hub:getRuntimeInfo'),
  exportDiagnostics: () => ipcRenderer.invoke('hub:exportDiagnostics'),
  openRuntimePath: (target, workspacePath) =>
    ipcRenderer.invoke('hub:openRuntimePath', target, workspacePath),
  readFilePreview: (rawTarget, opts) =>
    ipcRenderer.invoke('hub:readFilePreview', rawTarget, opts),
  openExternalTarget: (rawTarget, mode, opts) =>
    ipcRenderer.invoke('hub:openExternalTarget', rawTarget, mode, opts),
  listJobs: (limit) => ipcRenderer.invoke('hub:listJobs', limit),
  setThemeOverlay: (theme) => ipcRenderer.invoke('hub:setThemeOverlay', theme),
  listSchedules: () => ipcRenderer.invoke('hub:listSchedules'),
  saveSchedule: (input) => ipcRenderer.invoke('hub:saveSchedule', input),
  deleteSchedule: (id) => ipcRenderer.invoke('hub:deleteSchedule', id),
  toggleSchedule: (id, enabled) => ipcRenderer.invoke('hub:toggleSchedule', id, enabled),
  runScheduleNow: (id) => ipcRenderer.invoke('hub:runScheduleNow', id),
  getBotStatus: () => ipcRenderer.invoke('hub:getBotStatus'),
  testBotConnection: (channel) => ipcRenderer.invoke('hub:testBotConnection', channel),
  restartBotBridge: () => ipcRenderer.invoke('hub:restartBotBridge'),
  getExtensions: (workspacePath) => ipcRenderer.invoke('hub:getExtensions', workspacePath),
  importSkillFolder: (srcDir, title) => ipcRenderer.invoke('hub:importSkillFolder', srcDir, title),
  importSkillUrl: (rawUrl, customName) =>
    ipcRenderer.invoke('hub:importSkillUrl', rawUrl, customName),
  toggleSkill: (id, enabled) => ipcRenderer.invoke('hub:toggleSkill', id, enabled),
  deleteSkill: (id) => ipcRenderer.invoke('hub:deleteSkill', id),
  saveMcpServer: (input) => ipcRenderer.invoke('hub:saveMcpServer', input),
  importMcpJson: (rawJson) => ipcRenderer.invoke('hub:importMcpJson', rawJson),
  deleteMcpServer: (id) => ipcRenderer.invoke('hub:deleteMcpServer', id),
  toggleMcpServer: (id, enabled) => ipcRenderer.invoke('hub:toggleMcpServer', id, enabled),
  syncMcpToEngines: () => ipcRenderer.invoke('hub:syncMcpToEngines'),
  testMcpServer: (id) => ipcRenderer.invoke('hub:testMcpServer', id),
  importPluginFolder: (srcDir, title) => ipcRenderer.invoke('hub:importPluginFolder', srcDir, title),
  togglePlugin: (id, enabled) => ipcRenderer.invoke('hub:togglePlugin', id, enabled),
  deletePlugin: (id) => ipcRenderer.invoke('hub:deletePlugin', id),
  onEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, data: HubStreamEvent) => listener(data);
    ipcRenderer.on('hub:event', handler);
    return () => {
      ipcRenderer.removeListener('hub:event', handler);
    };
  },
};

contextBridge.exposeInMainWorld('agentHub', api);
