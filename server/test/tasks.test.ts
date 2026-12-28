import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { groupConsolidationCandidates, scanConsolidation } from '../src/upkeep/consolidate-scan.ts';
import { runReviewBatch } from '../src/intake/review-worker.ts';
import { executeTask, runTaskBatch } from '../src/upkeep/task-worker.ts';
import { claimTask } from '../src/tasks/tasks.ts';
import { lockReviewWrites } from '../src/shared/db.ts';
import { embeddingVector } from './fixtures.ts';
import { createDraft, mockModels, retrievalFixture, toolMessage, toolReply, verdict } from './retrieval-fixtures.ts';

const signal = () => new AbortController().signal;
const beforeScan = new Date('2026-11-20T00:00:00Z');
const consolidation = { title: 'Combined', sections: ['sections/combined.md'], tags: ['combined'], reason: 'Includes each original.' };
const writeConsolidation = () => toolReply('write_file', { path: 'sections/combined.md', content: 'The complete combined body' });
const samePages = { same: [[1, 2]], overview: null, reason: 'Both record one matter.' };
async function configure(f: Awaited<ReturnType<typeof retrievalFixture>>) {
  await f.db.query('update tenant set automation_user_id = $2 where id = $1', [f.user.tenant_id, f.user.id]);
}

test('MCP quality feedback merges before claim and remains separate afterwards', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const page = await f.seed('Correction target', { body: 'The original claim' });
  const report = (session_id: string) => f.mcp('feedback', {
    session_id, items: [{ page_id: page, rev: 1, type: 'wrong', note: session_id }]
  });
  for (const session of ['first note', 'second note']) {
    assert.deepEqual(await report(session), { items: [{ accepted: true }] });
  }
  const claimed = (await claimTask(f.db))!.task;
  const input = claimed.input;
  assert.deepEqual(await report('after claim'), { items: [{ accepted: true }] });
  assert.deepEqual(await f.db.query(
    "select input from task where kind = 'correct' and page_ids = array[$1::uuid]", [page]), [{ input }]);
  const saved = await f.db.query<{ id: string; note: string }>(
    'select id, note from feedback where page_id = $1 order by note', [page]);
  assert.deepEqual(saved.map(({ note }) => note), ['after claim', 'first note', 'second note']);
  mockModels(t, () => toolReply('submit_correction', {
    title: 'Corrected detail', body: 'The corrected claim', tags: ['correction'], reason: 'Feedback provides the correction'
  }));
  await executeTask(f.db, claimed, signal());
  const { draft } = await f.taskItem(claimed.id);
  const { evidence } = await f.result('draft/get', { id: draft.id });
  assert.deepEqual(evidence.filter(({ locator }: { locator: string }) => locator.startsWith('feedback:'))
    .map(({ locator }: { locator: string }) => locator).sort(), saved.slice(1).map(({ id }) => `feedback:${id}`).sort());
});

test('a stale feedback correction ends after a conflict rejection without another run', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const page = await f.seed('Conflict target', { body: 'Original' });
  await f.mcp('feedback', {
    items: [{ page_id: page, rev: 1, type: 'wrong', note: 'Correct the original' }]
  });
  const { draft_id: independent } = await f.result('draft/submit', {
    op: 'update', target_page_id: page, base_rev: 1, proposed: { body: 'Independent update' },
    source_type: 'tool_verified', evidence: [{ locator: 'file:independent' }]
  });
  mockModels(t, ({ context }) => context?.stage === 'correct' ? toolReply('submit_correction', {
    body: 'Update based on feedback', tags: ['correction'], reason: 'Corrects the original'
  }) : context?.stage === 'tag' ? { tags: ['independent'] } : verdict());
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  const { items: [task] } = await f.result('task/list', { kind: 'correct' });
  const approval = await f.result('draft/approve', { id: independent, reason: 'Publish independent update' });
  assert.equal(approval.state, 'approved');
  await runReviewBatch(f.db, {});
  const draft = await f.result('draft/get', { id: task.draft.id });
  assert.deepEqual([draft.state, draft.decision.reason], ['rejected', 'conflict']);
  const runs = () => f.db.query(`
    select r.id from agent_run r join conversation c on c.id = r.conversation_id
    where c.task_id = $1 order by r.id`, [task.id]);
  const firstRun = await runs();
  assert.equal(firstRun.length, 1);
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  assert.deepEqual(await runs(), firstRun);
  assert.deepEqual(await f.db.query("select state, page_revs from task where kind = 'correct' and page_ids = array[$1::uuid]",
    [page]), [{ state: 'done', page_revs: [1] }]);
});

test('人工单页整理不写指令时按当前版本带说明的负面反馈整理', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const page = await f.seed('Feedback target', { body: 'The original claim' });
  const plain = await f.seed('Feedback without note', { body: 'Nothing explained' });
  await f.mcp('feedback', { items: [
    { page_id: page, rev: 1, type: 'stale', note: 'The claim is outdated' },
    { page_id: plain, rev: 1, type: 'wrong' }
  ] });
  const noted = async (id: string) => (await f.result('page/get', { id })).noted_quality_feedback;
  assert.deepEqual([await noted(page), await noted(plain)], [1, 0]);
  assert.deepEqual((await f.result('page/get', { id: plain })).feedback, { wrong: 1 });
  let correcting = false;
  mockModels(t, () => correcting
    ? toolReply('submit_correction', { body: 'The updated claim', tags: ['correction'], reason: 'Follows the feedback' })
    : toolReply('submit_correction', { no_change: true, reason: 'Not now' }));
  await runTaskBatch(f.db, {}, signal(), beforeScan);

  const missing = await f.post('task/create', { kind: 'correct', page_ids: [plain] });
  assert.equal(missing.statusCode, 400);
  assert.deepEqual([missing.json().details.reason, missing.json().details.fields], ['invalid_input', [{ field: 'instruction', reason: 'required' }]]);

  correcting = true;
  const created = await f.createTask({ kind: 'correct', page_ids: [page] });
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  const { draft } = await f.taskItem(created.id);
  const { evidence } = await f.result('draft/get', { id: draft.id });
  const [feedback] = await f.db.query<{ id: string }>('select id from feedback where page_id = $1', [page]);
  assert.deepEqual(evidence.map(({ locator }: { locator: string }) => locator).filter((l: string) => l.startsWith('feedback:')),
    [`feedback:${feedback.id}`]);
});

test('daily scans use corroborated tag evidence once and defer evidence for a running refresh', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const locked = await f.seed('Locked tag evidence', { body: 'A HYDRAULICS guide.', tags: ['keep'] });
  const removal = await f.seed('Removal evidence', { tags: ['obsolete'] });
  const failed = await f.seed('Failed tag evidence', { body: 'The gaskets fit.' });
  const single = await f.seed('Single session evidence', { body: 'A spindle fits.' });
  const mixed = await f.seed('Mixed tag evidence', { body: 'A shaft and a bearing fit.', tags: ['oldterm'] });
  const working = await f.seed('Running tag refresh', { body: 'A turbine guide.' });
  for (const page of [locked, failed, single, mixed, working]) await f.chunks(page, embeddingVector(1));
  await f.result('page/tags/set', { id: locked, tags: ['keep'], locked: true,
    expected: { tags: ['keep'], tags_locked: false } });
  const ordinary = await f.createTask({ kind: 'refresh_tags', page_ids: [working] });
  const claimed = (await claimTask(f.db))!.task;
  assert.equal(claimed.id, ordinary.id);
  const queued = await f.createTask({ kind: 'refresh_tags', page_ids: [locked] });
  mockModels(t, ({ context }) => {
    if (context?.stage !== 'tag') return;
    if (!context.evidence) return { tags: ['ordinary'] };
    if (context.id === failed) return new Response(null, { status: 401 });
    return { tags: context.evidence.add.length ? context.evidence.add
      : context.evidence.remove.includes('obsolete') ? ['replacement'] : ['unexpected'] };
  });
  async function vote(page_id: string, q: string, type: 'helpful' | 'irrelevant', session_id: string) {
    const { request_id } = await f.mcp('query', { q, rows: 50 });
    await f.log(request_id);
    assert.deepEqual(await f.mcp('feedback', { session_id, items: [{ page_id, rev: 1, type, request_id }] }),
      { items: [{ accepted: true }] });
  }
  for (const session of ['one', 'two']) {
    await vote(locked, 'hydraulics', 'helpful', session);
    await vote(removal, 'obsolete', 'irrelevant', session);
    await vote(failed, 'gaskets', 'helpful', session);
    await vote(single, 'spindle', 'helpful', 'same');
    await vote(working, 'turbine', 'helpful', session);
  }
  await vote(mixed, 'shaft', 'helpful', 'one');
  await vote(mixed, 'bearing', 'helpful', 'two');
  await vote(mixed, 'oldterm', 'irrelevant', 'two');

  const refreshes = () => f.db.query<{ id: string; page_id: string; state: string }>(`
    select id, page_ids[1] as page_id, state from task where kind = 'refresh_tags' order by created_at, id`);
  const scan = (day: number) => scanConsolidation(f.db, {}, new Date(`2026-11-${day}T19:00:00Z`),
    async () => assert.fail('Unexpected scan failure'), signal());
  await scan(20);
  const firstTasks = await refreshes();
  assert.deepEqual(firstTasks.map(({ page_id }) => page_id).sort(), [locked, removal, failed, working].sort());
  assert.equal(firstTasks.find(({ page_id }) => page_id === locked)?.id, queued.id);
  assert.equal(firstTasks.find(({ page_id }) => page_id === working)?.state, 'running');
  await executeTask(f.db, claimed, signal());
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  const lockedPage = await f.result('page/get', { id: locked });
  assert.deepEqual([lockedPage.tags, lockedPage.tags_locked], [['keep', 'hydraulics'], true]);
  assert.deepEqual((await f.result('page/get', { id: removal })).tags, ['replacement']);
  assert.deepEqual((await f.result('page/get', { id: working })).tags, ['ordinary']);
  const firstFailure = (await refreshes()).filter(({ page_id }) => page_id === failed);
  assert.equal(firstFailure[0].state, 'failed');

  await scan(21);
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  const after = await refreshes();
  assert.deepEqual(after.filter(({ page_id }) => page_id === failed), firstFailure);
  assert.equal(after.length, firstTasks.length + 1);
  assert.deepEqual((await f.result('page/get', { id: working })).tags, ['turbine']);
});

test('consolidation publishes to the page with in-window helpful sessions before recalls', async t => {
  const f = await retrievalFixture(t);
  const recalled = await f.seed('recall calibration', { body: 'Most recalled original' });
  const helpful = await f.seed('helpful calibration', { body: 'The original that helped' });
  mockModels(t, ({ context }) => context?.stage === 'consolidate'
    ? toolReply('submit_consolidation', {
      title: 'Calibration guidance', body: 'The combined calibration guidance',
      tags: ['calibration'], reason: 'Combines both pages'
    }) : verdict());
  for (const [page_id, session_id] of [[recalled, 'old one'], [recalled, 'old two'], [helpful, 'current']]) {
    const { request_id } = await f.mcp('query', { q: 'calibration' });
    await f.log(request_id);
    assert.deepEqual(await f.mcp('feedback', {
      session_id, items: [{ page_id, rev: 1, type: 'helpful', request_id }]
    }), { items: [{ accepted: true }] });
    if (page_id === recalled) {
      await f.db.tx(async tx => {
        await tx.query("update feedback set created_at = created_at - interval '31 days' where request_id = $1", [request_id]);
        // Move the log through an insert so TimescaleDB routes it to the historical chunk.
        await tx.query(`
          with moved as (delete from log_access where request_id = $1 returning *)
          insert into log_access (time, tenant_id, subject_id, fields, request_id, key_id, tool, query,
            hit_count, degraded, principal_type, principal_id, channel)
          select time - interval '31 days', tenant_id, subject_id, fields, request_id, key_id, tool, query,
            hit_count, degraded, principal_type, principal_id, channel from moved`, [request_id]);
      });
    }
  }
  await f.db.query(`
    insert into metric_page (time, name, labels, value)
    values (public.time_bucket('1 hour', now()), 'page_recalls',
      jsonb_build_object('tenant_id', $1::uuid, 'page_id', $2::uuid), 100)
    on conflict (name, labels, time) do update set value = excluded.value`, [f.user.tenant_id, recalled]);
  const task = await f.createTask({ kind: 'consolidate', page_ids: [recalled, helpful] });
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  await runReviewBatch(f.db, {});
  const published = await f.taskItem(task.id);
  assert.equal(published.draft?.page?.id, helpful, JSON.stringify(published));
  const absorbed = await f.mcp('read', { id: recalled });
  assert.deepEqual([absorbed.status, absorbed.superseded_by?.id], ['archived', helpful]);
});

test('整理分组', async t => {
  {
    const candidates = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, kind: 'fragment' as const }));
    const edges = [
      { p: 'a', q: 'b' }, { p: 'd', q: 'e' },
      { p: 'a', q: 'c' }, { p: 'b', q: 'c' },
      { p: 'c', q: 'd' }, { p: 'c', q: 'e' }
    ];
    assert.deepEqual(groupConsolidationCandidates(candidates, edges),
      [{ page_ids: ['a', 'b', 'c'] }, { page_ids: ['d', 'e'] }]);
  }

  {
    const f = await retrievalFixture(t);
    await configure(f);
    const tags = ['one', 'two'];
    const center = await f.seed('Center', { tags, kind: 'fragment' });
    await f.chunks(center, embeddingVector(1, 0, 0, 0));
    const leaves = [];
    for (const axis of [1, 2, 3]) {
      const id = await f.seed(`Leaf ${axis}`, { tags });
      await f.chunks(id, embeddingVector(0.7, ...[1, 2, 3].map(i => i === axis ? Math.sqrt(0.51) : 0)));
      leaves.push(id);
    }
    const expected = [{ page_ids: [center, ...leaves.sort().slice(0, 2)].sort() }];
    for (const day of [20, 21]) {
      await scanConsolidation(f.db, {}, new Date(`2026-11-${day}T19:00:00Z`),
        async () => assert.fail('Unexpected scan failure'), signal());
      const { items } = await f.result('task/list', { state: 'queued' });
      assert.deepEqual(items.map(({ pages }: { pages: { id: string }[] }) =>
        ({ page_ids: pages.map(({ id }) => id).sort() })), expected);
      await f.result('task/dismiss', { id: items[0].id });
    }
  }
});

test('expired leases fence late draft and tag writes, including after attempts reset', async t => {
  const f = await retrievalFixture(t);
  const a = await f.seed('First');
  const b = await f.seed('Second');
  const queued = await f.createTask({ kind: 'consolidate', page_ids: [b, a, a] });
  assert.deepEqual(queued.pages.map((page: { id: string }) => page.id), [a, b].sort());
  assert.equal(queued.state, 'queued');

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const staleTagger = Promise.withResolvers<void>();
  const releaseStaleTagger = Promise.withResolvers<void>();
  const currentTagger = Promise.withResolvers<void>();
  const releaseCurrentTagger = Promise.withResolvers<void>();
  let retrying = false;
  let calls = 0;
  mockModels(t, async ({ context, messages }) => {
    if (context?.stage === 'tag' && context.title === 'Tag refresh target') {
      const { entered, release, tags } = retrying
        ? { entered: currentTagger, release: releaseCurrentTagger, tags: ['current'] }
        : { entered: staleTagger, release: releaseStaleTagger, tags: ['obsolete'] };
      entered.resolve();
      await release.promise;
      return { tags };
    }
    assert.equal(context?.stage, 'consolidate');
    if (messages?.at(-1)?.role !== 'user') return consolidation;
    if (++calls === 1) {
      entered.resolve();
      await release.promise;
      return { ...consolidation, title: 'Obsolete writer' };
    }
    return writeConsolidation();
  });
  const old = (await claimTask(f.db))!.task;
  const staleResult = executeTask(f.db, old, signal());
  await entered.promise;
  try {
    await f.db.query("update task set lease_until = now() - interval '5 seconds' where id = $1", [queued.id]);
    const next = (await claimTask(f.db))!.task;
    assert.equal(next.generation, old.generation + 1);
    await executeTask(f.db, next, signal());
  } finally {
    release.resolve();
    await staleResult;
  }
  assert.deepEqual(await f.db.query("select state, attempts from task where id = $1", [queued.id]),
    [{ state: 'done', attempts: 2 }]);
  assert.deepEqual(await f.db.query("select proposed->>'title' as title from draft where task_id = $1", [queued.id]),
    [{ title: 'Combined' }]);

  const page = await f.seed('Tag refresh target', { tags: ['initial'] });
  const pending = await f.createTask({ kind: 'refresh_tags', page_ids: [page] });
  const attempt = (await claimTask(f.db))!.task;
  const oldRefresh = executeTask(f.db, attempt, signal());
  let newRefresh: Promise<void> | undefined;
  try {
    await Promise.race([staleTagger.promise, oldRefresh.then(() => assert.fail('Old task did not reach the model'))]);
    await f.db.query("update task set lease_until = now() - interval '1 second', attempts = 3 where id = $1", [pending.id]);
    await claimTask(f.db);
    await f.result('task/retry', { id: pending.id });
    const reclaimed = (await claimTask(f.db))!.task;
    assert.equal(reclaimed.attempts, attempt.attempts);
    assert.deepEqual(reclaimed.page_revs, attempt.page_revs);
    assert.ok(reclaimed.generation > attempt.generation);
    retrying = true;
    newRefresh = executeTask(f.db, reclaimed, signal());
    await Promise.race([currentTagger.promise, newRefresh.then(() => assert.fail('Retried task did not reach the model'))]);

    releaseStaleTagger.resolve();
    await oldRefresh;
    assert.deepEqual(await f.db.one('select state, generation, result from task where id = $1', [pending.id]),
      { state: 'running', generation: reclaimed.generation, result: null });
    assert.deepEqual((await f.result('page/get', { id: page })).tags, ['initial']);
  } finally {
    releaseStaleTagger.resolve();
    releaseCurrentTagger.resolve();
    await Promise.all([oldRefresh, newRefresh]);
  }
  const finished = await f.taskItem(pending.id);
  assert.deepEqual([finished.state, finished.result], ['done', { tags: ['current'] }]);
  assert.deepEqual((await f.result('page/get', { id: page })).tags, ['current']);
});

test('overlapping body tasks serialize and block occupied pages, while refresh may coexist', async t => {
  const f = await retrievalFixture(t);
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(title => f.seed(title)));
  const requests = await Promise.all([[a, b], [b, c]].map(page_ids =>
    f.post('task/create', { kind: 'consolidate', page_ids })));
  assert.deepEqual(requests.map(response => response.statusCode).sort(), [200, 409]);
  assert.equal(requests.find(response => response.statusCode === 409)!.json().details.reason, 'task_overlap');
  assert.equal((await f.result('task/list', { state: ['queued', 'running'] })).total, 1);

  const first = await f.createTask({ kind: 'refresh_tags', page_ids: [b] });
  assert.equal((await f.createTask({ kind: 'refresh_tags', page_ids: [b] })).id, first.id);
  assert.equal((await f.db.one<{ count: number }>("select count(*)::int as count from task where kind = 'refresh_tags'"))!.count, 1);
  const wrongSpace = await f.seed('Other space', { space: f.destination });
  const wrongKind = await f.seed('Different kind', { kind: 'rule' });
  for (const [page_ids, reason, status] of [[[a], 'invalid_page_count', 400], [[a, wrongSpace], 'mixed_space', 400],
    [[a, wrongKind], 'page_pinned', 409]] as const) {
    const response = await f.post('task/create', { kind: 'consolidate', page_ids });
    assert.equal(response.statusCode, status);
    assert.equal(response.json().details.reason, reason);
  }
  const archived = await f.seed('Archived fact', { status: 'archived' });
  for (const [page_ids, reason, code] of [
    [[a, wrongKind], 'page_pinned', 409],
    [[archived, wrongKind], 'page_pinned', 409],
    [[a, archived], 'space_read_only', 403]
  ] as const) {
    const response = await f.post('task/create', { kind: 'consolidate', page_ids }, f.readerKey);
    assert.equal(response.statusCode, code);
    assert.equal(response.json().details.reason, reason);
  }
  assert.equal((await f.post('task/create', { kind: 'refresh_tags', page_ids: [a] }, f.readerKey)).statusCode, 403);
  assert.equal((await f.post('task/list', {}, f.agentKey)).statusCode, 403);
  assert.equal((await f.post('task/list', { rows: 101 })).statusCode, 400);
  assert.equal((await f.post('task/create', { kind: 'correct', page_ids: [a] })).statusCode, 400);
  assert.equal((await f.post('task/create', { kind: 'refresh_tags', page_ids: [a], instruction: 'Do something' })).json()
    .details.reason, 'invalid_input');
  assert.equal((await f.post('draft/submit', {
    op: 'consolidate', proposed: {}, absorbed: [], task_id: first.id
  })).statusCode, 400);

  mockModels(t, ({ context, messages }) => context?.stage === 'consolidate'
    ? messages?.at(-1)?.role === 'user' ? writeConsolidation() : consolidation
    : { tags: ['fresh'] });
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  const blocked = await f.post('task/create', { kind: 'correct', page_ids: [b], instruction: 'Fix B' });
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().details.reason, 'task_overlap');
});

test('整理任务', async t => {
  {
    const f = await retrievalFixture(t);
    await configure(f);
    const firstFact = 'The quarterly calibration is due in October.';
    const secondFact = 'Use the blue meter.';
    const a = await f.seed('First fragment', { body: firstFact, kind: 'fragment' });
    const b = await f.seed('Second fragment', { body: secondFact, kind: 'fragment' });
    const c = await f.seed('Recalled fragment', { body: 'Latest target', kind: 'fragment' });
    const p = await f.createProject('first');
    const q = await f.createProject('second');
    await f.db.query('insert into page_project (page_id, project_id) values ($1, $2), ($3, $4)', [a, p, b, q]);
    for (const id of [a, b]) await f.chunks(id, embeddingVector(1));
    const before = await f.result('page/get', { id: a });
    let combinedBody = `${firstFact}\n\n${secondFact}`;
    mockModels(t, ({ context, messages }) => context?.stage === 'consolidate'
      ? messages?.at(-1)?.role === 'user'
        ? toolReply('write_file', { path: 'sections/combined.md', content: combinedBody }) : consolidation
      : context?.stage === 'organize' ? samePages : verdict({ tags: ['discard reviewer tag'] }));

    await runTaskBatch(f.db, {}, signal(), new Date('2026-11-20T19:00:00Z'));
    await runReviewBatch(f.db, {});
    const target = await f.result('page/get', { id: a });
    assert.ok(target.body.includes(firstFact));
    assert.ok(target.body.includes(secondFact));
    assert.ok(target.rev > before.rev);
    assert.deepEqual(target.tags, ['combined']);
    assert.deepEqual(target.projects, ['first', 'second']);
    const absorbed = await f.mcp('read', { id: b });
    assert.deepEqual([absorbed.status, absorbed.superseded_by?.id], ['archived', a]);

    await f.db.query(`
      insert into metric_page (time, name, labels, value)
      values (public.time_bucket('1 hour', now()), 'page_recalls',
        jsonb_build_object('tenant_id', $1::uuid, 'page_id', $2::uuid), 1)`, [f.user.tenant_id, c]);
    combinedBody += '\n\nLatest target';
    const second = await f.createTask({ kind: 'consolidate', page_ids: [a, c] });
    await runTaskBatch(f.db, {}, signal(), beforeScan);
    await runReviewBatch(f.db, {});
    assert.equal((await f.taskItem(second.id)).draft.page.id, c);
    assert.equal((await f.mcp('read', { id: b })).superseded_by?.id, c);
  }

  {
    const f = await retrievalFixture(t);
    let moving: { a: string; b: string } | undefined;
    mockModels(t, async ({ context, messages }) => {
      if (context?.stage === 'consolidate') {
        return messages?.at(-1)?.role === 'user' ? writeConsolidation() : consolidation;
      }
      if (moving && context?.target === moving.a) {
        await f.db.query('update page set rev = rev + 1 where id = $1', [moving.b]);
        return verdict({ outcome: 'reject' });
      }
      return verdict({ outcome: 'reject', reason: 'conflict' });
    });
    async function group(label: string) {
      const a = await f.seed(label + ' target', { body: 'The longest original' });
      const b = await f.seed(label + ' absorbed', { body: 'Short' });
      const task = await f.createTask({ kind: 'consolidate', page_ids: [a, b] });
      await runTaskBatch(f.db, {}, signal(), beforeScan);
      const { draft } = (await f.result('task/list', { kind: 'consolidate' })).items.find((item: { id: string }) => item.id === task.id);
      return { a, b, taskId: task.id, draft: draft.id as string };
    }
    const overturned = await group('Overrule');
    await runReviewBatch(f.db, {});
    const rejected = await f.result('draft/get', { id: overturned.draft });
    assert.deepEqual([rejected.state, rejected.decision.reason], ['rejected', 'conflict']);
    assert.deepEqual(rejected.consolidate_pages.map(({ id, body }: { id: string; body: string }) => [id, body]),
      [[overturned.a, 'The longest original'], [overturned.b, 'Short']]);
    const cooled = await f.db.one<{ state: string; cooldown_until: Date | null }>(
      'select state, cooldown_until from task where id = $1', [overturned.taskId]);
    assert.equal(cooled?.state, 'done');
    assert.ok(cooled?.cooldown_until);
    assert.equal((await f.result('task/summary', {})).rejected, 1);
    await f.db.query('update page set rev = rev + 1 where id = $1', [overturned.a]);
    const overrule = await f.post('draft/overrule', { id: overturned.draft, reason: 'Human overruled' });
    assert.equal(overrule.statusCode, 409);
    assert.equal(overrule.json().details.reason, 'publication_failed');
    assert.equal((await f.result('draft/get', { id: overturned.draft })).state, 'rejected');
    assert.deepEqual(await f.db.one('select state, cooldown_until from task where id = $1', [overturned.taskId]),
      { state: 'queued', cooldown_until: null });
    assert.equal((await f.result('task/summary', {})).rejected, 1);

    const duringReview = await group('During review');
    moving = duringReview;
    await runReviewBatch(f.db, {});
    const conflict = await f.result('draft/get', { id: duringReview.draft });
    assert.equal(conflict.state, 'rejected');
    assert.equal(conflict.decision.reason, 'conflict');

    const direct = await group('Human');
    await f.db.query('update page set rev = rev + 1 where id = $1', [direct.b]);
    const approval = await f.result('draft/approve', { id: direct.draft, reason: 'Human approved' });
    assert.equal(approval.state, 'rejected');
    assert.equal(approval.decision.reason, 'conflict');

    await runTaskBatch(f.db, {}, signal(), beforeScan);
    await f.db.query(`
      insert into draft (op, space_id, principal_type, principal_id, source_type, state, task_id)
      values ('create', $1, 'user', $2, 'tool_verified', 'rejected', $3)`,
    [f.destination, f.user.id, overturned.taskId]);
    const { items: [retried] } = await f.result('task/list', { id: overturned.taskId }, f.readerKey);
    assert.equal(retried.draft_count, 2);
  }
});

test('置顶整理通过审核后保留置顶，混合组无法发布', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const target = await f.seed('Pinned target', { kind: 'rule', body: 'The longest original' });
  const absorbed = await f.seed('Pinned absorbed', { kind: 'rule', body: 'Short' });
  const mixedTarget = await f.seed('Mixed target', { kind: 'rule', body: 'The longest original' });
  const mixedAbsorbed = await f.seed('Mixed absorbed', { kind: 'rule', body: 'Short' });
  for (const id of [target, absorbed]) await f.chunks(id, embeddingVector(1, 0));
  for (const id of [mixedTarget, mixedAbsorbed]) await f.chunks(id, embeddingVector(0, 1));
  mockModels(t, ({ context, messages }) => context?.stage === 'consolidate'
    ? messages?.at(-1)?.role === 'user' ? writeConsolidation() : consolidation
    : context?.stage === 'organize' ? samePages : verdict());

  await runTaskBatch(f.db, {}, signal(), new Date('2026-11-20T19:00:00Z'));
  const draftFor = async (page: string) => (await f.db.one<{ id: string }>(`
    select id from draft where op = 'consolidate' and target_page_id = $1`, [page]))!.id;
  const pinned = await draftFor(target);
  const mixed = await draftFor(mixedTarget);

  // Keep the revision current so the approval tests the member kind check.
  await f.db.query("update page set kind = 'knowledge' where id = $1", [mixedAbsorbed]);
  const rejected = await f.result('draft/approve', { id: mixed, reason: 'Human approved' });
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.decision.reason, 'conflict');

  await runReviewBatch(f.db, {});
  const draft = await f.result('draft/get', { id: pinned });
  assert.deepEqual([draft.state, draft.proposed.kind,
    (await f.result('page/get', { id: target })).kind, (await f.result('page/get', { id: absorbed })).status],
  ['approved', 'rule', 'rule', 'archived']);
});

test('tenant scan runs once per day and reports only visible tasks', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const a = await f.seed('Short fragment', { body: 'A', tags: ['one', 'two'], kind: 'fragment' });
  const b = await f.seed('Near knowledge', { body: 'B', tags: ['one', 'two'] });
  const c = await f.seed('Old model', { body: 'C' });
  const h = await f.seed('Hidden from reader', { body: 'D', space: f.destination, kind: 'fragment' });
  const i = await f.seed('Hidden knowledge', { body: 'E', space: f.destination });
  await f.chunks(a, embeddingVector(1));
  await f.chunks(b, embeddingVector(0.7, Math.sqrt(1 - 0.7 ** 2)));
  await f.chunks(c, embeddingVector(1), { model: 'old' });
  await f.chunks(h, embeddingVector(1));
  await f.chunks(i, embeddingVector(1));
  const scan = (date: string) =>
    scanConsolidation(f.db, {}, new Date(date), async () => assert.fail('Unexpected scan failure'), signal());
  const calls = mockModels(t, () => assert.fail('Scan must not call a model'));
  await scan('2026-11-20T17:59:00Z');
  assert.equal((await f.result('task/summary', {})).last_scan_day, null);
  await Promise.all([scan('2026-11-20T19:00:00Z'), scan('2026-11-20T20:00:00Z')]);
  const summary = await f.result('task/summary', {}, f.readerKey);
  assert.equal(summary.last_scan_day, '2026-11-20');
  const visible = (await f.result('task/list', {}, f.readerKey)).items;
  assert.deepEqual(visible.map(({ space }: { space: string }) => space), ['team:retrieval-tests']);
  assert.equal((await f.result('task/list', {})).total, 2);
  await scan('2026-11-20T21:00:00Z');
  assert.equal((await f.result('task/list', {})).total, 2);
  await scan('2026-11-21T21:00:00Z');
  assert.equal((await f.result('task/summary', {}, f.readerKey)).last_scan_day, '2026-11-21');
  assert.equal(calls.length, 0);
});

test('tenant scan submits a delete draft only for a stale unrecalled fragment and does not resubmit after rejection', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const a = await f.seed('Unrecalled fragment', { kind: 'fragment' });
  const b = await f.seed('Recalled fragment', { kind: 'fragment' });
  const c = await f.seed('Recent fragment', { kind: 'fragment' });
  await f.chunks(a, embeddingVector(1, 0, 0));
  await f.chunks(b, embeddingVector(0, 1, 0));
  await f.chunks(c, embeddingVector(0, 0, 1));
  const now = new Date('2026-11-20T19:00:00Z');
  await f.db.query(`update page set updated_at = $1::timestamptz -
    case when id = $2 then interval '5 days' else interval '31 days' end
    where id = any($3::uuid[])`, [now, c, [a, b, c]]);
  await f.db.query(`insert into metric_page (time, name, labels, value)
    values (public.time_bucket('1 hour', $1::timestamptz - interval '1 day'), 'page_recalls',
      jsonb_build_object('tenant_id', $2::uuid, 'page_id', $3::uuid), 1)`, [now, f.user.tenant_id, b]);
  const scan = (date: Date) =>
    scanConsolidation(f.db, {}, date, async () => assert.fail('Unexpected scan failure'), signal());
  const drafts = () => f.db.query<{ id: string; target_page_id: string; base_rev: number; state: string }>(`
    select id, target_page_id, base_rev, state from draft
    where op = 'delete' and target_page_id = any($1::uuid[])`, [[a, b, c]]);

  await scan(now);
  const submitted = await drafts();
  const page = await f.db.one<{ rev: number }>('select rev from page where id = $1', [a]);
  assert.deepEqual(submitted.map(({ target_page_id, base_rev, state }) => ({ target_page_id, base_rev, state })),
    [{ target_page_id: a, base_rev: page!.rev, state: 'pending' }]);

  await f.db.query("update draft set state = 'rejected' where id = $1", [submitted[0].id]);
  await scan(new Date('2026-11-21T19:00:00Z'));
  assert.deepEqual(await drafts(), [{ ...submitted[0], state: 'rejected' }]);
});

test('tenant scan consolidates similar pinned pages and nominates a stale unrecalled pin once per revision', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const a = await f.seed('First similar pin', { kind: 'rule' });
  const b = await f.seed('Second similar pin', { kind: 'rule' });
  const stale = await f.seed('Unrecalled pin', { kind: 'rule' });
  const recalled = await f.seed('Recalled pin', { kind: 'rule' });
  for (const id of [a, b]) await f.chunks(id, embeddingVector(1, 0, 0));
  await f.chunks(stale, embeddingVector(0, 1, 0));
  await f.chunks(recalled, embeddingVector(0, 0, 1));
  const now = new Date('2026-11-20T19:00:00Z');
  await f.db.query(`update page set updated_at = $1::timestamptz - interval '91 days'
    where id = any($2::uuid[])`, [now, [stale, recalled]]);
  await f.db.query(`insert into metric_page (time, name, labels, value)
    values (public.time_bucket('1 hour', $1::timestamptz - interval '60 days'), 'page_recalls',
      jsonb_build_object('tenant_id', $2::uuid, 'page_id', $3::uuid), 1)`, [now, f.user.tenant_id, recalled]);
  const scan = (date: Date) =>
    scanConsolidation(f.db, {}, date, async () => assert.fail('Unexpected scan failure'), signal());
  const drafts = () => f.db.query<{ id: string; target_page_id: string; base_rev: number; proposed: { kind: string }; state: string }>(`
    select id, target_page_id, base_rev, proposed, state from draft
    where op = 'update' and target_page_id = any($1::uuid[])`, [[stale, recalled]]);

  await scan(now);
  assert.deepEqual(await f.db.query("select page_ids from task where kind = 'organize'"), [{ page_ids: [a, b].sort() }]);
  const submitted = await drafts();
  const page = await f.db.one<{ rev: number }>('select rev from page where id = $1', [stale]);
  assert.deepEqual(submitted.map(({ target_page_id, base_rev, proposed, state }) => ({ target_page_id, base_rev, proposed, state })),
    [{ target_page_id: stale, base_rev: page!.rev, proposed: { kind: 'knowledge' }, state: 'pending' }]);

  await f.db.query("update draft set state = 'rejected' where id = $1", [submitted[0].id]);
  await scan(new Date('2026-11-21T19:00:00Z'));
  assert.deepEqual(await drafts(), [{ ...submitted[0], state: 'rejected' }]);
});

test('cooldown is versioned and blocks system enqueue, with a manual override', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const a = await f.seed('Knowledge A', { body: 'A' });
  const b = await f.seed('Fragment B', { body: 'B', kind: 'fragment' });
  for (const id of [a, b]) await f.chunks(id, embeddingVector(1));
  mockModels(t, ({ context }) => context?.stage === 'organize'
    ? { same: [], overview: null, reason: 'Independent subjects' } : { no_change: true, reason: 'Independent subjects' });
  await runTaskBatch(f.db, {}, signal(), new Date('2026-11-19T19:00:00Z'));
  const finished = (await f.result('task/list', { state: 'done' })).items[0];
  assert.deepEqual(finished.result, { no_change: true, reason: 'Independent subjects' });
  const expired = await f.db.query(`
    update task set cooldown_until = now() - interval '1 day'
    where id = $1 and cooldown_until is not null returning id`, [finished.id]);
  assert.deepEqual(expired, [{ id: finished.id }]);
  const scan = (date: string) => scanConsolidation(f.db, {}, new Date(date),
    async () => assert.fail('Unexpected scan failure'), signal());
  await scan('2026-11-20T19:00:00Z');
  assert.equal((await f.result('task/list', {})).total, 1);
  const override = await f.createTask({ kind: 'consolidate', page_ids: [a, b] });
  assert.notEqual(override.id, finished.id);
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  await f.db.query('update page set rev = 2, embedding_rev = 2 where id = $1', [a]);
  await scan('2026-11-21T19:00:00Z');
  assert.equal((await f.result('task/list', { state: 'queued' })).total, 1);
});

test('a technical review rejection clears the marker and the next scan queues the same group', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const a = await f.seed('First similar pin', { kind: 'rule', body: 'Longer original body' });
  const b = await f.seed('Second similar pin', { kind: 'rule', body: 'Short' });
  for (const id of [a, b]) await f.chunks(id, embeddingVector(1));
  mockModels(t, ({ context, messages }) => context?.stage === 'consolidate'
    ? messages?.at(-1)?.role === 'user' ? writeConsolidation() : consolidation
    : context?.stage === 'organize' ? samePages
    : Response.json({ choices: [{ message: toolMessage('submit_verdict', '{') }] }));
  const scan = (date: string) => scanConsolidation(f.db, {}, new Date(date),
    async () => assert.fail('Unexpected scan failure'), signal());

  await runTaskBatch(f.db, {}, signal(), new Date('2026-11-20T19:00:00Z'));
  const { items: [original] } = await f.result('task/list', { kind: 'consolidate' });
  const { draft } = await f.taskItem(original.id);
  await f.db.query("update task set cooldown_until = now() - interval '1 day' where id = $1", [original.id]);
  await runReviewBatch(f.db, {});
  for (let retry = 0; retry < 2; retry++) {
    await f.db.query('update draft set review_retry_at = now() where id = $1', [draft.id]);
    await runReviewBatch(f.db, {});
  }

  const rejected = await f.result('draft/get', { id: draft.id });
  assert.deepEqual([rejected.state, rejected.decision.reason], ['rejected', 'ai_failed']);
  assert.deepEqual(await f.db.one('select state, cooldown_until from task where id = $1', [original.id]),
    { state: 'done', cooldown_until: null });
  await scan('2026-11-21T19:00:00Z');
  const { items, total } = await f.result('task/list', { state: 'queued', kind: 'organize' });
  assert.equal(total, 1);
  assert.notEqual(items[0].id, original.id);
  assert.deepEqual(items[0].pages, original.pages);
});

test('unused is restricted to scan drafts and rechecks recalls at publication', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const scanned = await f.seed('Unrecalled task marker', { kind: 'fragment', body: 'A long-unrecalled fragment' });
  await f.db.query("update page set updated_at = now() - interval '31 days' where id = $1", [scanned]);
  await scanConsolidation(f.db, { CONSOLIDATE_SCAN_HOUR_UTC: '0' }, new Date(),
    async () => assert.fail('Unexpected scan failure'), signal());
  const scanDraft = await f.db.one<{ id: string }>('select id from draft where target_page_id = $1', [scanned]);
  assert.ok(scanDraft);
  const manual = await f.seed('Manual unused marker', { kind: 'fragment' });
  const manualDraft = await f.result('draft/submit',
    { op: 'delete', target_page_id: manual, base_rev: 1 }, f.agentKey);
  mockModels(t, async ({ context }) => {
    if (context?.target?.id === scanned) {
      const { request_id } = await f.mcp('query', { q: 'Unrecalled task marker' });
      await f.log(request_id);
    }
    if (context?.draft?.op === 'delete') return verdict({ basis: 'unused' });
  });
  await runReviewBatch(f.db, {});
  const stale = await f.result('draft/get', { id: scanDraft.id });
  const unsupported = await f.result('draft/get', { id: manualDraft.draft_id });
  assert.deepEqual([stale.state, stale.decision.reason, unsupported.state], ['rejected', 'unused_stale', 'rejected']);
  assert.deepEqual(await f.db.query('select distinct status from page where id = any($1::uuid[])', [[scanned, manual]]),
    [{ status: 'active' }]);
});

test('revoked review context hides the original reason in audit, tasks and curator retries', async t => {
  const f = await retrievalFixture(t);
  const a = await f.seed('Consolidation target', { body: 'The target body' });
  const b = await f.seed('Consolidation original', { body: 'Original' });
  const evidence = await f.seed('Restricted evidence', { body: 'Confidential reason', space: f.destination });
  const rejectedReason = 'Confidential reason';
  let previousRejection: string | undefined;
  mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'consolidate') {
      if (context.previous_rejection !== undefined) {
        previousRejection = context.previous_rejection;
        return { no_change: true, reason: 'Keep both pages' };
      }
      return messages?.at(-1)?.role === 'user' ? writeConsolidation() : consolidation;
    }
    if (context?.stage === 'review') {
      if (messages?.at(-1)?.role === 'user') return toolReply('read', { id: evidence });
      return verdict({ outcome: 'reject', reason: rejectedReason });
    }
  });
  const payload = { kind: 'consolidate', page_ids: [a, b] };
  const original = await f.createTask(payload);
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  await runReviewBatch(f.db, {});
  const { draft } = await f.taskItem(original.id);
  assert.equal(draft.reason, rejectedReason);
  await f.db.query("delete from space_grant where space_id = $1 and principal_type = 'user' and principal_id = $2",
    [f.destination, f.user.id]);

  const { items } = await f.result('log/list', {
    stream: 'audit', type: 'draft_decided', from: new Date(Date.now() - 60_000).toISOString(),
    to: new Date(Date.now() + 60_000).toISOString()
  });
  const audit = items.find((item: { subject_id: string }) => item.subject_id === draft.id);
  const task = await f.taskItem(original.id);
  await f.createTask(payload);
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  assert.deepEqual([audit?.fields.reason, task.draft.reason, previousRejection],
    Array(3).fill('review_context_not_visible'));
});

test('合并整理拿不准或收录但有冲突时直接驳回并冷却，不等人工', async t => {
  const f = await retrievalFixture(t);
  const verdicts = [() => verdict({ outcome: 'uncertain' }), (page: string) => verdict({ conflicts_with: [page] })];
  let current = verdict();
  mockModels(t, ({ context, messages }) => context?.stage === 'consolidate'
    ? messages?.at(-1)?.role === 'user' ? writeConsolidation() : consolidation
    : current);
  for (const [index, next] of verdicts.entries()) {
    const a = await f.seed(`Group ${index} target`, { body: 'The longest original' });
    const b = await f.seed(`Group ${index} absorbed`, { body: 'Short' });
    current = next(b);
    const task = await f.createTask({ kind: 'consolidate', page_ids: [a, b] });
    await runTaskBatch(f.db, {}, signal(), beforeScan);
    await runReviewBatch(f.db, {});
    const { draft } = await f.taskItem(task.id);
    assert.equal((await f.result('draft/get', { id: draft.id })).state, 'rejected');
    const { state, cooling } = (await f.db.one<{ state: string; cooling: boolean }>(
      'select state, cooldown_until > now() as cooling from task where id = $1', [task.id]))!;
    assert.deepEqual([state, cooling], ['done', true]);
  }
});

test('task receipts locate the requested task without changing default writes or agent access', async t => {
  const f = await retrievalFixture(t);
  const a = await f.seed('First page');
  const b = await f.seed('Second page');
  const request = { kind: 'correct', instruction: 'Check facts', page_ids: [a], return_id: true };
  assert.equal((await f.post('task/create', request, f.agentKey)).statusCode, 403);
  const receipt = await f.result('task/create', request);
  assert.ok(receipt?.id);
  assert.equal(await f.result('task/create', { kind: 'correct', instruction: 'Check dates', page_ids: [b] }), null);
  const { items, total } = await f.result('task/list', { id: receipt.id });
  assert.equal(total, 1);
  assert.deepEqual(items[0].pages.map((p: { id: string }) => p.id), [a]);
});

test('review links follow the latest correction in the same space and never expose task data to agents', async t => {
  const f = await retrievalFixture(t);
  const id = await f.seed('Review target');
  const other = await f.seed('Other page');
  const read = () => f.result('page/get', { id });
  const review = async () => (await f.result('memory/query', { needs_review: true })).hits;
  const add = async (n: number, state: string, space = f.space, page = id, kind = 'correct') => {
    const taskId = '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    await f.db.query(`insert into task (id, tenant_id, kind, space_id, page_ids, page_revs, principal_id,
      state, dedup_key, created_at, result)
      values ($1, $2, $3, $4, array[$5::uuid], array[1], $6, $7, 'review', '2026-01-01', $8::jsonb)`,
    [taskId, f.user.tenant_id, kind, space, page, f.user.id, state === 'no_change' ? 'done' : state,
      state === 'no_change' ? '{"no_change":true,"reason":"Already correct"}' : null]);
    return taskId;
  };
  const failed = await add(1, 'failed');
  assert.deepEqual((await review())[0].latest_correction, { id: failed, outcome: 'failed' });
  await add(2, 'done');
  assert.equal((await read()).latest_correction, null);
  assert.deepEqual(await review(), []);
  const unchanged = await add(3, 'no_change');
  await add(4, 'failed', f.destination);
  await add(5, 'failed', f.space, other);
  await add(6, 'failed', f.space, id, 'refresh_tags');
  await f.mcp('feedback', { items: [{ page_id: id, rev: 1, type: 'stale' }] });
  const hit = (await review()).find((p: { id: string }) => p.id === id);
  assert.equal(hit.has_negative_feedback, true);
  assert.deepEqual(hit.latest_correction, { id: unchanged, outcome: 'no_change' });
  assert.deepEqual((await read()).latest_correction, hit.latest_correction);
  for (const item of [await f.result('page/get', { id }, f.agentKey),
    ...(await f.result('memory/query', {}, f.agentKey)).hits, await f.mcp('read', { id }),
    ...(await f.mcp('query', {})).hits]) {
    assert.equal('latest_correction' in item, false);
  }
});

const calls = (...items: [string, object][]) => Response.json({ choices: [{ message: { content: null,
  tool_calls: items.map(([name, args], index) => toolMessage(name, JSON.stringify(args), `call-${index}`).tool_calls[0]) } }],
usage: { prompt_tokens: 37 } });

test('草稿推翻旧页时照常发布，只修正读过、同空间且版本未变的旧页，修正稿发现的冲突只补修一次', async t => {
  for (const outcome of ['approve', 'revise', 'merge'] as const) {
    await t.test(outcome, async t => {
      const f = await retrievalFixture(t);
      await configure(f);
      await f.db.query('update agent_profile set context_window = 131_072');
      const outdated = await f.seed('Outdated limit', { body: 'The limit is 20.' });
      const unread = await f.seed('Unread marker', { body: 'Never opened' });
      const moved = await f.seed('Moved limit', { body: 'The limit is 21.' });
      const archived = await f.seed('Archived limit', { body: 'The limit is 22.', status: 'archived' });
      const elsewhere = await f.seed('Other space limit', { body: 'The limit is 23.', space: f.destination });
      const target = await f.seed('Limits', { body: 'Limits by station.' });
      const settled = await f.seed('Settled limit', { body: 'The limit was 19.' });
      let current = 'The limit is 25.';
      let conflicts = [outdated, unread, moved, archived, elsewhere];
      let correctionReview = false;
      mockModels(t, async ({ context, messages }) => {
        if (context?.stage === 'correct') return { body: outcome === 'revise' ? `${current} The relay is blue.` : current, tags: ['limit'], reason: 'The newer page prevails' };
        if (context?.stage === 'revise' || context?.stage === 'merge') return { body: current, tags: ['limit'] };
        if (context?.stage !== 'review') return;
        if (outcome === 'merge' && context.draft.op === 'create') {
          return verdict({ outcome: 'merge', target_page_id: target });
        }
        if (messages?.at(-1)?.role === 'user') {
          return calls(['query', { q: 'Unread marker' }],
            ...conflicts.filter(id => id !== unread).map(id => ['read', { id }] as [string, object]));
        }
        if (!correctionReview) await f.db.query('update page set rev = 2 where id = $1 and rev = 1', [moved]);
        return verdict({ outcome: outcome === 'revise' ? 'revise' : 'approve', conflicts_with: conflicts });
      });
      const publish = async (title: string) => {
        const submitted = outcome === 'revise' ? `${current} The relay is blue.` : current;
        const { draft_id } = await f.result('draft/submit', createDraft(title, ['limit'], submitted), f.agentKey);
        await runReviewBatch(f.db, {});
        if (outcome === 'merge') await runReviewBatch(f.db, {});
        const draft = await f.result('draft/get', { id: draft_id });
        return (outcome === 'merge' ? await f.result('draft/get', { id: draft.followup_draft.id }) : draft) as
          { state: string; page_id: string };
      };
      const corrections = () => f.db.query<{ id: string; page_ids: string[]; feedback: number }>(`
        select id, page_ids, jsonb_array_length(input->'feedback_ids') as feedback from task where kind = 'correct'`);
      const reports = () => f.db.query<{ page_id: string }>("select page_id from feedback where type = 'conflict'");

      const first = await publish('Current limit');
      assert.equal(first.state, 'approved');
      assert.equal((await f.result('page/get', { id: first.page_id })).body, current);
      assert.deepEqual(await reports(), [{ page_id: outdated }]);
      const [task] = await corrections();
      assert.deepEqual([task.page_ids, task.feedback], [[outdated], 1]);

      // A second conflict on the same revision joins the queued correction.
      conflicts = [outdated];
      current = 'The limit is 26.';
      await publish('Second limit');
      assert.deepEqual(await corrections(), [{ ...task, feedback: 2 }]);

      const occupied: string[] = [];
      for (const [target_page_id, base_rev] of [[settled, 1], [moved, 2]]) {
        const { draft_id } = await f.result('draft/submit', { op: 'update', space: 'team:retrieval-tests', target_page_id,
          base_rev, proposed: { body: 'The limit was 18.' } }, f.agentKey);
        await f.db.query("update draft set state = 'queued_human' where id = $1", [draft_id]);
        occupied.push(draft_id);
      }
      const known = new Set([task.id]);
      const queued = async () => {
        const added = (await corrections()).filter(({ id }) => !known.has(id));
        for (const { id } of added) known.add(id);
        return added;
      };
      const correct = async (id: string) => {
        await runTaskBatch(f.db, {}, signal(), beforeScan);
        await runReviewBatch(f.db, {});
        assert.equal((await f.taskItem(id)).draft.state, 'approved');
      };
      correctionReview = true;
      conflicts = [first.page_id, settled, moved];
      await correct(task.id);
      assert.equal((await f.result('page/get', { id: outdated })).body, current);
      assert.deepEqual((await reports()).map(({ page_id }) => page_id).sort(),
        [outdated, outdated, first.page_id, settled, moved].sort());

      // What the correction finds gets one follow-up at once. What the follow-up finds stays a report.
      const [followup, ...others] = await queued();
      assert.deepEqual([followup.page_ids, followup.feedback, others], [[first.page_id], 1, []]);
      conflicts = [outdated];
      current = 'The limit is 27.';
      await correct(followup.id);
      assert.equal((await reports()).filter(({ page_id }) => page_id === outdated).length, 3);
      assert.deepEqual(await queued(), []);

      // The daily scan corrects a page that was busy, unless a user confirmed it.
      for (const id of occupied) await f.result('draft/reject', { id, reason: 'Not needed' });
      const { review } = await f.result('page/get', { id: settled });
      await f.result('page/review/confirm', { id: settled, snapshot: review.snapshot });
      const scan = (day: number) => scanConsolidation(f.db, {}, new Date(`2026-11-${day}T19:00:00Z`),
        async () => assert.fail('Unexpected scan failure'), signal());
      await scan(20);
      const [late, ...rest] = await queued();
      assert.deepEqual([late.page_ids, late.feedback, rest], [[moved], 1, []]);
      conflicts = [first.page_id];
      current = 'The limit is 28.';
      await correct(late.id);
      assert.equal((await reports()).filter(({ page_id }) => page_id === first.page_id).length, 2);
      await scan(21);
      assert.deepEqual(await queued(), []);
    });
  }
});

test('拿不准、重复、只改标题、降级或指向自身的冲突不触发修正', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const other = await f.seed('Other page', { body: 'Another claim' });
  const page = await f.seed('Edited page', { body: 'A claim' });
  let next = verdict();
  mockModels(t, ({ context, messages }) => {
    if (context?.stage !== 'review') return;
    return messages?.at(-1)?.role === 'user' ? calls(['read', { id: other }], ['read', { id: page }]) : next;
  });
  const update = (base_rev: number, proposed: object) =>
    ({ op: 'update', space: 'team:retrieval-tests', target_page_id: page, base_rev, proposed });
  for (const [payload, extra, state] of [
    [createDraft('Unsure'), { outcome: 'uncertain', conflicts_with: [other] }, 'rejected'],
    [createDraft('Duplicate'), { duplicate_of: other, conflicts_with: [other] }, 'rejected'],
    [update(1, { title: 'Renamed page' }), { conflicts_with: [other] }, 'approved'],
    [update(2, { body: 'A new claim' }), { conflicts_with: [page] }, 'approved']
  ] as const) {
    next = verdict(extra);
    const { draft_id } = await f.result('draft/submit', payload, f.agentKey);
    await runReviewBatch(f.db, {});
    assert.equal((await f.result('draft/get', { id: draft_id })).state, state);
  }
  const pin = await f.seed('Unrecalled pin', { body: 'A pinned claim', kind: 'rule' });
  const now = new Date('2026-11-20T19:00:00Z');
  await f.db.query("update page set updated_at = $1::timestamptz - interval '91 days' where id = $2", [now, pin]);
  await scanConsolidation(f.db, {}, now, async () => assert.fail('Unexpected scan failure'), signal());
  next = verdict({ conflicts_with: [other] });
  await runReviewBatch(f.db, {});
  assert.deepEqual(await f.db.query('select d.state, p.kind from draft d join page p on p.id = d.target_page_id where p.id = $1', [pin]),
    [{ state: 'approved', kind: 'knowledge' }]);
  assert.deepEqual(await f.db.query("select id from feedback union all select id from task where kind = 'correct'"), []);
});

test('发布事务失败时，页面、反馈、任务和裁决一起回滚', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const other = await f.seed('Outdated page', { body: 'An old claim' });
  mockModels(t, ({ context, messages }) => context?.stage !== 'review' ? undefined
    : messages?.at(-1)?.role === 'user' ? toolReply('read', { id: other }) : verdict({ conflicts_with: [other] }));
  await f.db.query(`create function refuse_task() returns trigger language plpgsql as
    $$ begin raise exception 'task insert refused'; end $$`);
  await f.db.query("create trigger refuse_task before insert on task for each row when (new.kind = 'correct') execute function refuse_task()");
  const { draft_id } = await f.result('draft/submit', createDraft('New page'), f.agentKey);
  await assert.rejects(runReviewBatch(f.db, {}), /task insert refused/);
  assert.deepEqual(await f.db.one(`
    select state, decision, (select count(*)::int from page where title = 'New page') as pages,
      (select count(*)::int from feedback) as reports, (select count(*)::int from task) as tasks from draft where id = $1`, [draft_id]),
  { state: 'pending', decision: null, pages: 0, reports: 0, tasks: 0 });
});

test('修正任务建议删除整页时，须引用另一页原文才能删除，版本变化后不重试', async t => {
  const f = await retrievalFixture(t);
  await configure(f);
  const retired = 'The relay was retired on 2026-12-01.';
  const reason = 'The whole page is obsolete';
  const note = 'The relay is gone';
  const proof = await f.seed('Relay retirement', { body: retired });
  const foreign = await f.seed('Relay retirement elsewhere', { body: retired, space: f.destination });
  let finish: (page: string) => object | Promise<object> = () => verdict();
  mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'correct') return { retire: true, reason };
    if (context?.stage !== 'review') return;
    return messages?.at(-1)?.role === 'user' ? calls(['read', { id: proof }], ['read', { id: foreign }], ['read', { id: context.target.id }])
      : finish(context.target.id);
  });
  const obsolete = (ref: string, quote: string) => verdict({ basis: 'obsolete', grounds: [{ ref, quote }] });
  for (const [name, answer, status] of [
    ['feedback', () => obsolete('evidence:1', note), 'active'],
    ['own reason', () => obsolete('evidence:2', reason), 'active'],
    ['itself', (page: string) => obsolete(`page:${page}`, 'relay steps'), 'active'],
    ['another space', () => obsolete(`page:${foreign}`, retired), 'active'],
    ['unused', () => verdict({ basis: 'unused' }), 'active'],
    ['conflict', () => ({ ...obsolete(`page:${proof}`, retired), conflicts_with: [proof] }), 'active'],
    ['another page', () => obsolete(`page:${proof}`, retired), 'deleted']
  ] as const) {
    finish = answer;
    const page = await f.seed(`Relay ${name}`, { body: 'The relay steps', kind: 'fragment' });
    const report = (session_id: string) => f.mcp('feedback', { session_id, items: [{ page_id: page, rev: 1, type: 'stale', note }] });
    const found = async () => (await f.mcp('query', { q: `Relay ${name}` })).hits.some((hit: { id: string }) => hit.id === page);
    // A query counts as a recall, which alone would block the `unused` case.
    if (status === 'deleted') assert.equal(await found(), true);
    await report('first');
    await runTaskBatch(f.db, {}, signal(), beforeScan);
    await runReviewBatch(f.db, {});
    const draft = await f.db.one<{ op: string; state: string }>('select op, state from draft where target_page_id = $1', [page]);
    assert.deepEqual(draft, { op: 'delete', state: status === 'deleted' ? 'approved' : 'rejected' }, name);
    assert.equal((await f.db.one('select status from page where id = $1', [page]))?.status, status, name);
    if (status === 'deleted') assert.equal(await found(), false);
    if (status === 'active') await report('second');
    assert.equal((await f.db.query('select id from task where page_ids = array[$1::uuid]', [page])).length, 1, name);
    await f.db.query("update page set status = 'archived' where id = $1 and status = 'active'", [page]);
  }

  const page = await f.seed('Relay changed', { body: 'The relay steps' });
  const { id } = await f.createTask({ kind: 'correct', page_ids: [page], instruction: 'Remove the page if it no longer holds' });
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  finish = async () => {
    await f.db.query('update page set rev = 2 where id = $1', [page]);
    return obsolete(`page:${proof}`, retired);
  };
  await runReviewBatch(f.db, {});
  const task = await f.taskItem(id);
  assert.deepEqual([task.state, task.draft.state, task.draft.reason], ['done', 'rejected', 'conflict']);

  // Holding the review lock lets the quoted page change after the quote was checked but before publication.
  const kept = await f.seed('Relay kept', { body: 'The relay steps' });
  await f.createTask({ kind: 'correct', page_ids: [kept], instruction: 'Remove the page if it no longer holds' });
  await runTaskBatch(f.db, {}, signal(), beforeScan);
  let change: Promise<void> | undefined;
  finish = async () => {
    const locked = Promise.withResolvers<void>();
    change = f.db.tx(async tx => {
      await lockReviewWrites(tx);
      await tx.query("update page set rev = rev + 1, body = 'The relay is back in service.' where id = $1", [proof]);
      locked.resolve();
      const { rows: [{ pid }] } = await tx.query('select pg_backend_pid() as pid');
      for (let attempt = 0; attempt < 200; attempt++) {
        if (await f.db.one('select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid)) limit 1', [pid])) return;
        await setTimeout(10);
      }
      assert.fail('Publication did not wait for the review lock');
    });
    await locked.promise;
    return obsolete(`page:${proof}`, retired);
  };
  await runReviewBatch(f.db, {});
  await change;
  assert.deepEqual(await f.db.one(`select d.state, d.review_error, p.status from draft d join page p on p.id = d.target_page_id
    where p.id = $1`, [kept]), { state: 'pending', review_error: 'delete_coverage_stale', status: 'active' });
});
