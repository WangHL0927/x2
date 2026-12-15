import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, test } from 'node:test';
import { createPool } from '../src/shared/db.ts';
import { runIndexBatch } from '../src/memory/index-worker.ts';
import { events } from '../src/shared/infra/events.ts';
import { jobs } from '../src/shared/infra/jobs.ts';
import { retention } from '../src/shared/infra/metrics.ts';
import { runMetricsBatch } from '../src/observe/status-metrics.ts';
import { embeddingResponse, fixtureKey, fixtureUser, testDatabaseUrl } from './fixtures.ts';
import { mockModels, retrievalFixture } from './retrieval-fixtures.ts';

before(async () => {
  const root = createPool(testDatabaseUrl().href);
  try {
    const { rows: [setting] } = await root.query("select current_setting('timescaledb.license') as license");
    assert.equal(setting.license, 'apache');
  } finally {
    await root.end();
  }
});

test('log listing scopes access to its owner and audit to readable spaces', async t => {
  const f = await retrievalFixture(t);
  const foreign = await f.db.tx(async client => {
    await client.query("insert into tenant (name) values ('foreign')");
    const user = await fixtureUser(client, 'foreign', null, 'foreign');
    return fixtureKey(client, user, 'foreign');
  });
  const first = await f.seed('First log page', { tags: ['first'], space: f.destination });
  const second = await f.seed('Second log page', { tags: ['second'], space: f.hidden });
  for (const [token, id, tag] of [[f.userKey, first, 'first'], [f.readerKey, second, 'second']]) {
    const result = await f.result('memory/query', { q: tag }, token);
    await f.log(result.request_id);
    await f.result('page/tags/set', { id, tags: ['after'], expected: { tags: [tag], tags_locked: false } }, token);
  }
  const managed = await f.mcp('query', { q: 'third' });
  await f.log(managed.request_id);
  const time = { from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() };

  for (const [token, queries, subjects] of [
    [f.userKey, ['third', 'first'], [first]], [f.readerKey, ['second'], [second]], [foreign, [], []]
  ] as const) {
    const access = await f.result('log/list', { stream: 'access', ...time }, token);
    assert.deepEqual(access.items.map((item: { query: string }) => item.query), queries);
    assert.ok(access.items.every((item: { fields?: object }) => !('returned' in (item.fields ?? {}))));
    const audit = await f.result('log/list', { stream: 'audit', ...time }, token);
    assert.deepEqual(audit.items.map((item: { subject_id: string }) => item.subject_id), subjects);
    assert.ok(audit.items.every((item: { fields?: object }) => !('before' in (item.fields ?? {}) || 'after' in (item.fields ?? {}))));
    const { sections } = await f.result('status/get', { sections: ['storage'] }, token);
    if (token === foreign) assert.equal('storage' in sections, false);
    else {
      const streams = sections.storage.groups
        .filter((group: { key: string }) => group.key === 'logs' || group.key === 'metrics')
        .flatMap((group: { tables: { name: string }[] }) => group.tables.map(table => table.name));
      assert.deepEqual(streams, ['log_access', 'log_audit', 'log_job', 'metric_biz', 'metric_page']);
    }
  }
});

test('event writes immediately accumulate tokens and distinct recalls and roll back on an upsert failure', async t => {
  const f = await retrievalFixture(t);
  let usage: Record<string, number> = { total_tokens: 9, prompt_cache_hit_tokens: 0 };
  mockModels(t, call => ({ ...embeddingResponse(call.input!), usage }));
  const first = await f.seed('Metered vectors', { body: 'Vector content' });
  assert.equal((await runIndexBatch(f.db)).processed, 1);
  usage = {};
  await f.seed('Unmetered vectors', { body: 'Vector content' });
  assert.equal((await runIndexBatch(f.db)).processed, 1);

  const modelMetrics = () => f.db.query("select name, value from metric_biz where name like 'model_%' order by name");
  assert.deepEqual(await modelMetrics(), [
    { name: 'model_cached_input_tokens', value: 0 }, { name: 'model_input_tokens', value: 9 },
    { name: 'model_unknown_calls', value: 1 }
  ]);
  const from = new Date(Date.now() - 60_000).toISOString();
  const to = new Date(Date.now() + 60_000).toISOString();
  const logged = await f.result('log/list', { stream: 'job', type: 'model_call', from, to });
  assert.deepEqual(logged.items.map(({ type, name, fields }: {
    type: string; name: string; fields: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
  }) => ({ type, name, input_tokens: fields.input_tokens, cached_input_tokens: fields.cached_input_tokens,
    output_tokens: fields.output_tokens })), [
    { type: 'model_call', name: 'embedding', input_tokens: undefined, cached_input_tokens: undefined, output_tokens: undefined },
    { type: 'model_call', name: 'embedding', input_tokens: 9, cached_input_tokens: 0, output_tokens: undefined }
  ]);

  const ignored = await f.seed('Returned without recall', { body: 'Vector content' });
  const returned = [{ id: first, rev: 1, recalled: true }, { id: first, rev: 2, recalled: true },
    { id: ignored, rev: 1, recalled: false }];
  const event = { tenant_id: f.user.tenant_id, request_id: randomUUID(), principal_type: 'user' as const, principal_id: f.user.id,
    tool: 'query' as const, query: 'metered', hit_count: 3, degraded: false, fields: { returned } };
  await events.write('access', { ...event, channel: 'mcp' }, f.db);
  await events.write('access', { ...event, channel: 'console' }, f.db);
  await events.write('access', { ...event, channel: 'mcp', tool: 'read' }, f.db);
  assert.deepEqual(await f.db.query("select labels->>'page_id' as page, value from metric_page where name = 'page_recalls'"),
    [{ page: first, value: 1 }]);

  const callsBefore = (await f.db.one("select count(*)::int as count from log_job where type = 'model_call'"))!;
  usage = { total_tokens: 7, completion_tokens: 3 };
  await f.db.query(`alter table metric_biz add constraint reject_output
    check (name <> 'model_output_tokens') not valid`);
  assert.equal((await runIndexBatch(f.db)).processed, 1);
  assert.equal((await f.result('page/get', { id: ignored })).id, ignored);
  assert.deepEqual(await modelMetrics(), [
    { name: 'model_cached_input_tokens', value: 0 }, { name: 'model_input_tokens', value: 9 },
    { name: 'model_unknown_calls', value: 1 }
  ]);
  assert.deepEqual(await f.db.one("select count(*)::int as count from log_job where type = 'model_call'"), callsBefore);
});

test('the metrics round drops expired chunks and retains the permanent log stream', async t => {
  const f = await retrievalFixture(t);
  await f.db.query(`
    insert into log_access (time, tenant_id, tool, request_id)
    values (now() - ($2::int + 8) * interval '24 hours', $1, 'read', 'expired'),
      (now(), $1, 'read', 'current')`, [f.user.tenant_id, retention.log_access]);
  await f.db.query(`
    insert into log_audit (time, tenant_id, space_id, type, subject_id)
    values (now() - interval '5000 days', $1, $2, 'tags_changed', $2)`, [f.user.tenant_id, f.space]);
  await f.db.query(`
    insert into metric_page (time, name, value)
    values (now() - ($1::int + 31) * interval '24 hours', 'page_recalls', 1),
      (now(), 'page_recalls', 2)`, [retention.metric_page]);
  await runMetricsBatch(f.db, new AbortController().signal);
  assert.deepEqual(await f.db.query('select request_id from log_access'), [{ request_id: 'current' }]);
  assert.deepEqual(await f.db.query('select value from metric_page'), [{ value: 2 }]);
  assert.deepEqual(await f.db.query('select subject_id from log_audit'), [{ subject_id: f.space }]);
});

test('供应商改名后模型调用次数和 token 用量合并到新名', async t => {
  const f = await retrievalFixture(t);
  const { items: [provider] } = await f.result('provider/list', {});
  const from = new Date(Date.now() - 60_000).toISOString();
  let tokens = 9;
  mockModels(t, call => ({ ...embeddingResponse(call.input!), usage: {
    total_tokens: tokens, prompt_cache_hit_tokens: 2, completion_tokens: 1
  } }));
  for (let i = 0; i < 2; i++) {
    await f.seed(`Before rename ${i}`);
    await runIndexBatch(f.db);
  }
  const name = 'Renamed provider';
  await f.result('provider/save', { id: provider.id, base_url: provider.base_url, name });
  tokens = 7;
  for (let i = 0; i < 3; i++) {
    await f.seed(`After rename ${i}`);
    await runIndexBatch(f.db);
  }

  type Counts = { succeeded: number | null; input_tokens: number | null;
    cached_input_tokens: number | null; output_tokens: number | null };
  // Token metrics only include complete minute buckets.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120_000 });
  const { sections } = await f.result('status/get', { from, sections: ['usage'] }).finally(() => t.mock.timers.reset());
  const series: { by_provider: Record<string, Counts> | null }[] = sections.usage.series;
  const groups = series.flatMap(point => Object.entries(point.by_provider ?? {}));
  assert.deepEqual([...new Set(groups.map(([label]) => label))], [name]);
  const totals = groups.reduce((sum, [, counts]) => ({
    succeeded: sum.succeeded + (counts.succeeded ?? 0),
    input_tokens: sum.input_tokens + (counts.input_tokens ?? 0),
    cached_input_tokens: sum.cached_input_tokens + (counts.cached_input_tokens ?? 0),
    output_tokens: sum.output_tokens + (counts.output_tokens ?? 0)
  }), { succeeded: 0, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });
  assert.deepEqual(totals, { succeeded: 5, input_tokens: 39, cached_input_tokens: 10, output_tokens: 5 });
});

test('后台任务序列只统计失败轮次', async t => {
  const f = await retrievalFixture(t);
  const hour = 3_600_000;
  const start = Math.floor(Date.now() / hour) * hour - hour;
  const time = new Date(start + 1000);
  for (const [outcome, duration_ms] of [['succeeded', 100], ['succeeded', 200],
    ['failed', 1000], ['cancelled', 5000]] as const) {
    await events.write('job', { tenant_id: f.user.tenant_id, type: 'job_finished', name: 'review',
      time, fields: { outcome, duration_ms } }, f.db);
  }
  const { sections } = await f.result('status/get', {
    from: new Date(start).toISOString(), to: new Date(start + hour).toISOString(), sections: ['workers']
  });
  assert.deepEqual(sections.workers.series[0].by_worker.review, { failed: 1 });
});

test('status retrieval reports latency only for queries with a recorded duration', async t => {
  const f = await retrievalFixture(t);
  mockModels(t);
  const hour = 3_600_000;
  const legacyStart = new Date(Math.floor(Date.now() / hour) * hour - hour);
  await f.db.query("update schema_migrations set applied_at = $1 where filename = '0001_baseline.sql'", [legacyStart]);
  await f.db.query(`
    insert into log_access (time, tenant_id, channel, tool, query)
    values ($1::timestamptz + interval '1 second', $2, 'mcp', 'query', 'legacy search')`,
  [legacyStart, f.user.tenant_id]);
  const result = await f.mcp('query', { q: 'current search' });
  await f.log(result.request_id);

  const { sections } = await f.result('status/get', { from: legacyStart.toISOString(), sections: ['retrieval'] });
  const [legacy, ...recent] = sections.retrieval.series;
  const current = recent.find((row: { queries: number | null }) => row.queries === 1);
  const latency = current?.latency_p95_ms;
  assert.ok(typeof latency === 'number' && latency >= 0, `Expected a nonnegative p95, got ${latency}`);
  assert.equal(legacy.queries, 1);
  assert.equal(legacy.latency_p95_ms, null);
});

test('health filters match status counts and compose with search and review', async t => {
  mockModels(t);
  const f = await retrievalFixture(t);
  const now = Date.now();
  const daysAgo = (days: number) => new Date(now - days * 86_400_000);
  const rule = await f.seed('Backup rule', { kind: 'rule' });
  const zero = await f.seed('Backup with zero recalls');
  const outside = await f.seed('Backup recalled outside window', { tags: ['manual'] });
  const atStart = await f.seed('Backup recalled at start');
  const atEnd = await f.seed('Backup recalled at end', { tags: ['manual'] });
  const recent = await f.seed('Backup created recently');
  const atCutoff = await f.seed('Backup created at cutoff', { tags: ['manual'] });
  await f.seed('Archived backup', { status: 'archived' });
  await f.seed('Hidden backup', { space: f.hidden });
  await f.db.query(`
    update page set created_at = case when id = $1 then $2::timestamptz
      when id = $3 then $4::timestamptz else $5::timestamptz end`,
  [recent, daysAgo(5), atCutoff, daysAgo(30), daysAgo(40)]);
  await f.db.query(`
    insert into metric_page (time, name, labels, value)
    select time, 'page_recalls', jsonb_build_object('page_id', id, 'tenant_id', $4::text), value
    from unnest($1::timestamptz[], $2::text[], $3::int[]) as points(time, id, value)`,
  [[daysAgo(1), daysAgo(31), daysAgo(30), daysAgo(0)], [zero, outside, atStart, atEnd], [0, 1, 1, 1], f.user.tenant_id]);
  await f.mcp('feedback', { items: [zero, outside, atStart].map(page_id => ({ page_id, rev: 1, type: 'wrong' })) });

  t.mock.timers.enable({ apis: ['Date'], now });
  const query = (input: object = {}) => f.result('memory/query', input);
  const hitIds = (result: { hits: { id: string }[] }) => new Set(result.hits.map(hit => hit.id));
  const { sections } = await f.result('status/get', { sections: ['health'] });
  const cold = await query({ cold: true });
  const untagged = await query({ untagged: true });
  assert.deepEqual(hitIds(cold), new Set([rule, zero, outside]));
  assert.deepEqual(hitIds(untagged), new Set([rule, zero, atStart, recent]));
  assert.equal(cold.total, sections.health.counts.cold_pages);
  assert.equal(untagged.total, sections.health.counts.untagged_pages);
  assert.deepEqual(hitIds(await query({ cold: true, untagged: true, needs_review: true })), new Set([zero]));

  const first = await query({ q: 'backup', cold: true, rows: 1 });
  const second = await query({ q: 'backup', cold: true, rows: 1, page: 2 });
  assert.deepEqual(first.pinned.map((hit: { id: string }) => hit.id), [rule]);
  assert.deepEqual(second.pinned, first.pinned);
  assert.deepEqual([first.total, second.total], [2, 2]);
  assert.deepEqual(hitIds({ hits: [...first.hits, ...second.hits] }), new Set([zero, outside]));

  const original = await query({ rows: 50 });
  const disabled = await query({ cold: false, untagged: false, rows: 50 });
  assert.deepEqual(hitIds(original), new Set([rule, zero, outside, atStart, atEnd, recent, atCutoff]));
  assert.deepEqual(disabled.hits, original.hits);
  assert.equal(disabled.total, original.total);
  const invalid = await f.post('memory/query', { cold: 'true', untagged: 1 });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().details.reason, 'invalid_input');
});

test('three failed rounds make a worker unhealthy', async t => {
  const f = await retrievalFixture(t);
  const signal = new AbortController().signal;
  assert.equal((await runIndexBatch(f.db, signal)).processed, 0);
  assert.deepEqual(await f.db.query('select * from log_job'), []);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stop = jobs.every('review', { enabled: true, intervalMs: 1 }, async () => ({ error: 'ai_call_failed' }))!;
  try {
    for (let index = 0; index < 3; index++) {
      t.mock.timers.tick(1);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.equal(jobs.health()[0].healthy, false);
    assert.equal(jobs.health()[0].consecutive_failures, 3);
  } finally {
    await stop();
    t.mock.timers.reset();
  }

});

test('log cursors preserve microseconds and identity order across pages', async t => {
  const f = await retrievalFixture(t);
  await f.db.query(`
    insert into log_access (tenant_id, principal_id, principal_type, time, channel, tool, query)
    select $1, $2, 'user', '2026-11-21 00:00:00.123+00'::timestamptz + value * interval '1 microsecond',
      'console', 'query', word from (values (7, 'first'), (7, 'second'), (8, 'third'), (9, 'fourth')) q(value, word)
      order by word = 'second'`, [f.user.tenant_id, f.user.id]);
  const input = { stream: 'access', from: '2026-11-21T00:00:00Z', to: '2026-11-22T00:00:00Z', limit: 1 };
  const queries = [];
  let cursor: string | null = null;
  for (let index = 0; index < 4; index++) {
    const result = await f.result('log/list', { ...input, ...(cursor && { cursor }) });
    queries.push(...result.items.map((item: { query: string }) => item.query));
    cursor = result.next_cursor;
    if (!cursor) break;
  }
  assert.deepEqual(queries, ['fourth', 'third', 'second', 'first']);
  assert.equal(cursor, null);
});

test('worker logs filter before pagination and reject unrelated streams', async t => {
  const f = await retrievalFixture(t);
  const now = Date.now();
  for (const [i, name] of ['review', 'index', 'review', 'task'].entries()) {
    await events.write('job', { tenant_id: f.user.tenant_id, type: 'job_finished', name,
      time: new Date(now - 10000 + i), fields: { outcome: 'succeeded', duration_ms: i } }, f.db);
  }
  const filters = { stream: 'job', type: 'job_finished', worker: 'review', limit: 1,
    from: new Date(now - 20000).toISOString(), to: new Date(now).toISOString() };
  const first = await f.result('log/list', filters);
  assert.equal(first.items[0].name, 'review');
  assert.equal(first.items[0].fields.duration_ms, 2);
  assert.ok(first.next_cursor);
  const second = await f.result('log/list', { ...filters, cursor: first.next_cursor });
  assert.equal(second.items[0].fields.duration_ms, 0);
  assert.equal(second.next_cursor, null);
  for (const other of [{ stream: 'access' }, { type: 'model_call' }]) {
    assert.equal((await f.post('log/list', { ...filters, ...other })).statusCode, 400);
  }
});
