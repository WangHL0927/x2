import { jobs } from '../src/shared/infra/jobs.ts';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import type { Actor } from '../src/access/auth.ts';
import { embeddingResponse, fixtureUser, fixtureAgent, fixtureKey, fixtureSpace, testDatabaseUrl } from './fixtures.ts';
import { createDraft, fixtureAgentModel, fixtureEmbedding, fixtureProvider, mockModelBaseURL, mockModels, retrievalFixture, toolMessage, toolReply } from './retrieval-fixtures.ts';
import { createPool, database } from '../src/shared/db.ts';
import { buildServer } from '../src/main.ts';
import { migrate } from '../src/shared/migrate.ts';
import { reviewBatch, runReviewBatch } from '../src/intake/review-worker.ts';

const url = testDatabaseUrl();
const schema = 'test_review_' + randomBytes(8).toString('hex');
const root = createPool(url.href);
url.searchParams.set('options', '-c search_path=' + schema);
const pool = createPool(url.href);
const db = database(pool);
const app = buildServer(db);
let admin: string;
let reviewAdmin: Actor;
let agent: string;
let restricted: string;
let projectId: string;

before(async () => {
  await root.query(`create schema ${schema}`);
  await migrate(db);
  await db.tx(async client => {
    const user = await fixtureUser(client, 'test-admin');
    reviewAdmin = user;
    const submitter = await fixtureAgent(client, user, 'test-agent');
    const limited = await fixtureUser(client, 'scoped-admin');
    projectId = await fixtureSpace(client, 'review-project', user, submitter, limited);
    await fixtureSpace(client, 'review-private', user, submitter);
    admin = await fixtureKey(client, user, 'test-admin');
    agent = await fixtureKey(client, submitter, 'test-agent');
    restricted = await fixtureKey(client, limited, 'scoped-admin');
  });
});

after(async () => {
  try {
    await app.close();
    await pool.end();
    await root.query(`drop schema if exists ${schema} cascade`);
  } finally {
    await root.end();
  }
});

function post(url: string, payload?: object, key = admin) {
  return app.inject({ method: 'POST', url, payload, headers: { authorization: 'Bearer ' + key } });
}

async function result<T>(response: ReturnType<typeof post>) {
  const res = await response;
  assert.equal(res.statusCode, 200, res.body);
  const json = res.json<{ code: number; result: T }>();
  assert.equal(json.code, 0);
  return json.result;
}

type Decision = Record<string, unknown> & { reviewer: { type: 'agent' | 'user'; id: string; name: string } | null; reason: string; outcome: string };
type RecordOfDraft = { id: string; state: string; decision: Decision; explicit: boolean;
  page_id: string | null; review_attempts: number; review_error: string | null;
  review_retry_at: string | null; review_judgment_failures: number; review_judgment_limit: number;
  followup_draft: { id: string; title: string | null } | null };
type Provenance = { origin: { kind: string; draft_id?: string }; evidence_snippet?: string | null };
const retryAt = async (id: string) =>
  (await db.one<{ review_retry_at: string | null }>('select review_retry_at from draft where id = $1', [id]))!.review_retry_at;
type Runtime = { notices: { type: string; count?: number }[];
  sections: { drafts: { counts: { queued_human: number; processing: number } } } };
const original = { title: 'connector database fixture', kind: 'knowledge', body: 'connector verified data', tags: ['connector'] };
const quote = [{ locator: 'fixture', snippet: 'Please save this memory.', observed_at: '2026-11-19' }];
function draft(path: string, overrides: object = {}) {
  return {
    op: 'create', space: 'team:review-project', proposed: { ...original, title: path },
    source_type: 'tool_verified', ...overrides
  };
}
async function submit(payload: object) {
  return (await result<{ draft_id: string }>(post('/v1/draft/submit', payload, agent))).draft_id;
}
const decision = (id: string) => result<RecordOfDraft>(post('/v1/draft/get', { id }));
const allowRetryNow = (id: string) => db.query(
  "update draft set review_retry_at = now() - interval '1 second' where id = $1", [id]);


type StubCall = { headers: object; body: {
  model: string; messages: { role: string; content: string }[];
  tools?: { function: { name: string } }[];
} };
const approve = (extra: object = {}) => ({ outcome: 'approve', reason: 'Verified', duplicate_of: null,
  conflicts_with: [], ...extra });
const disconnect = Symbol('disconnect');

async function llm(reply: (call: StubCall) => unknown | Promise<unknown>) {
  const calls: StubCall[] = [];
  const stub = createServer(async (req, res) => {
    try {
      let data = '';
      for await (const chunk of req) data += chunk;
      if (req.url === '/v1/embeddings') {
        res.writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(embeddingResponse(JSON.parse(data).input)));
        return;
      }
      const call: StubCall = { headers: req.headers, body: JSON.parse(data) };
      calls.push(call);
      const answer = await reply(call);
      if (answer === undefined) return;
      if (typeof answer === 'number') return res.writeHead(answer).end();
      if (answer === disconnect) return res.destroy();
      if (answer instanceof Response) {
        return res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(await answer.text());
      }
      const content = typeof answer === 'string' ? answer : JSON.stringify(answer);
      const end = call.body.tools?.find(tool => tool.function.name.startsWith('submit_'));
      const message = end ? toolMessage(end.function.name, content) : { content };
      res.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ choices: [{ message }] }));
    } catch {
      res.writeHead(500).end();
    }
  });
  stub.listen(0, '127.0.0.1');
  await once(stub, 'listening');
  const address = stub.address();
  assert.ok(address && typeof address === 'object');
  return {
    calls,
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    close: () => {
      stub.closeAllConnections();
      return new Promise<void>(resolve => stub.close(() => resolve()));
    }
  };
}

async function setReviewModels(baseURL: string, { actor = reviewAdmin, model = 'stub-model', timeout = 30_000 } = {}) {
  const provider = await fixtureProvider(db, actor, baseURL, 'review-' + randomUUID());
  await fixtureAgentModel(db, actor, provider.id, 'reviewer', model, timeout);
  await fixtureEmbedding(db, actor, provider.id);
}

test('模型调用失败计入调用和失败次数，未知用量不增加', async t => {
  const from = new Date(Date.now() - 60_000).toISOString();
  const replies = [new Response(null, { status: 500 }), Response.json({
    choices: [{ message: toolMessage('submit_verdict', JSON.stringify(approve())) }], usage: { prompt_tokens: 10, completion_tokens: 5 }
  })];
  mockModels(t, ({ context }) => context && replies.shift());
  await setReviewModels(mockModelBaseURL);
  const failed = await submit(draft('Failed model call'));
  await runReviewBatch(db, {});
  await result(post('/v1/draft/reject', { id: failed, reason: 'Close model failure fixture' }));
  await submit(draft('Successful model call'));
  await runReviewBatch(db, {});
  type UsagePoint = { by_model: Record<string, { succeeded: number | null; failed: number | null }> | null;
    unknown_calls: number | null };
  // Token metrics only include complete minute buckets.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120_000 });
  const { sections } = await result<{ sections: { usage: { series: UsagePoint[] } } }>(
    post('/v1/status/get', { from, sections: ['usage'] })).finally(() => t.mock.timers.reset());
  const totals = sections.usage.series.reduce((sum, point) => {
    const review = point.by_model?.['stub-model'];
    return { succeeded: sum.succeeded + (review?.succeeded ?? 0), failed: sum.failed + (review?.failed ?? 0),
      unknown: sum.unknown + (point.unknown_calls ?? 0) };
  }, { succeeded: 0, failed: 0, unknown: 0 });
  assert.deepEqual(totals, { succeeded: 1, failed: 1, unknown: 0 });
});

test('提交与发布：原话更新也经 AI 审核', async t => {
  mockModels(t, ({ context }) => {
    if (context?.draft?.op === 'delete') {
      return approve({ basis: 'obsolete', grounds: [{ ref: 'evidence:0', quote: quote[0].snippet }] });
    }
    if (context?.draft?.proposed.body === 'Rejected explicit change') {
      return approve({ outcome: 'reject', reason: 'The change is unsupported' });
    }
  });
  await setReviewModels(mockModelBaseURL, { model: 'test-review' });
  {
    const id = await submit(draft('default-auto-fact'));
    await runReviewBatch(db, {});
    const recorded = await decision(id);
    assert.equal(recorded.state, 'approved');
    assert.equal(recorded.decision.model_outcome, 'approve');
    const content = { title: 'default-auto-fact', body: original.body };
    assert.deepEqual(await db.one('select title, body from page where draft_id = $1', [id]), content);
  }

  {
    const id = await submit(draft('explicit', { explicit: true, source_type: 'user_quote', evidence: quote }));
    await runReviewBatch(db, {});
    const published = await decision(id);
    assert.equal(published.state, 'approved');
    assert.equal(published.decision.reviewer_type, 'ai');
    assert.match(String(published.decision.prompt_version), /^[a-f0-9]{12}$/);
    const pageId = published.page_id;
    assert.ok(pageId);
    for (const [source_type, evidence, expected] of [
      ['user_quote', [{ locator: 'fixture' }], 'approved'],
      ['agent_inference', quote, 'approved'],
      ['user_quote', quote, 'rejected']
    ] as const) {
      const { rev } = (await db.one<{ rev: number }>('select rev from page where id = $1', [pageId]))!;
      const edit = await submit(draft('edit', { op: 'update', target_page_id: pageId, base_rev: rev,
        explicit: true, source_type, evidence,
        proposed: { body: expected === 'rejected' ? 'Rejected explicit change' : original.body } }));
      await runReviewBatch(db, {});
      const reviewed = await decision(edit);
      assert.equal(reviewed.state, expected);
      assert.equal(reviewed.decision.reviewer_type, 'ai');
    }
    assert.equal((await db.one<{ body: string }>('select body from page where id = $1', [pageId]))?.body, original.body);
    const deletion = await submit({ op: 'delete', space: 'team:review-project', reason: 'Outdated fixture',
      target_page_id: pageId, base_rev: 1, evidence: quote, source_type: 'tool_verified' });
    await runReviewBatch(db, {});
    assert.equal((await decision(deletion)).decision.reviewer_type, 'ai');
    assert.equal((await db.one<{ status: string }>('select status from page where id = $1', [pageId]))!.status, 'deleted');
  }
});

test('drafts from a disabled agent are rejected without calling the model', async t => {
  const calls = mockModels(t, async ({ context }) => context ? approve() : undefined);
  await setReviewModels(mockModelBaseURL, { model: 'test-review' });
  const { id, key, managerKey } = await db.tx(async client => {
    const manager = await fixtureUser(client, 'disabled-agent-manager');
    const writer = await fixtureAgent(client, manager, 'disabled-writer');
    return { id: writer.id, key: await fixtureKey(client, writer, 'fixture'),
      managerKey: await fixtureKey(client, manager, 'manager') };
  });
  const { draft_id } = await result<{ draft_id: string }>(post('/v1/draft/submit',
    draft('disabled-agent', { space: 'agent:disabled-writer' }), key));
  await result(post('/v1/agent/update', { id, disabled: true }, managerKey));
  await runReviewBatch(db, {});
  assert.equal(calls.length, 0);
  const disabled = await result<RecordOfDraft>(post('/v1/draft/get', { id: draft_id }, managerKey));
  assert.equal(disabled.state, 'rejected');
  assert.equal(disabled.decision.reason, 'submitter_disabled');
});

test('merge and supersede create reviewed updates against the target revision', async t => {
  for (const [scenario, outcome] of [
    ['extend', 'merge'], ['correct', 'supersede'], ['nochain', 'merge'], ['pin', 'merge']
  ] as const) {
    await t.test(scenario, async t => {
      const title = `reviewfixture${scenario}`;
      const lastSection = `\n\n## Keep this section\n${'Unrelated text. '.repeat(30)}`;
      const previous = 'Temperature limit is 20 degrees.' + lastSection;
      const proposed = outcome === 'merge' ? 'Calibration is quarterly.' : 'Temperature limit is 25 degrees.';
      const revised = outcome === 'merge' ? `Temperature limit is 20 degrees.\n\n${proposed}${lastSection}`
        : proposed + lastSection;
      const publish = await submit(draft(title, { explicit: true, source_type: 'user_quote', evidence: quote,
        proposed: { title, kind: 'knowledge', body: previous, tags: ['calibration'] } }));
      await result(post('/v1/draft/approve', { id: publish, reason: 'Fixture' }));
      const target = (await decision(publish)).page_id;
      assert.ok(target);
      const other = await db.one<{ id: string }>(`
        insert into page (space_id, title, kind, body, title_key)
        values ($1, $2, 'knowledge', '', $2) returning id`,
      [projectId, title]);
      const parent = await submit(draft(title, { evidence: quote,
        ...(scenario === 'extend' && { space: 'team:review-private' }),
        proposed: { title, kind: scenario === 'pin' ? 'rule' : 'knowledge', body: proposed, tags: ['calibration'] } }));
      let childVerdicts = 0;
      mockModels(t, ({ context }) => {
        if (!context) return;
        if (context.stage === 'merge') return { body: revised, tags: ['merge suggestion'] };
        if (context.draft.op === 'create') {
          return approve({ outcome, target_page_id: target, tags: ['ignore first stage'] });
        }
        return scenario === 'nochain'
          ? approve({ outcome: ++childVerdicts % 2 ? 'merge' : 'supersede', target_page_id: other!.id })
          : approve({ tags: ['second review tags'] });
      });
      await setReviewModels(mockModelBaseURL);
      assert.equal(await runReviewBatch(db, {}), 1);
      const original = await decision(parent);
      const currentPage = () => db.one('select rev, body from page where id = $1', [target]);
      assert.equal(original.state, 'merged');
      assert.equal(original.decision.final_tags, undefined);
      assert.equal(original.decision.model_outcome, outcome);
      assert.equal(original.decision.target_page_id, target);
      const listed = await result<{ items: RecordOfDraft[] }>(post('/v1/draft/list', { filters: { state: 'merged' } }));
      assert.ok(listed.items.some(row => row.id === parent));
      assert.equal((await post('/v1/draft/approve', { id: parent, reason: 'Already routed' })).statusCode, 409);
      assert.ok(original.followup_draft);
      const { id: followup } = original.followup_draft;
      assert.equal(original.followup_draft.title, title);
      const inserted = await db.one(`
        select child.state, child.op, child.target_page_id, child.base_rev, child.source_type, child.evidence,
          child.explicit, child.key_id = parent.key_id as same_submitter
        from draft child join draft parent on parent.id = child.generated_from_draft_id where child.id = $1`, [followup]);
      assert.deepEqual(inserted, { state: 'pending', op: 'update', target_page_id: target, base_rev: 1,
        source_type: 'tool_verified', evidence: [...quote, { locator: `draft:${parent}` }],
        explicit: false, same_submitter: true });
      assert.deepEqual(await currentPage(), { rev: 1, body: previous });
      assert.deepEqual(await db.one("select proposed->'tags' as tags from draft where id = $1", [followup]), { tags: ['merge suggestion'] });
      assert.deepEqual(await db.one("select proposed->>'kind' as kind from draft where id = $1", [followup]),
        { kind: scenario === 'pin' ? 'rule' : null });
      assert.deepEqual(await db.one('select tags from page where id = $1', [target]), { tags: ['calibration'] });

      const checks = scenario === 'nochain' ? 3 : 1;
      for (let i = 0; i < checks; i++) {
        if (i) await allowRetryNow(followup as string);
        assert.equal(await runReviewBatch(db, {}), 1);
      }
      const checked = await decision(followup as string);
      if (scenario === 'nochain') {
        assert.equal(checked.state, 'rejected');
        assert.equal(checked.review_error, 'ai_invalid_response');
        assert.deepEqual(await currentPage(), { rev: 1, body: previous });
        assert.equal(await db.one('select id from draft where generated_from_draft_id = $1', [followup]), null);
      } else {
        assert.equal(checked.state, 'approved');
        assert.equal(checked.page_id, target);
        assert.deepEqual(await db.one('select tags from page where id = $1', [target]), { tags: ['second review tags'] });
        assert.deepEqual(await currentPage(), { rev: 2, body: revised });
        assert.deepEqual(await db.one('select draft_id from page where id = $1 and rev = 2', [target]),
          { draft_id: followup });
        const source = await result<Provenance>(post('/v1/page/get', { id: target }));
        assert.equal(source.evidence_snippet, quote[0].snippet);
        if (scenario === 'extend') {
          const child = await result<{ evidence: unknown[] }>(post('/v1/draft/get', { id: followup }, restricted));
          assert.deepEqual(child.evidence, []);
          const current = await result<Provenance>(post('/v1/page/get', { id: target }, restricted));
          assert.deepEqual(current.origin, { kind: 'hidden' });
          assert.equal(current.evidence_snippet, null);
          assert.equal(JSON.stringify(current).includes(parent), false);
        }
      }
      assert.equal(await runReviewBatch(db, {}), 0);
    });
  }
});

test('automatic merge conflicts recheck the original against the winning revision', async t => {
  for (const scenario of ['before-merge', 'during-merge', 'before-followup', 'during-followup', 'busy', 'duplicate', 'archive', 'revoked']) {
    await t.test(scenario, async t => {
      const title = 'reviewconflict' + scenario;
      const proposed = 'Calibration is quarterly.';
      const { id: target } = (await db.one<{ id: string }>(`
        insert into page (space_id, title, title_key, kind, body)
        values ($1, $2, $2, 'knowledge', 'Initial value.') returning id`, [projectId, title]))!;
      const parent = await submit(draft(title, { proposed: { title, kind: 'knowledge', body: proposed, tags: ['calibration'] } }));
      const currentPage = () => db.one('select rev, body from page where id = $1', [target]);
      let version = 1;
      const advanceTarget = async () => {
        const winner = await submit(draft(title, { op: 'update', target_page_id: target, base_rev: version,
          proposed: { body: scenario === 'duplicate' ? proposed : 'Competing change ' + (version + 1) } }));
        await result(post('/v1/draft/approve', { id: winner, reason: 'Competing revision' }));
        version++;
      };
      mockModels(t, async ({ context, messages }) => {
        if (!context) return;
        if (context.updated_merge_target && messages?.at(-1)?.role === 'user') {
          return toolReply('read', { id: context.updated_merge_target });
        }
        if (context.stage === 'merge') {
          if (context.target.rev > 1) {
            const read = messages?.find(message => message.role === 'tool');
            const latest = JSON.parse(String(read?.content)).body;
            return { body: latest + '\n' + proposed, tags: ['combined'] };
          }
          if (scenario === 'during-merge') await advanceTarget();
          return { body: 'Initial value. ' + proposed, tags: ['merge suggestion'] };
        }
        if (context.draft.op === 'create') {
          if (scenario === 'before-merge' && version === 1) await advanceTarget();
          if (scenario === 'duplicate' && version > 1) return approve({ outcome: 'reject', duplicate_of: target });
          return approve({ outcome: scenario === 'before-followup' ? 'supersede' : 'merge', target_page_id: target });
        }
        if (scenario === 'during-followup' && version === 1) {
          await advanceTarget();
          return approve({ outcome: 'reject', reason: 'Based on the previous version' });
        }
        return approve({ tags: ['combined'] });
      });
      await setReviewModels(mockModelBaseURL);
      await runReviewBatch(db, {});
      if (scenario === 'archive') {
        await db.query("update page set status = 'archived', rev = rev + 1 where id = $1", [target]);
        await runReviewBatch(db, {});
        const archived = await decision(parent);
        assert.equal(archived.state, 'merged');
        assert.equal((await decision(archived.followup_draft!.id)).decision.reason, 'target_not_active');
        return;
      }
      const rounds = scenario === 'busy' ? 3 : 1;
      for (let i = 0; i < rounds; i++) {
        const stale = (await decision(parent)).followup_draft;
        if (scenario !== 'during-merge' && scenario !== 'before-merge') {
          assert.ok(stale);
          if (scenario !== 'during-followup') await advanceTarget();
          await runReviewBatch(db, {});
          const failed = await decision(stale.id);
          assert.equal(failed.state, 'rejected');
          assert.equal(failed.decision.reason, 'conflict');
        }
        assert.deepEqual(await currentPage(), { rev: version,
          body: scenario === 'duplicate' ? proposed : 'Competing change ' + version });
        assert.equal(await runReviewBatch(db, {}), 0);
        if (i === 2) {
          const exhausted = await decision(parent);
          assert.equal(exhausted.state, 'rejected');
          assert.equal(exhausted.decision.reason, 'conflict');
          assert.equal(exhausted.followup_draft?.id, stale?.id);
          return;
        }
        const queued = await decision(parent);
        assert.equal(queued.state, 'pending');
        assert.equal(queued.followup_draft, null);
        assert.ok(queued.review_retry_at);
        if (scenario === 'revoked') {
          await db.query("update space_grant set access = 'read' where space_id = $1 and principal_type = 'agent'", [projectId]);
          try {
            await allowRetryNow(parent);
            await runReviewBatch(db, {});
            assert.equal((await decision(parent)).decision.reason, 'submitter_lost_write');
            assert.deepEqual(await currentPage(), { rev: 2, body: 'Competing change 2' });
          } finally {
            await db.query("update space_grant set access = 'write' where space_id = $1 and principal_type = 'agent'", [projectId]);
          }
          return;
        }
        await allowRetryNow(parent);
        await runReviewBatch(db, {});
        const retry = await decision(parent);
        if (scenario === 'duplicate') {
          assert.equal(retry.state, 'rejected');
          assert.equal(retry.decision.duplicate_of, target);
          assert.equal(retry.followup_draft, null);
          assert.deepEqual(await currentPage(), { rev: 2, body: proposed });
          return;
        }
        assert.equal(retry.state, 'merged');
        assert.ok(retry.followup_draft);
        assert.notEqual(retry.followup_draft.id, stale?.id);
      }
      await runReviewBatch(db, {});
      const latest = (await decision(parent)).followup_draft!;
      assert.equal((await decision(latest.id)).state, 'approved');
      assert.deepEqual(await currentPage(), { rev: 3, body: 'Competing change 2\n' + proposed });
    });
  }
});

test('revise uses the reviewer assignment and publishes the revised body in a writable destination', async t => {
  const body = 'Port 54318 was verified on 2035-01-02.';
  const originalBody = body + '\nPostgreSQL is a relational database.';
  const calls = mockModels(t, ({ context }) => {
    if (!context) return;
    return context.stage === 'revise'
      ? { body, target_space: 'agent:test-agent', tags: [] } : approve({ outcome: 'revise' });
  });
  await setReviewModels(mockModelBaseURL, { model: 'reviewer-model' });
  const id = await submit(draft('revise-routed', {
    proposed: { ...original, body: originalBody },
    evidence: [{ locator: 'fixture', snippet: body }]
  }));
  assert.equal(await runReviewBatch(db, {}), 1);
  assert.equal(calls.find(call => call.context?.stage === 'review')?.model, 'reviewer-model');
  assert.equal(calls.find(call => call.context?.stage === 'revise')?.model, 'reviewer-model');

  const record = await decision(id);
  assert.equal(record.state, 'approved');
  assert.equal(record.decision.model_outcome, 'revise');
  const published = await result<Provenance & { title: string; body: string; space: string }>(
    post('/v1/page/get', { id: record.page_id }, agent));
  assert.deepEqual([published.title, published.body, published.space], [original.title, body, 'agent:test-agent']);
  assert.equal((await db.one<{ body: string }>('select body from page where draft_id = $1', [id]))?.body, body);
  assert.equal((await db.one<{ body: string }>("select proposed->>'body' as body from draft where id = $1", [id]))?.body, originalBody);
  const audit = await db.one<{ before: { space: string }; after: { space: string; decision: Decision } }>(
    "select fields->'before' as before, fields->'after' as after from log_audit where subject_id = $1 and fields->>'event' = 'approve_revise'", [id]);
  assert.equal(audit?.before.space, projectId);
  assert.equal(audit?.after.space, 'agent:test-agent');
  assert.deepEqual(audit?.after.decision.revision, record.decision.revision);
  const destination = await db.one<{ id: string }>("select id from space where kind = 'agent' and name = 'test-agent'");
  assert.ok(destination);
  assert.deepEqual(record.decision.revision, {
    body, target_space: 'agent:test-agent', target_space_id: destination.id
  });
  const limited = await result<RecordOfDraft>(post('/v1/draft/get', { id }, restricted));
  assert.equal(limited.page_id, null);
  assert.equal(limited.decision.revision, undefined);

  const reader = await db.tx(async client => {
    const reader = await fixtureUser(client, 'destination-reader');
    await client.query(`insert into space_grant (space_id, principal_type, principal_id, access)
      values ($1, 'user', $2, 'read')`, [destination.id, reader.id]);
    return fixtureKey(client, reader, 'destination-reader');
  });
  assert.equal((await post('/v1/draft/get', { id }, reader)).statusCode, 404);
  assert.equal(published.origin.draft_id, id);
  assert.equal(published.evidence_snippet, body);
  const visible = await result<Provenance & { body: string }>(post('/v1/page/get', { id: record.page_id }, reader));
  assert.equal(visible.body, body);
  assert.deepEqual(visible.origin, { kind: 'hidden' });
  assert.equal(visible.evidence_snippet, null);
});

test('审核保留模型服务的 HTTP 错误和限流等待时间', async () => {
  const replies = [401, new Response(null, { status: 429, headers: { 'retry-after': '120' } }), 500];
  const stub = await llm(() => replies.shift() ?? approve());
  try {
    await setReviewModels(stub.baseURL);
    for (const error of ['ai_auth_failed', 'ai_rate_limited', 'ai_provider_error']) {
      const id = await submit(draft(error));
      await runReviewBatch(db, {});
      assert.equal((await decision(id)).review_error, error);
      if (error === 'ai_rate_limited') {
        const retry = await retryAt(id);
        const seconds = retry === null ? null : (Date.parse(retry) - Date.now()) / 1000;
        assert.ok(seconds !== null && Math.abs(seconds - 120) < 1.5, `retry in ${seconds} seconds`);
      }
      await result(post('/v1/draft/reject', { id, reason: 'Close HTTP error fixture' }));
    }
  } finally {
    await stub.close();
  }
});

test('transient failures stay pending with exponential backoff', async () => {
  for (const [reply, reason, timeout] of [
    [() => disconnect, 'ai_call_failed'],
    [() => new Response('<html>Gateway unavailable</html>', { headers: { 'content-type': 'text/html' } }), 'ai_call_failed'],
    [() => Response.json({ choices: { 0: { message: { content: 'gateway-error' } } } }), 'ai_call_failed'],
    [() => 429, 'ai_rate_limited'],
    [() => 503, 'ai_provider_error'],
    [() => 408, 'ai_timeout'],
    [() => undefined, 'ai_timeout', 100]
  ] as const) {
    const queuedBefore = (await result<Runtime>(post('/v1/status/get', { sections: ['drafts'] }))).sections.drafts.counts.queued_human;
    const id = await submit(draft(reason));
    const stub = await llm(reply);
    try {
      await setReviewModels(stub.baseURL, { timeout });
      for (const [index, delay] of [30, 60, 120, 240].entries()) {
        assert.equal(await runReviewBatch(db, {}), 1);
        const recorded = await decision(id);
        assert.equal(recorded.review_attempts, index + 1);
        assert.equal(recorded.review_error, reason);
        assert.equal(recorded.state, 'pending');
        assert.equal(recorded.decision, null);
        const retry = await retryAt(id);
        assert.ok(Math.abs(Date.parse(retry!) - Date.now() - delay * 1000) < 1500);
        assert.equal(await runReviewBatch(db, {}), 0);
        assert.equal(stub.calls.length, index + 1);
        if (index < 3) await allowRetryNow(id);
      }
      assert.deepEqual(await Promise.all([runReviewBatch(db, {}), runReviewBatch(db, {})]), [0, 0]);
      const { sections } = await result<Runtime>(post('/v1/status/get', { sections: ['drafts'] }));
      assert.equal(sections.drafts.counts.queued_human, queuedBefore);
      assert.equal(sections.drafts.counts.processing, 1);
    } finally {
      await stub.close();
      await result(post('/v1/draft/reject', { id, reason: 'Close queued fixture' }));
    }
  }
});

test('attention lists and counts drafts awaiting a person or paused by a review error', async t => {
  const f = await retrievalFixture(t);
  const { draft_id: regular } = await f.result('draft/submit', createDraft('Ordinary pending draft'));
  const { draft_id: errored } = await f.result('draft/submit', createDraft('Pending draft with review error'));
  const { draft_id: queued } = await f.result('draft/submit', createDraft('Waiting for human review'));
  await f.db.query("update draft set review_error = 'ai_http_error' where id = $1", [errored]);
  await f.db.query("update draft set state = 'queued_human' where id = $1", [queued]);

  const { items, total } = await f.result('draft/list', { filters: { attention: true } }, f.readerKey);
  assert.equal(total, 2);
  assert.deepEqual(new Map(items.map((item: { id: string; review_error: string | null }) => [item.id, item.review_error])),
    new Map([[errored, 'ai_http_error'], [queued, null]]));
  assert.ok(!items.some((item: { id: string }) => item.id === regular));
  const pending = await f.result('draft/list', { filters: { attention: true, state: 'pending' } }, f.readerKey);
  assert.equal(pending.total, 1);
  assert.deepEqual(pending.items.map((item: { id: string }) => item.id), [errored]);
  const { sections } = await f.result('status/get', { sections: ['drafts'] }, f.readerKey);
  assert.equal(sections.drafts.counts.attention, 2);
});

test('three judgment failures reject; transient failures do not count toward rejection', async t => {
  const invalidJson = () => Response.json({ choices: [{ message: toolMessage('submit_verdict', '{') }] });
  let replies: (() => Response)[] = [];
  mockModels(t, ({ context }) => context && replies.shift()?.());
  await setReviewModels(mockModelBaseURL);
  for (const [scenario, firstReply, expectedState] of [
    ['三次均为非法 JSON', invalidJson, 'rejected'],
    ['先遇到 503，再遇到两次非法 JSON', () => new Response(null, { status: 503 }), 'pending']
  ] as const) {
    const id = await submit(draft(scenario));
    replies = [firstReply, invalidJson, invalidJson];
    const startedAt = Date.now();
    assert.equal(await runReviewBatch(db, {}), 1);
    const first = await decision(id);
    assert.deepEqual([first.state, first.review_attempts, first.review_judgment_failures, first.review_judgment_limit],
      ['pending', 1, Number(firstReply === invalidJson), 3]);
    assert.ok(first.review_retry_at && Date.parse(first.review_retry_at) > startedAt);
    await allowRetryNow(id);
    assert.equal(await runReviewBatch(db, {}), 1);
    await allowRetryNow(id);
    assert.equal(await runReviewBatch(db, {}), 1);

    const recorded = await decision(id);
    assert.equal(recorded.state, expectedState, scenario);
    if (expectedState === 'rejected') assert.equal(recorded.decision.reason, 'ai_failed');
    else {
      assert.equal(recorded.decision, null);
      assert.equal(recorded.review_error, 'ai_invalid_json');
    }
  }
});

test('concurrent batches keep the batch limit and yield to a human decision', async t => {
  const id = await submit(draft('concurrent'));
  const remainder = await submit(draft('remainder'));
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  mockModels(t, async ({ context }) => {
    if (!context) return;
    entered.resolve();
    await resume.promise;
    return approve();
  });
  await setReviewModels(mockModelBaseURL);
  const env = { REVIEW_BATCH_SIZE: '1' };
  const started = runReviewBatch(db, env);
  try {
    await Promise.race([
      entered.promise,
      started.then(() => assert.fail('Review batch finished before calling the model'))
    ]);
    assert.equal(await runReviewBatch(db, env), 0);
    const decision = await result<RecordOfDraft>(post('/v1/draft/reject', { id, reason: 'Human first' }));
    assert.equal(decision.state, 'rejected');
    resume.resolve();
    assert.equal(await started, 0);
    assert.equal((await result<RecordOfDraft>(post('/v1/draft/get', { id: remainder }))).state, 'pending');
    assert.equal(await runReviewBatch(db, env), 1);
    assert.equal((await result<RecordOfDraft>(post('/v1/draft/get', { id: remainder }))).state, 'approved');
    assert.deepEqual(await db.query('select principal_id from log_audit where subject_id = $1', [id]), [{ principal_id: reviewAdmin.id }]);
  } finally {
    resume.resolve();
    await started;
  }

  const noModelDb = database(pool);
  await noModelDb.query(`update agent_profile p set provider_id = null, model = null, timeout_ms = null
    from agent a where p.agent_id = a.id and a.tenant_id = $1 and a.builtin and a.name = 'reviewer'`, [reviewAdmin.tenant_id]);
  const one = await submit(draft('loop-one'));
  const two = await submit(draft('loop-two'));
  assert.equal(await runReviewBatch(noModelDb, { REVIEW_BATCH_SIZE: '1' }), 1);
  const first = await decision(one);
  assert.equal(first.state, 'pending');
  assert.equal(first.review_error, 'ai_not_configured');
  assert.equal((await decision(two)).state, 'pending');
  const stop = jobs.every('review', { intervalMs: 5, enabled: true }, async signal => {
    const { lastError } = await reviewBatch(noModelDb, {}, signal);
    return { error: lastError ?? undefined };
  })!;
  try {
    for (let attempt = 0; attempt < 40 && (await decision(two)).review_error !== 'ai_not_configured'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const second = await decision(two);
    assert.equal(second.state, 'pending');
    assert.equal(second.review_error, 'ai_not_configured');
  } finally {
    await stop();
  }
});

test('corrects an AI rejection and audits retraction', async t => {
  const { user, userKey, agentKey, spaceId } = await db.tx(async client => {
    const { rows: [tenant] } = await client.query<{ id: string }>(
      "insert into tenant (name) values ('batch-two') returning id");
    const user = await fixtureUser(client, 'batch-two-manager', null, 'batch-two');
    const writer = await fixtureAgent(client, user, 'batch-two-writer');
    assert.equal(user.tenant_id, tenant.id);
    return {
      user,
      userKey: await fixtureKey(client, user, 'batch-two-manager'),
      agentKey: await fixtureKey(client, writer, 'batch-two-writer'),
      spaceId: await fixtureSpace(client, 'batch-two', user, writer)
    };
  });
  const scope = (payload: object) => ({ ...payload, space: 'team:batch-two' });
  const create = async (payload: object, key = agentKey) =>
    (await result<{ draft_id: string }>(post('/v1/draft/submit', scope(payload), key))).draft_id;
  const review = async (id: string) => result<RecordOfDraft>(post('/v1/draft/get', { id }, userKey));
  const overrule = (id: string) => post('/v1/draft/overrule', { id, reason: 'Verified by a human' }, userKey);
  mockModels(t, ({ context }) => context && approve({ outcome: 'reject', reason: 'Incorrectly marked generic',
    reason_category: 'general_knowledge' }));
  await setReviewModels(mockModelBaseURL, { actor: user });
  const mistaken = await create(draft('facts/false-rejection'));
  await db.query("update draft set created_at = now() - interval '40 days' where id = $1", [mistaken]);
  await runReviewBatch(db, { REVIEW_BATCH_SIZE: '100' });
  const original = await review(mistaken);
  assert.equal(original.state, 'rejected');
  assert.equal(original.decision.model_outcome, 'reject');
  assert.equal(original.page_id, null);

  assert.equal((await post('/v1/draft/approve', { id: mistaken, reason: 'Already decided' }, userKey)).statusCode, 409);
  const approved = await result<RecordOfDraft>(overrule(mistaken));
  assert.equal(approved.state, 'approved');
  assert.deepEqual(approved.decision.prior_review,
    original.decision);
  assert.ok(approved.page_id);
  assert.deepEqual(await db.one('select status, rev, body from page where id = $1', [approved.page_id]),
    { status: 'active', rev: 1, body: 'connector verified data' });
  assert.equal((await overrule(mistaken)).statusCode, 409);
  assert.deepEqual(await db.one("select fields->>'event' as event from log_audit where subject_id = $1 and fields->>'event' = 'overrule'", [mistaken]),
    { event: 'overrule' });

  const deleteId = await create({
    op: 'delete', target_page_id: approved.page_id, base_rev: 1,
    source_type: 'user_quote'
  }, userKey);
  const staleId = await create({
    op: 'update', target_page_id: approved.page_id, base_rev: 1, proposed: { body: 'stale change' },
    source_type: 'tool_verified'
  });
  await db.query("update draft set state = 'rejected', decision = $2, decided_at = now() where id = any($1::uuid[])",
    [[deleteId, staleId], original.decision]);
  const deletion = await overrule(deleteId);
  assert.equal(deletion.statusCode, 409);
  assert.equal(deletion.json().details.reason, 'draft_delete_cannot_overrule');
  assert.deepEqual(await db.one('select status, rev from page where id = $1', [approved.page_id]), { status: 'active', rev: 1 });

  const retractId = await create({
    op: 'delete', target_page_id: approved.page_id, base_rev: 1,
    reason: 'operator confirmed', source_type: 'user_quote',
    explicit: true, evidence: quote
  }, userKey);
  assert.equal((await result<RecordOfDraft>(post('/v1/draft/approve', {
    id: retractId, reason: 'Retract inclusion'
  }, userKey))).state, 'approved');
  assert.deepEqual(await db.one('select status, rev from page where id = $1 and space_id = $2', [approved.page_id, spaceId]),
    { status: 'deleted', rev: 2 });
  assert.deepEqual(await db.one("select fields->>'reason' as reason from log_audit where subject_id = $1 and fields->>'event' = 'approve'", [retractId]),
    { reason: 'Retract inclusion' });
  const stale = await overrule(staleId);
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().details.reason, 'publication_failed');
  assert.equal((await review(staleId)).state, 'rejected');
  assert.deepEqual(await db.one(
    "select fields->>'reason' as reason from log_audit where subject_id = $1 and fields->>'event' = 'overrule_failed'", [staleId]), { reason: 'conflict' });
});


test('loss of submitter write access rejects pending drafts before a model runs', async t => {
  const modelReason = 'Model should not decide this draft';
  mockModels(t, ({ context }) => context && approve({ reason: modelReason }));
  await setReviewModels(mockModelBaseURL, { model: 'test-review' });
  const id = await submit(draft('Will lose write access'));
  const { principal_id } = (await db.one<{ principal_id: string }>(`
    select principal_id from draft where id = $1`, [id]))!;
  const grant = `update space_grant set access = $3 where space_id = $1 and principal_id = $2`;
  await db.query(grant, [projectId, principal_id, 'read']);
  try {
    await runReviewBatch(db, {});
    const reviewed = await decision(id);
    assert.deepEqual([reviewed.state, reviewed.decision.reason], ['rejected', 'submitter_lost_write']);
    assert.equal(await db.one('select id from conversation where draft_id = $1', [id]), null);
  } finally {
    await db.query(grant, [projectId, principal_id, 'write']);
  }
});

test('three truncated verdicts end the retry cycle', async t => {
  mockModels(t, ({ context }) => context && Response.json({ choices: [{
    finish_reason: 'length', message: toolMessage('submit_verdict', '{"outcome":')
  }] }));
  await setReviewModels(mockModelBaseURL, { model: 'test-review' });
  const id = await submit(draft('Truncated three times'));
  for (let attempt = 1; attempt <= 3; attempt++) {
    await runReviewBatch(db, {});
    const reviewed = await decision(id);
    assert.deepEqual([reviewed.review_attempts, reviewed.review_error, reviewed.state],
      [attempt, 'ai_output_truncated', attempt === 3 ? 'rejected' : 'pending']);
    if (attempt < 3) await allowRetryNow(id);
  }
});
