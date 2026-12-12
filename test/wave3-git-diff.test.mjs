import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  formatSessionTranscriptMarkdown,
  getFileDiff,
  getWorkspaceGitStatus,
  revertWorkspaceFile,
} from '../dist-electron/core.mjs';

function makeTmpDir(prefix = 'tape-wave3-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test.before((t) => {
  const dir = makeTmpDir('tape-wave3-git-config-');
  const globalConfig = join(dir, 'gitconfig');
  writeFileSync(globalConfig, '', 'utf8');
  const settings = { GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
});

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function initTempRepo() {
  const dir = makeTmpDir('tape-wave3-repo-');
  git(dir, ['init']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'user.email', 'tape-test@example.com']);
  git(dir, ['config', 'user.name', 'Tape Test']);
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'hello.ts'), 'export const greeting = "hello";\n', 'utf8');
  writeFileSync(join(dir, 'README.md'), '# Demo\nLine 1\n', 'utf8');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'initial commit']);
  return dir;
}

test('getWorkspaceGitStatus degrades safely on non-git directory', async () => {
  const dir = makeTmpDir('tape-wave3-nongit-');
  try {
    const status = await getWorkspaceGitStatus(dir);
    assert.equal(status.isGitRepo, false);
    assert.equal(status.files.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('getWorkspaceGitStatus and getFileDiff inspect tracked, staged, untracked, and binary files', async () => {
  const dir = initTempRepo();
  try {
    // 1) Modify tracked file
    writeFileSync(
      join(dir, 'src', 'hello.ts'),
      'export const greeting = "hello world";\nexport const version = 2;\n',
      'utf8',
    );
    // 2) Add and stage a new file
    writeFileSync(join(dir, 'src', 'staged.ts'), 'export const staged = true;\n', 'utf8');
    git(dir, ['add', 'src/staged.ts']);
    // 3) Create untracked text file
    writeFileSync(join(dir, 'notes.txt'), 'untracked line 1\nuntracked line 2\n', 'utf8');
    // 4) Create untracked binary file
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

    const status = await getWorkspaceGitStatus(dir);
    assert.equal(status.isGitRepo, true);
    assert.equal(status.clean, false);
    assert.ok(status.headSha && status.headSha.length >= 7);

    const byPath = new Map(status.files.map((f) => [f.path, f]));
    assert.equal(byPath.get('src/hello.ts')?.status, 'modified');
    assert.ok((byPath.get('src/hello.ts')?.additions ?? 0) >= 2);
    assert.equal(byPath.get('src/staged.ts')?.status, 'added');
    assert.equal(byPath.get('src/staged.ts')?.staged, true);
    assert.equal(byPath.get('notes.txt')?.status, 'untracked');
    assert.equal(byPath.get('blob.bin')?.status, 'untracked');

    // Tracked unified diff
    const trackedDiff = await getFileDiff(dir, 'src/hello.ts');
    assert.equal(Boolean(trackedDiff.binary), false);
    assert.ok(!trackedDiff.error);
    assert.match(trackedDiff.diff, /-\s*export const greeting = "hello";/);
    assert.match(trackedDiff.diff, /\+\s*export const greeting = "hello world";/);

    // Untracked synthetic unified diff
    const untrackedDiff = await getFileDiff(dir, 'notes.txt');
    assert.equal(Boolean(untrackedDiff.binary), false);
    assert.ok(!untrackedDiff.error);
    assert.match(untrackedDiff.diff, /\+untracked line 1/);

    // Binary file detection
    const binDiff = await getFileDiff(dir, 'blob.bin');
    assert.equal(binDiff.binary, true);

    // Path traversal / .git protection (strict fail-fast rejection)
    await assert.rejects(() => getFileDiff(dir, '../outside.txt'), /上级目录|工作区/);
    await assert.rejects(() => getFileDiff(dir, '.git/config'), /\.git/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Git diff scopes expose staged and unstaged changes even when the net patch is empty', async (t) => {
  const dir = initTempRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = 'README.md';
  const original = readFileSync(join(dir, path));
  writeFileSync(join(dir, path), '# Staged\n');
  git(dir, ['add', path]);
  writeFileSync(join(dir, path), original);
  writeFileSync(join(dir, 'new.txt'), 'A new line\n');
  const status = await getWorkspaceGitStatus(dir);
  assert.equal(status.files.find((file) => file.path === path).staged, true);
  assert.equal(status.files.find((file) => file.path === path).unstaged, true);
  assert.equal((await getFileDiff(dir, path)).diff, '');
  assert.match((await getFileDiff(dir, path, 'staged')).diff, /^\+# Staged$/m);
  assert.match((await getFileDiff(dir, path, 'unstaged')).diff, /^-# Staged$/m);
  assert.equal((await getFileDiff(dir, 'new.txt', 'staged')).diff, '');
  assert.match((await getFileDiff(dir, 'new.txt', 'unstaged')).diff, /@@ -0,0 \+1,1 @@\n\+A new line/);
});

test('revertWorkspaceFile enforces two-tier safety for tracked, staged, untracked, and traversal paths', async () => {
  const dir = initTempRepo();
  const siblingFile = join(dir, '..', `tape-sibling-${Date.now()}.txt`);
  writeFileSync(siblingFile, 'do not touch', 'utf8');
  try {
    // Modify tracked file
    writeFileSync(join(dir, 'README.md'), '# Modified\nChanged\n', 'utf8');
    // Stage a modification to src/hello.ts
    writeFileSync(join(dir, 'src', 'hello.ts'), 'export const greeting = "staged";\n', 'utf8');
    git(dir, ['add', 'src/hello.ts']);
    // Untracked file
    writeFileSync(join(dir, 'scratch.tmp'), 'temporary file\n', 'utf8');

    // Revert tracked file
    const rTracked = await revertWorkspaceFile(dir, 'README.md');
    assert.equal(rTracked.ok, true);
    assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), '# Demo\nLine 1\n');

    // Revert staged tracked file
    const rStaged = await revertWorkspaceFile(dir, 'src/hello.ts');
    assert.equal(rStaged.ok, true);
    assert.equal(
      readFileSync(join(dir, 'src', 'hello.ts'), 'utf8'),
      'export const greeting = "hello";\n',
    );

    // Untracked file must be rejected without explicit allowDeleteUntracked: true
    const rUntrackedBlocked = await revertWorkspaceFile(dir, 'scratch.tmp');
    assert.equal(rUntrackedBlocked.ok, false);
    assert.ok(existsSync(join(dir, 'scratch.tmp')));

    // Untracked file deletes cleanly when explicitly confirmed
    const rUntrackedConfirmed = await revertWorkspaceFile(dir, 'scratch.tmp', {
      allowDeleteUntracked: true,
    });
    assert.equal(rUntrackedConfirmed.ok, true);
    assert.equal(existsSync(join(dir, 'scratch.tmp')), false);

    // Path traversal must fail and never delete sibling files
    await assert.rejects(
      () =>
        revertWorkspaceFile(dir, `../${siblingFile.split(/[\\/]/).pop()}`, {
          allowDeleteUntracked: true,
        }),
      /上级目录|工作区/,
    );
    assert.equal(existsSync(siblingFile), true);
  } finally {
    rmSync(siblingFile, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('formatSessionTranscriptMarkdown renders Antigravity/Codex/DSH labels, blackboard, Lead, and Council records', () => {
  const now = '2026-12-09T06:00:00.000Z';
  const session = {
    id: 'sess-wave3-export',
    title: '多引擎无损协作验收',
    workspacePath: 'D:\\agent-hub',
    activeAgent: 'anti',
    engineSessions: { anti: 'anti-thread-1', codex: 'codex-thread-2' },
    pinnedContext: '所有界面展示名必须使用 Antigravity',
    blackboard: {
      goal: '实现三引擎无损上下文切换',
      currentTask: 'Wave 3 Diff 审阅与导出',
      decisions: [
        { id: 'd1', text: '单文件回退必须两步确认', source: 'user', pinned: true, createdAt: now },
      ],
      modifiedFiles: ['src/core/git-diff.ts'],
      openQuestions: [],
      blockers: [],
      artifacts: [],
      checkpoints: [],
      updatedAt: now,
    },
    messages: [
      {
        id: 'm1',
        role: 'user',
        text: '请评审并落地 Git Diff 抽屉',
        createdAt: now,
      },
      {
        id: 'm2',
        role: 'assistant',
        agent: 'anti',
        mode: 'lead',
        status: 'completed',
        text: '已完成核心实现并验证通过。',
        durationMs: 4200,
        usage: { inputTokens: 1200, outputTokens: 350, cachedInputTokens: 800 },
        subtasks: [
          {
            id: 'st1',
            round: 1,
            agent: 'dsh',
            kind: 'task',
            title: '实现 git-diff.ts',
            prompt: '实现 diff 引擎',
            status: 'completed',
            text: '已实现全部函数',
            createdAt: now,
          },
        ],
        createdAt: now,
      },
      {
        id: 'm3',
        role: 'assistant',
        agent: 'anti',
        mode: 'council',
        status: 'completed',
        text: '三方一致同意两步确认方案。',
        councilChair: 'anti',
        councilParticipants: ['anti', 'codex', 'dsh'],
        councilConvergenceKind: 'unanimous',
        councilEntries: [
          {
            id: 'ce1',
            round: 1,
            phase: 'propose',
            agent: 'codex',
            stance: 'propose',
            status: 'completed',
            text: '建议用 execFile 防注入',
            createdAt: now,
          },
          {
            id: 'ce2',
            round: 2,
            phase: 'critique',
            agent: 'dsh',
            stance: 'approve',
            status: 'completed',
            text: '同意 Codex 方案',
            createdAt: now,
          },
        ],
        createdAt: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  const md = formatSessionTranscriptMarkdown(session);
  assert.match(md, /多引擎无损协作验收/);
  assert.match(md, /Antigravity/);
  assert.match(md, /Codex/);
  assert.match(md, /DSH/);
  assert.match(md, /所有界面展示名必须使用 Antigravity/);
  assert.match(md, /单文件回退必须两步确认/);
  assert.match(md, /实现 git-diff\.ts/);
  assert.match(md, /建议用 execFile 防注入/);
  // Never leak bare "Anti" as an engine display label
  assert.doesNotMatch(md, /\bAnti\b(?!gravity)/);
});
