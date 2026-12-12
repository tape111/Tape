import { selectableAgents, AGENT_LABELS as AGENT_LABEL } from '../../shared/agents';
import { MAX_AUTO_MEETING_TURNS, MAX_RELAY_ROUNDS, resolveMeetingHost, resolveMeetingMembers } from '../../core/meeting-protocol';
import { useLocale, useUiCopy } from '../utils/locale';
import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  Pause,
  Play,
  Plus,
  Settings2,
  Square,
  Users,
} from 'lucide-react';
import type {
  AgentId,
  EngineStatusSnapshot,
  MeetingConfig,
  MeetingPacing,
  MeetingStateSnapshot,
} from '../../shared/types';
import { AGENT_META, AgentIcon } from './AgentIcon';
import { useOverlayLayer } from '../utils/overlay-stack';

export interface MeetingHeaderBarProps {
  config: MeetingConfig;
  activeAgent: AgentId;
  engines: EngineStatusSnapshot[];
  meetingState: MeetingStateSnapshot | null;
  hasMessages: boolean;
  summaryPending?: boolean;
  onChangeConfig: (patch: Partial<MeetingConfig>) => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onSummarize: () => void;
  onInsertDivider: () => void;
  onOpenSettings?: () => void;
}





const PACING_OPTIONS: ReadonlyArray<{
  value: MeetingPacing;
  label: string;
  hint: string;
}> = [
  { value: 'relay', label: '接力', hint: '接力：成员按顺序依次发言' },
  { value: 'blind', label: '盲评', hint: '盲评：成员并行独立发言，彼此不可见' },
  { value: 'auto', label: '自由', hint: '自由：自动接力，成员可自行 @ 下一位' },
];

const ROLE_PRESETS = ['架构师', '挑刺评审', '极速调研'] as const;

function meetingStatusText(state: MeetingStateSnapshot | null, ui: ReturnType<typeof useUiCopy>): string {
  if (!state) return '';
  if (state.status === 'paused') return ui('讨论已暂停');
  if (state.status !== 'running') return '';

  const active = new Set<AgentId>();
  if (state.activeAgent) active.add(state.activeAgent);
  for (const agent of state.activeAgents ?? []) active.add(agent);
  const queued = (state.queuedAgents ?? []).filter((agent) => !active.has(agent));

  const parts: string[] = [];
  if (active.size > 0) {
    parts.push(ui('{0} 正在输入…', [...active].map((agent) => AGENT_LABEL[agent]).join(', ')));
  } else {
    parts.push(state.statusText?.trim() || ui('讨论进行中…'));
  }
  if (queued.length > 0) {
    parts.push(ui('等待 {0}', queued.map((agent) => AGENT_LABEL[agent]).join(', ')));
  }
  return parts.join(' · ');
}

/** Compact single-row meeting bar: members, live status, pacing and actions. */
export const MeetingHeaderBar: React.FC<MeetingHeaderBarProps> = ({
  config,
  activeAgent,
  engines,
  meetingState,
  hasMessages,
  summaryPending,
  onChangeConfig,
  onPause,
  onResume,
  onCancel,
  onSummarize,
  onInsertDivider,
  onOpenSettings,
}) => {
  const ui = useUiCopy();
  const { t } = useLocale();
  const AGENTS = selectableAgents(engines);
  const members = resolveMeetingMembers(config.members, AGENTS);
  const pinnedHost = config.host && members.includes(config.host) ? config.host : null;
  const automaticHost = resolveMeetingHost(members, null, activeAgent);
  const host = pinnedHost ?? automaticHost;
  const [roleEditorOpen, setRoleEditorOpen] = useState(false);
  const [roleDraft, setRoleDraft] = useState<{ agent: AgentId; value: string } | null>(null);
  const roleTriggerRef = useRef<HTMLButtonElement | null>(null);
  const roleEditorRef = useRef<HTMLDivElement | null>(null);

  const status = meetingState?.status ?? 'idle';
  const running = status === 'running';
  const paused = status === 'paused';
  const statusText = running || paused ? meetingStatusText(meetingState, ui) : '';
  const inProgress = running || paused;
  const relay = config.pacing === 'relay';
  const maxTurns = relay ? MAX_RELAY_ROUNDS : MAX_AUTO_MEETING_TURNS;
  const limitLabel = relay ? t('接力轮数', 'Relay rounds') : t('发言上限', 'Turn limit');
  const limitValue = relay ? config.relayRounds ?? 1 : config.autoMaxTurns;
  const orderedMembers = host && config.pacing !== 'blind'
    ? [host, ...members.filter((agent) => agent !== host)]
    : members;
  const idleStatus = meetingState?.stopReason === 'converged' ? t('成员没有新的补充', 'No further points')
    : meetingState?.stopReason === 'max_turns' ? t('已达到发言上限', 'Turn limit reached')
      : meetingState?.stopReason === 'speaker_failed' ? t('部分成员发言失败', 'Some replies failed') : '';

  useEffect(() => {
    if (!roleEditorOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (roleEditorRef.current?.contains(target)) return;
      if (roleTriggerRef.current?.contains(target)) return;
      setRoleEditorOpen(false);
      setRoleDraft(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [roleEditorOpen]);

  useOverlayLayer(roleEditorOpen, 70, () => {
    setRoleEditorOpen(false);
    setRoleDraft(null);
    roleTriggerRef.current?.focus({ preventScroll: true });
  });

  const toggleMember = (agent: AgentId) => {
    const included = members.includes(agent);
    if (included && members.length <= 1) return;
    const next = included
      ? members.filter((member) => member !== agent)
      : [...members, agent];
    onChangeConfig({ members: next });
  };

  const moveMember = (index: number, offset: number) => {
    const next = [...orderedMembers];
    const destination = index + offset;
    [next[index], next[destination]] = [next[destination], next[index]];
    onChangeConfig({ members: next });
  };

  const updateRole = (agent: AgentId, value: string) => {
    const roles: Partial<Record<AgentId, string>> = { ...(config.roles ?? {}) };
    if (value.trim()) roles[agent] = value;
    else delete roles[agent];
    onChangeConfig({ roles });
  };

  const roleFor = (agent: AgentId): string => config.roles?.[agent]?.trim() ?? '';

  return (
    <div className="meeting-header-bar" role="region" aria-label={ui("会议群聊控制栏")}>
      <div className="meeting-members-row" role="group" aria-label={ui("会议成员")}>
        {[...orderedMembers, ...AGENTS.filter((agent) => !members.includes(agent))].map((agent) => {
          const included = members.includes(agent);
          const speaking =
            meetingState?.activeAgent === agent ||
            Boolean(meetingState?.activeAgents?.includes(agent));
          const snapshot = engines.find((engine) => engine.agent === agent);
          const engineNote = snapshot
            ? snapshot.state === 'rate_limited'
              ? t(' · 限流中', ' · Rate limited')
              : !snapshot.configured
                ? t(' · 未配置', ' · Not configured')
                : snapshot.activeJobs > 0
                  ? t(' · 运行中', ' · Running')
                  : ''
            : '';
          const role = roleFor(agent);
          const isLastMember = included && members.length <= 1;
          return (
            <button
              key={agent}
              type="button"
              className={`meeting-member-chip agent-${agent}${
                included ? ' is-active' : ' is-muted'
              }${speaking ? ' is-speaking' : ''}`}
              aria-pressed={included}
              aria-label={`${AGENT_LABEL[agent]} ${
                ui(included ? '已加入会议，点击移出' : '未加入会议，点击加入')
              }`}
              title={`${AGENT_LABEL[agent]}${role ? ` · ${role}` : ''}${
                ui(included ? '（点击移出）' : '（点击加入）')
              }${engineNote}${isLastMember ? ui(' · 至少保留一位成员') : ''}`}
              disabled={inProgress || isLastMember}
              onClick={() => toggleMember(agent)}
            >
              {included && relay && <span className="meeting-member-number" aria-hidden="true">{orderedMembers.indexOf(agent) + 1}</span>}
              <AgentIcon agent={agent} size={12} animated={speaking} />
              <span>{AGENT_META[agent].short}</span>
              {role && <span className="meeting-member-role">{role}</span>}
            </button>
          );
        })}
      </div>

      {(statusText || idleStatus) && (
        <div
          className="meeting-live-status"
          role="status"
          aria-live="polite"
          title={statusText || idleStatus}
        >
          {running && (
            <span className="meeting-typing-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          )}
          {inProgress && meetingState && meetingState.maxTurns > 0 && (
            <span className="meeting-progress" aria-label={t('已完成发言数', 'Completed turns')}>
              {meetingState.turnIndex}/{meetingState.maxTurns}
            </span>
          )}
          <span className="meeting-live-status-text">{statusText || idleStatus}</span>
        </div>
      )}

      <div className="meeting-header-actions">
        <div className="meeting-pacing-seg" role="group" aria-label={ui("会议节奏")}>
          {PACING_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={config.pacing === option.value ? 'is-active' : ''}
              aria-pressed={config.pacing === option.value}
              title={ui(option.hint)}
              disabled={inProgress}
              onClick={() => onChangeConfig({ pacing: option.value })}
            >
              {ui(option.label)}
            </button>
          ))}
        </div>

        {config.pacing !== 'blind' && (
          <label className="meeting-max-turns" title={relay
            ? t('每轮每位参与者依次发言一次', 'Each participant speaks once per round')
            : t('单次自由讨论最多发言次数', 'Maximum number of turns in this discussion')}>
            <span>{limitLabel}</span>
            <select
              className="mini-select"
              value={limitValue}
              disabled={inProgress || (relay && members.length < 2)}
              onChange={(event) => onChangeConfig(relay
                ? { relayRounds: Number(event.target.value) }
                : { autoMaxTurns: Number(event.target.value) })}
            >
              {Array.from({ length: maxTurns }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </label>
        )}

        <div className="meeting-quick-actions" role="group" aria-label={ui("会议快捷操作")}>
          <button
            type="button"
            className="action-chip meeting-action-chip"
            disabled={!hasMessages || inProgress || summaryPending}
            onClick={onSummarize}
            title={hasMessages && host ? ui("由 {0} 整理会议纪要", AGENT_LABEL[host]) : ui("整理会议纪要")}
          >
            <FileText size={11} aria-hidden="true" />
            <span>{summaryPending ? t('整理纪要中…', 'Writing minutes…') : t('生成纪要', 'Minutes')}</span>
          </button>
          <button
            type="button"
            className="action-chip meeting-action-chip"
            onClick={onInsertDivider}
            disabled={!hasMessages || inProgress}
            aria-label={ui("插入新议题")}
            title={ui("插入新的议题分隔线，开启下一段讨论")}
          >
            <Plus size={12} aria-hidden="true" />
            <span>{t('新议题', 'New topic')}</span>
          </button>
          {running && (
            <button
              type="button"
              className="action-chip meeting-action-chip"
              onClick={onPause}
              title={ui("暂停当前会议轮次")}
            >
              <Pause size={11} aria-hidden="true" />
              <span>{ui("暂停")}</span>
            </button>
          )}
          {paused && (
            <button
              type="button"
              className="action-chip meeting-action-chip"
              onClick={onResume}
              title={ui("继续当前会议轮次")}
            >
              <Play size={11} aria-hidden="true" />
              <span>{ui("继续")}</span>
            </button>
          )}
          {(running || paused) && (
            <button
              type="button"
              className="action-chip meeting-action-chip meeting-action-danger"
              onClick={onCancel}
              title={ui("停止本次会议")}
            >
              <Square size={10} aria-hidden="true" />
              <span>{ui("停止")}</span>
            </button>
          )}
          <button
            ref={roleTriggerRef}
            type="button"
            className="action-chip meeting-action-chip meeting-role-trigger"
            aria-haspopup="dialog"
            aria-expanded={roleEditorOpen}
            aria-label={ui("设置会议成员角色与简明模式")}
            title={ui("设置成员角色标签与简明模式")}
            onClick={() => setRoleEditorOpen((open) => !open)}
          >
            <Settings2 size={11} aria-hidden="true" />
            <span>{t('会议设置', 'Meeting setup')}</span>
          </button>
        </div>
      </div>

      {roleEditorOpen && (
        <div
          ref={roleEditorRef}
          className="meeting-role-popover"
          role="dialog"
          aria-modal="false"
          aria-label={ui("会议成员角色与简明模式")}
        >
          <div className="meeting-role-popover-head">
            <span>{t('会议设置', 'Meeting setup')}</span>
            <div className="meeting-role-popover-head-actions">
              {onOpenSettings && (
                <button
                  type="button"
                  className="meeting-role-link"
                  onClick={() => {
                    setRoleEditorOpen(false);
                    onOpenSettings();
                  }}
                >
                  {ui("完整设置")}{' '}</button>
              )}
              <button
                type="button"
                className="council-config-close"
                onClick={() => {
                  setRoleEditorOpen(false);
                  roleTriggerRef.current?.focus({ preventScroll: true });
                }}
              >
                {ui("完成")}{' '}</button>
            </div>
          </div>

          <label className="meeting-host">
            <span>{ui('主持')}</span>
            <select className="mini-select" value={pinnedHost ?? ''} disabled={inProgress}
              onChange={(event) => onChangeConfig({ host: members.find((agent) => agent === event.target.value) ?? null })}>
              <option value="">{automaticHost ? ui('自动 · {0}', AGENT_META[automaticHost].short) : ui('自动')}</option>
              {members.map((agent) => <option key={agent} value={agent}>{AGENT_META[agent].short}</option>)}
            </select>
            <small>{config.pacing === 'blind' ? t('主持负责生成纪要', 'The host writes the minutes')
              : t('主持先发言，其余按下方顺序', 'The host opens, followed by the order below')}</small>
          </label>
          {orderedMembers.map((agent, index) => {
            const role = roleFor(agent);
            return (
              <div className="meeting-role-row" key={agent}>
                <span className={`meeting-role-agent agent-${agent}`}>
                  <AgentIcon agent={agent} size={12} />
                  <span>{AGENT_META[agent].short}</span>
                </span>
                <input
                  type="text"
                  className="meeting-role-input"
                  value={roleDraft?.agent === agent ? roleDraft.value : config.roles?.[agent] ?? ''}
                  maxLength={48}
                  placeholder={ui("可选角色，如 架构师")}
                  aria-label={ui("{0} 角色标签", AGENT_LABEL[agent])}
                  onChange={(event) => {
                    const value = event.target.value;
                    setRoleDraft({ agent, value });
                    updateRole(agent, value);
                  }}
                  onBlur={() => setRoleDraft(null)}
                  onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
                />
                <div className="meeting-role-presets" role="group" aria-label={ui("{0} 常用角色", AGENT_LABEL[agent])}>
                  {ROLE_PRESETS.map((preset) => {
                    const selected = role === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        className={`meeting-role-preset${selected ? ' is-active' : ''}`}
                        aria-pressed={selected}
                        onClick={() => updateRole(agent, selected ? '' : preset)}
                      >
                        {ui(preset)}
                      </button>
                    );
                  })}
                </div>
                {config.pacing !== 'blind' && <div className="meeting-order-buttons">
                  <button type="button" disabled={inProgress || index < 2} onClick={() => moveMember(index, -1)}
                    aria-label={t(`${AGENT_LABEL[agent]} 提前发言`, `Move ${AGENT_LABEL[agent]} earlier`)}><ChevronUp size={14} /></button>
                  <button type="button" disabled={inProgress || index === 0 || index === members.length - 1} onClick={() => moveMember(index, 1)}
                    aria-label={t(`${AGENT_LABEL[agent]} 推迟发言`, `Move ${AGENT_LABEL[agent]} later`)}><ChevronDown size={14} /></button>
                </div>}
              </div>
            );
          })}

          <button
            type="button"
            className={`meeting-concise-toggle${config.conciseMode ? ' is-active' : ''}`}
            aria-pressed={config.conciseMode}
            onClick={() => onChangeConfig({ conciseMode: !config.conciseMode })}
            title={ui("简明模式下成员只回复 3-8 句高信息密度内容")}
          >
            <span className="meeting-concise-check" aria-hidden="true">
              {config.conciseMode ? <Check size={11} /> : <Users size={11} />}
            </span>
            <span className="meeting-concise-text">
              <span>{ui("简明模式")}</span>
              <small>{ui("少铺垫、只补充新信息，避免多模型互相复读")}</small>
            </span>
          </button>
        </div>
      )}
    </div>
  );
};

export default MeetingHeaderBar;
