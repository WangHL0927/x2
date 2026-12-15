import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockModels, retrievalFixture } from './retrieval-fixtures.ts';

const confirm = 'page/review/confirm';

test('confirmation closes the shared queue, preserves feedback and rejects stale snapshots', async t => {
  const f = await retrievalFixture(t);
  mockModels(t);
  const id = await f.seed('Check the manual');
  const read = () => f.result('page/get', { id });
  async function checkQueue(count: number) {
    const { total } = await f.result('memory/query', { needs_review: true }, f.readerKey);
    const status = await f.result('status/get', { sections: ['health'] });
    assert.equal(total, count);
    assert.equal(status.sections.health.counts.needs_review, count);
    assert.equal(status.notices.find((n: { type: string }) => n.type === 'pages_needs_review')?.count ?? 0, count);
  }
  const feedback = (type: string, rev = 1) =>
    f.mcp('feedback', { items: [{ page_id: id, rev, type }] });
  await feedback('wrong');
  const { snapshot } = (await read()).review;
  await feedback('stale');
  const stale = await f.post(confirm, { id, snapshot });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().details.reason, 'review_stale');
  assert.equal((await read()).review.confirmed_at, null);
  await checkQueue(1);
  const payload = { id, snapshot: (await read()).review.snapshot };
  const [first, second] = await Promise.all([f.result(confirm, payload), f.result(confirm, payload)]);
  assert.deepEqual(first, second);
  assert.equal(first.confirmed_by, f.user.name);
  assert.ok(Date.parse(first.confirmed_at));
  assert.equal(first.needs_review, false);
  assert.deepEqual((await read()).review, first);
  await checkQueue(0);
  const { hits } = await f.result('memory/query', { has_negative_feedback: true });
  assert.equal(hits[0].has_negative_feedback, true);
  assert.equal(hits[0].needs_review, false);
  assert.deepEqual((await read()).feedback, { wrong: 1, stale: 1 });
  await feedback('wrong');
  await checkQueue(0);
  await feedback('conflict');
  await checkQueue(1);
  assert.equal((await f.post(confirm, payload)).statusCode, 409);
  await f.db.query('update page set rev = 2 where id = $1', [id]);
  await feedback('superseded', 1);
  await checkQueue(0);
  await feedback('wrong', 2);
  await checkQueue(1);
});

test('confirmation tracks each correction attempt independently of feedback and page edits', async t => {
  const f = await retrievalFixture(t);
  mockModels(t);
  const id = await f.seed('Correction attempts');
  const review = async () => (await f.result('page/get', { id })).review;
  const close = async () => f.result(confirm, { id, snapshot: (await review()).snapshot });
  await f.mcp('feedback', { items: [{ page_id: id, rev: 1, type: 'stale' }] });
  await close();
  const create = () => f.createTask({ kind: 'correct', page_ids: [id], instruction: 'Check the facts' });
  const task = await create();
  assert.equal((await review()).needs_review, false);
  const fail = () => f.db.query("update task set state = 'failed', generation = generation + 1 where id = $1", [task.id]);
  await fail();
  assert.equal((await review()).needs_review, true);
  const done = await close();
  assert.equal((await f.taskItem(task.id)).state, 'failed');
  await f.result('task/retry', { id: task.id });
  assert.equal((await review()).needs_review, false);
  await fail();
  assert.equal((await review()).needs_review, true);
  assert.equal((await f.post(confirm, { id, snapshot: done.snapshot })).statusCode, 409);
  await close();
  await f.db.query('update page set rev = 2 where id = $1', [id]);
  assert.equal((await review()).needs_review, false);
  const next = await create();
  await f.db.query("update task set state = 'done', result = $2 where id = $1",
    [next.id, { no_change: true, reason: 'Already accurate' }]);
  assert.equal((await review()).needs_review, true);
  await close();
  assert.equal((await review()).needs_review, false);
});

test('only users with write access can confirm an active page and review metadata stays user-only', async t => {
  const f = await retrievalFixture(t);
  mockModels(t);
  const id = await f.seed('Private review');
  await f.mcp('feedback', { items: [{ page_id: id, rev: 1, type: 'wrong' }] });
  const { snapshot } = (await f.result('page/get', { id })).review;
  for (const key of [f.readerKey, f.agentKey]) {
    assert.equal((await f.post(confirm, { id, snapshot }, key)).statusCode, 403);
  }
  await f.result(confirm, { id, snapshot });
  for (const item of [await f.result('page/get', { id }, f.agentKey), await f.mcp('read', { id }),
    ...(await f.result('memory/query', {}, f.agentKey)).hits, ...(await f.mcp('query', {})).hits]) {
    assert.equal('review' in item || 'needs_review' in item, false);
  }
  const hidden = await f.seed('Hidden', { space: f.hidden });
  assert.equal((await f.post(confirm, { id: hidden, snapshot })).statusCode, 404);
  await f.db.query("update page set status = 'archived' where id = $1", [id]);
  assert.equal((await f.post(confirm, { id, snapshot })).statusCode, 404);
});
