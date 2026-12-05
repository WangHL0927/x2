import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runReviewBatch } from '../src/intake/review-worker.ts';
import { createPool, database } from '../src/shared/db.ts';
import { errorCodes } from '../src/shared/error-codes.ts';
import { migrate } from '../src/shared/migrate.ts';
import { testDatabaseUrl } from './fixtures.ts';
import { createDraft, fixtureProvider, modelFixtureSecret, mockModels, retrievalFixture, toolReply, verdict } from './retrieval-fixtures.ts';

test('供应商密钥加密保存，列表和详情只返回末四位', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  process.env.X2_SECRET_KEY = modelFixtureSecret;
  const apiKey = 'fixture-api-key-tail';
  const saved = await f.result('provider/save',
    { name: 'Test provider', base_url: 'https://fixture.invalid/v1', api_key: apiKey });
  const row = (await f.db.one<{ api_key_ciphertext: string; api_key_hint: string }>(
    'select api_key_ciphertext, api_key_hint from model_provider where id = $1', [saved.id]))!;
  assert.ok(row.api_key_ciphertext && !row.api_key_ciphertext.includes(apiKey));
  assert.notEqual(row.api_key_ciphertext, Buffer.from(apiKey).toString('base64'));
  assert.equal(row.api_key_hint, 'tail');

  const { items } = await f.result('provider/list', {});
  const detail = await f.result('provider/detail', { id: saved.id });
  assert.deepEqual(items, [detail]);
  for (const result of [saved, detail, ...items]) {
    assert.equal(result.api_key_hint, 'tail');
    assert.equal('api_key' in result, false);
    assert.equal('api_key_ciphertext' in result, false);
    assert.ok(!JSON.stringify(result).includes(apiKey));
  }
});

test('更改供应商地址时，保存和测试均要求新密钥', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const { id, name } = await fixtureProvider(f.db, f.user);
  const base_url = 'https://new-provider.fixture.invalid/v1';
  const api_key = 'new-provider-fixture-key';
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (String(url) === base_url + '/models' &&
      new Headers(init.headers).get('authorization') === 'Bearer ' + api_key) {
      return Response.json({ data: [] });
    }
    return new Response(null, { status: 401 });
  });

  for (const [path, body] of [
    ['provider/save', { id, name, base_url }],
    ['provider/test', { id, base_url }]
  ] as const) {
    const response = await f.post(path, body);
    assert.equal(response.statusCode, 400, response.body);
    const { code, details } = response.json();
    assert.equal(code, errorCodes.invalid_input.code);
    assert.deepEqual(details, {
      reason: 'invalid_input', fields: [{ field: 'api_key', reason: 'required' }]
    });
  }
  assert.equal((await f.result('provider/test', { id, base_url, api_key })).ok, true);
  assert.equal((await f.result('provider/save', { id, name, base_url, api_key })).base_url, base_url);
});

test('向量模型测试将上游 401 作为 HTTP 200 的鉴权失败结果返回', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const { id: provider_id } = await fixtureProvider(f.db, f.user);
  mockModels(t, () => new Response(null, { status: 401 }));

  const { ok, code, reason } = await f.result('embedding/test', { provider_id, model: 'test-embedding', timeout_ms: 1000 });
  assert.deepEqual({ ok, code, reason }, { ok: false, code: errorCodes.ai_auth_failed.code, reason: 'ai_auth_failed' });
});

test('审核运行冻结绑定，改窗口递增版本，下一次审核读取新配置', async t => {
  const f = await retrievalFixture(t);
  const first = await fixtureProvider(f.db, f.user, 'https://fixture.invalid/first/v1', 'first');
  const second = await fixtureProvider(f.db, f.user, 'https://fixture.invalid/second/v1', 'second');
  const body = '证据'.repeat(4_000);
  const page = await f.seed('Snapshot reference', { body });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  mockModels(t, async call => {
    if (call.input) return;
    const last = call.messages!.at(-1)!;
    const oldRun = call.context?.draft.proposed.title === 'Frozen run';
    assert.deepEqual([new URL(call.url).pathname, call.model, call.max_tokens], oldRun
      ? ['/first/v1/chat/completions', 'old-model', 512]
      : ['/second/v1/chat/completions', 'new-model', 4096]);
    if (oldRun && last.role === 'user') {
      entered.resolve();
      await release.promise;
      return toolReply('read', { id: page });
    }
    if (oldRun) {
      const read = JSON.parse(String(last.content));
      assert.deepEqual([read.body, read.next_offset], [body, null]);
    }
    return verdict({ reason: oldRun ? 'First provider approved this draft' : 'Second provider approved this draft' });
  });
  const reviewer = async () => (await f.result('agent/list', {})).items
    .find((item: { builtin: boolean; name: string }) => item.builtin && item.name === 'reviewer');
  const oldConfig = { id: (await reviewer()).id, provider_id: first.id, model: 'old-model',
    timeout_ms: 30_000, context_window: 32_768, max_output_tokens: 512 };
  await f.result('agent/model/save', oldConfig);
  const oldRev = (await reviewer()).profile.rev;
  await f.result('agent/model/save', { ...oldConfig, context_window: 1_000_000 });
  const frozenRev = (await reviewer()).profile.rev;
  assert.equal(frozenRev, oldRev + 1);
  const { draft_id: frozen } = await f.result('draft/submit', createDraft('Frozen run'), f.agentKey);
  const reviewing = runReviewBatch(f.db, {});
  try {
    await Promise.race([entered.promise, reviewing.then(() => assert.fail('Frozen run did not reach the provider'))]);
    await f.result('agent/model/save', {
      ...oldConfig, provider_id: second.id, model: 'new-model', max_output_tokens: 4096
    });
  } finally {
    release.resolve();
    await reviewing;
  }
  const { draft_id: fresh } = await f.result('draft/submit', createDraft('Fresh run'), f.agentKey);
  await runReviewBatch(f.db, {});
  for (const [id, reason, profile_rev] of [
    [frozen, 'First provider approved this draft', frozenRev],
    [fresh, 'Second provider approved this draft', (await reviewer()).profile.rev]
  ]) {
    const draft = await f.result('draft/get', { id });
    assert.deepEqual([draft.state, draft.decision?.reason], ['approved', reason]);
    const { id: conversationId } = await f.result('conversation/by-draft', { draft_id: id });
    const conversation = await f.result('conversation/agent-get', { id: conversationId });
    assert.equal(conversation.runs[0].profile_rev, profile_rev);
  }
});

async function legacySchema(t: TestContext, before: string) {
  const url = testDatabaseUrl();
  const schema = 'test_model_bootstrap_' + randomBytes(8).toString('hex');
  const root = createPool(url.href);
  url.searchParams.set('options', '-c search_path=' + schema);
  const pool = createPool(url.href);
  const db = database(pool);
  t.after(async () => {
    await pool.end();
    await root.query('drop schema if exists ' + schema + ' cascade');
    await root.end();
  });
  await root.query('create schema ' + schema);
  const directory = new URL('../migrations/', import.meta.url);
  const legacyFiles = (await readdir(directory)).filter(file => file.endsWith('.sql') && file < before).sort();
  await db.tx(async tx => {
    await tx.query(`create table schema_migrations (
      filename text primary key, applied_at timestamptz not null default now()
    )`);
    for (const file of legacyFiles) {
      await tx.query(await readFile(new URL(file, directory), 'utf8'));
      await tx.query('insert into schema_migrations (filename) values ($1)', [file]);
    }
  });
  return { db, url };
}

test('0013 为旧租户和新建租户设置三个内置 Agent 的预算', async t => {
  const { db } = await legacySchema(t, '0013');
  await migrate(db);
  await db.query("insert into tenant (name) values ('after-budget')");
  const expected = [
    { name: 'assistant', context_window: 131_072, max_output_tokens: 4096, max_requests: 16 },
    { name: 'curator', context_window: 131_072, max_output_tokens: 4096, max_requests: 96 },
    { name: 'reviewer', context_window: 131_072, max_output_tokens: 4096, max_requests: 64 }
  ];
  for (const tenant of ['default', 'after-budget']) {
    const profiles = await db.query(`select a.name, p.context_window, p.max_output_tokens, p.max_requests
      from agent_profile p join agent a on a.id = p.agent_id join tenant t on t.id = a.tenant_id
      where a.builtin and t.name = $1 order by a.name`, [tenant]);
    assert.deepEqual(profiles, expected);
  }
});
