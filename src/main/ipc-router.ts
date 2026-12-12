import { AGENT_IDS } from '../shared/agents';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { COMPOSER_IMAGE_EXTENSIONS, describeComposerAttachments } from '../core/attachments';
import { buildDiagnosticsBundle } from '../core/diagnostics';
import type { EngineManager } from '../core/engine-manager';
import { parseFileTarget, readFilePreview } from '../core/file-preview';
import { getFileDiff, getWorkspaceGitStatus, revertWorkspaceFile } from '../core/git-diff';
import { formatSessionTranscriptMarkdown } from '../core/transcript-export';
import { listWorkspaceFiles } from '../core/workspace-files';
import type {
  AgentId,
  AppConfig,
  ApprovalDecision,
  ApprovalResolveOptions,
  CreateWorkspaceFolderOptions,
  CreateWorkspaceFolderResult,
  ExportDiagnosticsResult,
  ExternalImportOptions,
  GitDiffScope,
  TaskWorkerRoute,
  MemoryCategory,
  NativeGuidanceInput,
  PickComposerAttachmentsOptions,
  QueuedPromptItem,
  SendCouncilOptions,
  SendLeadOptions,
  SendMeetingOptions,
  SendMessageOptions,
  SessionMetaPatch,
  ScheduledTaskInput,
  SteerActiveRunOptions,
  TapeMcpServer,
} from '../shared/types';

/**
 * Structural Electron surfaces used by the router. Every capability is injected
 * so this module stays free of runtime Electron imports and can run under plain
 * Node in unit tests.
 */
export interface IpcBrowserWindowLike {
  isDestroyed(): boolean;
  setTitleBarOverlay?(options: {
    color: string;
    symbolColor: string;
    height: number;
  }): void;
}

export interface IpcImageLike {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(size: { width?: number; height?: number }): IpcImageLike;
  toDataURL(): string;
}

export interface IpcNativeImageLike {
  createFromPath(path: string): IpcImageLike;
  createThumbnailFromPath?(
    path: string,
    size: { width: number; height: number },
  ): Promise<IpcImageLike>;
}

export interface IpcDialogLike {
  showOpenDialog(...args: any[]): Promise<{ canceled: boolean; filePaths: string[] }>;
  showSaveDialog(...args: any[]): Promise<{ canceled: boolean; filePath?: string }>;
  showMessageBox(...args: any[]): Promise<{ response: number }>;
}

export interface IpcClipboardLike {
  writeText(text: string): void;
}

export interface IpcShellLike {
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
  openExternal(url: string): Promise<void>;
}

export interface IpcRouterDeps {
  updateTape?: import('../shared/types').AgentHubApi['updateTape'];
  desktop?: import('../shared/types').AgentHubApi['desktop'];
  manager: EngineManager;
  appRoot: string;
  dataDir: string;
  crashLogPath: string;
  appVersion: string;
  getMainWindow: () => IpcBrowserWindowLike | null;
  dialog: IpcDialogLike;
  clipboard: IpcClipboardLike;
  shell: IpcShellLike;
  /** Optional for tests; the live app passes Electron's nativeImage module. */
  nativeImage?: IpcNativeImageLike;
  makeAttachmentThumbnail?: (path: string) => Promise<string | undefined>;
  setThemeOverlay?: (theme: 'dark' | 'light') => void;
  listWorkspaceFiles?: typeof listWorkspaceFiles;
  getWorkspaceGitStatus?: typeof getWorkspaceGitStatus;
  getFileDiff?: typeof getFileDiff;
  revertWorkspaceFile?: typeof revertWorkspaceFile;
  readFilePreview?: typeof readFilePreview;
  parseFileTarget?: typeof parseFileTarget;
  describeComposerAttachments?: typeof describeComposerAttachments;
  formatSessionTranscriptMarkdown?: typeof formatSessionTranscriptMarkdown;
  buildDiagnosticsBundle?: typeof buildDiagnosticsBundle;
  /** Defaults to appRoot; the live app passes Electron's documents directory. */
  getDocumentsPath?: () => string;
}

export interface IpcRouteDefinition {
  channel: string;
  validate: (args: unknown[]) => unknown[];
  impl: (...args: any[]) => unknown | Promise<unknown>;
}

export class IpcValidationError extends Error {
  readonly channel: string;

  constructor(channel: string, message: string) {
    super(`[${channel}] ${message}`);
    this.name = 'IpcValidationError';
    this.channel = channel;
  }
}


const APPROVAL_DECISIONS: readonly ApprovalDecision[] = [
  'allow_once',
  'allow_session',
  'allow_workspace',
  'deny',
];
const CHAT_MODES = ['direct', 'lead', 'council', 'meeting'] as const;
const MEETING_PACINGS = ['relay', 'blind', 'auto'] as const;
const ATTACHMENT_MODES = ['any', 'image', 'folder'] as const;

function fail(channel: string, message: string): never {
  throw new IpcValidationError(channel, message);
}

function ensureString(
  channel: string,
  value: unknown,
  label: string,
  allowEmpty = false,
): string {
  if (typeof value !== 'string') fail(channel, `${label} must be a string`);
  if (!allowEmpty && value.trim().length === 0) fail(channel, `${label} must not be empty`);
  return value;
}

function ensureOptionalString(
  channel: string,
  value: unknown,
  label: string,
  allowEmpty = true,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return ensureString(channel, value, label, allowEmpty);
}

function ensureBoolean(channel: string, value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail(channel, `${label} must be a boolean`);
  return value;
}

function ensureOptionalBoolean(
  channel: string,
  value: unknown,
  label: string,
): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  return ensureBoolean(channel, value, label);
}

function ensureInteger(
  channel: string,
  value: unknown,
  label: string,
  minimum = 0,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    fail(channel, `${label} must be an integer`);
  }
  if (value < minimum) fail(channel, `${label} must be >= ${minimum}`);
  return value;
}

function ensureOptionalInteger(
  channel: string,
  value: unknown,
  label: string,
  minimum = 0,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  return ensureInteger(channel, value, label, minimum);
}

function ensureRecord(channel: string, value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(channel, `${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function ensureOptionalRecord(
  channel: string,
  value: unknown,
  label: string,
): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  return ensureRecord(channel, value, label);
}

function ensureStringArray(channel: string, value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    fail(channel, `${label} must be an array of strings`);
  }
  return [...value];
}

function ensureAgent(channel: string, value: unknown, label: string): AgentId {
  if (typeof value !== 'string' || !AGENT_IDS.includes(value as AgentId)) {
    fail(channel, `${label} must be one of ${AGENT_IDS.join(', ')}`);
  }
  return value as AgentId;
}

function ensureOptionalAgent(
  channel: string,
  value: unknown,
  label: string,
): AgentId | undefined {
  if (value === undefined || value === null) return undefined;
  return ensureAgent(channel, value, label);
}

function ensureEnum<T extends string>(
  channel: string,
  value: unknown,
  label: string,
  allowed: readonly T[],
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    fail(channel, `${label} must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

function ensureOptionalEnum<T extends string>(
  channel: string,
  value: unknown,
  label: string,
  allowed: readonly T[],
): T | undefined {
  if (value === undefined || value === null) return undefined;
  return ensureEnum(channel, value, label, allowed);
}

function ensureAgentArray(channel: string, value: unknown, label: string): AgentId[] {
  if (!Array.isArray(value)) fail(channel, `${label} must be an array`);
  return value.map((entry, index) => ensureAgent(channel, entry, `${label}[${index}]`));
}

function ensureSessionId(channel: string, value: unknown): string {
  return ensureString(channel, value, 'sessionId');
}

function ensurePrompt(channel: string, value: unknown, allowEmpty = false): string {
  return ensureString(channel, value, 'prompt', allowEmpty);
}

function ensureAttachmentOptions(
  channel: string,
  value: unknown,
  label: string,
): Record<string, unknown> | undefined {
  const options = ensureOptionalRecord(channel, value, label);
  if (!options) return undefined;
  if (options.mode !== undefined) {
    ensureEnum(channel, options.mode, `${label}.mode`, ATTACHMENT_MODES);
  }
  if (options.workspacePath !== undefined) {
    ensureString(channel, options.workspacePath, `${label}.workspacePath`, true);
  }
  return options;
}

function createNativeImageThumbnail(
  nativeImage: IpcNativeImageLike,
): (path: string) => Promise<string | undefined> {
  return async (path: string) => {
    const createThumbnail = nativeImage.createThumbnailFromPath?.bind(nativeImage);
    let image: IpcImageLike;
    if (process.platform === 'linux' || !createThumbnail) {
      image = nativeImage.createFromPath(path);
    } else {
      image = await createThumbnail(path, { width: 240, height: 240 }).catch(() =>
        nativeImage.createFromPath(path),
      );
    }
    if (image.isEmpty()) return undefined;
    const { width, height } = image.getSize();
    const resized =
      Math.max(width, height) <= 240
        ? image
        : image.resize(width >= height ? { width: 240 } : { height: 240 });
    return resized.toDataURL();
  };
}

/**
 * Builds every `hub:*` route. Validation runs before the implementation so
 * malformed renderer payloads never reach EngineManager or the filesystem.
 */
export function createIpcRoutes(deps: IpcRouterDeps): IpcRouteDefinition[] {
  const mgr = deps.manager;
  const dialog = deps.dialog;
  const routes: IpcRouteDefinition[] = [];
  const route = (
    channel: string,
    validate: (args: unknown[]) => unknown[],
    impl: (...args: any[]) => unknown | Promise<unknown>,
  ): void => {
    routes.push({ channel, validate, impl });
  };

  const getWindow = () => deps.getMainWindow();
  const pickExtensionFolder = async (title: string): Promise<string | null> => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return null;
    const result = await dialog.showOpenDialog(window, {
      title,
      properties: ['openDirectory'],
      ...(existsSync(deps.appRoot) ? { defaultPath: deps.appRoot } : {}),
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  };
  const listFiles = deps.listWorkspaceFiles ?? listWorkspaceFiles;
  const gitStatus = deps.getWorkspaceGitStatus ?? getWorkspaceGitStatus;
  const fileDiff = deps.getFileDiff ?? getFileDiff;
  const revertFile = deps.revertWorkspaceFile ?? revertWorkspaceFile;
  const previewFile = deps.readFilePreview ?? readFilePreview;
  const parseTarget = deps.parseFileTarget ?? parseFileTarget;
  const describeAttachments = deps.describeComposerAttachments ?? describeComposerAttachments;
  const formatTranscript =
    deps.formatSessionTranscriptMarkdown ?? formatSessionTranscriptMarkdown;
  const buildDiagnostics = deps.buildDiagnosticsBundle ?? buildDiagnosticsBundle;
  const documentsPath = () => deps.getDocumentsPath?.() ?? deps.appRoot;
  const makeThumbnail =
    deps.makeAttachmentThumbnail ??
    (deps.nativeImage ? createNativeImageThumbnail(deps.nativeImage) : undefined);

  const runtimeInfo = () => ({
    appVersion: deps.appVersion,
    electronVersion: process.versions.electron || '',
    nodeVersion: process.versions.node || '',
    platform: `${process.platform} (${process.arch})`,
    dataDir: deps.dataDir,
    configPath: mgr.configStore.getFilePath(),
    crashLogPath: deps.crashLogPath,
    crashLogExists: existsSync(deps.crashLogPath),
    sessionCount: mgr.listSessions().length,
    jobCount: mgr.listJobs(500).length,
    logsDir: mgr.getLogsDir(),
    secretStorageEncrypted: mgr.isSecretEncryptionActive(),
  });

  route('hub:getBootstrap', () => [], () => ({
    config: mgr.getConfig(),
    sessions: mgr.listSessions(),
    engines: mgr.getEngineStatuses(),
    jobs: mgr.listJobs(30),
  }));

  route('hub:desktop', args => {
    const op = ensureRecord('hub:desktop', args[2], 'operation');
    ensureString('hub:desktop', op.kind, 'kind');
    return [ensureSessionId('hub:desktop',args[0]),ensureString('hub:desktop',args[1],'workspace'),op];
  }, (id, path, op) => {
    if (!deps.desktop) throw Error('Desktop tools unavailable');
    return deps.desktop(id,path,op);
  });

  route('hub:listSessions', () => [], () => mgr.listSessions());

  route(
    'hub:reorderSessions',
    (args) => [
      ensureStringArray('hub:reorderSessions', args[0], 'orderedIds'),
    ],
    (orderedIds: string[]) => mgr.reorderSessions(orderedIds),
  );

  route(
    'hub:getSession',
    (args) => [ensureSessionId('hub:getSession', args[0])],
    (sessionId: string) => mgr.getSession(sessionId),
  );

  route(
    'hub:createSession',
    (args) => {
      const workspacePath = ensureOptionalString(
        'hub:createSession',
        args[0],
        'workspacePath',
        true,
      );
      const activeAgent = ensureOptionalAgent('hub:createSession', args[1], 'activeAgent');
      return [workspacePath, activeAgent];
    },
    (workspacePath?: string, activeAgent?: AgentId) =>
      mgr.createSession(workspacePath, activeAgent),
  );

  route(
    'hub:deleteSession',
    (args) => [ensureSessionId('hub:deleteSession', args[0])],
    (sessionId: string) => ({ ok: mgr.deleteSession(sessionId) }),
  );

  route(
    'hub:updateSessionMeta',
    (args) => {
      const sessionId = ensureSessionId('hub:updateSessionMeta', args[0]);
      const patch = ensureRecord('hub:updateSessionMeta', args[1], 'patch');
      return [sessionId, patch];
    },
    (sessionId: string, patch: SessionMetaPatch) => mgr.updateSessionMeta(sessionId, patch),
  );

  route(
    'hub:updateSessionQueue',
    (args) => {
      const sessionId = ensureSessionId('hub:updateSessionQueue', args[0]);
      if (!Array.isArray(args[1])) {
        fail('hub:updateSessionQueue', 'queue must be an array');
      }
      if (args[2] !== undefined && !Array.isArray(args[2])) {
        fail('hub:updateSessionQueue', 'expected queue must be an array');
      }
      return [sessionId, args[1], args[2]];
    },
    (sessionId: string, queue: QueuedPromptItem[], expected?: QueuedPromptItem[]) =>
      mgr.updateSessionQueue(sessionId, queue, expected),
  );

  route(
    'hub:dispatchQueuedPrompt',
    (args) => [ensureSessionId('hub:dispatchQueuedPrompt', args[0]),
      ensureString('hub:dispatchQueuedPrompt', args[1], 'itemId'), args[2] === true],
    (sessionId: string, itemId: string, redirect: boolean) => mgr.dispatchQueuedPrompt(sessionId, itemId, redirect),
  );

  route(
    'hub:resetEngineSession',
    (args) => [
      ensureSessionId('hub:resetEngineSession', args[0]),
      ensureAgent('hub:resetEngineSession', args[1], 'agent'),
    ],
    (sessionId: string, agent: AgentId) => mgr.resetEngineSession(sessionId, agent),
  );

  route(
    'hub:setPinnedContext',
    (args) => [
      ensureSessionId('hub:setPinnedContext', args[0]),
      ensureString('hub:setPinnedContext', args[1], 'pinnedContext', true),
    ],
    (sessionId: string, pinnedContext: string) =>
      mgr.setPinnedContext(sessionId, pinnedContext),
  );

  route(
    'hub:getWorkspaceMemory',
    (args) => [
      ensureString('hub:getWorkspaceMemory', args[0], 'workspacePath', true),
    ],
    (workspacePath: string) => mgr.getWorkspaceMemory(workspacePath),
  );

  route(
    'hub:saveWorkspaceMemoryEntry',
    (args) => {
      const workspacePath = ensureString(
        'hub:saveWorkspaceMemoryEntry',
        args[0],
        'workspacePath',
        true,
      );
      const entry = ensureRecord('hub:saveWorkspaceMemoryEntry', args[1], 'entry');
      ensureString('hub:saveWorkspaceMemoryEntry', entry.text, 'entry.text');
      if (entry.id !== undefined) {
        ensureString('hub:saveWorkspaceMemoryEntry', entry.id, 'entry.id');
      }
      if (entry.enabled !== undefined) {
        ensureBoolean('hub:saveWorkspaceMemoryEntry', entry.enabled, 'entry.enabled');
      }
      if (entry.category !== undefined) {
        ensureEnum('hub:saveWorkspaceMemoryEntry', entry.category, 'entry.category', [
          'convention',
          'command',
          'constraint',
          'architecture',
          'preference',
          'note',
        ] as const);
      }
      return [workspacePath, entry];
    },
    (
      workspacePath: string,
      entry: { id?: string; text: string; enabled?: boolean; category?: MemoryCategory },
    ) => mgr.saveWorkspaceMemoryEntry(workspacePath, entry),
  );

  route(
    'hub:deleteWorkspaceMemoryEntry',
    (args) => [
      ensureString('hub:deleteWorkspaceMemoryEntry', args[0], 'workspacePath', true),
      ensureString('hub:deleteWorkspaceMemoryEntry', args[1], 'entryId'),
    ],
    (workspacePath: string, entryId: string) =>
      mgr.deleteWorkspaceMemoryEntry(workspacePath, entryId),
  );

  route('hub:getUserPreferences', () => [], () => mgr.getUserPreferences());

  route(
    'hub:saveUserPreference',
    (args) => {
      const entry = ensureRecord('hub:saveUserPreference', args[0], 'entry');
      ensureString('hub:saveUserPreference', entry.text, 'entry.text');
      if (entry.id !== undefined) {
        ensureString('hub:saveUserPreference', entry.id, 'entry.id');
      }
      if (entry.enabled !== undefined) {
        ensureBoolean('hub:saveUserPreference', entry.enabled, 'entry.enabled');
      }
      if (entry.category !== undefined) {
        ensureEnum('hub:saveUserPreference', entry.category, 'entry.category', [
          'convention',
          'command',
          'constraint',
          'architecture',
          'preference',
          'note',
        ] as const);
      }
      return [entry];
    },
    (entry: { id?: string; text: string; enabled?: boolean; category?: MemoryCategory }) =>
      mgr.saveUserPreference(entry),
  );

  route(
    'hub:deleteUserPreference',
    (args) => [ensureString('hub:deleteUserPreference', args[0], 'entryId')],
    (entryId: string) => mgr.deleteUserPreference(entryId),
  );

  route(
    'hub:toggleExternalMemorySource',
    (args) => [
      ensureString('hub:toggleExternalMemorySource', args[0], 'workspacePath', true),
      ensureEnum('hub:toggleExternalMemorySource', args[1], 'source', [
        'agents_md',
        'claude_md',
      ] as const),
      ensureBoolean('hub:toggleExternalMemorySource', args[2], 'enabled'),
    ],
    (
      workspacePath: string,
      source: 'agents_md' | 'claude_md',
      enabled: boolean,
    ) => mgr.toggleExternalMemorySource(workspacePath, source, enabled),
  );

  route(
    'hub:bootstrapWorkspaceMemory',
    (args) => [
      ensureString('hub:bootstrapWorkspaceMemory', args[0], 'workspacePath', true),
    ],
    (workspacePath: string) => mgr.bootstrapWorkspaceMemory(workspacePath),
  );

  route(
    'hub:prune-workspace-memory',
    (args) => [
      ensureString('hub:prune-workspace-memory', args[0], 'workspacePath', true),
    ],
    (workspacePath: string) => mgr.pruneWorkspaceMemory(workspacePath),
  );

  route(
    'hub:updateSessionBlackboard',
    (args) => [
      ensureSessionId('hub:updateSessionBlackboard', args[0]),
      ensureRecord('hub:updateSessionBlackboard', args[1], 'patch'),
    ],
    (
      sessionId: string,
      patch: {
        goal?: string;
        addDecision?: string;
        removeDecisionId?: string;
        toggleDecisionId?: string;
      },
    ) => mgr.updateSessionBlackboard(sessionId, patch),
  );

  route(
    'hub:compactSessionBlackboard',
    (args) => [ensureSessionId('hub:compactSessionBlackboard', args[0])],
    (sessionId: string) => mgr.compactSessionBlackboard(sessionId),
  );

  route(
    'hub:compactEngineThread',
    (args) => [
      ensureSessionId('hub:compactEngineThread', args[0]),
      ensureAgent('hub:compactEngineThread', args[1], 'agent'),
    ],
    (sessionId: string, agent: AgentId) =>
      mgr.compactEngineThread(sessionId, agent, 'manual'),
  );

  route(
    'hub:dismissMemorySuggestion',
    (args) => [
      ensureSessionId('hub:dismissMemorySuggestion', args[0]),
      ensureString('hub:dismissMemorySuggestion', args[1], 'messageId'),
      ensureString('hub:dismissMemorySuggestion', args[2], 'suggestionId'),
      ensureBoolean('hub:dismissMemorySuggestion', args[3], 'accept'),
    ],
    (
      sessionId: string,
      messageId: string,
      suggestionId: string,
      accept: boolean,
    ) => mgr.dismissMemorySuggestion(sessionId, messageId, suggestionId, accept),
  );

  route(
    'hub:saveAttachment',
    (args) => {
      const input = ensureRecord('hub:saveAttachment', args[0], 'input');
      ensureString('hub:saveAttachment', input.name, 'input.name');
      ensureString('hub:saveAttachment', input.mimeType, 'input.mimeType');
      ensureString('hub:saveAttachment', input.base64, 'input.base64');
      return [input];
    },
    (input: { name: string; mimeType: string; base64: string }) => mgr.saveAttachment(input),
  );

  route(
    'hub:describeDroppedAttachments',
    (args) => {
      const paths = args[0];
      if (
        !Array.isArray(paths) ||
        !paths.every((path) => typeof path === 'string' && isAbsolute(path))
      ) {
        fail('hub:describeDroppedAttachments', 'paths must be an array of absolute paths');
      }
      return [paths];
    },
    (paths: string[]) => describeAttachments(paths, 'any', makeThumbnail),
  );

  route(
    'hub:pickComposerAttachments',
    (args) => [ensureAttachmentOptions('hub:pickComposerAttachments', args[0], 'opts')],
    async (opts?: PickComposerAttachmentsOptions) => {
      const window = getWindow();
      if (!window || window.isDestroyed()) return [];
      const mode = opts?.mode ?? 'any';
      if (!ATTACHMENT_MODES.includes(mode)) {
        fail('hub:pickComposerAttachments', 'unknown attachment mode');
      }
      const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> = [
        'multiSelections',
      ];
      if (mode === 'any' && process.platform !== 'darwin') {
        const { response } = await dialog.showMessageBox(window, {
          message: '选择附件类型',
          buttons: ['文件或图片', '文件夹', '取消'],
          cancelId: 2,
          noLink: true,
        });
        if (response === 2 || window.isDestroyed()) return [];
        properties.push(response === 1 ? 'openDirectory' : 'openFile');
      } else {
        if (mode !== 'folder') properties.push('openFile');
        if (mode !== 'image') properties.push('openDirectory');
      }
      const defaultPath =
        typeof opts?.workspacePath === 'string' &&
        statSync(opts.workspacePath, { throwIfNoEntry: false })?.isDirectory()
          ? opts.workspacePath
          : undefined;
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title: '选择附件',
        defaultPath,
        properties,
        ...(mode === 'image'
          ? { filters: [{ name: '图片', extensions: COMPOSER_IMAGE_EXTENSIONS }] }
          : {}),
      });
      if (canceled) return [];
      return describeAttachments(filePaths, mode, makeThumbnail);
    },
  );

  route(
    'hub:discoverCapabilities',
    (args) => [
      ensureOptionalString('hub:discoverCapabilities', args[0], 'workspacePath'),
    ],
    (workspacePath?: string) => mgr.discoverCapabilities(workspacePath),
  );

  route(
    'hub:getGitStatus',
    (args) => [ensureString('hub:getGitStatus', args[0], 'workspacePath')],
    (workspacePath: string) => gitStatus(workspacePath),
  );

  route(
    'hub:getFileDiff',
    (args) => [
      ensureString('hub:getFileDiff', args[0], 'workspacePath'),
      ensureString('hub:getFileDiff', args[1], 'relPath'),
      ensureOptionalEnum('hub:getFileDiff', args[2], 'scope', ['all', 'staged', 'unstaged']),
    ],
    (workspacePath: string, relPath: string, scope?: GitDiffScope) => fileDiff(workspacePath, relPath, scope),
  );

  route(
    'hub:revertWorkspaceFile',
    (args) => {
      const workspacePath = ensureString('hub:revertWorkspaceFile', args[0], 'workspacePath');
      const relPath = ensureString('hub:revertWorkspaceFile', args[1], 'relPath');
      const opts = ensureOptionalRecord('hub:revertWorkspaceFile', args[2], 'opts');
      if (opts?.allowDeleteUntracked !== undefined) {
        ensureBoolean(
          'hub:revertWorkspaceFile',
          opts.allowDeleteUntracked,
          'opts.allowDeleteUntracked',
        );
      }
      return [workspacePath, relPath, opts];
    },
    (
      workspacePath: string,
      relPath: string,
      opts?: { allowDeleteUntracked?: boolean },
    ) => revertFile(workspacePath, relPath, opts),
  );

  route(
    'hub:exportSessionMarkdown',
    (args) => [
      ensureSessionId('hub:exportSessionMarkdown', args[0]),
      ensureOptionalEnum('hub:exportSessionMarkdown', args[1], 'destination', [
        'file',
        'clipboard',
      ] as const),
    ],
    async (sessionId: string, destination?: 'file' | 'clipboard') => {
      const session = mgr.getSession(sessionId);
      if (!session) return { ok: false };
      if (destination === 'clipboard') {
        deps.clipboard.writeText(formatTranscript(session));
        return { ok: true };
      }
      const window = getWindow();
      if (!window || window.isDestroyed()) return { ok: false };
      const safeTitle =
        (session.title || 'tape-session')
          .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
          .replace(/\s+/g, '-')
          .replace(/-+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 48) || 'tape-session';
      const stamp = new Date().toISOString().slice(0, 10);
      const baseDir =
        session.workspacePath && existsSync(session.workspacePath)
          ? session.workspacePath
          : documentsPath();
      const result = await dialog.showSaveDialog(window, {
        title: '导出会话为 Markdown',
        defaultPath: resolve(baseDir, `${safeTitle}-${stamp}.md`),
        filters: [
          { name: 'Markdown 文件', extensions: ['md'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true };
      }
      writeFileSync(result.filePath, formatTranscript(session), 'utf8');
      return { ok: true, filePath: result.filePath };
    },
  );

  route(
    'hub:sendMessage',
    (args) => {
      const options = ensureRecord('hub:sendMessage', args[0], 'options');
      ensureSessionId('hub:sendMessage', options.sessionId);
      ensureOptionalString('hub:sendMessage', options.clientRequestId, 'clientRequestId', false);
      ensureAgent('hub:sendMessage', options.agent, 'agent');
      ensurePrompt('hub:sendMessage', options.prompt);
      return [options];
    },
    (options: SendMessageOptions) => mgr.sendMessage(options),
  );

  route(
    'hub:sendLeadTask',
    (args) => {
      const options = ensureRecord('hub:sendLeadTask', args[0], 'options');
      ensureSessionId('hub:sendLeadTask', options.sessionId);
      ensureOptionalString('hub:sendLeadTask', options.clientRequestId, 'clientRequestId', false);
      ensurePrompt('hub:sendLeadTask', options.prompt);
      ensureAgent('hub:sendLeadTask', options.leadAgent, 'leadAgent');
      return [options];
    },
    (options: SendLeadOptions) => mgr.sendLeadTask(options),
  );

  route(
    'hub:duplicateSession',
    (args) => [ensureSessionId('hub:duplicateSession', args[0]),
      args[1] === undefined ? undefined : ensureString('hub:duplicateSession', args[1], 'beforeMessageId')],
    (sessionId: string, beforeMessageId?: string) => mgr.duplicateSession(sessionId, beforeMessageId),
  );

  route(
    'hub:getNativeSteerTargets',
    (args) => [ensureSessionId('hub:getNativeSteerTargets', args[0])],
    (sessionId: string) => mgr.getNativeSteerTargets(sessionId),
  );

  route(
    'hub:steerNativeTurn',
    (args) => {
      const channel = 'hub:steerNativeTurn';
      const input = ensureRecord(channel, args[0], 'options');
      ensureSessionId(channel, input.sessionId);
      ensureString(channel, input.jobId, 'jobId');
      ensureString(channel, input.clientRequestId, 'clientRequestId');
      ensurePrompt(channel, input.prompt);
      if (input.referencedSessionIds !== undefined) ensureStringArray(channel, input.referencedSessionIds, 'referencedSessionIds');
      return [input];
    },
    (options: NativeGuidanceInput) => mgr.steerNativeTurn(options),
  );

  route(
    'hub:steerActiveRun',
    (args) => {
      const options = ensureRecord('hub:steerActiveRun', args[0], 'options');
      ensureSessionId('hub:steerActiveRun', options.sessionId);
      ensureOptionalString('hub:steerActiveRun', options.clientRequestId, 'clientRequestId', false);
      ensurePrompt('hub:steerActiveRun', options.prompt);
      if (options.agent !== undefined) {
        ensureAgent('hub:steerActiveRun', options.agent, 'agent');
      }
      if (options.mode !== undefined) {
        ensureEnum('hub:steerActiveRun', options.mode, 'mode', CHAT_MODES);
      }
      return [options];
    },
    (options: SteerActiveRunOptions) => mgr.steerActiveRun(options),
  );

  route(
    'hub:cancelLeadRun',
    (args) => [ensureString('hub:cancelLeadRun', args[0], 'messageId')],
    (messageId: string) => mgr.cancelLeadRun(messageId),
  );

  route(
    'hub:sendCouncilTask',
    (args) => {
      const options = ensureRecord('hub:sendCouncilTask', args[0], 'options');
      ensureSessionId('hub:sendCouncilTask', options.sessionId);
      ensureOptionalString('hub:sendCouncilTask', options.clientRequestId, 'clientRequestId', false);
      ensurePrompt('hub:sendCouncilTask', options.prompt);
      ensureAgentArray('hub:sendCouncilTask', options.participants, 'participants');
      ensureAgent('hub:sendCouncilTask', options.chairAgent, 'chairAgent');
      return [options];
    },
    (options: SendCouncilOptions) => mgr.sendCouncilTask(options),
  );

  route(
    'hub:cancelCouncilRun',
    (args) => [ensureString('hub:cancelCouncilRun', args[0], 'messageId')],
    (messageId: string) => mgr.cancelCouncilRun(messageId),
  );

  route(
    'hub:sendMeetingMessage',
    (args) => {
      const options = ensureRecord('hub:sendMeetingMessage', args[0], 'options');
      ensureSessionId('hub:sendMeetingMessage', options.sessionId);
      ensureOptionalString('hub:sendMeetingMessage', options.clientRequestId, 'clientRequestId', false);
      ensurePrompt('hub:sendMeetingMessage', options.prompt, true);
      if (options.members !== undefined) {
        ensureAgentArray('hub:sendMeetingMessage', options.members, 'members');
      }
      if (options.host != null) ensureAgent('hub:sendMeetingMessage', options.host, 'host');
      if (options.pacing !== undefined) {
        ensureEnum('hub:sendMeetingMessage', options.pacing, 'pacing', MEETING_PACINGS);
      }
      if (options.mentions !== undefined) {
        if (
          !Array.isArray(options.mentions) ||
          !options.mentions.every(
            (mention) =>
              typeof mention === 'string' &&
              (AGENT_IDS.includes(mention as AgentId) ||
                mention === 'all' ||
                mention === 'user'),
          )
        ) {
          fail('hub:sendMeetingMessage', 'mentions must contain valid agent/all/user targets');
        }
      }
      return [options];
    },
    (options: SendMeetingOptions) => mgr.sendMeetingMessage(options),
  );

  route(
    'hub:continueMeetingRound',
    (args) => {
      const options = ensureRecord('hub:continueMeetingRound', args[0], 'options');
      ensureSessionId('hub:continueMeetingRound', options.sessionId);
      if (options.host != null) ensureAgent('hub:continueMeetingRound', options.host, 'host');
      if (options.prompt !== undefined) {
        ensurePrompt('hub:continueMeetingRound', options.prompt, true);
      }
      return [options];
    },
    (options: Omit<SendMeetingOptions, 'prompt' | 'continueRound'> & { prompt?: string }) =>
      mgr.continueMeetingRound(options),
  );

  route(
    'hub:pauseMeetingRun',
    (args) => [ensureSessionId('hub:pauseMeetingRun', args[0])],
    (sessionId: string) => mgr.pauseMeetingRun(sessionId),
  );

  route(
    'hub:resumeMeetingRun',
    (args) => [ensureSessionId('hub:resumeMeetingRun', args[0])],
    (sessionId: string) => mgr.resumeMeetingRun(sessionId),
  );

  route(
    'hub:cancelMeetingRun',
    (args) => [ensureSessionId('hub:cancelMeetingRun', args[0])],
    (sessionId: string) => mgr.cancelMeetingRun(sessionId),
  );

  route(
    'hub:summarizeMeeting',
    (args) => {
      const options = ensureRecord('hub:summarizeMeeting', args[0], 'options');
      ensureSessionId('hub:summarizeMeeting', options.sessionId);
      if (options.agent !== undefined) {
        ensureAgent('hub:summarizeMeeting', options.agent, 'agent');
      }
      return [options];
    },
    (options: {
      sessionId: string;
      agent?: AgentId;
      models?: Partial<Record<AgentId, string>>;
      antiEffort?: SendMeetingOptions['antiEffort'];
      codexReasoningEffort?: SendMeetingOptions['codexReasoningEffort'];
      pinToBlackboard?: boolean;
    }) => mgr.summarizeMeeting(options),
  );

  route(
    'hub:insertMeetingDivider',
    (args) => [
      ensureSessionId('hub:insertMeetingDivider', args[0]),
      ensureOptionalString('hub:insertMeetingDivider', args[1], 'label'),
    ],
    (sessionId: string, label?: string) => mgr.insertMeetingDivider(sessionId, label),
  );

  route(
    'hub:cancelJob',
    (args) => [ensureString('hub:cancelJob', args[0], 'jobId')],
    (jobId: string) => mgr.cancelJob(jobId),
  );

  route('hub:listPendingApprovals', () => [], () => mgr.approvalBroker.listPendingApprovals());

  route(
    'hub:resolveApproval',
    (args) => {
      const requestId = ensureString('hub:resolveApproval', args[0], 'requestId');
      const decision = ensureEnum(
        'hub:resolveApproval',
        args[1],
        'decision',
        APPROVAL_DECISIONS,
      );
      const note = ensureOptionalString('hub:resolveApproval', args[2], 'note');
      const options = ensureOptionalRecord('hub:resolveApproval', args[3], 'options');
      if (options?.approvedFilePaths !== undefined) {
        ensureStringArray('hub:resolveApproval', options.approvedFilePaths, 'approvedFilePaths');
      }
      if (options?.approvedTaskIds !== undefined) {
        ensureStringArray('hub:resolveApproval', options.approvedTaskIds, 'approvedTaskIds');
      }
      ensureOptionalBoolean('hub:resolveApproval', options?.allowNetworkAccess, 'allowNetworkAccess');
      ensureOptionalBoolean('hub:resolveApproval', options?.reuseConversation, 'reuseConversation');
      ensureOptionalBoolean('hub:resolveApproval', options?.includeFollowUpCommand, 'includeFollowUpCommand');
      return [requestId, decision, note, options];
    },
    (
      requestId: string,
      decision: ApprovalDecision,
      note?: string,
      options?: ApprovalResolveOptions,
    ) => mgr.approvalBroker.resolve(requestId, decision, note, options),
  );

  route(
    'hub:revokeConversationApprovals',
    (args) => [ensureString('hub:revokeConversationApprovals', args[0], 'sessionId')],
    (sessionId: string) => mgr.approvalBroker.revokeConversationApprovals(sessionId),
  );
  route(
    'hub:getConversationFullAccess',
    (args) => [ensureSessionId('hub:getConversationFullAccess', args[0])],
    (sessionId: string) => mgr.getConversationFullAccess(sessionId),
  );
  route(
    'hub:setConversationFullAccess',
    (args) => [
      ensureSessionId('hub:setConversationFullAccess', args[0]),
      ensureBoolean('hub:setConversationFullAccess', args[1], 'enabled'),
      ensureOptionalString('hub:setConversationFullAccess', args[2], 'authorization', false),
    ],
    (sessionId: string, enabled: boolean, authorization?: string) => mgr.setConversationFullAccess(sessionId, enabled, authorization),
  );

  route(
    'hub:listApprovalRules',
    (args) => [ensureOptionalString('hub:listApprovalRules', args[0], 'workspacePath')],
    (workspacePath?: string) => mgr.approvalBroker.listApprovalRules(workspacePath),
  );

  route(
    'hub:removeApprovalRule',
    (args) => [ensureString('hub:removeApprovalRule', args[0], 'ruleId')],
    (ruleId: string) => mgr.approvalBroker.removeApprovalRule(ruleId),
  );

  route(
    'hub:clearApprovalRules',
    (args) => [ensureOptionalString('hub:clearApprovalRules', args[0], 'workspacePath')],
    (workspacePath?: string) => mgr.approvalBroker.clearApprovalRules(workspacePath),
  );

  route(
    'hub:listApprovalAudit',
    (args) => [ensureOptionalInteger('hub:listApprovalAudit', args[0], 'limit', 0)],
    (limit?: number) => mgr.approvalBroker.listApprovalAudit(limit),
  );

  route('hub:cancelAllJobs', () => [], () => {
    mgr.cancelAllJobs('Canceled from desktop UI');
    return { ok: true };
  });

  route('hub:getEngines', () => [], () => mgr.getEngineStatuses());
  route('hub:maintainClient', (args) => [
    ensureAgent('hub:maintainClient', args[0], 'agent'),
    ensureEnum('hub:maintainClient', args[1], 'action', ['check','enable','disable','update'] as const),
    ensureOptionalBoolean('hub:maintainClient', args[2], 'english'),
  ], async (agent: AgentId, action: import('../shared/types').ClientAction, english?: boolean) => {
    if (action === 'enable' || action === 'update') {
      const window = getWindow();
      const engine = mgr.getEngineStatuses().find(e => e.agent === agent);
      if (!window || window.isDestroyed() || !engine?.installed || engine.client?.kind !== 'standalone') return null;
      const approvedPath = engine.detectedPath;
      const automatic = action === 'enable';
      const { response } = await dialog.showMessageBox(window, {
        type: 'question', noLink: true, defaultId: 1, cancelId: 1,
        message: english ? (automatic ? 'Allow daily updates when Tape is idle?' : 'Run the client updater now?')
          : automatic ? '允许 Tape 每天空闲时更新此客户端？' : '现在运行客户端自带的更新程序？',
        detail: engine.displayName + '\n' + engine.detectedPath + '\n' + (english ?
          'This can download and replace the installed CLI, including use outside Tape.' :
          '更新可能下载并替换已安装的命令行程序，也会影响在 Tape 之外使用它的应用。'),
        buttons: english ? ['Allow','Cancel'] : ['允许','取消'],
      });
      if (response !== 0 || window.isDestroyed() ||
          mgr.getEngineStatuses().find(e => e.agent === agent)?.detectedPath !== approvedPath) return null;
    }
    return mgr.maintainClient(agent,action);
  });

  route(
    'hub:probeEngine',
    (args) => [
      ensureAgent('hub:probeEngine', args[0], 'agent'),
      args[1] === 'account' ? 'account' as const : ensureOptionalBoolean('hub:probeEngine', args[1], 'liveCheck'),
    ],
    (agent: AgentId, liveCheck?: boolean | 'account') => mgr.probeEngine(agent, liveCheck),
  );
  route('hub:openEngineSignIn',
    (args) => [ensureAgent('hub:openEngineSignIn', args[0], 'agent')],
    (agent: AgentId) => mgr.openEngineSignIn(agent, (url) => deps.shell.openExternal(url)),
  );
  route('hub:submitEngineSignInCode',
    (args) => [
      ensureAgent('hub:submitEngineSignInCode', args[0], 'agent'),
      ensureString('hub:submitEngineSignInCode', args[1], 'code'),
    ],
    (agent: AgentId, code: string) => mgr.submitEngineSignInCode(agent, code),
  );

  let executorProbe: Promise<unknown> | undefined;
  route('hub:probeWorkspaceCommand', () => [], () => {
    if (!executorProbe) {
      executorProbe = (async () => {
        const { probeWorkspaceCommand } = await import('../core/workspace-command');
        const { resolveCodexExe } = await import('../core/adapters/codex-adapter');
        const config = mgr.getConfig();
        return probeWorkspaceCommand(config.defaultWorkspace, deps.dataDir, () => resolveCodexExe(config.engines.codex));
      })().finally(() => { executorProbe = undefined; });
    }
    return executorProbe;
  });

  route('hub:refreshAgyQuota', () => [], () => mgr.refreshAgyQuota());
  route('hub:refreshAllQuotasAndModels', () => [], () => mgr.refreshAllQuotasAndModels());

  route(
    'hub:discoverExternalTasks',
    (args) => [
      ensureOptionalString('hub:discoverExternalTasks', args[0], 'workspacePath'),
    ],
    (workspacePath?: string) => mgr.discoverExternalTasks(workspacePath),
  );

  route(
    'hub:attachExternalSession',
    (args) => {
      const sessionId = ensureSessionId('hub:attachExternalSession', args[0]);
      const agent = ensureAgent('hub:attachExternalSession', args[1], 'agent');
      const externalSessionId = ensureString(
        'hub:attachExternalSession',
        args[2],
        'externalSessionId',
      );
      const meta = ensureOptionalRecord('hub:attachExternalSession', args[3], 'meta');
      return [sessionId, agent, externalSessionId, meta];
    },
    (
      sessionId: string,
      agent: AgentId,
      externalSessionId: string,
      meta?: ExternalImportOptions,
    ) => mgr.attachExternalSession(sessionId, agent, externalSessionId, meta),
  );

  route(
    'hub:importExternalSession',
    (args) => {
      const agent = ensureAgent('hub:importExternalSession', args[0], 'agent');
      const externalSessionId = ensureString(
        'hub:importExternalSession',
        args[1],
        'externalSessionId',
      );
      const workspacePath = ensureString(
        'hub:importExternalSession',
        args[2],
        'workspacePath',
      );
      const options = ensureOptionalRecord('hub:importExternalSession', args[3], 'options');
      const checked = options && {
        ...options,
        title: ensureOptionalString('hub:importExternalSession', options.title, 'title'),
        cwd: ensureOptionalString('hub:importExternalSession', options.cwd, 'cwd'),
        destination: ensureOptionalEnum('hub:importExternalSession', options.destination, 'destination', [
          'tape-workspace', 'source-workspace',
        ] as const),
      };
      return [agent, externalSessionId, workspacePath, checked];
    },
    (
      agent: AgentId,
      externalSessionId: string,
      workspacePath: string,
      options?: ExternalImportOptions,
    ) => mgr.importExternalSession(agent, externalSessionId, workspacePath, options),
  );

  route(
    'hub:listRuns',
    (args) => [
      ensureOptionalString('hub:listRuns', args[0], 'sessionId'),
      ensureOptionalInteger('hub:listRuns', args[1], 'limit', 0),
    ],
    (sessionId?: string, limit?: number) => mgr.listRuns(sessionId, limit),
  );

  route(
    'hub:retryLeadSubtask',
    (args) => {
      const channel = 'hub:retryLeadSubtask';
      const routing = ensureOptionalRecord(channel, args[3], 'routing');
      return [
        ensureSessionId(channel, args[0]), ensureString(channel, args[1], 'messageId'), ensureString(channel, args[2], 'subtaskId'),
        routing && {
          agent: ensureAgent(channel, routing.agent, 'routing.agent'),
          model: ensureOptionalString(channel, routing.model, 'routing.model'),
          effort: ensureOptionalEnum(channel, routing.effort, 'routing.effort', ['low', 'medium', 'high', 'xhigh', 'max'] as const),
        },
      ];
    },
    (sessionId: string, messageId: string, subtaskId: string, routing?: TaskWorkerRoute) =>
      mgr.retryLeadSubtask(sessionId, messageId, subtaskId, routing),
  );

  route(
    'hub:retryCouncilEntry',
    (args) => [
      ensureSessionId('hub:retryCouncilEntry', args[0]),
      ensureString('hub:retryCouncilEntry', args[1], 'messageId'),
      ensureString('hub:retryCouncilEntry', args[2], 'entryId'),
      ensureOptionalEnum('hub:retryCouncilEntry', args[3], 'mode', [
        'original',
        'current',
      ] as const),
    ],
    (
      sessionId: string,
      messageId: string,
      entryId: string,
      mode?: 'original' | 'current',
    ) => mgr.retryCouncilEntry(sessionId, messageId, entryId, mode),
  );

  route(
    'hub:listWorkspaceFiles',
    (args) => [
      ensureString('hub:listWorkspaceFiles', args[0], 'workspacePath'),
      ensureOptionalString('hub:listWorkspaceFiles', args[1], 'query'),
      ensureOptionalInteger('hub:listWorkspaceFiles', args[2], 'limit', 0),
    ],
    (workspacePath: string, query?: string, limit?: number) =>
      listFiles(workspacePath, query, limit),
  );

  route(
    'hub:truncateSessionMessages',
    (args) => [
      ensureSessionId('hub:truncateSessionMessages', args[0]),
      ensureInteger('hub:truncateSessionMessages', args[1], 'keepCount', 0),
    ],
    (sessionId: string, keepCount: number) =>
      mgr.truncateSessionMessages(sessionId, keepCount),
  );

  route('hub:getConfig', () => [], () => mgr.getConfig());
  route('hub:markSetupGuideShown', () => [], () => mgr.configStore.markSetupGuideShown());

  route(
    'hub:saveConfig',
    (args) => [ensureRecord('hub:saveConfig', args[0], 'config')],
    (config: AppConfig) => mgr.saveConfig(config),
  );

  route('hub:resetConfig', () => [], () => mgr.resetConfig());
  route('hub:autoDetectPaths', () => [], () => mgr.autoDetectPaths());

  route('hub:updateTape', args => [
    ensureEnum('hub:updateTape', args[0], 'action', ['status','check','download','install','rollback','enable','disable','releases','feedback'] as const),
    ensureOptionalBoolean('hub:updateTape', args[1], 'english'),
  ], (action: import('../shared/tape-update').TapeUpdateAction, english?: boolean) => {
    if (!deps.updateTape) throw new Error('Update service unavailable');
    return deps.updateTape(action,english);
  });
  route('hub:getRuntimeInfo', () => [], () => runtimeInfo());

  route(
    'hub:exportDiagnostics',
    () => [],
    async (): Promise<ExportDiagnosticsResult> => {
      const window = getWindow();
      if (!window || window.isDestroyed()) {
        return { ok: false, error: '主窗口不可用' };
      }
      try {
        const bundle = buildDiagnostics({
          runtimeInfo: runtimeInfo(),
          config: mgr.getConfig(),
          engines: mgr.getEngineStatuses(),
          recentJobs: mgr.listJobs(30),
          recentRuns: mgr.listRuns(undefined, 30),
          approvalAudit: mgr.approvalBroker.listApprovalAudit(50),
          logDir: mgr.getLogsDir(),
          crashLogPath: deps.crashLogPath,
        });
        const stamp = bundle.generatedAt.replace(/[:.]/g, '-');
        const result = await dialog.showSaveDialog(window, {
          title: '导出诊断包',
          defaultPath: resolve(documentsPath(), `tape-diagnostics-${stamp}.json`),
          filters: [
            { name: 'JSON 文件', extensions: ['json'] },
            { name: '所有文件', extensions: ['*'] },
          ],
        });
        if (result.canceled || !result.filePath) {
          return { ok: false, canceled: true };
        }
        writeFileSync(result.filePath, bundle.jsonText, 'utf8');
        return { ok: true, filePath: result.filePath };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
  );

  route(
    'hub:openRuntimePath',
    (args) => [
      ensureEnum('hub:openRuntimePath', args[0], 'target', [
        'dataDir',
        'crashLog',
        'workspace',
        'logsDir',
      ] as const),
      ensureOptionalString('hub:openRuntimePath', args[1], 'workspacePath'),
    ],
    async (
      target: 'dataDir' | 'crashLog' | 'workspace' | 'logsDir',
      workspacePath?: string,
    ) => {
      try {
        if (target === 'dataDir') {
          mkdirSync(deps.dataDir, { recursive: true });
          const error = await deps.shell.openPath(deps.dataDir);
          return error ? { ok: false, error } : { ok: true };
        }
        if (target === 'logsDir') {
          const logsDir = mgr.getLogsDir();
          mkdirSync(logsDir, { recursive: true });
          const error = await deps.shell.openPath(logsDir);
          return error ? { ok: false, error } : { ok: true };
        }
        if (target === 'crashLog') {
          if (!existsSync(deps.crashLogPath)) {
            return { ok: false, error: '当前暂无崩溃日志文件' };
          }
          deps.shell.showItemInFolder(deps.crashLogPath);
          return { ok: true };
        }
        if (target === 'workspace') {
          const candidate =
            typeof workspacePath === 'string' && workspacePath.trim()
              ? resolve(workspacePath.trim())
              : resolve(mgr.getConfig().defaultWorkspace);
          if (!existsSync(candidate)) {
            return { ok: false, error: '工作区目录不存在' };
          }
          const error = await deps.shell.openPath(candidate);
          return error ? { ok: false, error } : { ok: true };
        }
        return { ok: false, error: '不支持的目标路径类型' };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
  );

  route(
    'hub:readFilePreview',
    (args) => [
      ensureString('hub:readFilePreview', args[0], 'rawTarget'),
      ensureOptionalRecord('hub:readFilePreview', args[1], 'opts'),
    ],
    (rawTarget: string, opts?: Parameters<typeof readFilePreview>[1]) => previewFile(rawTarget, opts),
  );

  route(
    'hub:openExternalTarget',
    (args) => [
      ensureString('hub:openExternalTarget', args[0], 'rawTarget'),
      ensureEnum('hub:openExternalTarget', args[1], 'mode', [
        'open',
        'reveal',
        'browser',
      ] as const),
      ensureOptionalRecord('hub:openExternalTarget', args[2], 'opts'),
    ],
    async (
      rawTarget: string,
      mode: 'open' | 'reveal' | 'browser',
      opts?: { workspacePath?: string },
    ) => {
      try {
        if (mode === 'browser') {
          if (!/^https?:\/\//i.test(rawTarget.trim())) {
            return { ok: false, error: '仅支持打开 http/https 外部链接' };
          }
          await deps.shell.openExternal(rawTarget.trim());
          return { ok: true };
        }
        const parsed = parseTarget(rawTarget, opts?.workspacePath);
        if (!parsed) return { ok: false, error: '无法解析目标文件路径' };
        if (!existsSync(parsed.path)) {
          return { ok: false, error: `目标不存在：${parsed.path}` };
        }
        if (mode === 'reveal') {
          deps.shell.showItemInFolder(parsed.path);
          return { ok: true };
        }
        const error = await deps.shell.openPath(parsed.path);
        return error ? { ok: false, error } : { ok: true };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
  );

  route(
    'hub:listJobs',
    (args) => [ensureOptionalInteger('hub:listJobs', args[0], 'limit', 0)],
    (limit?: number) => mgr.listJobs(limit),
  );

  route(
    'hub:setThemeOverlay',
    (args) => [ensureEnum('hub:setThemeOverlay', args[0], 'theme', ['dark', 'light'] as const)],
    (theme: 'dark' | 'light') => {
      if (deps.setThemeOverlay) {
        deps.setThemeOverlay(theme);
        return;
      }
      const window = getWindow();
      if (!window || window.isDestroyed()) return;
      window.setTitleBarOverlay?.({
        color: '#00000000',
        symbolColor: theme === 'light' ? '#6b7280' : '#9ca3af',
        height: 40,
      });
    },
  );

  route(
    'hub:pickWorkspaceFolder',
    (args) => [ensureOptionalString('hub:pickWorkspaceFolder', args[0], 'title')],
    async (title?: string) => {
      const window = getWindow();
      if (!window) return null;
      const current = mgr.getConfig().defaultWorkspace;
      const result = await dialog.showOpenDialog(window, {
        title: title?.trim() || '选择项目工作区文件夹',
        defaultPath: existsSync(current) ? current : deps.appRoot,
        properties: ['openDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      mgr.configStore.addRecentWorkspace(result.filePaths[0]);
      return result.filePaths[0];
    },
  );

  route(
    'hub:pickDirectory',
    (args) => {
      const opts = ensureOptionalRecord('hub:pickDirectory', args[0], 'opts');
      if (opts?.title !== undefined) {
        ensureString('hub:pickDirectory', opts.title, 'opts.title', true);
      }
      if (opts?.defaultPath !== undefined) {
        ensureString('hub:pickDirectory', opts.defaultPath, 'opts.defaultPath', true);
      }
      return [opts];
    },
    async (opts?: { title?: string; defaultPath?: string }) => {
      const window = getWindow();
      if (!window || window.isDestroyed()) return null;
      const result = await dialog.showOpenDialog(window, {
        title: opts?.title || '选择父目录',
        defaultPath: opts?.defaultPath,
        properties: ['openDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0];
    },
  );

  route(
    'hub:createWorkspaceFolder',
    (args) => {
      const options = ensureRecord('hub:createWorkspaceFolder', args[0], 'options');
      ensureString('hub:createWorkspaceFolder', options.parentDir, 'options.parentDir');
      const folderName = ensureString(
        'hub:createWorkspaceFolder',
        options.folderName,
        'options.folderName',
      );
      if (
        folderName === '.' ||
        folderName === '..' ||
        folderName.includes('/') ||
        folderName.includes('\\') ||
        folderName.includes('..') ||
        /[<>:"|?*\x00-\x1f]/.test(folderName)
      ) {
        fail('hub:createWorkspaceFolder', 'options.folderName is not a valid folder name');
      }
      if (options.initGit !== undefined) {
        ensureBoolean('hub:createWorkspaceFolder', options.initGit, 'options.initGit');
      }
      return [options];
    },
    (options: CreateWorkspaceFolderOptions): CreateWorkspaceFolderResult => {
      try {
        const parentDir = resolve(options.parentDir);
        if (!existsSync(parentDir)) {
          return { ok: false, error: '父目录不存在' };
        }
        if (!statSync(parentDir).isDirectory()) {
          return { ok: false, error: '父目录不是文件夹' };
        }

        const folderName = options.folderName.trim();
        if (!folderName) {
          return { ok: false, error: '文件夹名称不能为空' };
        }
        if (folderName === '.' || folderName === '..') {
          return { ok: false, error: '文件夹名称无效' };
        }
        if (folderName.includes('/') || folderName.includes('\\')) {
          return { ok: false, error: '文件夹名称不能包含路径分隔符' };
        }
        if (folderName.includes('..')) {
          return { ok: false, error: '文件夹名称不能包含 ..' };
        }
        if (/[<>:"|?*\x00-\x1f]/.test(folderName)) {
          return { ok: false, error: '文件夹名称包含 Windows 不允许的字符' };
        }

        const targetDir = resolve(parentDir, folderName);
        if (existsSync(targetDir)) {
          if (!statSync(targetDir).isDirectory()) {
            return { ok: false, error: '目标路径已存在且不是文件夹' };
          }
        } else {
          mkdirSync(targetDir, { recursive: true });
        }

        let gitInitialized = false;
        if (options.initGit === true) {
          if (existsSync(resolve(targetDir, '.git'))) {
            gitInitialized = true;
          } else {
            try {
              execFileSync('git', ['init'], {
                cwd: targetDir,
                windowsHide: true,
                stdio: 'ignore',
              });
              gitInitialized = true;
            } catch {
              gitInitialized = false;
            }
          }
        }

        mgr.configStore.addRecentWorkspace(targetDir);
        return { ok: true, path: targetDir, gitInitialized };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
  );

  // -------------------------------------------------------------------------
  // Scheduled tasks
  // -------------------------------------------------------------------------

  route('hub:listSchedules', () => [], () => mgr.listSchedules());

  route(
    'hub:saveSchedule',
    (args) => {
      const input = ensureRecord('hub:saveSchedule', args[0], 'input');
      ensureString('hub:saveSchedule', input.prompt, 'input.prompt');
      ensureString('hub:saveSchedule', input.workspacePath, 'input.workspacePath', true);
      if (input.name !== undefined) ensureString('hub:saveSchedule', input.name, 'input.name');
      if (input.id !== undefined) ensureString('hub:saveSchedule', input.id, 'input.id');
      if (input.enabled !== undefined) {
        ensureBoolean('hub:saveSchedule', input.enabled, 'input.enabled');
      }
      if (input.kind !== undefined) {
        ensureEnum('hub:saveSchedule', input.kind, 'input.kind', [
          'cron',
          'interval',
          'once',
        ] as const);
      }
      if (input.mode !== undefined) {
        ensureEnum('hub:saveSchedule', input.mode, 'input.mode', ['direct', 'lead'] as const);
      }
      if (input.agent !== undefined) ensureAgent('hub:saveSchedule', input.agent, 'input.agent');
      if (input.approvalMode !== undefined) {
        ensureEnum('hub:saveSchedule', input.approvalMode, 'input.approvalMode', [
          'read-only',
          'ask',
          'ai-auto',
          'workspace',
          'full-access',
        ] as const);
      }
      if (input.cron !== undefined) ensureString('hub:saveSchedule', input.cron, 'input.cron', true);
      if (input.runAt !== undefined) {
        ensureString('hub:saveSchedule', input.runAt, 'input.runAt', true);
      }
      if (input.intervalMinutes !== undefined) {
        ensureInteger('hub:saveSchedule', input.intervalMinutes, 'input.intervalMinutes', 1);
      }
      if (input.model !== undefined) {
        ensureString('hub:saveSchedule', input.model, 'input.model', true);
      }
      if (input.sessionId !== undefined) {
        ensureString('hub:saveSchedule', input.sessionId, 'input.sessionId', true);
      }
      return [input];
    },
    (input: ScheduledTaskInput) => mgr.saveSchedule(input),
  );

  route(
    'hub:deleteSchedule',
    (args) => [ensureString('hub:deleteSchedule', args[0], 'id')],
    (id: string) => mgr.deleteSchedule(id),
  );

  route(
    'hub:toggleSchedule',
    (args) => [
      ensureString('hub:toggleSchedule', args[0], 'id'),
      ensureBoolean('hub:toggleSchedule', args[1], 'enabled'),
    ],
    (id: string, enabled: boolean) => mgr.toggleSchedule(id, enabled),
  );

  route(
    'hub:runScheduleNow',
    (args) => [ensureString('hub:runScheduleNow', args[0], 'id')],
    (id: string) => mgr.runScheduleNow(id),
  );

  // -------------------------------------------------------------------------
  // Bot bridge
  // -------------------------------------------------------------------------

  route('hub:getBotStatus', () => [], () => mgr.getBotStatus());

  route(
    'hub:testBotConnection',
    (args) => [
      ensureEnum('hub:testBotConnection', args[0], 'channel', [
        'telegram',
        'feishu',
        'genericWebhook',
      ] as const),
    ],
    (channel: 'telegram' | 'feishu' | 'genericWebhook') => mgr.testBotConnection(channel),
  );

  route('hub:restartBotBridge', () => [], () => mgr.restartBotBridge());

  // -------------------------------------------------------------------------
  // Unified extensions manager
  // -------------------------------------------------------------------------

  route(
    'hub:getExtensions',
    (args) => [ensureOptionalString('hub:getExtensions', args[0], 'workspacePath')],
    (workspacePath?: string) => mgr.getExtensions(workspacePath),
  );

  route(
    'hub:importSkillFolder',
    (args) => [
      ensureOptionalString('hub:importSkillFolder', args[0], 'srcDir'),
      ensureOptionalString('hub:importSkillFolder', args[1], 'title'),
    ],
    async (srcDir?: string, title?: string) => {
      const target =
        srcDir && srcDir.trim()
          ? srcDir
          : await pickExtensionFolder(title?.trim() || '选择技能文件夹');
      if (!target) return null;
      return mgr.importSkillFolder(target);
    },
  );

  route(
    'hub:importSkillUrl',
    (args) => [
      ensureString('hub:importSkillUrl', args[0], 'url'),
      ensureOptionalString('hub:importSkillUrl', args[1], 'customName'),
    ],
    (rawUrl: string, customName?: string) => mgr.importSkillUrl(rawUrl, customName),
  );

  route(
    'hub:toggleSkill',
    (args) => [
      ensureString('hub:toggleSkill', args[0], 'id'),
      ensureBoolean('hub:toggleSkill', args[1], 'enabled'),
    ],
    (id: string, enabled: boolean) => mgr.toggleSkill(id, enabled),
  );

  route(
    'hub:deleteSkill',
    (args) => [ensureString('hub:deleteSkill', args[0], 'id')],
    (id: string) => mgr.deleteSkill(id),
  );

  route(
    'hub:saveMcpServer',
    (args) => {
      const input = ensureRecord('hub:saveMcpServer', args[0], 'input');
      if (input.id !== undefined) ensureString('hub:saveMcpServer', input.id, 'input.id');
      if (input.name !== undefined) ensureString('hub:saveMcpServer', input.name, 'input.name');
      if (input.enabled !== undefined) {
        ensureBoolean('hub:saveMcpServer', input.enabled, 'input.enabled');
      }
      if (input.transport !== undefined) {
        ensureEnum('hub:saveMcpServer', input.transport, 'input.transport', [
          'stdio',
          'http',
        ] as const);
      }
      if (input.command !== undefined) {
        ensureString('hub:saveMcpServer', input.command, 'input.command', true);
      }
      if (input.url !== undefined) {
        ensureString('hub:saveMcpServer', input.url, 'input.url', true);
      }
      if (input.args !== undefined) {
        ensureStringArray('hub:saveMcpServer', input.args, 'input.args');
      }
      if (input.env !== undefined) ensureRecord('hub:saveMcpServer', input.env, 'input.env');
      if (input.headers !== undefined) {
        ensureRecord('hub:saveMcpServer', input.headers, 'input.headers');
      }
      return [input];
    },
    (input: TapeMcpServer) => mgr.saveMcpServer(input),
  );

  route(
    'hub:importMcpJson',
    (args) => [ensureString('hub:importMcpJson', args[0], 'rawJson')],
    (rawJson: string) => mgr.importMcpJson(rawJson),
  );

  route(
    'hub:deleteMcpServer',
    (args) => [ensureString('hub:deleteMcpServer', args[0], 'id')],
    (id: string) => mgr.deleteMcpServer(id),
  );

  route(
    'hub:toggleMcpServer',
    (args) => [
      ensureString('hub:toggleMcpServer', args[0], 'id'),
      ensureBoolean('hub:toggleMcpServer', args[1], 'enabled'),
    ],
    (id: string, enabled: boolean) => mgr.toggleMcpServer(id, enabled),
  );

  route('hub:syncMcpToEngines', () => [], () => mgr.syncMcpToEngines());

  route(
    'hub:testMcpServer',
    (args) => [ensureString('hub:testMcpServer', args[0], 'id')],
    (id: string) => mgr.testMcpServer(id),
  );

  route(
    'hub:importPluginFolder',
    (args) => [
      ensureOptionalString('hub:importPluginFolder', args[0], 'srcDir'),
      ensureOptionalString('hub:importPluginFolder', args[1], 'title'),
    ],
    async (srcDir?: string, title?: string) => {
      const target =
        srcDir && srcDir.trim()
          ? srcDir
          : await pickExtensionFolder(title?.trim() || '选择插件文件夹');
      if (!target) return null;
      return mgr.importPluginFolder(target);
    },
  );

  route(
    'hub:togglePlugin',
    (args) => [
      ensureString('hub:togglePlugin', args[0], 'id'),
      ensureBoolean('hub:togglePlugin', args[1], 'enabled'),
    ],
    (id: string, enabled: boolean) => mgr.togglePlugin(id, enabled),
  );

  route(
    'hub:deletePlugin',
    (args) => [ensureString('hub:deletePlugin', args[0], 'id')],
    (id: string) => mgr.deletePlugin(id),
  );

  return routes;
}

/**
 * Returns a channel-dispatching function used by the Electron registration loop
 * and by unit tests. Validation errors surface as IpcValidationError unchanged.
 */
export function createIpcInvoker(
  routes: IpcRouteDefinition[],
): (channel: string, ...rawArgs: unknown[]) => Promise<unknown> {
  const byChannel = new Map<string, IpcRouteDefinition>();
  for (const route of routes) {
    if (byChannel.has(route.channel)) {
      throw new Error(`Duplicate IPC channel: ${route.channel}`);
    }
    byChannel.set(route.channel, route);
  }
  return async (channel: string, ...rawArgs: unknown[]): Promise<unknown> => {
    const route = byChannel.get(channel);
    if (!route) throw new Error(`Unknown IPC channel: ${channel}`);
    const args = route.validate(rawArgs);
    return route.impl(...args);
  };
}
