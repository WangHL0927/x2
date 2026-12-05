import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runReviewBatch } from '../src/intake/review-worker.ts';
import { lockReviewWrites } from '../src/shared/db.ts';
import { mockModels, retrievalFixture, toolMessage, toolReply, verdict } from './retrieval-fixtures.ts';

type Fixture = Awaited<ReturnType<typeof retrievalFixture>>;
type Request = Parameters<NonNullable<Parameters<typeof mockModels>[1]>>[0];
type Chunk = { page_id: string; text: string };
type Check = { candidates: Chunk[]; facts: { id: string; quote: string }[]; fact_ids: string[] };

const schedule = 'Check the valve every 12 hours.';
const exception = 'Bypass this check during power loss.';
const retired = 'Valve monitoring ended with the station decommissioning.';
const title = 'Station valve handbook';
const callId = 'coverage-1';
const cover = (result_id = callId, duplicate_of: string | null = null) =>
  verdict({ basis: 'covered', result_id, duplicate_of, reason: 'The model says the old page is covered.' });

function requestName({ tool_choice }: Request) {
  return typeof tool_choice === 'object' && tool_choice.function.name;
}

function covered({ candidates, facts, fact_ids }: Check) {
  return {
    facts: facts.filter(fact => fact_ids.includes(fact.id)).map(fact => {
      const page = candidates.find(page => page.text.includes(fact.quote));
      return page ? { fact_id: fact.id, status: 'covered', page_id: page.page_id, quote: fact.quote }
        : { fact_id: fact.id, status: 'absent' };
    }),
    omissions: []
  };
}

function model(t: Parameters<typeof retrievalFixture>[0], options: {
  candidates?: string[];
  extract?: (source: Chunk) => string[];
  check?: (input: Check) => object | Response;
  beforeVerdict?: () => Promise<void>;
  finish?: () => object;
}) {
  mockModels(t, async request => {
    const { context, messages } = request;
    if (!context) return;
    switch (requestName(request)) {
      case 'submit_delete_facts': {
        const source: Chunk = context.target;
        const quotes = options.extract?.(source) ?? [schedule, exception].filter(quote => source.text.includes(quote));
        return quotes.length
          ? { range_id: context.range_id, facts: quotes.map((quote, i) => ({ id: 'model-' + i, text: quote, quote })) }
          : { range_id: context.range_id, empty_reason: 'No substantive text' };
      }
      case 'submit_delete_coverage': {
        const input = context as Check;
        return options.check?.(input) ?? covered(input);
      }
      default:
        if (options.candidates && messages?.at(-1)?.role === 'user') {
          return toolReply('check_delete_coverage', { candidates: options.candidates }, callId);
        }
        await options.beforeVerdict?.();
        return options.finish?.() ?? cover();
    }
  });
}

async function deletion(f: Fixture, target_page_id: string, reason = 'Moved to the handbook', evidence?: { locator: string; snippet: string }[]) {
  const { draft_id } = await f.result('draft/submit', { op: 'delete', target_page_id, base_rev: 1, reason, evidence }, f.agentKey);
  return draft_id as string;
}

async function setup(t: Parameters<typeof retrievalFixture>[0], pinned = false) {
  const fixture = await retrievalFixture(t);
  const source = await fixture.seed('Former operating note', {
    body: schedule + '\n' + exception, ...(pinned && { kind: 'rule' })
  });
  const id = await deletion(fixture, source, undefined, [{ locator: 'fixture', snippet: retired }]);
  return { ...fixture, source, id };
}

async function refused(f: Awaited<ReturnType<typeof setup>>, stale = false) {
  await runReviewBatch(f.db, {});
  const draft = await f.result('draft/get', { id: f.id });
  assert.deepEqual([draft.state, draft.review_error], stale ? ['pending', 'delete_coverage_stale'] : ['rejected', null]);
  assert.equal((await f.db.one('select status from page where id = $1', [f.source]))?.status, 'active');
}

function result(f: Fixture, toolCallId = callId) {
  return f.db.one('select status, result, input, space_ids from agent_result where tool_call_id = $1', [toolCallId]);
}

function replay(f: Fixture, id: string, token?: string) {
  return f.result('conversation/agent-get', { id }, token);
}

test('同一区间漏抽例外时，即使模型主张覆盖也保留源页', async t => {
  const f = await setup(t);
  const candidate = await f.seed(title, { body: schedule });
  model(t, {
    candidates: [candidate], extract: () => [schedule],
    check: input => ({ ...covered(input), omissions: [{ quote: exception, note: 'The power-loss exception is missing.' }] })
  });
  await refused(f);
  assert.equal((await result(f))?.result.omissions[0].quote, exception);
  assert.ok((await f.result('draft/get', { id: f.id })).decision.reason.includes(exception));
});

test('已命中覆盖的批次不能代替未执行的末批', async t => {
  const f = await setup(t);
  const first = await f.seed(title, { body: schedule + '\n' + exception + 'x'.repeat(12_000) });
  const second = await f.seed('Backup manual', { body: 'y'.repeat(12_000) });
  await f.db.query(`update agent_profile set max_requests = 5
    from agent where agent.id = agent_profile.agent_id and agent.name = 'reviewer'`);
  model(t, { candidates: [first, second] });
  await refused(f);
  const proof = await result(f);
  assert.equal(proof?.status, 'incomplete');
  assert.deepEqual(proof?.result.batches.coverage, { planned: 2, complete: 1, failed: 0, skipped: 1 });
});

test('超窗减半只有一半有效时保留源页', async t => {
  const f = await setup(t);
  const first = await f.seed(title, { body: schedule + '\n' + exception });
  const second = await f.seed('Backup manual', { body: 'Other notes.' });
  const tooLong = () => Response.json({ error: { code: 'context_length_exceeded', message: 'Context length exceeded' } }, { status: 400 });
  model(t, {
    candidates: [first, second],
    check: input => input.candidates.length > 1 || input.candidates[0].page_id === second ? tooLong() : covered(input)
  });
  await refused(f);
  const proof = await result(f);
  assert.equal(proof?.status, 'incomplete');
  assert.deepEqual(proof?.result.batches.coverage, { planned: 2, complete: 1, failed: 1, skipped: 0 });
});

for (const failure of ['截断', '缺 fact ID', '引用别批原文'] as const) {
  test(`非首批${failure}时该批不成证据`, async t => {
    const f = await setup(t);
    const candidate = await f.seed(title, { body:
      '## Operating instructions\n' + schedule + '\n' + exception + 'x'.repeat(12_000)
        + '\n## Backup notes\n' + 'y'.repeat(12_000)
    });
    model(t, {
      candidates: [candidate],
      check(input) {
        if (input.candidates.some(page => page.text.includes(schedule))) return covered(input);
        const invalid = { facts: input.facts.map(fact => ({
          fact_id: fact.id, status: 'covered', page_id: candidate, quote: fact.quote
        })), omissions: [] };
        if (failure === '缺 fact ID') return { ...covered(input), facts: covered(input).facts.slice(1) };
        if (failure === '引用别批原文') return invalid;
        return Response.json({ choices: [{
          finish_reason: 'length', message: toolMessage('submit_delete_coverage', JSON.stringify(covered(input)))
        }] });
      }
    });
    await refused(f);
    const proof = await result(f);
    assert.equal(proof?.status, 'incomplete');
    assert.deepEqual(proof?.result.batches.coverage, { planned: 2, complete: 1, failed: 1, skipped: 0 });
  });
}

test('抽取总数为零时不批准', async t => {
  const f = await setup(t);
  const candidate = await f.seed(title, { body: schedule + '\n' + exception });
  model(t, { candidates: [candidate], extract: () => [] });
  await refused(f);
  const proof = await result(f);
  assert.equal(proof?.status, 'incomplete');
  assert.deepEqual(proof?.result.facts, []);
});

test('跨批出现冲突时覆盖命中不抵消冲突', async t => {
  const f = await setup(t);
  const first = await f.seed(title, { body: schedule + '\n' + exception + 'x'.repeat(12_000) });
  const contradiction = 'Check the valve every 24 hours.';
  const second = await f.seed('Backup manual', { body: contradiction + 'y'.repeat(12_000) });
  model(t, {
    candidates: [first, second],
    check(input) {
      if (input.candidates[0].page_id === first) return covered(input);
      return { facts: input.facts.map(fact => fact.quote === schedule ? {
        fact_id: fact.id, status: 'conflict', page_id: second, quote: contradiction, source_quote: schedule
      } : { fact_id: fact.id, status: 'absent' }), omissions: [] };
    }
  });
  await refused(f);
  const proof = await result(f);
  assert.deepEqual([proof?.status, proof?.result.facts[0].status, proof?.result.conflicts[0].page_id],
    ['complete', 'conflict', second]);
});

test('跳过覆盖工具直接声称覆盖时驳回', async t => {
  const f = await setup(t);
  model(t, {});
  await refused(f);
});

test('调用覆盖工具后改用 obsolete 时驳回', async t => {
  const f = await setup(t);
  const candidate = await f.seed(title, { body: schedule + '\n' + exception });
  model(t, { candidates: [candidate], finish: () => verdict({ basis: 'obsolete', reason: retired, grounds: [{ ref: 'evidence:0', quote: retired }] }) });
  await refused(f);
});

for (const removal of ['待删', '待吸收'] as const) {
  test(`取证后候选被列为${removal}时，版本未变也停止批准`, async t => {
    const f = await setup(t);
    const candidate = await f.seed(title, { body: schedule + '\n' + exception });
    model(t, {
      candidates: [candidate],
      async beforeVerdict() {
        if (removal === '待删') {
          await deletion(f, candidate);
          return;
        }
        const target = await f.seed('Assembly notes');
        const task = await f.createTask({ kind: 'consolidate', page_ids: [target, candidate] });
        await f.db.tx(async tx => {
          await lockReviewWrites(tx);
          await tx.query(`insert into draft (op, target_page_id, base_rev, space_id, source_type, proposed,
            principal_type, principal_id, state, absorbed, task_id, channel)
            values ('consolidate', $1, 1, $2, 'agent_inference', '{"kind":"knowledge"}', 'user', $3, 'queued_human', $4, $5, 'curate')`,
          [target, f.space, f.user.id, JSON.stringify([{ page_id: candidate, base_rev: 1 }]), task.id]);
        });
      }
    });
    await refused(f, true);
    if (removal === '待删') {
      const { id } = await f.result('conversation/by-draft', { draft_id: f.id });
      const { runs } = await replay(f, id);
      assert.deepEqual([runs[0].status, runs[0].error], ['failed', 'delete_coverage_stale']);
    }
    assert.equal((await f.db.one('select rev from page where id = $1', [candidate]))?.rev, 1);
  });
}

test('置顶源页只被普通页覆盖时驳回', async t => {
  const f = await setup(t, true);
  const candidate = await f.seed(title, { body: schedule + '\n' + exception });
  model(t, { candidates: [candidate] });
  await refused(f);
  assert.ok((await result(f))?.result.gaps.every((gap: { missing: string }) => gap.missing === 'pinned_source'));
});

test('同空间候选覆盖例外时批准，服务端理由列出事实去处', async t => {
  const f = await setup(t);
  const candidate = await f.seed(title, { body: schedule + '\n' + exception });
  model(t, { candidates: [candidate], finish: () => cover(callId, candidate) });
  await runReviewBatch(f.db, {});
  const draft = await f.result('draft/get', { id: f.id });
  assert.deepEqual([draft.state, draft.decision.basis, draft.decision.result_id], ['approved', 'covered', callId]);
  assert.equal(draft.decision.reason, `${schedule} → ${title}\n${exception} → ${title}`);
  assert.equal((await f.db.one('select status from page where id = $1', [f.source]))?.status, 'deleted');
});

test('同轮两次覆盖调用分别记结果和用量，第二次失败不覆盖第一次', async t => {
  const f = await setup(t);
  const candidate = await f.seed(title, { body: schedule + '\n' + exception });
  const failedCandidate = await f.seed('Damaged index', { body: 'Bad fixture.' });
  const secondCall = 'coverage-2';
  mockModels(t, ({ context, ...request }) => {
    if (!context) return;
    switch (requestName(request)) {
      case 'submit_delete_facts':
        return { range_id: context.range_id, facts: [{ id: 'f', text: schedule, quote: schedule }] };
      case 'submit_delete_coverage':
        return context.candidates[0].page_id === candidate ? covered(context as Check)
          : Response.json({ error: { message: 'review rate limited' } }, { status: 429, headers: { 'Retry-After': '120' } });
      default:
        return Response.json({ choices: [{ message: { content: null, tool_calls: [
          ...toolMessage('check_delete_coverage', JSON.stringify({ candidates: [candidate] }), callId).tool_calls,
          ...toolMessage('check_delete_coverage', JSON.stringify({ candidates: [failedCandidate] }), secondCall).tool_calls
        ] } }] });
    }
  });
  await runReviewBatch(f.db, {});
  const { id } = await f.result('conversation/by-draft', { draft_id: f.id });
  const { runs, messages } = await replay(f, id);
  const [{ tool_calls }] = messages.filter((message: { role: string }) => message.role === 'assistant');
  assert.deepEqual(tool_calls.map((call: { id: string; analysis: object }) => [call.id, call.analysis]), [
    [callId, { requests: 2, tokens: 74, status: 'complete' }],
    [secondCall, { requests: 2, tokens: 37, status: 'failed' }]
  ]);
  assert.deepEqual(await f.db.query(`select a.tool_call_id, a.status, j.name, j.fields->>'outcome' as outcome
    from agent_result a join log_job j on j.subject_id = a.run_id and j.tool_call_id = a.tool_call_id
    where a.run_id = $1 order by a.tool_call_id, j.time`, [runs[0].id]), [
    { tool_call_id: callId, status: 'complete', name: 'check_delete_coverage', outcome: 'succeeded' },
    { tool_call_id: callId, status: 'complete', name: 'check_delete_coverage', outcome: 'succeeded' },
    { tool_call_id: secondCall, status: 'failed', name: 'check_delete_coverage', outcome: 'succeeded' },
    { tool_call_id: secondCall, status: 'failed', name: 'check_delete_coverage', outcome: 'failed' }
  ]);
});

test('跨空间候选被过滤，撤销证据空间读权后回放和草稿详情均遮蔽', async t => {
  const f = await setup(t);
  const candidate = await f.seed(title, { body: schedule + '\n' + exception });
  const crossSpace = await f.seed('External handbook', { body: 'Other-space evidence.', space: f.destination });
  model(t, { candidates: [crossSpace, candidate] });
  await runReviewBatch(f.db, {});
  const { id } = await f.result('conversation/by-draft', { draft_id: f.id });
  const before = await replay(f, id, f.readerKey);
  const reply = before.messages.find((message: { tool_call_id: string }) => message.tool_call_id === callId);
  assert.deepEqual(JSON.parse(reply.content).excluded, [{ page_id: crossSpace, reason: 'different_space' }]);
  const proof = await result(f);
  assert.deepEqual(proof?.input.candidates.map((page: { page_id: string }) => page.page_id), [candidate]);
  assert.deepEqual(proof?.space_ids, [f.space]);
  // Keep the draft visible so the assertions exercise redaction, not a parent-level 404.
  await f.db.tx(async tx => {
    await tx.query('update draft set space_id = $1 where id = $2', [f.destination, f.id]);
    await tx.query(`insert into space_grant (space_id, principal_type, principal_id, access)
      select $1, 'user', principal_id, 'read' from space_grant
      where space_id = $2 and access = 'read' and principal_type = 'user'`, [f.destination, f.space]);
    await tx.query(`delete from space_grant where space_id = $1 and access = 'read' and principal_type = 'user'`, [f.space]);
  });
  const after = await replay(f, id, f.readerKey);
  assert.deepEqual(after.messages, []);
  const draft = await f.result('draft/get', { id: f.id }, f.readerKey);
  assert.deepEqual([draft.state, draft.decision.reason, draft.decision.result_id],
    ['approved', 'review_context_not_visible', undefined]);
});

test('obsolete grounds must locate a quote before a deletion is approved', async t => {
  const f = await retrievalFixture(t);
  const source = await f.seed('Retired station note', { body: retired.replace('ended with', 'ended\n  with') });
  let quote: string | undefined;
  mockModels(t, ({ messages, context }) => {
    if (!context) return;
    if (messages?.at(-1)?.role === 'user') return toolReply('read', { id: source });
    return verdict({ basis: 'obsolete', reason: retired,
      ...(quote === undefined ? {} : { grounds: [{ ref: `page:${source}`, quote }] }) });
  });
  for (quote of [undefined, 'No matching quote']) {
    const id = await deletion(f, source, retired);
    for (let attempt = 1; attempt <= 3; attempt++) {
      await runReviewBatch(f.db, {});
      const draft = await f.result('draft/get', { id });
      assert.deepEqual([draft.state, draft.review_attempts, draft.review_error],
        [attempt === 3 ? 'rejected' : 'pending', attempt, 'ai_invalid_references']);
      await f.db.query("update draft set review_retry_at = now() where id = $1 and state = 'pending'", [id]);
    }
    assert.deepEqual(await f.db.one('select status from page where id = $1', [source]), { status: 'active' });
  }
  quote = retired;
  const id = await deletion(f, source, retired);
  await runReviewBatch(f.db, {});
  const draft = await f.result('draft/get', { id });
  assert.deepEqual([draft.state, draft.decision.basis, draft.decision.reason, draft.decision.grounds],
    ['approved', 'obsolete', retired, [{ ref: `page:${source}`, quote: retired }]]);
  assert.equal((await f.db.one('select status from page where id = $1', [source]))?.status, 'deleted');
});
