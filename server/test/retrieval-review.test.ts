import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runReviewBatch } from '../src/intake/review-worker.ts';
import { runTaskBatch } from '../src/upkeep/task-worker.ts';
import { createDraft, mockModels, retrievalFixture, verdict } from './retrieval-fixtures.ts';

test('approved review/revise tags, fallback, explicit edits, human, overrule and delete publish with expected snapshots', async t => {
  const f = await retrievalFixture(t);
  await f.seed('Known spellings', { tags: ['usual spelling'] });
  await f.seed('Destination vocabulary', { space: f.destination, tags: ['in destination'] });
  await f.seed('Hidden vocabulary', { space: f.hidden, tags: ['hidden spelling'] });
  let reply: unknown = verdict({ tags: ['  Ｍodel　tag  ', 'usUal spelling'] });
  const calls = mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'revise') {
      const { draft } = JSON.parse(String(messages![1].content));
      if (draft.op === 'create') {
        assert.ok(context.tag_vocabularies['team:retrieval-destination'].some((entry: { tag: string }) =>
          entry.tag === 'in destination'));
      } else {
        assert.deepEqual(Object.keys(context.tag_vocabularies), ['team:retrieval-tests']);
      }
      assert.ok(!('team:retrieval-hidden' in context.tag_vocabularies));
      return {
        body: 'Revised complete text',
        ...(draft.op === 'create' && { target_space: 'team:retrieval-destination' }),
        tags: draft.proposed.title === 'With revision tags' ? ['Final label'] : []
      };
    }
    if (context?.stage === 'review') {
      assert.ok(context.tag_vocabulary.some((entry: { tag: string }) => entry.tag === 'usual spelling'));
      assert.doesNotMatch(JSON.stringify(context.tag_vocabulary), /hidden spelling|in destination/);
      if (context.target) assert.deepEqual(Object.keys(context.target).sort(),
        ['chars', 'headings', 'id', 'kind', 'rev', 'status', 'tags', 'title', 'updated_at']);
      return reply;
    }
  });

  async function submit(payload: object) {
    return (await f.result('draft/submit', payload, f.agentKey)).draft_id as string;
  }
  async function wait(id: string, expectedTags: string[] | undefined) {
    assert.equal(await runReviewBatch(f.db, {}), 1);
    const draft = await f.result('draft/get', { id });
    assert.equal(draft.state, 'approved');
    if (expectedTags !== undefined) assert.deepEqual((await f.result('page/get', { id: draft.page_id })).tags, expectedTags);
    return draft.page_id as string;
  }
  const approved = await submit(createDraft('AI creation'));
  const page = await wait(approved, ['model tag', 'usual spelling']);
  const aiAudit = await f.db.one(`
    select fields->>'model' as model, fields->>'reason' as reason, fields->'before' as before, fields->'after' as after from log_audit where subject_id = $1 and fields->>'event' = 'tags_changed'`, [page]);
  assert.deepEqual(aiAudit, {
    model: 'test-review', reason: 'review', before: { tags: [], tags_locked: false },
    after: { tags: ['model tag', 'usual spelling'], tags_locked: false }
  });

  for (const [title, tags] of [['No model tags', undefined], ['Empty model tags', []], ['Invalid model tags', ['bad,tag']]]) {
    reply = verdict({ tags });
    await wait(await submit(createDraft(title as string)), ['endpoint suggestion']);
  }

  async function edit(op: string, proposed: object, rev: number, explicit = false) {
    return submit({ op, space: 'team:retrieval-tests', target_page_id: page, base_rev: rev,
      ...(op !== 'delete' && { proposed }),
      ...(explicit && { explicit, source_type: 'user_quote', evidence: [{ locator: 'fixture', snippet: 'Update this page' }] })
    });
  }
  const baseBody = 'Patched body';
  reply = verdict({ tags: ['AI update'] });
  await wait(await edit('update', { title: 'Title-only update', tags: ['user update'] }, 1), ['ai update']);
  const titleOnly = calls.find(call => call.context?.draft?.proposed?.title === 'Title-only update');
  assert.equal(titleOnly?.context?.target.id, page);
  assert.ok(calls.some(call => call.input?.[0] === 'Title-only update\n\nCurrent body'));

  reply = verdict({ tags: [] });
  await wait(await edit('update', { body: baseBody, tags: ['correction suggestion'] }, 2), ['correction suggestion']);
  reply = verdict({ tags: ['line\nbreak'] });
  await wait(await edit('update', { body: 'New corrected body' }, 3), ['correction suggestion']);

  reply = verdict({ outcome: 'revise', tags: ['discard preliminary'] });
  const revisionsBefore = calls.length;
  const revised = await wait(await submit(createDraft('With revision tags')), ['final label']);
  assert.deepEqual(calls.slice(revisionsBefore).map(call => call.context?.stage ?? 'embedding'),
    ['embedding', 'review', 'revise']);
  assert.deepEqual(await f.db.one("select fields->>'model' as model, fields->>'reason' as reason from log_audit where subject_id = $1 and fields->>'event' = 'tags_changed'", [revised]),
    { model: 'test-review', reason: 'review' });
  assert.equal((await f.result('page/get', { id: revised })).space, 'team:retrieval-destination');
  await wait(await submit(createDraft('Revision falls back')), ['endpoint suggestion']);
  await wait(await edit('update', { body: 'Revision without tags' }, 4), ['correction suggestion']);

  reply = verdict({ tags: ['Rule suggestion'] });
  const rule = await edit('update', { kind: 'rule', tags: ['Rule suggestion'] }, 5, true);
  await wait(rule, ['rule suggestion']);
  await wait(await edit('update', { title: 'Explicit change' }, 6, true), ['rule suggestion']);
  assert.equal((await f.result('draft/get', { id: rule })).decision.reviewer_type, 'ai');

  const humanCreate = await submit(createDraft('Human creates', ['Human suggestion']));
  const accepted = await f.result('draft/approve', { id: humanCreate, reason: 'Verified' });
  assert.deepEqual((await f.result('page/get', { id: accepted.page_id })).tags, ['human suggestion']);
  const humanEdit = await edit('update', { body: 'Human update', tags: ['Human edit suggestion'] }, 7);
  const edited = await f.result('draft/approve', { id: humanEdit, reason: 'Verified' });
  assert.deepEqual((await f.result('page/get', { id: edited.page_id })).tags, ['human edit suggestion']);

  reply = verdict({ outcome: 'reject', tags: ['discard AI rejection tags'] });
  const rejected = await submit(createDraft('Rejected then approved', ['Intake tag']));
  assert.equal(await runReviewBatch(f.db, {}), 1);
  const overruled = await f.result('draft/overrule', { id: rejected, reason: 'Override fixture' });
  assert.deepEqual((await f.result('page/get', { id: overruled.page_id })).tags, ['intake tag']);

  const beforeDelete = await f.db.one<{ count: number }>(
    "select count(*)::int from log_audit where fields->>'event' = 'tags_changed' and subject_id = $1", [page]);
  reply = verdict({ basis: 'obsolete', grounds: [{ ref: 'evidence:0', quote: 'Update this page' }] });
  const deletion = await edit('delete', {}, 8, true);
  await wait(deletion, undefined);
  assert.deepEqual(await f.db.one('select tags, status from page where id = $1', [page]),
    { tags: ['human edit suggestion'], status: 'deleted' });
  assert.deepEqual(await f.db.one("select count(*)::int from log_audit where fields->>'event' = 'tags_changed' and subject_id = $1", [page]),
    beforeDelete);
  assert.equal(await f.db.one("select 1 from log_job where type = 'model_call' and name = 'embedding'"), null);
});

test('tag refresh preserves concurrent manual tags and appends to locked tags on the next run', async t => {
  const f = await retrievalFixture(t);
  const id = await f.seed('Race page', { tags: ['initial'], body: 'Old body' });
  const expected = { tags: ['initial'], tags_locked: false };
  const taggerStarted = Promise.withResolvers<void>();
  const releaseTagger = Promise.withResolvers<void>();
  let suggestedTags = ['stale suggestion'];
  mockModels(t, async ({ context }) => {
    if (context?.stage === 'tag') {
      taggerStarted.resolve();
      await releaseTagger.promise;
      return { tags: suggestedTags };
    }
  });
  const refresh = { kind: 'refresh_tags', page_ids: [id] };
  const runTasks = () => runTaskBatch(f.db, {}, new AbortController().signal, new Date('2026-11-20T00:00:00Z'));
  const first = await f.createTask(refresh);
  const running = runTasks();
  try {
    await Promise.race([taggerStarted.promise, running.then(() => assert.fail('Refresh did not reach the model'))]);
    assert.deepEqual(await f.result('page/tags/set', { id, tags: [' User tag '], expected }),
      { tags: ['user tag'], tags_locked: true });
  } finally {
    releaseTagger.resolve();
    await running;
  }
  const finished = await f.taskItem(first.id);
  assert.deepEqual([finished.state, finished.result], ['done', { no_change: true, reason: 'tags_conflict' }]);
  const manual = await f.result('page/get', { id });
  assert.deepEqual([manual.tags, manual.tags_locked], [['user tag'], true]);

  suggestedTags = ['Second', 'third', 'fourth', 'fifth', 'sixth'];
  await f.createTask(refresh);
  await runTasks();
  const page = await f.result('page/get', { id });
  const current = { tags: page.tags, tags_locked: page.tags_locked };
  assert.deepEqual(current, { tags: ['user tag', 'second', 'third', 'fourth', 'fifth'], tags_locked: true });

  const staleConsole = await f.post('page/tags/set', { id, tags: ['stale console'], expected });
  assert.equal(staleConsole.statusCode, 409);
  assert.equal(staleConsole.json().details.reason, 'tags_conflict');
  assert.equal((await f.post('page/tags/set', { id, tags: [], expected: current }, f.agentKey)).statusCode, 403);
  assert.equal((await f.post('page/tags/set', { id, tags: [], expected: current }, f.readerKey)).statusCode, 403);
  const cleared = await f.result('page/tags/set', { id, tags: [], locked: false, expected: current });
  assert.deepEqual(cleared, { tags: [], tags_locked: false });

  await f.db.query("update page set status = 'archived' where id = $1", [id]);
  const archived = await f.post('page/tags/set', { id, tags: [], expected: { tags: [], tags_locked: false } });
  assert.equal(archived.statusCode, 409);
  assert.equal(archived.json().details.reason, 'page_not_active');
  await f.db.query("update page set status = 'deleted' where id = $1", [id]);
  assert.equal((await f.post('page/tags/set', { id, tags: [], expected: { tags: [], tags_locked: false } })).statusCode, 404);
});
