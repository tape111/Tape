import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findWriteScopeConflict,
  parseLeadDispatch,
  runParallelSchedule,
  SharedWriteLockRegistry,
} from '../dist-electron/core.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('findWriteScopeConflict detects overlaps, directory prefixes, and whole-cwd fallback', () => {
  const cwd = 'D:\\agent-hub';
  assert.equal(
    findWriteScopeConflict(
      { cwd, writeScopes: ['src/core/run-store.ts'] },
      { cwd, writeScopes: ['src/core/parallel-scheduler.ts'] },
    ),
    null,
  );
  assert.ok(
    findWriteScopeConflict(
      { cwd, writeScopes: ['src/core'] },
      { cwd, writeScopes: ['src/core/run-store.ts'] },
    ),
  );
  assert.ok(
    findWriteScopeConflict(
      { cwd, writeScopes: ['src/core/run-store.ts'] },
      { cwd },
    ),
  );
  assert.equal(
    findWriteScopeConflict(
      { cwd: 'D:\\agent-hub', writeScopes: ['src/a.ts'] },
      { cwd: 'D:\\other-repo', writeScopes: ['src/a.ts'] },
    ),
    null,
  );
});

test('runParallelSchedule fans out 5 disjoint dsh write tasks in parallel', async () => {
  const cwd = 'D:\\agent-hub';
  const tasks = Array.from({ length: 5 }, (_, i) => ({
    id: `sub-${i + 1}`,
    planId: `t${i + 1}`,
    title: `Worker ${i + 1}`,
    agent: 'dsh',
    access: 'write',
    cwd,
    writeScopes: [`src/mod-${i + 1}.ts`],
  }));

  const result = await runParallelSchedule(
    tasks,
    async (task) => {
      await delay(40);
      return { status: 'completed', result: task.id };
    },
    { maxConcurrentByAgent: { dsh: 5, codex: 1, anti: 2 } },
  );

  assert.equal(result.stats.completed, 5);
  assert.equal(result.stats.failed, 0);
  assert.equal(result.stats.maxObservedParallel, 5);
});

test('runParallelSchedule serializes overlapping writeScopes and reports queueReason', async () => {
  const cwd = 'D:\\agent-hub';
  const active = new Set();
  let overlapDetected = false;
  const reasons = [];

  const tasks = [
    {
      id: 'w1',
      title: 'Edit App.tsx (A)',
      agent: 'dsh',
      access: 'write',
      cwd,
      writeScopes: ['src/renderer/App.tsx'],
    },
    {
      id: 'w2',
      title: 'Edit App.tsx (B)',
      agent: 'dsh',
      access: 'write',
      cwd,
      writeScopes: ['src/renderer/App.tsx'],
    },
    {
      id: 'r1',
      title: 'Read-only review',
      agent: 'codex',
      access: 'read',
      cwd,
    },
  ];

  const result = await runParallelSchedule(
    tasks,
    async (task) => {
      if (task.access === 'write') {
        if (active.has('App.tsx')) overlapDetected = true;
        active.add('App.tsx');
      }
      await delay(35);
      if (task.access === 'write') active.delete('App.tsx');
      return { status: 'completed' };
    },
    {
      maxConcurrentByAgent: { dsh: 5, codex: 1, anti: 2 },
      onStateChange: (u) => {
        if (u.taskId === 'w2' && u.queueReason) reasons.push(u.queueReason);
      },
    },
  );

  assert.equal(overlapDetected, false);
  assert.equal(result.stats.completed, 3);
  assert.ok(reasons.some((r) => r.includes('等待写锁')));
});

test('runParallelSchedule honors DAG dependsOn, propagates failure, and detects cycles', async () => {
  const cwd = 'D:\\agent-hub';
  const order = [];
  const tasks = [
    { id: 't1', planId: 'base', title: 'Base', agent: 'dsh', access: 'write', cwd, writeScopes: ['a.ts'] },
    {
      id: 't2',
      planId: 'next',
      title: 'Next',
      agent: 'dsh',
      access: 'write',
      cwd,
      writeScopes: ['b.ts'],
      dependsOn: ['base'],
    },
    { id: 't3', planId: 'bad', title: 'Bad', agent: 'dsh', access: 'write', cwd, writeScopes: ['c.ts'] },
    {
      id: 't4',
      planId: 'after-bad',
      title: 'After Bad',
      agent: 'dsh',
      access: 'write',
      cwd,
      writeScopes: ['d.ts'],
      dependsOn: ['bad'],
    },
    { id: 'c1', planId: 'cyc1', title: 'Cycle 1', agent: 'dsh', access: 'read', cwd, dependsOn: ['cyc2'] },
    { id: 'c2', planId: 'cyc2', title: 'Cycle 2', agent: 'dsh', access: 'read', cwd, dependsOn: ['cyc1'] },
  ];

  const result = await runParallelSchedule(
    tasks,
    async (task) => {
      order.push(task.id);
      await delay(15);
      if (task.id === 't3') return { status: 'failed', error: 'boom' };
      return { status: 'completed' };
    },
    { maxConcurrentByAgent: { dsh: 5 } },
  );

  assert.ok(order.indexOf('t1') < order.indexOf('t2'));
  assert.ok(!order.includes('t4'));
  assert.ok(!order.includes('c1'));
  assert.ok(!order.includes('c2'));
  assert.equal(result.outcomes.get('t2')?.status, 'completed');
  assert.equal(result.outcomes.get('t4')?.status, 'failed');
  assert.equal(result.outcomes.get('c1')?.status, 'failed');
  assert.equal(result.outcomes.get('c2')?.status, 'failed');
});

test('runParallelSchedule publishes independent completion and dependency skips before a slow peer settles', async () => {
  const cwd = 'D:\\agent-hub';
  const tasks = [
    { id: 'bad', title: 'Rejected proposal', agent: 'dsh', access: 'write', cwd, writeScopes: ['src/bad.ts'] },
    { id: 'dependent', title: 'Dependent', agent: 'dsh', access: 'read', cwd, dependsOn: ['bad'] },
    { id: 'fast', title: 'Independent', agent: 'dsh', access: 'read', cwd },
    { id: 'slow', title: 'Slow peer', agent: 'dsh', access: 'read', cwd },
  ];
  let releaseSlow;
  const slow = new Promise((resolve) => { releaseSlow = resolve; });
  const launched = [];
  const updates = [];
  let settled = false;
  const schedule = runParallelSchedule(tasks, async (task) => {
    launched.push(task.id);
    if (task.id === 'slow') await slow;
    return task.id === 'bad' ? { status: 'failed', error: 'preflight rejection' } : { status: 'completed' };
  }, {
    maxConcurrentByAgent: { dsh: 3 },
    onStateChange: (update) => updates.push(update),
  }).then((result) => { settled = true; return result; });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    assert.ok(!launched.includes('dependent'));
    assert.ok(updates.some((update) => update.taskId === 'slow' && update.status === 'running'));
    assert.ok(updates.some((update) => update.taskId === 'fast' && update.status === 'completed'));
    assert.ok(updates.some((update) => update.taskId === 'bad' && update.status === 'failed'));
    const skipped = updates.find((update) => update.taskId === 'dependent' && update.status === 'failed');
    assert.match(skipped?.queueReason ?? '', /依赖跳过：Rejected proposal/);
    assert.match(skipped?.error ?? '', /preflight rejection/);
  } finally {
    releaseSlow();
    await schedule;
  }
  assert.equal((await schedule).outcomes.get('slow')?.status, 'completed');
});

test('runParallelSchedule retries rate-limited dsh tasks with backoff', async () => {
  const cwd = 'D:\\agent-hub';
  let attempts = 0;
  const result = await runParallelSchedule(
    [
      {
        id: 'rl1',
        title: 'Rate limited once',
        agent: 'dsh',
        access: 'read',
        cwd,
        maxRetries: 1,
      },
    ],
    async () => {
      attempts += 1;
      if (attempts === 1) return { status: 'rate_limited', error: '429' };
      return { status: 'completed', result: 'ok' };
    },
    {
      maxConcurrentByAgent: { dsh: 5 },
      retryDelayMs: () => 10,
    },
  );

  assert.equal(attempts, 2);
  assert.equal(result.stats.completed, 1);
  assert.equal(result.stats.retriesPerformed, 1);
});

test('parseLeadDispatch preserves id, writeScopes, dependsOn, and priority', () => {
  const fence = '```';
  const text = `Plan.\n${fence}tape-dispatch\n${JSON.stringify({
    delegations: [
      {
        id: 'w1',
        to: 'dsh',
        kind: 'task',
        title: 'Build run store',
        prompt: 'Create src/core/run-store.ts',
        sandbox: 'workspace-write',
        writeScopes: ['src/core/run-store.ts', 'test/run-store.test.mjs'],
        priority: 10,
      },
      {
        id: 'w2',
        to: 'codex',
        kind: 'review',
        title: 'Review run store',
        prompt: 'Review src/core/run-store.ts',
        dependsOn: ['w1'],
      },
    ],
  })}\n${fence}`;

  const parsed = parseLeadDispatch(text, { leadAgent: 'anti', maxAllowed: 12 });
  assert.equal(parsed.delegations.length, 2);
  assert.equal(parsed.delegations[0].id, 'w1');
  assert.deepEqual(parsed.delegations[0].writeScopes, [
    'src/core/run-store.ts',
    'test/run-store.test.mjs',
  ]);
  assert.equal(parsed.delegations[0].priority, 10);
  assert.deepEqual(parsed.delegations[1].dependsOn, ['w1']);
  assert.equal(parsed.delegations[1].sandbox, 'read-only');
});

test('Windows cross-drive, \\\\?\\ prefix, and ..cache edge cases in findWriteScopeConflict', () => {
  const cwd = 'D:\\agent-hub';
  // Cross-drive outside path falls back to whole-cwd lock
  assert.ok(
    findWriteScopeConflict(
      { cwd, writeScopes: ['E:\\outside\\a.ts'] },
      { cwd, writeScopes: ['src\\a.ts'] },
    ),
  );
  // Extended \\?\ prefix normalizes to same file as relative path
  assert.ok(
    findWriteScopeConflict(
      { cwd, writeScopes: ['\\\\?\\D:\\agent-hub\\package.json'] },
      { cwd, writeScopes: ['package.json'] },
    ),
  );
  // Legitimate ..cache directory is inside workspace and disjoint from src/a.ts
  assert.equal(
    findWriteScopeConflict(
      { cwd, writeScopes: ['..cache\\a.ts'] },
      { cwd, writeScopes: ['src\\a.ts'] },
    ),
    null,
  );
});

test('missing/truncated dependsOn fails task instead of running early', async () => {
  let ran = false;
  const result = await runParallelSchedule(
    [
      {
        id: 'rev1',
        title: 'Review index',
        agent: 'codex',
        access: 'read',
        cwd: 'D:\\agent-hub',
        dependsOn: ['truncated-index'],
      },
    ],
    async () => {
      ran = true;
      return { status: 'completed' };
    },
    { maxConcurrentByAgent: { codex: 1 } },
  );
  assert.equal(ran, false);
  assert.equal(result.outcomes.get('rev1')?.status, 'failed');
});

test('throwing onStateChange observer never hangs runParallelSchedule', async () => {
  const result = await runParallelSchedule(
    [{ id: 'err1', title: 'Fails', agent: 'dsh', access: 'read', cwd: 'D:\\agent-hub' }],
    async () => {
      await delay(10);
      return { status: 'failed', error: 'boom' };
    },
    {
      maxConcurrentByAgent: { dsh: 2 },
      onStateChange: () => {
        throw new Error('disk full');
      },
    },
  );
  assert.equal(result.stats.failed, 1);
});

test('SharedWriteLockRegistry serializes concurrent runs in same cwd and wakes waiting run', async () => {
  const registry = new SharedWriteLockRegistry();
  const cwd = 'D:\\agent-hub';
  let activeWrites = 0;
  let maxConcurrentWrites = 0;

  const runBatch = (id) =>
    runParallelSchedule(
      [{ id, title: `Write ${id}`, agent: 'dsh', access: 'write', cwd }],
      async () => {
        activeWrites += 1;
        maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
        await delay(40);
        activeWrites -= 1;
        return { status: 'completed' };
      },
      { maxConcurrentByAgent: { dsh: 5 }, sharedWriteLocks: registry },
    );

  const [r1, r2] = await Promise.all([runBatch('runA'), runBatch('runB')]);
  assert.equal(r1.stats.completed, 1);
  assert.equal(r2.stats.completed, 1);
  assert.equal(maxConcurrentWrites, 1);
});

test('AbortSignal immediately cancels retry backoff without waiting for timer', async () => {
  const ac = new AbortController();
  const start = Date.now();
  const promise = runParallelSchedule(
    [{ id: 'ab1', title: 'Retryable', agent: 'dsh', access: 'read', cwd: 'D:\\agent-hub', maxRetries: 2 }],
    async () => ({ status: 'rate_limited', error: '429' }),
    {
      maxConcurrentByAgent: { dsh: 5 },
      signal: ac.signal,
      retryDelayMs: () => 10_000,
    },
  );
  await delay(25);
  ac.abort();
  const result = await promise;
  assert.ok(Date.now() - start < 1_000);
  assert.equal(result.outcomes.get('ab1')?.status, 'canceled');
});
