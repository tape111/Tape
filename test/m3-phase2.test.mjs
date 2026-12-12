import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAttachmentPromptSection,
  buildCodexSpawnSpec,
  buildContextHandoffCapsule,
  buildDeterministicCheckpoint,
  compileBlackboardCapsule,
  compileReferencedSessionCapsule,
  createEmptyBlackboard,
  deleteWorkspaceMemoryEntry,
  discoverCapabilities,
  extractDeterministicBlackboardUpdate,
  extractMemorySuggestions,
  loadWorkspaceMemory,
  mutateBlackboardDecisions,
  parseLeadDispatch,
  saveImageAttachment,
  saveWorkspaceMemoryEntry,
  SessionStore,
  toggleExternalMemorySource,
} from '../dist-electron/core.mjs';

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('M3 workspace memory: CRUD on .tape/memory.md + read-only AGENTS.md/CLAUDE.md toggle & cache digest', () => {
  const ws = makeTempDir('tape-mem-');
  try {
    writeFileSync(join(ws, 'AGENTS.md'), '# Project Rules\nUse npm.cmd on Windows.\n', 'utf8');
    writeFileSync(join(ws, 'CLAUDE.md'), '# Claude Rules\nNever edit vendor/.\n', 'utf8');

    const s1 = saveWorkspaceMemoryEntry(ws, {
      text: '所有用户可见界面一律显示 Antigravity，不要简写 Anti',
      category: 'constraint',
      enabled: true,
    });
    assert.equal(s1.entries.length, 1);
    assert.equal(s1.externalFiles.length, 2);
    assert.ok(s1.compiledText.includes('[工作区项目记忆]'));
    assert.ok(s1.compiledText.includes('Antigravity'));
    assert.ok(s1.compiledText.includes('AGENTS.md'));
    assert.ok(s1.compiledText.includes('CLAUDE.md'));
    const digest1 = s1.compiledDigest;

    // Reloading produces byte-identical compiledText & digest for Prompt Cache
    const s2 = loadWorkspaceMemory(ws);
    assert.equal(s2.compiledText, s1.compiledText);
    assert.equal(s2.compiledDigest, digest1);

    // Toggle off CLAUDE.md
    const s3 = toggleExternalMemorySource(ws, 'claude_md', false);
    assert.ok(!s3.compiledText.includes('CLAUDE.md'));
    assert.ok(s3.compiledText.includes('AGENTS.md'));
    assert.notEqual(s3.compiledDigest, digest1);

    // Delete entry
    const s4 = deleteWorkspaceMemoryEntry(ws, s1.entries[0].id);
    assert.equal(s4.entries.length, 0);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('M3 blackboard: deterministic updates, worker scope isolation with upstream DAG artifacts, checkpoints & @session pull', () => {
  let bb = createEmptyBlackboard();
  bb = mutateBlackboardDecisions(bb, {
    goal: '落地 M3 与 Phase 2',
    addDecision: '界面一律使用 Antigravity 全称',
  });
  assert.equal(bb.decisions.length, 1);
  assert.equal(bb.decisions[0].pinned, true);

  const session = {
    id: 'sess-1',
    title: '架构升级会话',
    workspacePath: 'D:\\agent-hub',
    activeAgent: 'anti',
    engineSessions: {},
    blackboard: bb,
    messages: [
      { id: 'u1', role: 'user', text: '请先规划上下文架构并保持 Prompt Cache', createdAt: '2026-12-09T00:00:00Z' },
      {
        id: 'a1',
        role: 'assistant',
        agent: 'anti',
        status: 'completed',
        text: '以后回答一律优先使用中文并保持简洁。',
        subtasks: [
          {
            id: 'st1',
            planId: 't1',
            round: 1,
            agent: 'dsh',
            kind: 'task',
            writeScopes: ['src/core/blackboard.ts'],
            title: '实现黑板模块',
            prompt: 'build blackboard',
            status: 'completed',
            text: 'done',
            artifactPath: 'D:\\agent-hub\\data\\jobs\\j1\\final.txt',
            createdAt: '2026-12-09T00:00:05Z',
          },
        ],
        createdAt: '2026-12-09T00:00:10Z',
      },
    ],
    createdAt: '2026-12-09T00:00:00Z',
    updatedAt: '2026-12-09T00:00:10Z',
  };

  const updatedBb = extractDeterministicBlackboardUpdate(session, session.messages[1]);
  assert.ok(updatedBb.modifiedFiles.includes('src/core/blackboard.ts'));
  assert.ok(updatedBb.artifacts.some((a) => a.path.includes('final.txt')));
  session.blackboard = updatedBb;

  // Worker mode gets Layer-A hard guardrails + upstream DAG handoff without raw chat bloat
  const workerCapsule = compileBlackboardCapsule({
    session,
    mode: 'worker',
    upstreamSubtasks: [
      {
        id: 't1',
        title: '实现黑板模块',
        agent: 'dsh',
        status: 'completed',
        summary: '已导出 compileBlackboardCapsule',
        artifactPath: 'D:\\agent-hub\\data\\jobs\\j1\\final.txt',
      },
    ],
  });
  assert.ok(workerCapsule.text.includes('Antigravity 全称'));
  assert.ok(workerCapsule.text.includes('实现黑板模块'));
  assert.ok(workerCapsule.text.includes('final.txt'));

  // Deterministic checkpoint
  const cp = buildDeterministicCheckpoint(session.messages, 0, 1);
  assert.ok(cp && cp.summary.length > 0);
  assert.equal(cp.generator, 'deterministic');

  // Explicit @session reference compilation
  const refCapsule = compileReferencedSessionCapsule(session);
  assert.ok(refCapsule.includes('架构升级会话'));
  assert.ok(refCapsule.includes('Antigravity 全称'));

  // Confirmable memory suggestions (strict personal habit/preference only)
  const suggestions = extractMemorySuggestions(session.messages[1], []);
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].category, 'preference');
  assert.equal(suggestions[0].reason, '识别到你的个人习惯或长期偏好');
  // Deduplicated once saved
  const duped = extractMemorySuggestions(
    session.messages[1],
    suggestions.map((s) => ({
      id: s.id,
      text: s.text,
      enabled: true,
      source: 'tape',
      filePath: 'x',
    })),
  );
  assert.equal(duped.length, 0);
});

test('M3 context-sync: workspace memory sits at static prefix top and is deduped per thread + legacy M1 fix', () => {
  const messages = [
    { id: 'u1', role: 'user', text: '旧问题', createdAt: '2026-12-09T00:00:00Z' },
    {
      id: 'a1',
      role: 'assistant',
      agent: 'anti',
      status: 'completed',
      text: '旧回答（无 engineSessionId）',
      createdAt: '2026-12-09T00:00:01Z',
    },
    { id: 'u2', role: 'user', text: 'Codex 问题', createdAt: '2026-12-09T00:00:02Z' },
    {
      id: 'a2',
      role: 'assistant',
      agent: 'codex',
      engineSessionId: 'codex-t1',
      status: 'completed',
      text: 'Codex 回答',
      createdAt: '2026-12-09T00:00:03Z',
    },
  ];

  // First sync to anti thread delivers workspace memory at top, skips legacy u1/a1 <= lastCoveredIndex
  const first = buildContextHandoffCapsule({
    messages,
    targetAgent: 'anti',
    engineSessionId: 'anti-t1',
    threadSyncState: {
      agent: 'anti',
      coveredMessageIds: [],
      lastCoveredIndex: 1,
      updatedAt: '2026-12-09T00:00:02Z',
    },
    workspaceMemoryText: '[工作区项目记忆]\n- 使用 npm.cmd',
    workspaceMemoryDigest: 'sha256:mem1',
    workspaceMemoryCount: 1,
  });
  assert.ok(first.capsuleText.startsWith('[工作区项目记忆]'));
  assert.equal(first.receipt.workspaceMemoryDigest, 'sha256:mem1');
  assert.ok(!first.receipt.includedMessageIds.includes('a1'));
  assert.ok(first.receipt.includedMessageIds.includes('a2'));

  // Second turn on same thread with same workspaceMemoryDigest and covered IDs sends empty capsule (0 extra tokens!)
  const second = buildContextHandoffCapsule({
    messages,
    targetAgent: 'anti',
    engineSessionId: 'anti-t1',
    threadSyncState: {
      agent: 'anti',
      coveredMessageIds: ['u2', 'a2'],
      lastCoveredIndex: 3,
      workspaceMemoryDigest: 'sha256:mem1',
      updatedAt: '2026-12-09T00:00:04Z',
    },
    workspaceMemoryText: '[工作区项目记忆]\n- 使用 npm.cmd',
    workspaceMemoryDigest: 'sha256:mem1',
    workspaceMemoryCount: 1,
  });
  assert.equal(second.capsuleText, '');
});

test('Phase 2 attachments + codex --image + capabilities discovery + lead contextMode + session pin/archive', () => {
  const dir = makeTempDir('tape-att-');
  try {
    // 1x1 transparent PNG
    const pngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const att = saveImageAttachment(dir, { name: 'shot.png', mimeType: 'image/png', base64: pngBase64 });
    assert.ok(existsSync(att.path));
    assert.ok(att.dataUrl?.startsWith('data:image/png;base64,'));
    const section = buildAttachmentPromptSection([att]);
    assert.ok(section.includes('[用户附带图片]'));
    assert.ok(section.includes(att.path));

    // Reject unsupported mime
    assert.throws(
      () => saveImageAttachment(dir, { name: 'a.svg', mimeType: 'image/svg+xml', base64: 'PHN2Zz4=' }),
      /不支持的图片类型/,
    );

    // Codex adapter passes --image for existing attachment files
    const fakeExe = join(dir, 'codex.exe');
    writeFileSync(fakeExe, '', 'utf8');
    const spec = buildCodexSpawnSpec(
      {
        exePath: fakeExe,
        autoDiscover: false,
        defaultModel: 'gpt-5.4',
        defaultSandbox: 'read-only',
        maxConcurrent: 1,
        timeoutMs: 60000,
      },
      {
        sessionId: 's1',
        messageId: 'm1',
        cwd: dir,
        label: 'test',
        prompt: 'check image',
        imagePaths: [att.path],
      },
      dir,
      'job1',
    );
    const imgFlagIdx = spec.args.indexOf('--image');
    assert.ok(imgFlagIdx >= 0);
    assert.equal(spec.args[imgFlagIdx + 1], att.path);

    // Capabilities discovery finds workspace rules
    mkdirSync(join(dir, '.tape'), { recursive: true });
    writeFileSync(join(dir, '.tape', 'memory.md'), '- rule 1\n', 'utf8');
    writeFileSync(join(dir, 'AGENTS.md'), '# agents\n', 'utf8');
    const caps = discoverCapabilities(dir);
    assert.ok(caps.items.some((i) => i.kind === 'rule' && i.scope === 'workspace'));

    // Lead protocol parses contextMode
    const parsed = parseLeadDispatch(
      '```tape-dispatch\n{"delegations":[{"id":"t1","to":"dsh","kind":"task","title":"work","prompt":"do it","contextMode":"handoff"}]}\n```',
      { leadAgent: 'anti', maxAllowed: 4 },
    );
    assert.equal(parsed.delegations.length, 1);
    assert.equal(parsed.delegations[0].contextMode, 'handoff');

    // SessionStore pin & archive sorting
    const store = new SessionStore(dir);
    const sA = store.create(dir, 'anti');
    const sB = store.create(dir, 'codex');
    store.updateMeta(sA.id, { pinned: true });
    const summaries = store.listSummaries();
    assert.equal(summaries[0].id, sA.id);
    assert.equal(summaries[0].pinned, true);
    store.updateMeta(sA.id, { archived: true });
    const afterArchive = store.listSummaries().find((s) => s.id === sA.id);
    assert.equal(afterArchive?.archived, true);
    assert.equal(afterArchive?.pinned, undefined);
    void sB;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
