import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EngineManager,
  UsageStore,
  bootstrapWorkspaceMemory,
  buildContextHandoffCapsule,
  computeCacheHitStats,
  computeWindowUsage,
  deleteUserPreferenceEntry,
  estimateModelContextWindow,
  extractMemorySuggestions,
  getThreadCoverage,
  isBenignCodexConfigWarning,
  isCleanDurableMemoryLine,
  loadUserPreferences,
  loadWorkspaceMemory,
  pruneWorkspaceMemory,
  readWorkspaceMemory,
  saveUserPreferenceEntry,
} from '../dist-electron/core.mjs';

function makeTmpDir(prefix = 'tape-wave4-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('extractMemorySuggestions only suggests strict personal habits/preferences', () => {
  const now = new Date().toISOString();
  const junkLines = [
    '本次 Wave 3 已完成全部落地，npm.cmd test 69/69 通过。',
    '刚刚修复了 src/core/discovery.ts 的闪退报错并已构建验证。',
    '上一轮重构了 SettingsModal.tsx，耗时 4.2s。',
    '在 Windows PowerShell 5.1 下执行命令必须使用 npm.cmd run typecheck。',
    '提交信息必须使用中文，每行不超过 72 字符。',
    'src/core 负责核心逻辑，src/main 负责 Electron 主进程。',
    '必须同时修改 src/a.ts、src/b.ts、src/c.ts、src/d.ts。',
    '类型检查必须始终保持 0 错误。',
    '以后都应该用中文回复吗？',
    '能不能以后都默认使用简洁格式？',
    '是不是每次都要严格遵循这条规则？',
    '这是一段很长的背景说明，'.repeat(12),
    '本次修复已完成，不要使用 npm 作为命令。',
  ];
  const userJunk = {
    id: 'm-junk-user',
    role: 'user',
    text: junkLines.join('\n'),
    createdAt: now,
  };
  const assistantJunk = {
    id: 'm-junk-assistant',
    role: 'assistant',
    agent: 'anti',
    status: 'completed',
    text: junkLines.join('\n'),
    createdAt: now,
  };
  for (const junk of [userJunk, assistantJunk]) {
    const filtered = extractMemorySuggestions(junk, []);
    assert.equal(
      filtered.length,
      0,
      `expected 0 suggestions for ${junk.role} junk, got: ${JSON.stringify(filtered)}`,
    );
  }

  const habitMsg = {
    id: 'm-habit-user',
    role: 'user',
    text: [
      '用户可见界面一律统一显示 Antigravity。',
      '我习惯回答尽量简洁，优先用中文。',
    ].join('\n'),
    createdAt: now,
  };
  const kept = extractMemorySuggestions(habitMsg, []);
  assert.equal(kept.length, 1, `expected exactly one suggestion, got: ${JSON.stringify(kept)}`);
  assert.equal(kept[0].category, 'preference');
  assert.equal(kept[0].reason, '识别到你的个人习惯或长期偏好');
  assert.equal(isCleanDurableMemoryLine(kept[0].text), true, kept[0].text);
});

test('bootstrapWorkspaceMemory distills durable repo facts idempotently', () => {
  const ws = makeTmpDir('tape-boot-ws-');
  try {
    mkdirSync(join(ws, 'src', 'core'), { recursive: true });
    mkdirSync(join(ws, 'src', 'main'), { recursive: true });
    mkdirSync(join(ws, 'src', 'renderer'), { recursive: true });
    writeFileSync(
      join(ws, 'package.json'),
      JSON.stringify({
        name: 'demo-tape-app',
        scripts: {
          typecheck: 'tsc --noEmit',
          build: 'vite build',
          test: 'node --test',
        },
        dependencies: { react: '^19.0.0' },
        devDependencies: { electron: '^36.0.0', typescript: '^5.8.0', vite: '^6.0.0' },
      }),
      'utf8',
    );
    writeFileSync(
      join(ws, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
      'utf8',
    );

    const first = bootstrapWorkspaceMemory(ws);
    assert.ok(first.addedCount >= 3, `expected >= 3 entries, got ${first.addedCount}`);
    assert.ok(first.memory.entries.some((e) => e.category === 'architecture'));
    assert.ok(first.memory.entries.some((e) => e.category === 'command'));
    assert.ok(first.memory.entries.some((e) => e.category === 'convention'));

    // Second run must be strictly idempotent
    const second = bootstrapWorkspaceMemory(ws);
    assert.equal(second.addedCount, 0);
    assert.equal(second.memory.entries.length, first.memory.entries.length);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('isCleanDurableMemoryLine keeps compact facts and rejects noisy blocks', () => {
  const durable = [
    '项目使用 Electron / React / TypeScript。',
    '使用 npm run build 执行构建。',
    'src/core 负责核心逻辑。',
    '用户可见界面一律统一显示 Antigravity。',
    'TypeScript 启用 strict 模式（tsconfig.json）。',
  ];
  for (const line of durable) {
    assert.equal(isCleanDurableMemoryLine(line), true, `should keep: ${line}`);
  }

  const junk = [
    '长'.repeat(161),
    '```ts\nconst x = 1;\n```',
    '{"name":"demo","scripts":{"build":"vite build"}}',
    'TypeError: boom\n    at run (node:internal/modules/cjs/loader:1:1)',
    'https://example.com/docs/reference',
    '- src/a.ts、src/b.ts、src/c.ts、src/d.ts',
    '本轮已完成全部改动，79/79 测试通过，0 错误。',
    '类型检查保持 0 错误。',
    '构建完成，0 错误。',
    '79/79 测试通过。',
    '重启后验证通过。',
    'Wave 4 已修复闪退，重启后验证通过。',
    'Wave4 已修复。',
    '刚刚修改了 src/core/a.ts 并已构建验证。',
    '- src/core、src/main、src/renderer',
    '    at async main (/x.js:1:1)',
    '| 列 A | 列 B |',
  ];
  for (const line of junk) {
    assert.equal(isCleanDurableMemoryLine(line), false, `should reject: ${line}`);
  }
});

test('pruneWorkspaceMemory removes junk blocks and keeps clean headings/entries', () => {
  const ws = makeTmpDir('tape-prune-');
  try {
    mkdirSync(join(ws, '.tape'), { recursive: true });
    const memoryPath = join(ws, '.tape', 'memory.md');
    writeFileSync(
      memoryPath,
      [
        '# 项目记忆',
        '',
        '## 技术栈',
        '- [x] <!-- id:mem-stack cat:architecture --> 项目使用 Electron / React / TypeScript。',
        '- [x] 使用 npm run build 执行构建。',
        '- [x] 使用 npm run build 执行构建。',
        '',
        '本轮已完成全部改动，79/79 测试通过，0 错误。',
        '```ts',
        'const huge = "x";',
        '```',
        '- [x] 刚刚修复了 src/core/a.ts 的闪退并已构建验证。',
        '',
        '## Changelog',
        '- 支持深色模式',
        '',
        '## 构建命令',
        '- [x] 使用 npm run test 执行测试。',
        'https://example.com/a/b',
        '',
        '## 空段',
        '',
        `- [x] ${'长'.repeat(200)}`,
      ].join('\n'),
      'utf8',
    );

    const result = pruneWorkspaceMemory(ws);
    assert.ok(result.removedCount >= 4, `expected removals, got ${result.removedCount}`);
    assert.equal(result.keptCount, 3);
    assert.equal(result.state.entries.length, 3);
    const stackEntry = result.state.entries.find((entry) => entry.text.includes('Electron'));
    assert.ok(stackEntry);
    assert.equal(stackEntry.id, 'mem-stack');
    assert.equal(stackEntry.category, 'architecture');
    const buildEntry = result.state.entries.find((entry) => entry.text.includes('npm run build'));
    assert.ok(buildEntry);
    assert.equal(buildEntry.category, undefined);
    assert.ok(result.state.entries.some((entry) => entry.text.includes('npm run test')));

    const second = pruneWorkspaceMemory(ws);
    assert.equal(second.removedCount, 0);
    assert.equal(second.keptCount, 3);
    assert.equal(second.state.entries.length, 3);

    const text = readFileSync(memoryPath, 'utf8');
    assert.ok(text.includes('# 项目记忆'));
    assert.ok(text.includes('## 技术栈'));
    assert.ok(text.includes('## 构建命令'));
    assert.ok(!text.includes('空段'));
    assert.ok(!text.includes('本轮'));
    assert.ok(!text.includes('79/79'));
    assert.ok(!text.includes('https://'));
    assert.ok(!text.includes('```'));
    assert.ok(!text.includes('刚刚'));
    assert.ok(!text.includes('Changelog'));
    assert.ok(!text.includes('支持深色模式'));
    assert.equal((text.match(/使用 npm run build 执行构建。/g) ?? []).length, 1);

    const state = readWorkspaceMemory(ws);
    assert.equal(state.entries.length, 3);
    assert.equal(state.tapeMemoryPath, memoryPath);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('bootstrapWorkspaceMemory caps lines at 110 chars and entries at 12', () => {
  const ws = makeTmpDir('tape-boot-cap-');
  try {
    for (let index = 0; index < 14; index += 1) {
      mkdirSync(join(ws, 'src', `mod${index}`), { recursive: true });
    }
    writeFileSync(
      join(ws, 'package.json'),
      JSON.stringify({
        name: 'x'.repeat(150),
        scripts: {
          typecheck: 'tsc --noEmit',
          build: `vite build ${'--flag '.repeat(20)}`,
          test: 'node --test',
        },
        dependencies: {
          react: '^19.0.0',
          electron: '^36.0.0',
          typescript: '^5.8.0',
          vite: '^6.0.0',
        },
      }),
      'utf8',
    );

    const result = bootstrapWorkspaceMemory(ws);
    assert.ok(result.memory.entries.length <= 12, `got ${result.memory.entries.length} entries`);
    for (const entry of result.memory.entries) {
      assert.ok(entry.text.length <= 110, `line too long: ${entry.text.length} ${entry.text}`);
      assert.equal(isCleanDurableMemoryLine(entry.text), true, entry.text);
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('bootstrapWorkspaceMemory caps pre-seeded clean memory too', () => {
  const ws = makeTmpDir('tape-boot-preseed-');
  try {
    mkdirSync(join(ws, '.tape'), { recursive: true });
    const seeded = Array.from(
      { length: 15 },
      (_, index) => `- [x] <!-- id:mem-${index} cat:note --> 约定 ${index}：保持简短。`,
    );
    writeFileSync(
      join(ws, '.tape', 'memory.md'),
      `# 项目记忆\n\n${seeded.join('\n')}\n`,
      'utf8',
    );

    const result = bootstrapWorkspaceMemory(ws);
    assert.ok(result.memory.entries.length <= 12, `got ${result.memory.entries.length} entries`);
    for (const entry of result.memory.entries) {
      assert.ok(entry.text.length <= 110, `line too long: ${entry.text.length} ${entry.text}`);
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('loadWorkspaceMemory truncates oversized AGENTS.md with an explicit notice', () => {
  const ws = makeTmpDir('tape-ext-');
  try {
    writeFileSync(join(ws, 'AGENTS.md'), `# AGENTS\n\n${'A'.repeat(4000)}`, 'utf8');
    const state = loadWorkspaceMemory(ws);
    const agents = state.externalFiles.find((file) => file.source === 'agents_md');
    assert.ok(agents);
    assert.ok(agents.chars > 3000);
    assert.ok(agents.preview.includes('已截断'), agents.preview.slice(-80));
    assert.ok(agents.preview.length < agents.chars);
    assert.ok(!state.compiledText.includes('A'.repeat(3500)));
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('extractMemorySuggestions caps suggestions at one preference and rejects path lists/build numbers/long prose', () => {
  const now = new Date().toISOString();
  const junkOnly = {
    id: 'm-junk-only',
    role: 'assistant',
    agent: 'anti',
    status: 'completed',
    text: [
      '必须同时修改 src/a.ts、src/b.ts、src/c.ts、src/d.ts。',
      '必须同时修改 src/a.ts 和 src/b.ts。',
      '必须同时更新 docs/a.png、docs/b.png。',
      '类型检查必须 0 错误。',
      '本次构建完成：79/79 测试通过，0 errors。',
      `必须遵守以下约定：${'这是一段很长的说明，'.repeat(20)}`,
      `必须遵守团队约定：${'这是一段比较长的背景说明，'.repeat(4)}所有导入必须使用绝对路径。`,
      '修改了 src/core/a.ts、src/core/b.ts、src/core/c.ts，79/79 测试通过。',
      '在 Windows PowerShell 5.1 下执行命令必须使用 npm.cmd run typecheck。',
    ].join('\n'),
    createdAt: now,
  };
  assert.equal(extractMemorySuggestions(junkOnly, []).length, 0);

  const mixed = {
    id: 'm-mixed',
    role: 'assistant',
    agent: 'anti',
    status: 'completed',
    text: [
      '用户可见界面一律统一显示 Antigravity。',
      '我习惯回答尽量简洁，优先用中文。',
      '以后回答一律优先使用中文并保持简洁。',
      '提交信息必须使用中文，并且每行不超过 72 字符。',
      '另外一条规则：所有导入必须使用绝对路径。',
    ].join('\n'),
    createdAt: now,
  };
  const suggestions = extractMemorySuggestions(mixed, []);
  assert.equal(suggestions.length, 1, `expected one capped suggestion, got: ${JSON.stringify(suggestions)}`);
  assert.equal(suggestions[0].category, 'preference');
  assert.equal(suggestions[0].reason, '识别到你的个人习惯或长期偏好');
  assert.ok(suggestions[0].text.length <= 120, `suggestion too long: ${suggestions[0].text.length}`);
  assert.equal(isCleanDurableMemoryLine(suggestions[0].text), true, suggestions[0].text);
});

test('global user preferences CRUD is scoped to TAPE_USER_HOME and compiled under the short heading', () => {
  const home = makeTmpDir('tape-user-home-');
  const previousHome = process.env.TAPE_USER_HOME;
  process.env.TAPE_USER_HOME = home;
  try {
    const empty = loadUserPreferences();
    assert.equal(empty.filePath, join(home, '.tape', 'user-preferences.md'));
    assert.deepEqual(empty.entries, []);
    assert.equal(empty.compiledText, '');

    const text = '回答时一律优先使用中文并保持简洁。';
    const saved = saveUserPreferenceEntry({ text, category: 'preference' });
    assert.equal(saved.entries.length, 1);
    assert.equal(saved.entries[0].text, text);
    assert.equal(saved.entries[0].enabled, true);
    assert.equal(saved.entries[0].category, 'preference');
    assert.equal(saved.entries[0].filePath, empty.filePath);
    assert.match(saved.compiledText, /^\[全局个人习惯\]/);
    assert.ok(saved.compiledText.includes(text));
    assert.ok(saved.compiledDigest.length > 0);

    // Idempotent: saving the same normalized text updates rather than duplicates.
    const again = saveUserPreferenceEntry({ text, category: 'preference' });
    assert.equal(again.entries.length, 1);
    const reopened = loadUserPreferences();
    assert.equal(reopened.entries.length, 1);
    const disk = readFileSync(reopened.filePath, 'utf8');
    assert.match(disk, /- \[x\].*<!-- id:/);
    assert.ok(disk.includes(text));

    const entryId = reopened.entries[0].id;
    const disabled = saveUserPreferenceEntry({
      id: entryId,
      text,
      enabled: false,
      category: 'preference',
    });
    assert.equal(disabled.entries[0].enabled, false);
    assert.equal(disabled.compiledText, '');
    assert.equal(disabled.compiledDigest, loadUserPreferences().compiledDigest);

    const reenabled = saveUserPreferenceEntry({
      id: entryId,
      text,
      enabled: true,
      category: 'preference',
    });
    assert.equal(reenabled.entries[0].enabled, true);
    assert.ok(reenabled.compiledText.includes(text));

    const deleted = deleteUserPreferenceEntry(entryId);
    assert.deepEqual(deleted.entries, []);
    assert.equal(deleted.compiledText, '');
    assert.deepEqual(loadUserPreferences().entries, []);
  } finally {
    if (previousHome === undefined) delete process.env.TAPE_USER_HOME;
    else process.env.TAPE_USER_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});

test('completed receipt watermark prevents replaying the omitted backlog', () => {
  const dataDir = makeTmpDir('tape-watermark-data-');
  const appRoot = makeTmpDir('tape-watermark-root-');
  try {
    const mgr = new EngineManager({ appRoot, dataDir });
    const session = mgr.createSession(appRoot, 'anti');
    mgr.sessionStore.setEngineSessionId(session.id, 'anti', 'anti-thread-watermark');
    const now = new Date().toISOString();
    for (let index = 1; index <= 8; index += 1) {
      mgr.sessionStore.appendMessage(session.id, {
        id: `m-${index}`,
        role: index % 2 === 1 ? 'user' : 'assistant',
        agent: index % 2 === 0 ? 'anti' : undefined,
        status: 'completed',
        text: `Old topic ${index}`,
        createdAt: now,
      });
    }

    mgr.recordCompletedThreadSync(session.id, 'anti', 'm-8', 'anti-thread-watermark', {
      source: 'direct',
      sessionId: session.id,
      totalSessionMessages: 8,
      scannedRange: { startIndex: 0, endIndex: 8 },
      includedMessageIds: ['m-7', 'm-8'],
      omittedCount: 5,
      pinnedIncluded: false,
      truncated: true,
      truncationReasons: ['older_messages_omitted:5'],
      deliveredChars: 100,
      budgetChars: 1000,
      capsuleDigest: 'receipt-digest',
      deliveredTo: ['anti'],
      createdAt: now,
    });

    const updated = mgr.getSession(session.id);
    const state = updated.threadSyncStates['anti-thread-watermark'];
    assert.ok(state);
    assert.equal(state.compactedWatermarkIndex, 5);

    const replay = buildContextHandoffCapsule({
      messages: updated.messages,
      targetAgent: 'anti',
      engineSessionId: 'anti-thread-watermark',
      threadSyncState: state,
      maxChars: 4000,
    });
    assert.equal(replay.behindCount, 0);
    assert.equal(replay.capsuleText, '');

    mgr.sessionStore.appendMessage(session.id, {
      id: 'm-9',
      role: 'user',
      status: 'completed',
      text: 'New topic after watermark',
      createdAt: now,
    });
    const next = mgr.getSession(session.id);
    const nextHandoff = buildContextHandoffCapsule({
      messages: next.messages,
      targetAgent: 'anti',
      engineSessionId: 'anti-thread-watermark',
      threadSyncState: state,
      maxChars: 4000,
    });
    assert.equal(nextHandoff.behindCount, 1);
    assert.ok(nextHandoff.capsuleText.includes('New topic after watermark'));
    assert.ok(!nextHandoff.capsuleText.includes('Old topic 1'));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(appRoot, { recursive: true, force: true });
  }
});

test('a freshly compacted thread inherits the Blackboard checkpoint watermark', () => {
  const dataDir = makeTmpDir('tape-fresh-watermark-data-');
  const appRoot = makeTmpDir('tape-fresh-watermark-root-');
  try {
    const mgr = new EngineManager({ appRoot, dataDir });
    const session = mgr.createSession(appRoot, 'anti');
    mgr.sessionStore.setEngineSessionId(session.id, 'anti', 'anti-thread-old');
    const now = new Date().toISOString();
    for (let index = 1; index <= 10; index += 1) {
      mgr.sessionStore.appendMessage(session.id, {
        id: `m-${index}`,
        role: index % 2 === 1 ? 'user' : 'assistant',
        agent: index % 2 === 0 ? 'anti' : undefined,
        status: 'completed',
        text: `Turn ${index} discussion`,
        createdAt: now,
      });
    }

    const result = mgr.compactEngineThread(session.id, 'anti', 'manual');
    assert.equal(result.session.engineSessions.anti, undefined);
    const latestCheckpoint = result.session.blackboard.checkpoints.at(-1);
    assert.ok(latestCheckpoint);
    const coverage = getThreadCoverage(result.session, 'anti', null);
    assert.ok(coverage.threadSyncState);
    assert.equal(
      coverage.threadSyncState.compactedWatermarkIndex,
      latestCheckpoint.toIndex,
    );

    const handoff = buildContextHandoffCapsule({
      messages: result.session.messages,
      targetAgent: 'anti',
      engineSessionId: null,
      threadSyncState: coverage.threadSyncState,
      maxChars: 6000,
    });
    assert.ok(!handoff.capsuleText.includes('Turn 1 discussion'));
    assert.ok(!handoff.capsuleText.includes('Turn 6 discussion'));
    assert.ok(handoff.capsuleText.includes('Turn 7 discussion'));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(appRoot, { recursive: true, force: true });
  }
});

test('benign Codex Custom tool call output warning is classified as non-fatal', () => {
  assert.equal(
    isBenignCodexConfigWarning(
      'codex_core::util: Custom tool call output is missing for call id abc123',
    ),
    true,
  );
  assert.equal(
    isBenignCodexConfigWarning('codex_core::util: Custom tool call output is missing'),
    true,
  );
});

test('usageStore.clearError removes only the sticky error and persists it', () => {
  const dataDir = makeTmpDir('tape-usage-clear-');
  try {
    const store = new UsageStore(dataDir);
    store.recordError('codex', 'sticky failure');
    assert.equal(store.getToday('codex').lastError, 'sticky failure');
    store.clearError('codex');
    assert.equal(store.getToday('codex').lastError, undefined);
    const reopened = new UsageStore(dataDir);
    assert.equal(reopened.getToday('codex').lastError, undefined);
    const disk = readFileSync(join(dataDir, 'usage-daily.json'), 'utf8');
    assert.ok(!disk.includes('sticky failure'));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('model-windows computes honest cache hit rates and context window usage', () => {
  assert.equal(estimateModelContextWindow('anti', 'gemini-4-neon').limitTokens, 1_000_000);
  assert.equal(estimateModelContextWindow('codex', 'gpt-5.4').limitTokens, 272_000);
  assert.equal(estimateModelContextWindow('dsh', 'deepseek-flash').limitTokens, 128_000);
  assert.equal(estimateModelContextWindow('codex', 'some-custom-unlisted-model').limitTokens, null);

  const highCache = computeCacheHitStats({ inputTokens: 10000, cachedInputTokens: 8600 });
  assert.equal(highCache.hitRatePct, 86);
  assert.equal(highCache.tier, 'high');

  const midCache = computeCacheHitStats({ inputTokens: 10000, cachedInputTokens: 3500 });
  assert.equal(midCache.hitRatePct, 35);
  assert.equal(midCache.tier, 'mid');

  const noCache = computeCacheHitStats({ inputTokens: 5000, cachedInputTokens: 0 });
  assert.equal(noCache.hitRatePct, 0);
  assert.equal(noCache.tier, 'none');

  const criticalWin = computeWindowUsage({ inputTokens: 112_000 }, 'dsh', 'deepseek-flash');
  assert.equal(criticalWin.usedPct, 88);
  assert.equal(criticalWin.status, 'critical');

  const unknownWin = computeWindowUsage({ inputTokens: 50_000 }, 'codex', 'mystery-model-x');
  assert.equal(unknownWin.usedPct, null);
  assert.equal(unknownWin.status, 'unknown');
});

test('EngineManager.compactEngineThread checkpoints early messages and clears only the target native binding', () => {
  const dataDir = makeTmpDir('tape-compact-data-');
  const appRoot = makeTmpDir('tape-compact-root-');
  try {
    const mgr = new EngineManager({ appRoot, dataDir });
    const session = mgr.createSession(appRoot, 'anti');
    mgr.sessionStore.setEngineSessionId(session.id, 'anti', 'anti-thread-old');
    mgr.sessionStore.setEngineSessionId(session.id, 'codex', 'codex-thread-keep');

    const now = new Date().toISOString();
    for (let i = 1; i <= 10; i += 1) {
      mgr.sessionStore.appendMessage(session.id, {
        id: `m-${i}`,
        role: i % 2 === 1 ? 'user' : 'assistant',
        agent: i % 2 === 0 ? 'anti' : undefined,
        status: 'completed',
        text: `Turn ${i} discussion about architecture and verification.`,
        createdAt: now,
      });
    }

    const res = mgr.compactEngineThread(session.id, 'anti', 'manual');
    assert.equal(res.agent, 'anti');
    assert.equal(res.previousEngineSessionId, 'anti-thread-old');
    assert.equal(res.checkpointCreated, true);
    assert.equal(res.reason, 'manual');
    assert.equal(res.session.engineSessions.anti, undefined);
    assert.equal(res.session.engineSessions.codex, 'codex-thread-keep');
    assert.ok((res.session.blackboard?.checkpoints?.length ?? 0) >= 1);
    assert.ok(
      res.session.messages.some(
        (m) => m.role === 'system' && m.agent === 'anti' && m.text.includes('压缩'),
      ),
    );
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(appRoot, { recursive: true, force: true });
  }
});
