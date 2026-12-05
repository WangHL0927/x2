import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { createPool, database } from '../src/shared/db.ts';
import { buildServer } from '../src/main.ts';
import { migrate } from '../src/shared/migrate.ts';
import { runMetricsBatch } from '../src/observe/status-metrics.ts';
import { fixtureAgent, fixtureKey, fixtureUser, testDatabaseUrl } from './fixtures.ts';
import { fixtureEmbedding, fixtureProvider } from './retrieval-fixtures.ts';

const url = testDatabaseUrl();
const schema = 'test_status_' + randomBytes(8).toString('hex');
const root = createPool(url.href);
url.searchParams.set('options', '-c search_path=' + schema);
const pool = createPool(url.href);
const db = database(pool);
const app = buildServer(db);
let key: string;
let agentKey: string;
let space: string;
let global: string;

before(async () => {
  await root.query(`create schema ${schema}`);
  await migrate(db);
  const user = await db.tx(async client => {
    const user = await fixtureUser(client, 'slim-api');
    const agent = await fixtureAgent(client, user, 'slim-agent');
    key = await fixtureKey(client, user, 'test-user');
    agentKey = await fixtureKey(client, agent, 'test-agent');
    return user;
  });
  const provider = await fixtureProvider(db, user);
  await fixtureEmbedding(db, user, provider.id);
  space = (await db.one<{ id: string }>("select id from space where name = 'slim-api'"))!.id;
  global = (await db.one<{ id: string }>("select id from space where kind = 'global'"))!.id;
});

after(async () => {
  await app.close();
  await pool.end();
  await root.query(`drop schema if exists ${schema} cascade`);
  await root.end();
});

function post(path: string, payload: object, token = key) {
  return app.inject({ method: 'POST', url: '/v1/' + path, payload, headers: { authorization: 'Bearer ' + token } });
}

function mcp(method: string, params: { name?: string; arguments?: object }, token = key) {
  const protocolVersion = '2026-07-28';
  return app.inject({ method: 'POST', url: '/mcp', headers: {
    authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': protocolVersion, 'Mcp-Method': method,
    ...(params.name !== undefined && { 'Mcp-Name': params.name })
  }, payload: { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: {
    'io.modelcontextprotocol/protocolVersion': protocolVersion,
    'io.modelcontextprotocol/clientCapabilities': {}
  } } } });
}

test('MCP server/discover returns the server package version', async () => {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const response = await mcp('server/discover', {});
  assert.equal(response.json().result._meta['io.modelcontextprotocol/serverInfo'].version, version);
});

test('server/discover returns fixed instructions without pinned page titles', async () => {
  const { id } = (await db.one<{ id: string }>(`
    insert into page (space_id, kind, title, body)
    values ($1, 'rule', 'Global rule', 'Global body') returning id`, [global]))!;
  await db.query(`
    insert into page (space_id, kind, title, body, updated_at)
    values ($1, 'rule', 'Global preference', 'Preference body', now() - interval '1 hour'),
      ($2, 'rule', 'Personal rule', 'Personal body', now() + interval '1 hour')`, [global, space]);
  const expected = "x2 is this user's shared memory across agents and machines. Before relying on past decisions, preferences, project conventions or earlier troubleshooting, call `query` and use `read` for full pages. Pinned results are the most important pages on their topic: read and follow them before acting. When submitting, follow the intake standard in the x2-intake skill, or call `intake_standard` first if you do not have that skill.";
  for (const token of [key, agentKey]) {
    const response = await mcp('server/discover', {}, token);
    assert.equal(response.statusCode, 200, response.body);
    const instructions: string = response.json().result.instructions;
    assert.equal(instructions, expected);
    assert.doesNotMatch(instructions, /Global rule|Global preference|Personal rule/);
  }

  const result = (await mcp('tools/call', { name: 'query', arguments: { q: '' } }, agentKey)).json().result;
  const query = JSON.parse(result.content[0].text);
  assert.deepEqual(Object.keys(query).sort(), ['browse', 'hits', 'pinned', 'request_id']);
  assert.ok(query.hits.some((hit: { id: string }) => hit.id === id));
});

test('状态接口', async () => {
  {
    const today = Date.parse(new Date().toISOString().slice(0, 10));
    const response = await post('status/get', { from: new Date(today - 6 * 86_400_000).toISOString() });
    assert.equal(response.statusCode, 200, response.body);
    const { sections } = response.json().result;
    assert.equal(sections.retrieval.series.length, 7);
    assert.equal(sections.retrieval.series.at(-1).queries, null);
  }

  {
    for (const sections of [['drafts', 'workers'], ['usage', 'usage', 'health'], []]) {
      const response = await post('status/get', { sections });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(Object.keys(response.json().result.sections), [...new Set(sections)]);
    }
  }

  {
    await db.query(`
      update schema_migrations set applied_at = '2026-01-01T00:00:00Z' where filename = '0001_baseline.sql';
      insert into metric_biz (name, labels, time, value)
      select 'model_input_tokens', jsonb_build_object('tenant_id', id, 'purpose', 'review', 'model', 'a10-hour'), times.t, times.tokens
      from tenant cross join (values
        ('2026-01-03T00:29:00Z'::timestamptz, 100), ('2026-01-03T00:30:00Z', 10),
        ('2026-01-03T01:00:00Z', 20), ('2026-01-03T01:30:00Z', 300)
      ) times(t, tokens) where name = 'default'`);
    const from = '2026-01-03T08:30:40+08:00';
    const to = '2026-01-03T09:30:10+08:00';
    const response = await post('status/get', { from, to });
    assert.equal(response.statusCode, 200, response.body);
    const { drafts, usage, health, retrieval } = response.json().result.sections;
    assert.deepEqual([drafts.bucket, usage.bucket, health.bucket, retrieval.bucket], ['hour', 'hour', 'day', 'hour']);
    const bucketTimes = ['2026-01-03T00:00:00.000Z', '2026-01-03T01:00:00.000Z'];
    for (const section of [drafts, usage, retrieval]) {
      assert.deepEqual(section.series.map(({ t }: { t: string }) => t), bucketTimes);
    }
    assert.deepEqual(usage.series.map(({ by_model }: { by_model: Record<string, { input_tokens: number }> }) =>
      by_model['a10-hour'].input_tokens), [10, 20]);
    assert.deepEqual(health.series.map(({ t }: { t: string }) => t), bucketTimes.slice(0, 1));
  }

  {
    await db.query("update schema_migrations set applied_at = now() - interval '200 days' where filename = '0001_baseline.sql'");
    const today = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    const daysAgo = (days: number) => new Date(today - days * 86_400_000).toISOString();
    const response = await post('status/get', { from: daysAgo(183), to: daysAgo(177), sections: ['retrieval'] });
    assert.equal(response.statusCode, 200, response.body);
    const { series } = response.json().result.sections.retrieval;
    const expected = (value: number | null) => ({
      queries: value, helpful: value, irrelevant: value, zero_hit_rate: null, degraded_rate: null,
      latency_p50_ms: null, latency_p95_ms: null
    });
    assert.deepEqual(series[0], { t: daysAgo(183), ...expected(null) });
    assert.deepEqual(series[4], { t: daysAgo(179), ...expected(0) });
  }
});

test('daily snapshots fill yesterday in any UTC hour and skip older missing days', async () => {
  await db.tx(client => fixtureUser(client, 'snapshot-owner'));
  const { id: snapshotSpace } = (await db.one<{ id: string }>(
    "select id from space where kind = 'user' and name = 'snapshot-owner'"))!;
  const page = (await db.one<{ id: string }>(`
    insert into page (space_id, kind, title, body)
    values ($1, 'fragment', 'Snapshot page', 'Short body') returning id`, [snapshotSpace]))!;
  await db.query(`insert into page (space_id, kind, title, body)
    values ($1, 'rule', 'Snapshot rule', 'Rule body')`, [snapshotSpace]);
  await db.query(`update schema_migrations set applied_at = '2026-11-17T07:00:00Z'
    where filename = '0001_baseline.sql'`);
  await db.query(`create function ${schema}.now() returns timestamptz language sql stable
    as $$ select '2026-11-20T07:00:00Z'::timestamptz $$`);
  const clockedDb: typeof db = {
    ...db,
    tx: fn => db.tx(async client => {
      await client.query(`set local search_path = ${schema}, pg_catalog`);
      return fn(client);
    })
  };
  const signal = new AbortController().signal;
  const snapshots = () => db.query(`
    select time, name, value from metric_biz
    where labels = jsonb_build_object('space_id', $1::uuid)
    order by time, name`, [snapshotSpace]);
  await runMetricsBatch(clockedDb, signal);
  const yesterday = new Date('2026-11-19T00:00:00Z');
  const expected = [
    { time: yesterday, name: 'health_active_pages', value: 2 },
    { time: yesterday, name: 'health_fragment_pages', value: 1 }
  ];
  assert.deepEqual(await snapshots(), expected);
  await db.query("update page set status = 'archived' where id = $1", [page.id]);
  await runMetricsBatch(clockedDb, signal);
  assert.deepEqual(await snapshots(), expected);
});

test('retrieval uses query rows as denominator and restricts who sees zero-hit text', async () => {
  let outsider: string;
  await db.tx(async client => {
    const user = await fixtureUser(client, 'slim-outsider');
    outsider = await fixtureKey(client, user, 'outsider-key');
    await client.query("update schema_migrations set applied_at = now() - interval '200 days' where filename = '0001_baseline.sql'");
    await client.query(`
      insert into log_access (request_id, tenant_id, principal_type, principal_id, key_id, tool, channel, query, hit_count, degraded, time)
      select gen_random_uuid()::text, k.tenant_id, k.principal_type, k.principal_id, k.id, 'query', v.channel, v.query, v.hits, v.degraded,
        date_trunc('day', now(), 'UTC') - interval '12 hours'
      from (values ('test-agent', 'mcp', 'Managed zero hit', 0, null::boolean),
        ('test-user', 'mcp', 'Own zero hit', 0, null),
        ('outsider-key', 'mcp', 'Outsider zero hit secret', 0, null),
        ('test-user', 'mcp', 'Hit three pages', 3, null),
        ('test-user', 'mcp', 'Unknown hit count', null, null),
        ('test-user', 'mcp', '', 0, null),
        ('test-user', 'mcp', E' \\n\\t　', 0, null),
        ('test-user', 'console', 'Not an MCP result', 0, true)
      ) v(key, channel, query, hits, degraded) join api_key k on k.name = v.key`);
  });
  const response = await post('status/get', {});
  assert.equal(response.statusCode, 200, response.body);
  const { retrieval } = response.json().result.sections;
  assert.equal(retrieval.series.at(-2).queries, 5);
  assert.equal(retrieval.series.at(-2).zero_hit_rate, 0.75);
  assert.equal(retrieval.series.at(-2).degraded_rate, null);
  assert.equal(retrieval.series.at(-3).queries, 0);
  assert.equal(retrieval.series.at(-3).zero_hit_rate, null);
  assert.deepEqual(new Set(retrieval.lists.zero_hit_queries.map(({ query }: { query: string }) => query)),
    new Set(['Managed zero hit', 'Own zero hit']));
  const foreign = await post('status/get', {}, outsider!);
  assert.equal(foreign.statusCode, 200, foreign.body);
  assert.deepEqual(foreign.json().result.sections.retrieval.lists.zero_hit_queries.map(({ query }: { query: string }) => query),
    ['Outsider zero hit secret']);
  assert.equal(foreign.json().result.sections.retrieval.series.at(-2).queries, 5);
});

test('retrieval groups zero-hit queries within the requested time range', async () => {
  const now = Date.now();
  const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const lastAt = hoursAgo(3);
  await db.tx(async client => {
    await client.query("update schema_migrations set applied_at = now() - interval '200 days' where filename = '0001_baseline.sql'");
    await client.query(`
      insert into log_access (request_id, tenant_id, principal_type, principal_id, key_id, tool, channel, query, hit_count, time)
      select gen_random_uuid()::text, k.tenant_id, k.principal_type, k.principal_id, k.id, 'query', 'mcp', v.query, 0, v.time
      from (values ('Repeated zero hit', $1::timestamptz), ('Repeated zero hit', $2::timestamptz),
        ('Other zero hit', $3::timestamptz), ('Repeated zero hit', $4::timestamptz)
      ) v(query, time) join api_key k on k.name = 'test-user'`, [hoursAgo(3.5), lastAt, hoursAgo(2.5), hoursAgo(1)]);
  });

  const response = await post('status/get', { from: hoursAgo(4), to: hoursAgo(2), sections: ['retrieval'] });
  assert.equal(response.statusCode, 200, response.body);
  const { lists, counts } = response.json().result.sections.retrieval;
  assert.deepEqual(lists.zero_hit_queries.map(({ query, count }: { query: string; count: number }) => [query, count]),
    [['Repeated zero hit', 2], ['Other zero hit', 1]]);
  assert.equal(lists.zero_hit_queries[0].last_at, lastAt);
  assert.equal(counts.zero_hit_queries, 3);
});
