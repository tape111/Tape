import { AGENT_LABELS } from '../shared/agents';
import type {
  AgentId,
  ApprovalAuditEntry,
  ChatMessage,
  ChatMode,
  ChatSession,
  CouncilEntry,
  LeadSubtask,
  TokenUsage,
} from '../shared/types';
import { nowIso } from './fsjson';

/** User-facing engine names. The internal `anti` id is never rendered. */


const MODE_LABELS: Record<ChatMode, string> = {
  direct: '直接对话',
  lead: 'Lead 统筹',
  council: 'Council 讨论',
  meeting: '会议群聊',
};

const MESSAGE_STATUS_LABELS: Record<NonNullable<ChatMessage['status']>, string> = {
  queued: '排队中',
  running: '进行中',
  completed: '已完成',
  failed: '失败',
  canceled: '已取消',
  rate_limited: '限流',
};

const SUBTASK_STATUS_LABELS: Record<LeadSubtask['status'], string> = {
  queued: '排队中',
  running: '执行中',
  completed: '已完成',
  failed: '失败',
  canceled: '已取消',
  rate_limited: '限流',
};

const COUNCIL_STATUS_LABELS: Record<CouncilEntry['status'], string> = {
  queued: '排队中',
  running: '执行中',
  completed: '已完成',
  failed: '失败',
  canceled: '已取消',
  rate_limited: '限流',
};

const COUNCIL_STANCE_LABELS: Record<CouncilEntry['stance'], string> = {
  propose: '提议',
  approve: '同意',
  amend: '修订',
  object: '反对',
};

const COUNCIL_PHASE_LABELS: Record<NonNullable<ChatMessage['councilPhase']>, string> = {
  proposing: '提案中',
  critiquing: '交叉质询中',
  verdict: '主席定稿中',
  done: '已定稿',
};

const CONVERGENCE_LABELS: Record<
  NonNullable<ChatMessage['councilConvergenceKind']>,
  string
> = {
  unanimous: '一致',
  partial: '部分一致',
  none: '未收敛',
};

function cleanInline(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

const approvalOutcomes: Record<NonNullable<ApprovalAuditEntry['outcome']>['status'], string> = {
  applied: '已执行', failed: '执行失败', partial: '部分完成', canceled: '未执行或已取消',
};

function appendOperationReceipts(lines: string[], approvals: ApprovalAuditEntry[]) {
  if (!approvals.length) return;
  lines.push('**操作回执**', '');
  for (const approval of approvals) {
    const outcome = approval.outcome;
    const title = cleanInline(approval.command?.command ?? approval.title);
    const target = outcome?.paths.length ? outcome.paths.join('、') : cleanInline(approval.nativeTool?.target);
    const status = outcome ? approvalOutcomes[outcome.status] : approval.decision === 'deny' ? '已拒绝' : '已批准，执行未确认';
    const fields = [title, status, target, outcome?.exitCode !== undefined ? `退出码 ${outcome.exitCode}` : '',
      cleanInline(outcome?.error)];
    lines.push(`- ${fields.filter(Boolean).join(' · ')}`);
  }
  lines.push('');
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatTimestamp(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return cleanInline(value);
  return [
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
  ].join(' ');
}

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${minutes}m ${pad2(seconds)}s`;
}

function formatNumber(value: number): string {
  return String(Math.trunc(value));
}

function formatUsage(usage?: TokenUsage): string {
  if (!usage) return '';
  const parts: string[] = [];
  if (usage.inputTokens !== undefined) parts.push(`输入 ${formatNumber(usage.inputTokens)}`);
  if (usage.outputTokens !== undefined) parts.push(`输出 ${formatNumber(usage.outputTokens)}`);
  if (usage.cachedInputTokens !== undefined) {
    parts.push(`缓存 ${formatNumber(usage.cachedInputTokens)}`);
  }
  if (usage.thinkingTokens !== undefined) {
    parts.push(`思考 ${formatNumber(usage.thinkingTokens)}`);
  }
  if (usage.totalTokens !== undefined) parts.push(`总计 ${formatNumber(usage.totalTokens)}`);
  return parts.join(' / ');
}

function agentLabel(agent?: AgentId): string {
  return agent ? AGENT_LABELS[agent] : '助手';
}

function agentList(agents?: AgentId[]): string {
  if (!Array.isArray(agents) || agents.length === 0) return '';
  return agents.map((agent) => agentLabel(agent)).join('、');
}

function excerpt(value: string | undefined, maxChars: number): string {
  const flat = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (flat.length === 0) return '';
  return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat;
}

function isMeetingMessage(message: ChatMessage): boolean {
  return (
    message.meetingRunId !== undefined ||
    message.meetingTurnIndex !== undefined ||
    message.meetingPacing !== undefined ||
    message.meetingRole !== undefined ||
    message.meetingPassed === true ||
    message.meetingSummary === true
  );
}

/**
 * User prompts do not persist a mode, so infer it from the assistant turn that
 * follows them. Explicit message fields always win.
 */
function inferMode(messages: readonly ChatMessage[], index: number): ChatMode {
  const message = messages[index];
  if (!message) return 'direct';
  if (message.mode) return message.mode;
  if (isMeetingMessage(message)) return 'meeting';
  if (message.councilEntries !== undefined || message.councilRound !== undefined) return 'council';
  if (message.subtasks !== undefined || message.leadRound !== undefined) return 'lead';

  if (message.role === 'user') {
    for (let cursor = index + 1; cursor < messages.length; cursor += 1) {
      const next = messages[cursor];
      if (!next) continue;
      if (next.role === 'user') break;
      if (next.role !== 'assistant') continue;
      if (next.mode) return next.mode;
      if (isMeetingMessage(next)) return 'meeting';
      if (next.councilEntries !== undefined || next.councilRound !== undefined) return 'council';
      if (next.subtasks !== undefined || next.leadRound !== undefined) return 'lead';
      break;
    }
  }

  return 'direct';
}

function buildMessageMeta(message: ChatMessage, mode: ChatMode): string {
  const parts: string[] = [];
  const timestamp = formatTimestamp(message.createdAt);
  if (timestamp) parts.push(`时间：${timestamp}`);
  parts.push(`模式：${MODE_LABELS[mode]}`);

  if (message.status) parts.push(`状态：${MESSAGE_STATUS_LABELS[message.status]}`);

  const duration = formatDuration(message.durationMs);
  if (duration) parts.push(`耗时：${duration}`);

  const usage = formatUsage(message.usage);
  if (usage) parts.push(`Token：${usage}`);

  if (message.model) parts.push(`模型：${cleanInline(message.model)}`);

  if (mode === 'lead') {
    if (message.leadRound !== undefined) {
      parts.push(
        message.leadMaxRounds
          ? `Lead 第 ${message.leadRound}/${message.leadMaxRounds} 轮`
          : `Lead 第 ${message.leadRound} 轮`,
      );
    }
    if (message.leadMaxDelegations !== undefined) {
      parts.push(`最多委派 ${message.leadMaxDelegations}`);
    }
  }

  if (mode === 'meeting') {
    if (message.meetingTurnIndex !== undefined) {
      parts.push(`会议第 ${message.meetingTurnIndex} 轮`);
    }
    if (message.meetingRole) {
      parts.push(`角色：${cleanInline(message.meetingRole)}`);
    }
    if (message.meetingPassed) parts.push('过麦');
  }

  if (mode === 'council') {
    if (message.councilRound !== undefined) {
      parts.push(
        message.councilMaxRounds
          ? `Council 第 ${message.councilRound}/${message.councilMaxRounds} 轮`
          : `Council 第 ${message.councilRound} 轮`,
      );
    }
    if (message.councilPhase) {
      parts.push(`阶段：${COUNCIL_PHASE_LABELS[message.councilPhase]}`);
    }
    if (message.councilChair) parts.push(`主席：${agentLabel(message.councilChair)}`);
    const participants = agentList(message.councilParticipants);
    if (participants) parts.push(`参与：${participants}`);
    if (message.councilQuorumMet === false) {
      const absent = agentList(message.councilAbsentAgents);
      parts.push(absent ? `法定人数：未满足（缺席：${absent}）` : '法定人数：未满足');
    } else if (message.councilQuorumMet === true) {
      parts.push('法定人数：满足');
    }
    if (message.councilConvergenceKind) {
      parts.push(`收敛：${CONVERGENCE_LABELS[message.councilConvergenceKind]}`);
    }
  }

  return `> ${parts.join(' ｜ ')}`;
}

function appendLeadSubtasks(lines: string[], subtasks: readonly LeadSubtask[]): void {
  lines.push(`#### Lead 子任务摘要（${subtasks.length} 个）`, '');

  subtasks.forEach((subtask, index) => {
    const title = cleanInline(subtask.title) || `子任务 ${subtask.id}`;
    const meta: string[] = [
      `第 ${subtask.round} 轮`,
      agentLabel(subtask.agent),
      subtask.kind === 'review' ? '评审' : '任务',
      SUBTASK_STATUS_LABELS[subtask.status],
    ];

    const duration = formatDuration(subtask.durationMs);
    if (duration) meta.push(duration);

    const subtaskTimestamp = formatTimestamp(subtask.finishedAt || subtask.createdAt);
    if (subtaskTimestamp) meta.push(`时间：${subtaskTimestamp}`);

    const usage = formatUsage(subtask.usage);
    if (usage) meta.push(`Token：${usage}`);

    if (subtask.access) meta.push(subtask.access === 'read' ? '只读' : '可写');

    const writeScopes = Array.isArray(subtask.writeScopes)
      ? subtask.writeScopes.filter(
          (scope) => typeof scope === 'string' && scope.trim().length > 0,
        )
      : [];
    if (writeScopes.length > 0) meta.push(`写入范围：${writeScopes.join('、')}`);

    lines.push(`- **${index + 1}. ${title}** — ${meta.join(' · ')}`);

    const summary = excerpt(subtask.text, 360);
    lines.push(`  - 摘要：${summary || '_（无输出）_'}`);

    if (subtask.error) lines.push(`  - 错误：${cleanInline(subtask.error)}`);
    if (subtask.artifactPath) lines.push(`  - 产物：\`${cleanInline(subtask.artifactPath)}\``);
  });

  lines.push('');
}

function appendCouncilEntries(lines: string[], entries: readonly CouncilEntry[]): void {
  lines.push(`#### Council 讨论摘要（${entries.length} 条）`, '');

  entries.forEach((entry) => {
    const meta: string[] = [
      `第 ${entry.round} 轮`,
      entry.phase === 'propose' ? '提案' : '质询',
      agentLabel(entry.agent),
      `立场：${COUNCIL_STANCE_LABELS[entry.stance]}`,
      COUNCIL_STATUS_LABELS[entry.status],
    ];

    const duration = formatDuration(entry.durationMs);
    if (duration) meta.push(duration);

    const entryTimestamp = formatTimestamp(entry.finishedAt || entry.createdAt);
    if (entryTimestamp) meta.push(`时间：${entryTimestamp}`);

    const usage = formatUsage(entry.usage);
    if (usage) meta.push(`Token：${usage}`);

    if (entry.accessMode) {
      meta.push(entry.accessMode === 'enforced-read-only' ? '强制只读' : '无限制');
    }

    lines.push(`- **${agentLabel(entry.agent)}** — ${meta.join(' · ')}`);

    const summary = excerpt(entry.text, 360);
    lines.push(`  - 摘要：${summary || '_（无输出）_'}`);

    if (entry.error) lines.push(`  - 错误：${cleanInline(entry.error)}`);
    if (entry.artifactPath) lines.push(`  - 产物：\`${cleanInline(entry.artifactPath)}\``);
  });

  lines.push('');
}

import { projectGuidanceTimeline } from '../shared/guidance-timeline';

export function formatSessionTranscriptMarkdown(session: ChatSession): string {
  const messages = Array.isArray(session.messages)
    ? session.messages.filter((message): message is ChatMessage => Boolean(message))
    : [];
  const title = cleanInline(session.title) || '未命名会话';
  const workspace = typeof session.workspacePath === 'string' ? session.workspacePath.trim() : '';
  const lines: string[] = [];

  lines.push(`# ${title}`, '');
  lines.push('> 会话记录导出', '');
  lines.push(`- 会话 ID：\`${session.id}\``);
  lines.push(`- 工作区：${workspace ? `\`${workspace}\`` : '（未设置）'}`);
  lines.push(`- 当前 Agent：${agentLabel(session.activeAgent)}`);
  lines.push(`- 消息数：${messages.length}`);

  const createdAt = formatTimestamp(session.createdAt);
  if (createdAt) lines.push(`- 创建时间：${createdAt}`);
  const updatedAt = formatTimestamp(session.updatedAt);
  if (updatedAt) lines.push(`- 最后更新：${updatedAt}`);
  lines.push(`- 导出时间：${formatTimestamp(nowIso())}`);
  lines.push('');

  lines.push('## 固定上下文', '');
  const pinnedContext =
    typeof session.pinnedContext === 'string' ? session.pinnedContext : '';
  lines.push(pinnedContext.trim().length > 0 ? pinnedContext : '_（无固定上下文）_', '');

  lines.push('## Blackboard 固定决策', '');
  const allDecisions = session.blackboard?.decisions;
  const pinnedDecisions = (Array.isArray(allDecisions) ? allDecisions : []).filter(
    (decision) => Boolean(decision) && decision.pinned && cleanInline(decision.text).length > 0,
  );
  if (pinnedDecisions.length === 0) {
    lines.push('_（无固定决策）_', '');
  } else {
    pinnedDecisions.forEach((decision, index) => {
      lines.push(`${index + 1}. ${cleanInline(decision.text)}`);
    });
    lines.push('');
  }

  lines.push('## 会话记录', '');
  if (messages.length === 0) {
    lines.push('_（暂无消息）_', '');
    return `${lines.join('\n').trimEnd()}\n`;
  }

  const indexById = new Map(messages.map((message, index) => [message.id, index]));
  projectGuidanceTimeline(messages).forEach((message, index) => {
    const mode = inferMode(messages, indexById.get(message.sourceMessageId ?? message.id) ?? index);
    const renderedAgent = message.agent ?? session.activeAgent;
    const roleLabel =
      message.role === 'user'
        ? '用户'
        : message.role === 'system'
          ? message.agent
            ? `系统 · ${agentLabel(message.agent)}`
            : '系统'
          : agentLabel(renderedAgent);
    const timestamp = formatTimestamp(message.createdAt);

    lines.push(`### ${index + 1}. ${roleLabel}${timestamp ? ` · ${timestamp}` : ''}`, '');
    lines.push(buildMessageMeta(message, mode), '');

    const reply = message.replyToPreview;
    if (reply) {
      const quoteAuthor =
        cleanInline(reply.author) || (reply.agent ? agentLabel(reply.agent) : '用户');
      const quoteText = excerpt(reply.excerpt, 120);
      if (quoteText) lines.push(`> 回复 ${quoteAuthor}：「${quoteText}」`, '');
    }

    if (!message.sourceUntrusted && message.approvals?.length) appendOperationReceipts(lines, message.approvals);
    const text = typeof message.text === 'string' ? message.text : '';
    if (text.trim().length > 0) {
      lines.push(text, '');
    } else if (!message.meetingPassed) {
      lines.push('_（无文本）_', '');
    }
    if (message.meetingPassed) {
      lines.push('> 已过麦（本轮无新增观点）', '');
    }

    if (message.error) {
      lines.push(`> 错误：${cleanInline(message.error)}`, '');
    }

    if (Array.isArray(message.subtasks) && message.subtasks.length > 0) {
      appendLeadSubtasks(lines, message.subtasks);
    }
    if (Array.isArray(message.councilEntries) && message.councilEntries.length > 0) {
      appendCouncilEntries(lines, message.councilEntries);
    }
  });

  return `${lines.join('\n').trimEnd()}\n`;
}
