import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { runReviewBatch } from '../src/intake/review-worker.ts';
import { runTaskBatch } from '../src/upkeep/task-worker.ts';
import { events } from '../src/shared/index.ts';
import { embeddingVector } from './fixtures.ts';
import { createDraft, mockModels, retrievalFixture, toolReply, verdict } from './retrieval-fixtures.ts';

type Fixture = Awaited<ReturnType<typeof retrievalFixture>>;
type Message = { role: string; content: string; run_id: string; tool_calls: { name: string }[] | null };

async function submit(f: Fixture, title: string) {
  return (await f.result('draft/submit', createDraft(title), f.agentKey)).draft_id as string;
}

async function replay(f: Fixture, draft_id: string) {
  const { id } = await f.result('conversation/by-draft', { draft_id });
  return f.result('conversation/agent-get', { id });
}

test('内置 agent 的访问日志仅对本租户自动化用户可见', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const { tenant_id, id } = f.user;
  await f.db.query('update tenant set automation_user_id = $1 where id = $2', [id, tenant_id]);
  const reviewer = await f.db.one<{ id: string }>(
    "select id from agent where tenant_id = $1 and builtin and name = 'reviewer'", [tenant_id]);
  assert.ok(reviewer);
  const request_id = randomUUID();
  const time = new Date();
  await events.write('access', {
    tenant_id, time, request_id, principal_type: 'agent', principal_id: reviewer.id,
    channel: 'review', tool: 'query', query: 'Review evidence', hit_count: 0, degraded: null,
    fields: { returned: [] }
  }, f.db);
  const params = { stream: 'access', from: time.toISOString(), to: new Date(time.getTime() + 1000).toISOString() };
  const owner = await f.result('log/list', params, f.userKey);
  const reader = await f.result('log/list', params, f.readerKey);
  assert.deepEqual(owner.items.map((item: { request_id: string }) => item.request_id), [request_id]);
  assert.deepEqual(reader.items, []);
});

test('审核请求额度用完后退避重审', async t => {
  const f = await retrievalFixture(t);
  await f.db.query(`update agent_profile set max_requests = 2
    from agent where agent.id = agent_profile.agent_id and agent.name = 'reviewer'`);
  const calls = mockModels(t, ({ context }) => context && toolReply('query', { q: 'More evidence' }));
  const id = await submit(f, 'Request budget');
  await f.db.query('update draft set review_judgment_failures = 1 where id = $1', [id]);
  await runReviewBatch(f.db, {});
  const draft = await f.db.one('select state, review_error, review_judgment_failures from draft where id = $1', [id]);
  assert.deepEqual(draft, { state: 'pending', review_error: 'run_request_quota', review_judgment_failures: 2 });
  assert.deepEqual(calls.map(call => call.input ? 'embedding' : call.context?.stage), ['embedding', 'review']);
});

test('审核最后一次请求要求合并时按阶段额度退避重审', async t => {
  const f = await retrievalFixture(t);
  const title = 'Loire station maintenance';
  const page = await f.seed(title);
  await f.db.query(`update agent_profile set max_requests = 2
    from agent where agent.id = agent_profile.agent_id and agent.name = 'reviewer'`);
  mockModels(t, ({ context }) => context && verdict({ outcome: 'merge', target_page_id: page }));
  const id = await submit(f, title);
  await runReviewBatch(f.db, {});
  const draft = await f.result('draft/get', { id });
  assert.deepEqual([draft.state, draft.review_error], ['pending', 'run_stage_budget']);
});

test('审核的工具检索跨过原租期后仍能完成', async t => {
  const f = await retrievalFixture(t);
  const leaseMs = 1_200;
  await f.db.query(`update agent_profile set timeout_ms = $1
    from agent where agent.id = agent_profile.agent_id and agent.name = 'reviewer'`, [leaseMs]);
  mockModels(t, async ({ input, context, messages }, signal) => {
    if (input?.[0] === 'Slow query') await setTimeout(leaseMs + 300, undefined, { signal });
    if (context) return messages?.at(-1)?.role === 'user' ? toolReply('query', { q: 'Slow query' }) : verdict();
  });
  const id = await submit(f, 'Renew while executing a tool');
  await runReviewBatch(f.db, {});
  const draft = await f.result('draft/get', { id });
  assert.equal(draft.state, 'approved');
});

test('审核续租失效时中止在途模型请求并禁止裁决', async t => {
  const f = await retrievalFixture(t);
  await f.db.query(`update agent_profile set timeout_ms = 3000
    from agent where agent.id = agent_profile.agent_id and agent.name = 'reviewer'`);
  const entered = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  mockModels(t, async ({ context }, signal) => {
    if (!context) return;
    const aborted = Promise.withResolvers<void>();
    signal!.addEventListener('abort', () => aborted.resolve(), { once: true });
    entered.resolve(signal!);
    await Promise.race([release.promise, aborted.promise]);
    signal!.throwIfAborted();
    return verdict();
  });
  const id = await submit(f, 'Lose the run lease');
  const running = runReviewBatch(f.db, {});
  try {
    const signal = await Promise.race([entered.promise, running.then(() => assert.fail('Model did not start'))]);
    const { runs } = await replay(f, id);
    await f.db.query("update agent_run set lease_until = now() - interval '1 second' where id = $1", [runs[0].id]);
    assert.equal(await Promise.race([running, setTimeout(2500, 'heartbeat did not abort', { ref: false })]), 0);
    assert.equal(signal.aborted, true);
    const draft = await f.result('draft/get', { id });
    assert.deepEqual([draft.state, draft.decision], ['pending', null]);
  } finally {
    release.resolve();
    await running;
  }
});

test('准备阶段的 embedding 耗尽审核截止时间后不再发请求', async t => {
  const f = await retrievalFixture(t);
  const realNow = Date.now;
  let elapsed = 0;
  t.mock.method(Date, 'now', () => realNow() + elapsed);
  const calls = mockModels(t, ({ input }) => {
    if (input) elapsed = 30 * 60_000;
  });
  const id = await submit(f, 'Deadline during related-page lookup');
  await runReviewBatch(f.db, {});
  const draft = await f.result('draft/get', { id });
  assert.deepEqual([draft.state, draft.review_error], ['pending', 'run_deadline']);
  assert.deepEqual(calls.map(call => !!call.input), [true]);
});

test('审核提交事务等锁越过截止时间后退避重审', async t => {
  const f = await retrievalFixture(t);
  const original = 'Original page body';
  const page = await f.seed('Deadline while waiting to publish', { body: original });
  const entered = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const realNow = Date.now;
  let elapsed = 0;
  t.mock.method(Date, 'now', () => realNow() + elapsed);
  mockModels(t, async ({ context }) => {
    if (!context) return;
    entered.resolve();
    await reply.promise;
    return verdict();
  });
  const { draft_id: id } = await f.result('draft/submit', {
    ...createDraft('Deadline while waiting to publish'),
    op: 'update', target_page_id: page, base_rev: 1
  }, f.agentKey);
  const running = runReviewBatch(f.db, {});
  try {
    await Promise.race([entered.promise, running.then(() => assert.fail('Model did not start'))]);
    await f.db.tx(async tx => {
      await tx.query('select id from page where id = $1 for update', [page]);
      const { rows: [{ pid }] } = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
      reply.resolve();
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await f.db.one('select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid)) limit 1', [pid])) {
          elapsed = 30 * 60_000;
          return;
        }
        await setTimeout(10);
      }
      assert.fail('Review did not reach the publishing lock');
    });
    await running;
    const draft = await f.result('draft/get', { id });
    assert.deepEqual([draft.state, draft.review_error, draft.decision], ['pending', 'run_deadline', null]);
    assert.deepEqual(await f.db.one('select body, rev from page where id = $1', [page]), { body: original, rev: 1 });
  } finally {
    reply.resolve();
    await running;
  }
});

test('审核回放按顺序保存消息并将裁决关联运行', async t => {
  const f = await retrievalFixture(t);
  const page = await f.seed('Reference page', { body: 'Evidence for lookup' });
  mockModels(t, ({ context, messages }) => {
    if (!context) return;
    return messages?.at(-1)?.role === 'user' ? toolReply('read', { id: page }) : verdict();
  });
  const id = await submit(f, 'Read before deciding');
  assert.equal(await runReviewBatch(f.db, {}), 1);
  const conversation = await replay(f, id);
  const { messages, runs } = conversation;
  assert.deepEqual(messages.map((message: Message) => message.tool_calls?.[0].name ?? message.role),
    ['user', 'read', 'tool', 'submit_verdict', 'tool']);
  assert.equal(JSON.parse(messages[0].content).draft.proposed.title, 'Read before deciding');
  assert.equal(JSON.parse(messages[2].content).id, page);
  assert.equal(runs[0].status, 'succeeded');
  assert.ok(messages.every((message: Message) => message.run_id === runs[0].id));
  const draft = await f.result('draft/get', { id });
  assert.equal(draft.state, 'approved');
  assert.equal(draft.decision.run_id, runs[0].id);
  const { items } = await f.result('conversation/agent-list', { agent_id: conversation.agent_id });
  assert.deepEqual(items.map((row: { id: string; steps: number; tokens: number }) => [row.id, row.steps, row.tokens]),
    [[conversation.id, 2, 74]]);
  assert.equal(typeof items[0].duration_ms, 'number');
  assert.deepEqual([conversation.duration_ms, conversation.steps, conversation.tokens],
    [items[0].duration_ms, items[0].steps, items[0].tokens]);
});

async function reviewLongPage(t: Parameters<typeof retrievalFixture>[0], length: number, windows: number[]) {
  const f = await retrievalFixture(t);
  const body = '甲乙丙丁戊己庚辛壬癸'.repeat(length / 10);
  const page = await f.seed('Large reference', { body });
  const output = 512;
  let window: number;
  let reached: string;
  const calls = mockModels(t, ({ context, messages, tools, tool_choice }) => {
    if (!context) return;
    const estimate = Buffer.byteLength(JSON.stringify({ messages, tools, tool_choice }), 'utf8')
      + 16 * messages!.length + 64;
    assert.ok(estimate <= window - Math.ceil(window / 5) - output, `Outbound estimate: ${estimate}`);
    const last = messages!.at(-1)!;
    if (last.role === 'user') return toolReply('read', { id: page }, 'r0');
    assert.equal(last.role, 'tool');
    const { body, next_offset } = JSON.parse(String(last.content));
    reached += body;
    if (next_offset === null) return verdict();
    return toolReply('read', { id: page, offset: next_offset }, next_offset.toString(36));
  });
  const results: boolean[] = [];
  for (window of windows) {
    await f.db.query(`update agent_profile set context_window = $1, max_output_tokens = $2, max_requests = 81,
      prompt = 'Read the reference before deciding.'
      from agent where agent.id = agent_profile.agent_id and agent.builtin and agent.name = 'reviewer'`, [window, output]);
    const start = calls.length;
    reached = '';
    const id = await submit(f, 'Read the full reference ' + window);
    await runReviewBatch(f.db, {});
    const draft = await f.result('draft/get', { id });
    assert.equal(draft.state, 'approved', `${draft.review_error ?? draft.state} after ${reached.length} characters`);
    assert.equal(reached, body);
    results.push(calls.slice(start).some(({ messages }) =>
      messages?.some(message => message.role === 'tool' && typeof message.content === 'string'
        && message.content.startsWith('（已省略'))));
  }
  return results;
}

test('小窗口按 next_offset 读完三万字中文页并完成审核', async t => {
  // Allow for the optional rev in the read tool schema and overview_page_id in the verdict.
  await reviewLongPage(t, 30_000, [33_250]);
});

test('相同的长页审核在小窗口省略旧读取结果，在百万窗口保留', async t => {
  assert.deepEqual(await reviewLongPage(t, 65_000, [64_000, 1_000_000]), [true, false]);
});

test('明确超窗重试满三次后驳回，普通 400 沿用重试', async t => {
  const f = await retrievalFixture(t);
  mockModels(t, ({ context }) => {
    if (!context) return;
    const errors: Record<string, { code?: string; message: string }> = {
      'Exceeded code': { code: 'context_length_exceeded', message: 'Request rejected' },
      'Exceeded message': { message: 'This model has a maximum context length of 1000 tokens' },
      'Ordinary bad request': { code: 'invalid_request', message: 'Input length must be positive' }
    };
    return Response.json({ error: errors[context.draft.proposed.title] }, { status: 400 });
  });
  const exceeded = [await submit(f, 'Exceeded code'), await submit(f, 'Exceeded message')];
  await f.db.query('update draft set review_attempts = 2, review_judgment_failures = 2 where id = any($1::uuid[])', [exceeded]);
  const ordinary = await submit(f, 'Ordinary bad request');
  await runReviewBatch(f.db, {});
  const results = await f.db.query(`select id, state, review_error, review_judgment_failures,
    review_retry_at is not null as retry from draft where id = any($1::uuid[]) order by array_position($1::uuid[], id)`,
  [[...exceeded, ordinary]]);
  assert.deepEqual(results, [
    ...exceeded.map(id => ({ id, state: 'rejected', review_error: 'ai_context_exceeded', review_judgment_failures: 3, retry: false })),
    { id: ordinary, state: 'pending', review_error: 'ai_http_error', review_judgment_failures: 0, retry: true }
  ]);
});

test('审核员查询初始上下文之外的重复页并驳回草稿', async t => {
  const f = await retrievalFixture(t);
  const page = await f.seed('Quartz turbine record', { body: 'Calibration is quarterly.' });
  mockModels(t, ({ context, messages }) => {
    if (!context) return;
    assert.ok(!context.related_pages.some((related: { id: string }) => related.id === page));
    if (messages?.at(-1)?.role === 'user') return toolReply('query', { q: 'Quartz turbine record' });
    return verdict({ outcome: 'reject', duplicate_of: page });
  });
  const id = await submit(f, 'Nominal adjustments');
  assert.equal(await runReviewBatch(f.db, {}), 1);
  const draft = await f.result('draft/get', { id });
  assert.equal(draft.state, 'rejected');
  assert.equal(draft.decision.duplicate_of, page);
  const conversation = await replay(f, id);
  const query = conversation.messages.find((message: Message) => message.role === 'tool');
  assert.ok(JSON.parse(query.content).hits.some((hit: { id: string }) => hit.id === page));
});

test('审核员从相关页清单读取正文后判重并驳回', async t => {
  const f = await retrievalFixture(t);
  const title = 'Quartz turbine calibration';
  const body = '## Schedule\n\nCalibration is quarterly.';
  const pageId = await f.seed(title, { body, tags: ['calibration'] });
  await f.chunks(pageId, embeddingVector(1), { heading: 'Schedule' });
  mockModels(t, ({ context, messages }) => {
    if (context?.stage !== 'review') return;
    const last = messages!.at(-1)!;
    if (last.role === 'user') {
      const page = context.related_pages.find((entry: { id: string }) => entry.id === pageId);
      assert.deepEqual(page, { id: pageId, title, rev: 1, chars: body.length, headings: ['Schedule'],
        tags: ['calibration'], updated_at: page?.updated_at, kind: 'knowledge',
        space: 'team:retrieval-tests', writable: true });
      assert.ok(page.updated_at);
      assert.doesNotMatch(JSON.stringify(context.related_pages), /Calibration is quarterly/);
      return toolReply('read', { id: page.id });
    }
    const read = JSON.parse(String(last.content));
    assert.deepEqual([read.id, read.body], [pageId, body]);
    return verdict({ duplicate_of: read.id });
  });
  const { draft_id } = await f.result('draft/submit',
    createDraft(title, ['calibration'], 'Calibrate the turbine every quarter.'), f.agentKey);

  await runReviewBatch(f.db, {});

  const draft = await f.result('draft/get', { id: draft_id });
  assert.deepEqual([draft.state, draft.decision.duplicate_of], ['rejected', pageId]);
});

test('审核结论引用未见页面时记录 ai_invalid_references', async t => {
  const f = await retrievalFixture(t);
  const page = await f.seed('A real page outside the run', { body: 'Unseen reference' });
  mockModels(t, ({ context }) => context ? verdict({ duplicate_of: page }) : undefined);
  const id = await submit(f, 'Candidate for review');
  assert.equal(await runReviewBatch(f.db, {}), 1);
  const draft = await f.result('draft/get', { id });
  assert.equal(draft.state, 'pending');
  assert.equal(draft.review_attempts, 1);
  assert.equal(draft.review_error, 'ai_invalid_references');
  assert.equal(draft.decision, null);
  const { runs } = await replay(f, id);
  assert.deepEqual([runs[0].status, runs[0].error], ['failed', 'ai_invalid_references']);
});

test('过期运行中断后在原会话重试且只发布一次', async t => {
  const f = await retrievalFixture(t);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let blocked = false;
  mockModels(t, async ({ context }) => {
    if (!context) return;
    if (!blocked) {
      blocked = true;
      entered.resolve();
      await release.promise;
    }
    return verdict();
  });
  const id = await submit(f, 'Interrupted review');
  const first = runReviewBatch(f.db, {});
  let original: string;
  try {
    await Promise.race([entered.promise, first.then(() => assert.fail('Model did not start'))]);
    const conversation = await replay(f, id);
    original = conversation.id;
    const run = conversation.runs[0].id;
    await f.db.query(`
      insert into agent_result (run_id, tool_call_id, tool, input, status)
      values ($1, 'unfinished-call', 'check_delete_coverage', '{}', 'running')`, [run]);
    await f.db.query("update agent_run set lease_until = now() - interval '1 second' where id = $1",
      [conversation.runs[0].id]);
    assert.equal(await runReviewBatch(f.db, {}), 1);
    const interrupted = await f.result('draft/get', { id });
    assert.deepEqual([interrupted.state, interrupted.review_attempts, interrupted.review_error],
      ['pending', 1, 'interrupted']);
    assert.deepEqual(await f.db.one('select status from agent_result where run_id = $1', [run]), { status: 'incomplete' });
    assert.equal(await runReviewBatch(f.db, {}), 0);
  } finally {
    release.resolve();
    assert.equal(await first, 0);
  }
  await f.db.query("update draft set review_retry_at = now() - interval '1 second' where id = $1", [id]);
  assert.equal(await runReviewBatch(f.db, {}), 1);
  const conversation = await replay(f, id);
  assert.equal(conversation.id, original);
  assert.deepEqual(conversation.runs.map(({ attempt, status, error }: Record<string, unknown>) => [attempt, status, error]),
    [[1, 'failed', 'interrupted'], [2, 'succeeded', null]]);
  const published = await f.result('draft/get', { id });
  assert.equal(published.state, 'approved');
  assert.equal(published.decision.run_id, conversation.runs[1].id);
  assert.deepEqual(await f.db.query('select id from page where draft_id = $1', [id]), [{ id: published.page_id }]);
  assert.deepEqual(await f.db.query("select fields->>'event' as event from log_audit where subject_id = $1 and type = 'draft_decided'", [id]),
    [{ event: 'approve' }]);
});

test('审核检索写 review 访问日志但不增加 page_recalls', async t => {
  const f = await retrievalFixture(t);
  const page = await f.seed('Seville inspection', { body: 'Inspect once a year' });
  mockModels(t, ({ context, messages }) => {
    if (!context) return;
    return messages?.at(-1)?.role === 'user' ? toolReply('query', { q: 'Seville inspection' }) : verdict();
  });
  const id = await submit(f, 'Audit the inspection');
  assert.equal(await runReviewBatch(f.db, {}), 1);
  const { messages } = await replay(f, id);
  const response = JSON.parse(messages.find((message: Message) => message.role === 'tool').content);
  assert.ok(response.hits.some((hit: { id: string }) => hit.id === page));
  await f.log(response.request_id);
  assert.deepEqual(await f.db.one('select channel, tool from log_access where request_id = $1', [response.request_id]),
    { channel: 'review', tool: 'query' });
  assert.deepEqual(await f.db.query("select value from metric_page where name = 'page_recalls' and labels->>'page_id' = $1", [page]), []);
});

test('审核循环最后一步只提供结束工具并应用结论', async t => {
  const f = await retrievalFixture(t);
  await f.db.query(`update agent_profile set max_requests = 4 where agent_id in
    (select id from agent where builtin and name = 'reviewer')`);
  const page = await f.seed('Tool limit reference');
  mockModels(t, ({ context, messages, tools, tool_choice }) => {
    if (!context) return;
    const step = (messages?.filter(message => message.role === 'assistant').length ?? 0) + 1;
    if (step < 3) {
      assert.ok(tools?.some(tool => tool.type === 'function' && tool.function.name === 'read'));
      return toolReply('read', { id: page }, 'read-' + step);
    }
    assert.deepEqual(tools?.map(tool => tool.type === 'function' && tool.function.name), ['submit_verdict']);
    assert.deepEqual(tool_choice, { type: 'function', function: { name: 'submit_verdict' } });
    return verdict();
  });
  const id = await submit(f, 'Use the final step');
  assert.equal(await runReviewBatch(f.db, {}), 1);
  assert.equal((await f.result('draft/get', { id })).state, 'approved');
  const { messages } = await replay(f, id);
  assert.deepEqual(messages.flatMap((message: Message) => message.tool_calls?.map(call => call.name) ?? []),
    ['read', 'read', 'submit_verdict']);
});

test('审核修订将误标为 rule 的草稿发布为 knowledge', async t => {
  const f = await retrievalFixture(t);
  const body = 'The Atlas product models must use millimeters. '.repeat(7).trim();
  mockModels(t, ({ context }) => {
    if (context?.stage === 'review') return verdict({ outcome: 'revise' });
    if (context?.stage === 'revise') return toolReply('submit_revision', { body, kind: 'knowledge', tags: [] });
  });
  const draft = createDraft('Atlas modeling units', ['modeling'], body);
  const { draft_id } = await f.result('draft/submit', {
    ...draft, proposed: { ...draft.proposed, kind: 'rule' }
  }, f.agentKey);

  await runReviewBatch(f.db, {});

  const { page_id } = await f.result('draft/get', { id: draft_id });
  const page = await f.result('page/get', { id: page_id });
  assert.equal(page.kind, 'knowledge');
});

test('审核修订按文件顺序发布正文并应用 kind 和 title', async t => {
  const f = await retrievalFixture(t);
  const content = ['Use millimeters for Atlas parts.', '## Scope\n\nApplies only to Atlas housings.'];
  const sections = ['sections/z-conclusion.md', 'sections/a-scope.md'];
  const title = 'Atlas housing measurements';
  mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'review') return verdict({ outcome: 'revise' });
    if (context?.stage !== 'revise') return;
    const last = messages!.at(-1)!;
    if (last.role === 'user') {
      return toolReply('write_file', { path: sections[1], content: content[1] }, 'write-scope');
    }
    if (JSON.parse(String(last.content)).path === sections[1]) {
      return toolReply('write_file', { path: sections[0], content: content[0] }, 'write-conclusion');
    }
    return toolReply('submit_revision', { title, kind: 'knowledge', tags: ['atlas'], sections });
  });
  const draft = createDraft('Use metric units', ['modeling'], content.join(' '));
  const { draft_id } = await f.result('draft/submit', {
    ...draft, proposed: { ...draft.proposed, kind: 'rule' }
  }, f.agentKey);

  await runReviewBatch(f.db, {});

  const { state, page_id } = await f.result('draft/get', { id: draft_id });
  assert.equal(state, 'approved');
  const page = await f.result('page/get', { id: page_id });
  assert.deepEqual([page.body, page.kind, page.title], [content.join('\n\n'), 'fragment', title]);
});

test('合并正文在同一会话运行并生成原有派生草稿', async t => {
  const f = await retrievalFixture(t);
  const title = 'Loire station maintenance';
  const page = await f.seed(title, { body: 'Keep the initial inspection schedule.' });
  const body = 'Keep the initial inspection schedule. Record follow-up dates.';
  const path = 'sections/complete.md';
  mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'review') return verdict({ outcome: 'merge', target_page_id: page });
    if (context?.stage !== 'merge') return;
    assert.ok(messages?.some(message => message.role === 'assistant'
      && message.tool_calls?.some(call => call.type === 'function' && call.function.name === 'submit_verdict')));
    return messages?.at(-1)?.role === 'user'
      ? toolReply('write_file', { path, content: body })
      : toolReply('submit_merge', { sections: [path], tags: [] });
  });
  const id = await submit(f, title);
  assert.equal(await runReviewBatch(f.db, {}), 1);
  const draft = await f.result('draft/get', { id });
  assert.equal(draft.state, 'merged');
  const { messages, runs } = await replay(f, id);
  assert.equal(runs.length, 1);
  assert.deepEqual(messages.map((message: Message) => message.tool_calls?.[0].name
    ?? (message.role === 'user' ? JSON.parse(message.content).stage : message.role)),
  ['review', 'submit_verdict', 'tool', 'merge', 'write_file', 'tool', 'submit_merge', 'tool']);
  assert.ok(messages.every((message: Message) => message.run_id === draft.decision.run_id));
  const child = await f.result('draft/get', { id: draft.followup_draft.id });
  assert.deepEqual([child.state, child.op, child.target_page_id, child.base_rev, child.proposed.body],
    ['pending', 'update', page, 1, body]);
  assert.deepEqual(await f.db.query("select name from log_job where type = 'model_call' and subject_id = $1 order by time", [runs[0].id]),
    [{ name: 'review' }, { name: 'merge' }, { name: 'merge' }]);
});

const taskSignal = () => new AbortController().signal;
const draftContent = { title: 'Updated title', tags: ['details'], reason: 'Preserves the evidence' };

async function runTasks(f: Fixture) {
  assert.equal(await runTaskBatch(f.db, {}, taskSignal()), null);
}

async function taskReplay(f: Fixture, task_id: string) {
  const { items: [task] } = await f.result('task/list', { id: task_id }, f.readerKey);
  return f.result('conversation/agent-get', { id: task.conversation_id }, f.readerKey);
}

test('整理员保存整理会话并按 sections 顺序拼接关联任务的草稿', async t => {
  const f = await retrievalFixture(t);
  const first = await f.seed('First fragment', { body: 'Original detail' });
  const second = await f.seed('Second fragment', { body: 'Another detail' });
  const task = await f.createTask({ kind: 'consolidate', page_ids: [first, second] });
  const overview = 'Overview paragraph';
  const detail = '## First fragment\n\nOriginal detail';
  mockModels(t, ({ messages }) => {
    switch (messages?.at(-1)?.role === 'user' ? 'start' : messages?.filter(message => message.role === 'assistant').length) {
      case 'start': return toolReply('read', { id: first });
      case 1: return toolReply('write_file', { path: 'sections/detail.md', content: detail }, 'detail-file');
      case 2: return toolReply('write_file', { path: 'sections/overview.md', content: overview }, 'overview-file');
      default: return toolReply('submit_consolidation', { ...draftContent, sections: ['sections/overview.md', 'sections/detail.md'] });
    }
  });

  await runTasks(f);

  const conversation = await taskReplay(f, task.id);
  const { messages, runs } = conversation;
  assert.equal(conversation.task_id, task.id);
  assert.equal(conversation.agent_name, 'curator');
  assert.deepEqual(messages.map((message: Message) => [message.role, message.tool_calls?.[0].name]), [
    ['user', undefined], ['assistant', 'read'], ['tool', undefined],
    ['assistant', 'write_file'], ['tool', undefined], ['assistant', 'write_file'], ['tool', undefined],
    ['assistant', 'submit_consolidation'], ['tool', undefined]
  ]);
  const input = JSON.parse(messages[0].content);
  assert.deepEqual(input.pages.map(({ id }: { id: string }) => id), [first, second].sort());
  assert.ok(input.pages.every((page: { body?: string; rev: number }) => page.body === undefined && page.rev === 1));
  assert.ok([first, second].includes(input.target_page_id));
  assert.equal(JSON.parse(messages[2].content).id, first);
  assert.equal(runs[0].status, 'succeeded');
  assert.ok(messages.every((message: Message) => message.run_id === runs[0].id));
  const { items: tasks } = await f.result('task/list', { id: task.id }, f.readerKey);
  const [{ draft, conversation_id }] = tasks;
  assert.equal(conversation_id, conversation.id);
  const generated = await f.result('draft/get', { id: draft.id });
  assert.deepEqual([generated.op, generated.proposed.body], ['consolidate', `${overview}\n\n${detail}`]);
  const { items: sessions } = await f.result('conversation/agent-list', { agent_id: conversation.agent_id }, f.readerKey);
  const [listed] = sessions;
  assert.deepEqual([listed.task_id, listed.kind, listed.page_count, listed.state], [task.id, 'consolidate', 2, 'done']);
});

test('审核整理稿逐页对照并驳回遗漏事实的草稿', async t => {
  const f = await retrievalFixture(t);
  const firstBody = 'The first station is inspected quarterly.';
  const missingFact = 'The second station requires a 25 mm gasket.';
  const first = await f.seed('First station', { body: firstBody });
  const second = await f.seed('Second station', { body: missingFact });
  const task = await f.createTask({ kind: 'consolidate', page_ids: [first, second] });
  const body = 'Station maintenance.\n\n## First station\n\n' + firstBody + '\n\n## Second station\n\nSee the maintenance log.';
  const reason = 'The second station gasket measurement is missing.';
  mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'consolidate') return toolReply('submit_consolidation', { ...draftContent, body });
    if (context?.stage !== 'review') return;
    const last = messages!.at(-1)!;
    if (last.role === 'user') {
      assert.deepEqual(context.draft.proposed.headings, ['First station', 'Second station']);
      assert.equal(context.draft.proposed.body, undefined);
      assert.deepEqual(context.original_pages.map(({ id }: { id: string }) => id), [first, second].sort());
      assert.ok(context.original_pages.every((page: { body?: string }) => !Object.hasOwn(page, 'body')));
      return toolReply('read_draft', { offset: 0 });
    }
    const result = JSON.parse(String(last.content));
    if (last.role === 'tool' && last.tool_call_id === 'call-read_draft') {
      assert.equal(result.body, body);
      return toolReply('read', { id: first }, 'read-first');
    }
    if (result.id === first) {
      assert.equal(result.body, firstBody);
      return toolReply('read', { id: second }, 'read-second');
    }
    assert.deepEqual([result.id, result.body], [second, missingFact]);
    return verdict({ outcome: 'reject', reason });
  });
  await runTasks(f);
  const { draft: { id } } = await f.taskItem(task.id);

  await runReviewBatch(f.db, {});

  const draft = await f.result('draft/get', { id });
  assert.deepEqual([draft.state, draft.decision.reason], ['rejected', reason]);
  assert.deepEqual(await f.db.query('select status, rev from page where id = any($1::uuid[]) order by id', [[first, second]]),
    [{ status: 'active', rev: 1 }, { status: 'active', rev: 1 }]);
});

test('整理员修正生成 update 草稿且 no_change 直接结束任务', async t => {
  const f = await retrievalFixture(t);
  const first = await f.seed('Correction target', { body: 'Wrong detail' });
  const second = await f.seed('Unchanged target', { body: 'Correct detail' });
  const change = await f.createTask({ kind: 'correct', page_ids: [first], instruction: 'Fix the detail' });
  const unchanged = await f.createTask({ kind: 'correct', page_ids: [second], instruction: 'Check the detail' });
  const noChange = { no_change: true, reason: 'The detail is correct' };
  const body = 'Complete corrected body';
  mockModels(t, ({ context, messages }) => {
    if (context?.page.id !== first) return toolReply('submit_correction', noChange);
    return messages?.at(-1)?.role === 'user'
      ? toolReply('write_file', { path: 'sections/corrected.md', content: body })
      : toolReply('submit_correction', { ...draftContent, sections: ['sections/corrected.md'] });
  });

  await runTasks(f);

  const replay = await taskReplay(f, change.id);
  assert.equal(JSON.parse(replay.messages[0].content).instruction, 'Fix the detail');
  assert.equal(replay.messages[3].tool_calls[0].name, 'submit_correction');
  const changed = await f.taskItem(change.id);
  const draft = await f.result('draft/get', { id: changed.draft.id });
  assert.deepEqual([changed.state, draft.op, draft.target_page_id, draft.proposed.body],
    ['done', 'update', first, body]);
  const finished = await f.taskItem(unchanged.id);
  assert.deepEqual([finished.state, finished.result, finished.draft], ['done', noChange, null]);
  assert.equal((await taskReplay(f, unchanged.id)).messages[1].tool_calls[0].name, 'submit_correction');
});

test('整理员中断后从原会话的计划和文件续跑且只生成一份草稿', async t => {
  const f = await retrievalFixture(t);
  const a = await f.seed('First fragment');
  const b = await f.seed('Second fragment');
  const task = await f.createTask({ kind: 'consolidate', page_ids: [a, b] });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const plan = 'Read both fragments and assemble both sections.';
  const partial = 'First completed section';
  const final = 'Second completed section';
  const sections = ['sections/partial.md', 'sections/final.md'];
  const files = [{ path: 'plan.md', chars: plan.length }, { path: 'sections/partial.md', chars: partial.length }];
  let retrying = false;
  mockModels(t, async ({ context, messages }) => {
    const step = messages?.filter(message => message.role === 'assistant').length;
    if (!retrying) {
      if (step === 0) return toolReply('write_file', { path: 'plan.md', content: plan }, 'plan-file');
      if (step === 1) return toolReply('write_file', { path: 'sections/partial.md', content: partial }, 'partial-file');
      entered.resolve();
      await release.promise;
      return toolReply('submit_consolidation', { ...draftContent, sections: ['sections/partial.md'], title: 'Expired result' });
    }
    if (step === 0) {
      assert.deepEqual(context?.files, files);
      return toolReply('read_file', { path: 'plan.md' });
    }
    if (step === 1) {
      assert.deepEqual(JSON.parse(String(messages?.at(-1)?.content)), { path: 'plan.md', content: plan, next_offset: null });
      return toolReply('write_file', { path: 'sections/final.md', content: final });
    }
    return toolReply('submit_consolidation', { ...draftContent, sections });
  });
  const first = runTasks(f);
  let original: string;
  try {
    await Promise.race([entered.promise, first.then(() => assert.fail('Model did not start'))]);
    const conversation = await taskReplay(f, task.id);
    original = conversation.id;
    await f.db.query("update agent_run set lease_until = now() - interval '1 second' where id = $1",
      [conversation.runs[0].id]);
    retrying = true;
    await runTasks(f);
  } finally {
    release.resolve();
    await first;
  }

  const conversation = await taskReplay(f, task.id);
  assert.equal(conversation.id, original);
  assert.deepEqual(conversation.runs.map(({ attempt, status, error }: Record<string, unknown>) => [attempt, status, error]),
    [[1, 'failed', 'interrupted'], [2, 'succeeded', null]]);
  const resumed = conversation.messages.find((message: Message) => message.run_id === conversation.runs[1].id);
  assert.deepEqual(JSON.parse(resumed.content).files, files);
  assert.deepEqual(conversation.files, [{ path: 'plan.md', content: plan },
    { path: 'sections/final.md', content: final }, { path: 'sections/partial.md', content: partial }]);
  const finished = await f.taskItem(task.id);
  assert.deepEqual([finished.state, finished.attempts], ['done', 2]);
  assert.deepEqual(await f.db.query("select id, proposed->>'body' as body from draft where task_id = $1", [task.id]),
    [{ id: finished.draft.id, body: `${partial}\n\n${final}` }]);
});

test('整理员模型请求省略较早的 read 结果且保留落库原文', async t => {
  const f = await retrievalFixture(t);
  const size = 1_000;
  const chunks = ['A', 'B', 'C', 'D'].map(char => char.repeat(size));
  const page = await f.seed('Long page', { body: chunks.join('') });
  const task = await f.createTask({ kind: 'correct', page_ids: [page], instruction: 'Check the page' });
  let finalRequest: string[] | undefined;
  mockModels(t, ({ messages }) => {
    const reads = messages?.filter(message => message.role === 'tool') ?? [];
    if (reads.length < chunks.length) {
      return toolReply('read', { id: page, offset: reads.length * size }, `read-${reads.length}`);
    }
    finalRequest = reads.map(message => String(message.content));
    return toolReply('submit_correction', { no_change: true, reason: 'No correction needed' });
  });

  await runTasks(f);

  assert.ok(finalRequest);
  assert.equal(finalRequest[0], '（已省略，需要时重新读取或看工作目录）');
  assert.deepEqual(finalRequest.slice(1).map(content => JSON.parse(content).body), chunks.slice(1));
  const { messages } = await taskReplay(f, task.id);
  assert.deepEqual(messages.filter((message: Message) => message.role === 'tool').slice(0, 4)
    .map((message: Message) => JSON.parse(message.content).body), chunks);
});

test('整理员交稿引用不存在的文件时报 ai_invalid_response', async t => {
  const f = await retrievalFixture(t);
  const first = await f.seed('First fragment');
  const second = await f.seed('Second fragment');
  const task = await f.createTask({ kind: 'consolidate', page_ids: [first, second] });
  mockModels(t, ({ messages }) => messages?.at(-1)?.role === 'user'
    ? toolReply('write_file', { path: 'sections/present.md', content: 'A valid section' })
    : toolReply('submit_consolidation', { ...draftContent, sections: ['sections/present.md', 'sections/missing.md'] }));

  await runTasks(f);

  const finished = await f.taskItem(task.id);
  assert.deepEqual([finished.state, finished.result, finished.draft],
    ['failed', { error: 'ai_invalid_response' }, null]);
  const { runs } = await taskReplay(f, task.id);
  assert.deepEqual([runs[0].status, runs[0].error], ['failed', 'ai_invalid_response']);
});
