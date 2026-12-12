import type { ApprovalRequest } from './types';

export function conversationReuseBlock(request: ApprovalRequest, includeFollowUpCommand = true): string | undefined {
  const { details, kind, risk } = request;
  if (kind === 'native_tool') return '原生工具须逐次确认。';
  if (kind === 'permission_escalation' || details.requestedAccess) return '权限升级须逐次确认。';
  if (details.networkAccess !== 'disabled' || details.requestedNetworkAccess) return '复用要求明确禁止联网。';
  if (risk === 'high') return '高风险操作须逐次确认。';
  if (includeFollowUpCommand && details.followUpCommand?.risk === 'high') {
    return '高风险命令须逐次确认。仅批准文件时可记住。';
  }
  const concrete = (kind === 'workspace_write' && details.fileChanges?.length && !details.command && !details.commandPreview) ||
    (kind === 'command_exec' && details.command && !details.fileChanges);
  if (!concrete || details.tasks?.length || details.deniedActions?.length) return '复用需要明确的文件或命令范围。';
}
