import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { normalizeKey, normalizeTags } from '../src/shared/keys.ts';
import { queryTerms } from '../src/memory/pages.ts';
import { splitMarkdown } from '../src/ai/chunking.ts';
import { embeddingVector } from './fixtures.ts';
import { fixtureModelLabel, mockModels, retrievalFixture } from './retrieval-fixtures.ts';

test('keys and tags normalize, and Markdown tables and fences stay in one chunk', () => {
  assert.equal(normalizeKey('  ＳＡＥ　Deploy  中文  '), 'sae deploy 中文');
  assert.deepEqual(normalizeTags([' ＳＡＥ  Deploy ', '中文', 'sae deploy', 'ß'.repeat(32)]),
    ['sae deploy', '中文', 'ß'.repeat(32)]);
  assert.ok(queryTerms('ＳＡＥ\nDeploy 中文').includes('sae deploy 中文'));
  assert.deepEqual(queryTerms('%_!☆'), []);
  for (const input of ['\u0000', '\ud800', '\udc00', 'with\nline', 'with\rline', 'with，comma', '字'.repeat(33), ' ']) {
    assert.throws(() => normalizeTags([input]), /标签无效/);
  }
  const table = '| A | B |\n|---|---|\n| ' + '字'.repeat(900) + ' | x |';
  const fenced = '\`\`\`ts\n### Not a heading\n\n' + 'x'.repeat(900) + '\n\`\`\`';
  assert.deepEqual(splitMarkdown('preface\n\n## Main\n### Detail\n' + table + '\n\n' + fenced + '\n\n## Tail\nend'), [
    { heading_path: '', text: 'preface' }, { heading_path: 'Main > Detail', text: table },
    { heading_path: 'Main > Detail', text: fenced }, { heading_path: 'Tail', text: 'end' }
  ]);
});

test('检索', async t => {
  {
    const f = await retrievalFixture(t, { configureModels: false });
    const title = await f.seed('  ＳＡＥ\nDeploy 中文 with %_', { body: 'Title result' });
    const tag = await f.seed('Reference', { tags: ['sae deploy'], body: 'Tag result' });
    await f.seed('Other title', { body: 'sae deploy' });
    const rule = await f.seed('Rule', { tags: ['sae deploy'], kind: 'rule' });
    const all = await f.result('memory/query', { q: 'ＳＡＥ\nDeploy', sort: 'updated' });
    const hits = [...all.pinned, ...all.hits];
    assert.deepEqual(new Set(hits.map((hit: any) => hit.id)), new Set([tag, title, rule]));
  }

  {
    mockModels(t);
    const f = await retrievalFixture(t);
    const project = await f.createProject('retrieval-project');
    const groups: { id: string; mode: string }[] = [];
    for (const [mode, count] of [['dual', 48], ['keyword', 3], ['vector', 3], ['project', 55], ['kind', 55], ['feedback', 55]] as const) {
      const rows = await f.db.query<{ id: string }>(`
        insert into page (space_id, title, title_key, kind, body, tags)
        select $1, case when $2 = 'vector' then 'Unrelated title' else 'fuse' end,
          case when $2 = 'vector' then 'unrelated title' else 'fuse' end,
          case when $2 = 'kind' then 'rule' else 'knowledge' end,
          'Body', case when $2 in ('keyword', 'vector') then '{}' else array['fuse'] end
        from generate_series(1, $3::int) returning id`, [f.space, mode, count]);
      groups.push(...rows.map(row => ({ ...row, mode })));
    }
    const eligible = groups.filter(item => ['dual', 'keyword', 'vector'].includes(item.mode));
    const matched = groups.filter(item => item.mode !== 'keyword');
    await f.db.tx(async tx => {
      await tx.query(`insert into page_project(page_id, project_id)
        select unnest($1::uuid[]), $2`, [groups.filter(item => item.mode !== 'project').map(item => item.id), project]);
      await tx.query(`insert into feedback (page_id, rev, type, channel, principal_id, principal_type, session_key)
        select unnest($1::uuid[]), 1, 'wrong', 'console', $2, 'user', 'fixture'`,
      [groups.filter(item => item.mode !== 'feedback').map(item => item.id), f.user.id]);
      await tx.query('update page set embedding_model = $1, embedding_rev = rev where id = any($2::uuid[])',
        [fixtureModelLabel, matched.map(item => item.id)]);
      await tx.query(`insert into page_chunk(page_id, ordinal, embedding, text)
        select id, 0, case when id = any($2::uuid[]) then $3::public.vector else $4::public.vector end,
          'Current vector excerpt' from unnest($1::uuid[]) as id`,
      [matched.map(item => item.id), matched.filter(item => item.mode === 'vector').map(item => item.id),
        JSON.stringify(embeddingVector(.5, .5)), JSON.stringify(embeddingVector(1))]);
      await tx.query(`insert into page_chunk(page_id, ordinal, embedding, text)
        select $1, n, $2::public.vector, 'Long page' from generate_series(1, 250) n`,
      [eligible[0].id, JSON.stringify(embeddingVector(1))]);
    });
    const input = { q: 'fuse', kind: 'knowledge', project: 'retrieval-project', project_only: true,
      has_negative_feedback: true, rows: 50 };
    const first = await f.result('memory/query', input);
    const second = await f.result('memory/query', { ...input, page: 2 });
    const hits = first.hits;
    assert.deepEqual([first.total, second.total, hits.length, second.hits.length], [52, 52, 50, 2]);
    assert.ok(hits.slice(0, 48).every((hit: any) => groups.find(item => item.id === hit.id)?.mode === 'dual'));
    const ids = [...hits, ...second.hits].map((hit: any) => hit.id);
    assert.equal(new Set(ids).size, 52);
    assert.ok(ids.every(id => eligible.some(page => page.id === id)));
  }

  {
    const f = await retrievalFixture(t);
    const fresh = await f.seed('fresh');
    const stale = await f.seed('stale', { body: 'Current safe opening. ' + 'x'.repeat(250) + ' keyword' });
    const previousModel = await f.seed('previous model');
    const hidden = await f.seed('hidden', { space: f.hidden });
    await f.chunks(fresh, embeddingVector(1), { text: 'Fresh vector summary', heading: 'Top > Child' });
    await f.chunks(stale, embeddingVector(1), { text: 'Deleted sensitive text', heading: 'Old heading' });
    await f.chunks(previousModel, embeddingVector(1), { model: 'old@1024' });
    await f.chunks(hidden, embeddingVector(1));
    await f.db.query('update page set rev = 2 where id = $1', [stale]);
    const output = await f.mcp('query', { q: '%_!' });
    assert.deepEqual(new Set(output.hits.map((hit: any) => hit.id)), new Set([fresh, stale]));
    const old = output.hits.find((hit: any) => hit.id === stale);
    assert.match(old.snippet, /^Current safe opening/);
    assert.doesNotMatch(JSON.stringify(old), /Deleted sensitive|Old heading|snippet_heading/);
    const current = output.hits.find((hit: any) => hit.id === fresh);
    assert.deepEqual([current.snippet, current.snippet_heading], ['Fresh vector summary', 'Top > Child']);
  }

  {
    const f = await retrievalFixture(t, { configureModels: false });
    const title = await f.seed('xylophone and 𠀀');
    const tag = await f.seed('Reference', { tags: ['x', '𠀀'] });
    const port = await f.seed('Port numbers');
    for (const q of ['ｘ port', '𠀀 port']) {
      const results = await f.mcp('query', { q });
      assert.deepEqual(new Set(results.hits.map((hit: any) => hit.id)), new Set([tag, port]));
    }
    for (const q of ['  Ｘ ', '𠀀']) {
      const results = await f.mcp('query', { q });
      assert.deepEqual(new Set(results.hits.map((hit: any) => hit.id)), new Set([tag, title]));
    }
  }
});

test('identifier lookup finds current text only and ranks it above semantic matches', async t => {
  mockModels(t);
  const f = await retrievalFixture(t);
  const sha = 'a17b9c2' + 'e'.repeat(33);
  const body = 'intro '.repeat(60) + '修复 ' + sha + '，见 #417，错误码 ERR-1024。';
  const id = await f.seed('Release notes', { body });
  const noise = await f.seed('Release examples', { body: 'xa17b9c2 #4170 repo#417 ERR-10240' });
  await f.seed('Private', { body, space: f.hidden });
  await f.seed('Old', { body, status: 'archived' });
  await f.chunks(noise, embeddingVector(1));
  await f.chunks(id, embeddingVector(0, 1));
  for (const q of ['A17B9C2', sha, '#417', 'ERR-1024']) {
    const { hits } = await f.mcp('query', { q });
    assert.deepEqual(hits.map((hit: { id: string }) => hit.id), [id]);
    assert.ok(hits[0].snippet.includes(sha));
  }
  const product = await f.mcp('query', { q: 'product18' });
  assert.equal(product.hits[0].id, noise);
  const { hits } = await f.result('memory/query', { q: 'release a17b9c2' });
  assert.deepEqual(hits.map((hit: { id: string }) => hit.id), [id, noise]);
  assert.ok(hits[0].snippet.includes(sha));
});

test('an issue number in a question cannot promote another project over the topic', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const alpha = await f.createProject('alpha');
  const beta = await f.createProject('beta');
  const topic = await f.seed('Alpha release', { body: 'Merged alpha#417' });
  const other = await f.seed('Other notes', { body: 'Merged #417' });
  const local = await f.seed('Release log', { body: 'Merged #418' });
  await f.db.query('insert into page_project (page_id, project_id) values ($1, $2), ($3, $4), ($5, $2)', [topic, alpha, other, beta, local]);
  for (const project of [undefined, 'alpha']) {
    const { hits } = await f.mcp('query', { q: 'alpha PR #417', project });
    assert.equal(hits[0].id, topic);
  }
  assert.equal((await f.mcp('query', { q: 'alpha PR #418', project: 'alpha' })).hits[0].id, local);
  assert.equal((await f.mcp('query', { q: '#417' })).hits[0].id, other);
});

test('agent project hint keeps shared rules pinned and leaves other projects searchable', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const here = await f.createProject('alpha');
  const other = await f.createProject('beta');
  const local = await f.seed('Release policy', { kind: 'rule' });
  const shared = await f.seed('Release safety', { kind: 'rule' });
  const foreign = await f.seed('Release instructions', { kind: 'rule' });
  await f.db.query(`insert into page_project (page_id, project_id)
    values ($1, $2), ($1, $3), ($4, $3), ($5, (select id from project where is_default))`,
  [local, here, other, foreign, shared]);
  const scoped = await f.mcp('query', { q: 'release', project: 'Alpha' });
  assert.deepEqual(scoped.pinned.map((hit: { id: string }) => hit.id), [local, shared]);
  assert.deepEqual(scoped.hits.map((hit: { id: string }) => hit.id), [foreign]);
  const unscoped = await f.mcp('query', { q: 'release' });
  assert.equal(unscoped.pinned.length, 3);
  assert.deepEqual((await f.mcp('query', { q: 'release', project: 'renamed' })).pinned, unscoped.pinned);
  assert.equal((await f.post('memory/query', { q: 'release', project: 'renamed' })).json().details.reason, 'unknown_project');
});

test('access logs distinguish omitted, resolved and unknown project hints', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const project = await f.createProject('sample');
  const page = await f.seed('Release notes');
  const requests = [
    await f.mcp('query', { q: 'release' }),
    await f.mcp('query', { q: 'release', project: 'Sample' }),
    await f.mcp('query', { q: 'release', project: 'unregistered-hint' }),
    await f.result('memory/query', { q: 'release', project: 'sample' }),
    await f.mcp('read', { id: page })
  ];
  await Promise.all(requests.map(r => f.log(r.request_id)));
  const { items } = await f.result('log/list', { stream: 'access',
    from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() });
  const fields = requests.map(r => {
    const item = items.find((i: { request_id: string }) => i.request_id === r.request_id);
    return [item.fields.project_status, item.fields.project_id, item.fields.project_name];
  });
  assert.deepEqual(fields, [
    ['omitted', undefined, undefined], ['resolved', project, 'sample'], ['unknown', undefined, undefined],
    ['resolved', project, 'sample'], [undefined, undefined, undefined]
  ]);
  assert.ok(!JSON.stringify(items).includes('unregistered-hint'));
});

test('search separates up to three matching pinned pages and keeps remaining matches in hits', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const matchingRules = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    f.seed(`backup rule ${i + 1}`, { kind: 'rule' })));
  const unrelated = await f.seed('Display settings', { kind: 'rule' });
  await f.seed('Backup procedures');
  await f.seed('Backup examples');

  const { pinned, hits } = await f.result('memory/query', { q: 'backup' });
  const pinnedIds: string[] = pinned.map(({ id }: { id: string }) => id);
  const hitIds: string[] = hits.map(({ id }: { id: string }) => id);
  assert.equal(pinnedIds.length, 3);
  assert.ok(pinnedIds.every(id => matchingRules.includes(id)));
  const remainingRules = hitIds.filter(id => matchingRules.includes(id));
  assert.equal(remainingRules.length, 2);
  assert.deepEqual(remainingRules.sort(), matchingRules.filter(id => !pinnedIds.includes(id)).sort());
  assert.ok(pinnedIds.every(id => !hitIds.includes(id)));
  assert.ok(!pinnedIds.includes(unrelated) && !hitIds.includes(unrelated));
  assert.deepEqual((await f.result('memory/query', {})).pinned, []);
});

test('multi-term search filters weak keyword hits and pinned results', async t => {
  mockModels(t);
  const f = await retrievalFixture(t);
  const weakHit = await f.seed('Backup notes', { tags: ['backup'] });
  const weakRule = await f.seed('Retention policy', { tags: ['retention'], kind: 'rule' });
  const strongHit = await f.seed('Backup schedule', { tags: ['retention'] });
  const strongRule = await f.seed('Retention requirements', { tags: ['backup'], kind: 'rule' });
  for (const id of [weakHit, weakRule, strongHit, strongRule]) {
    await f.chunks(id, embeddingVector(0, 1));
  }
  const config = await f.result('embedding/get', {});
  await f.result('embedding/save', { ...config, min_similarity: 0.5 });

  const { hits, pinned, total } = await f.result('memory/query', { q: 'backup retention' });
  assert.deepEqual(hits.map((hit: { id: string }) => hit.id), [strongHit]);
  assert.deepEqual(pinned.map((hit: { id: string }) => hit.id), [strongRule]);
  assert.equal(total, 1);
});

test('single-term search keeps keyword-only matches', async t => {
  mockModels(t);
  const f = await retrievalFixture(t);
  const id = await f.seed('Backup notes');
  await f.chunks(id, embeddingVector(0, 1));
  const config = await f.result('embedding/get', {});
  await f.result('embedding/save', { ...config, min_similarity: 0.5 });

  const { hits } = await f.mcp('query', { q: 'backup' });
  assert.deepEqual(hits.map((hit: { id: string }) => hit.id), [id]);
});

test('a vector match above the floor can supplement a single keyword match', async t => {
  mockModels(t);
  const f = await retrievalFixture(t);
  const above = await f.seed('Backup notes');
  const below = await f.seed('Backup examples');
  await f.chunks(above, embeddingVector(1));
  await f.chunks(below, embeddingVector(0, 1));
  const config = await f.result('embedding/get', {});
  await f.result('embedding/save', { ...config, min_similarity: 0.5 });

  const { hits } = await f.mcp('query', { q: 'backup retention' });
  assert.deepEqual(hits.map((hit: { id: string }) => hit.id), [above]);
});

test('degraded search keeps a single keyword match in a multi-term query', async t => {
  mockModels(t, () => new Response(null, { status: 503 }));
  const f = await retrievalFixture(t);
  const id = await f.seed('Backup notes');
  await f.chunks(id, embeddingVector(0, 1));

  const { hits, degraded } = await f.mcp('query', { q: 'backup retention' });
  assert.equal(degraded, true);
  assert.deepEqual(hits.map((hit: { id: string }) => hit.id), [id]);
});

test('embedding configuration persists the floor and applies it to vector-only matches', async t => {
  mockModels(t);
  const f = await retrievalFixture(t);
  const id = await f.seed('Retention schedule');
  await f.chunks(id, embeddingVector(0, 1));
  const { provider_id, model, timeout_ms } = await f.result('embedding/get', {});
  const config = { provider_id, model, timeout_ms };
  const input = { q: 'backup' };
  const before = await f.result('memory/query', input);
  assert.deepEqual(before.hits.map((hit: { id: string }) => hit.id), [id]);

  await f.result('embedding/save', { ...config, min_similarity: 0.5 });
  assert.deepEqual(await f.result('embedding/get', {}), { ...config, min_similarity: 0.5 });
  assert.deepEqual((await f.result('memory/query', input)).hits, []);

  for (const min_similarity of [1, -0.1]) {
    const response = await f.post('embedding/save', { ...config, min_similarity });
    assert.equal(response.statusCode, 400, response.body);
    assert.equal(response.json().details.reason, 'invalid_input');
  }

  await f.result('embedding/save', config);
  assert.deepEqual(await f.result('embedding/get', {}), { ...config, min_similarity: null });
});

test('retrieval usefulness totals match the trend and exclude browsing and non-MCP feedback', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const first = await f.seed('Backup procedures');
  const second = await f.seed('Backup examples');
  const from = new Date(Date.now() - 60_000).toISOString();
  const search = await f.mcp('query', { q: 'backup' });
  const browse = await f.mcp('query', { q: '\t\u3000' });
  const api = await f.result('memory/query', { q: 'backup' }, f.agentKey);
  await Promise.all([f.log(search.request_id), f.log(browse.request_id), f.log(api.request_id)]);

  const feedback = await f.mcp('feedback', { items: [
    { page_id: first, rev: 1, type: 'helpful', request_id: search.request_id },
    { page_id: second, rev: 1, type: 'irrelevant', request_id: search.request_id },
    { page_id: first, rev: 1, type: 'irrelevant', request_id: browse.request_id }
  ] });
  assert.deepEqual(feedback.items, Array.from({ length: 3 }, () => ({ accepted: true })));
  const apiFeedback = await f.result('feedback/submit', { items: [
    { page_id: first, rev: 1, type: 'helpful', request_id: api.request_id }
  ] }, f.agentKey);
  assert.deepEqual(apiFeedback.items, [{ accepted: true }]);

  const { sections } = await f.result('status/get', { from, sections: ['retrieval'] });
  const { counts: { useful_feedback, irrelevant_feedback }, series } = sections.retrieval;
  assert.deepEqual({ useful_feedback, irrelevant_feedback }, { useful_feedback: 1, irrelevant_feedback: 1 });
  assert.deepEqual([useful_feedback, irrelevant_feedback], series.reduce(
    ([helpful, irrelevant]: [number, number], point: { helpful: number | null; irrelevant: number | null }) =>
      [helpful + (point.helpful ?? 0), irrelevant + (point.irrelevant ?? 0)], [0, 0]));
});

test('feedback retries save the new note', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const id = await f.seed('Feedback target');
  const item = { page_id: id, rev: 1, type: 'stale' };
  const submit = (note: string) => f.mcp('feedback', { session_id: 'feedback-retry', items: [{ ...item, note }] });
  await submit('');
  await submit('The deployment steps have changed');
  assert.deepEqual(await f.db.query('select note from feedback where page_id = $1', [id]),
    [{ note: 'The deployment steps have changed' }]);
});

test('a kind-filtered query can be used to attribute feedback', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const id = await f.seed('Backup procedures');
  const { request_id } = await f.mcp('query', { q: 'backup', kind: 'knowledge' });
  await f.log(request_id);
  const feedback = await f.mcp('feedback', { items: [
    { page_id: id, rev: 1, type: 'helpful', request_id }
  ] });
  assert.deepEqual(feedback.items, [{ accepted: true }]);
});

test('browsing does not increase page recalls', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const id = await f.seed('Backup procedures');
  const recalls = () => f.db.query(`select value from metric_page where name = 'page_recalls' and labels->>'page_id' = $1`, [id]);
  const search = await f.mcp('query', { q: 'backup' });
  await f.log(search.request_id);
  const before = await recalls();
  const browse = await f.mcp('query', { q: '' });
  await f.log(browse.request_id);
  assert.deepEqual(await recalls(), before);
});

test('a continuation requires the current revision when rev is supplied', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const prefix = 'x'.repeat(100_000);
  const id = await f.seed('Long page', { body: prefix + 'Old ending' });
  const first = await f.result('page/get', { id });
  await f.db.query('update page set body = $2, rev = rev + 1 where id = $1', [id, prefix + 'New ending']);

  const offset = first.next_offset;
  const stale = await f.post('page/get', { id, offset, rev: first.rev });
  assert.equal(stale.statusCode, 409);
  const { reason, context } = stale.json().details;
  assert.deepEqual({ reason, context }, { reason: 'page_changed', context: { rev: first.rev + 1 } });
  const current = await f.result('page/get', { id, offset, rev: context.rev });
  assert.deepEqual([current.rev, current.body], [context.rev, 'New ending']);
});

test('HTTP and timeout degradation use only keyword results and query text goes to embedding once', async t => {
  const calls = mockModels(t, async (call, signal) => {
    if (call.input?.[0] === 'keyword unavailable') return new Response(null, { status: 503 });
    await setTimeout(65, undefined, { signal });
  });
  const f = await retrievalFixture(t, { embeddingTimeout: 50 });
  const id = await f.seed('keyword target');
  for (const q of ['keyword unavailable', 'keyword timeout']) {
    const response = await f.mcp('query', { q });
    assert.deepEqual(response.hits.map((hit: any) => hit.id), [id]);
    assert.equal(response.degraded, true);
    assert.deepEqual(await f.log(response.request_id), { degraded: true, hit_count: 1 });
  }
  assert.deepEqual(calls.map(call => call.input), [['keyword unavailable'], ['keyword timeout']]);
  assert.equal(await f.db.one("select 1 from log_job where type = 'model_call'"), null);
});

test('related memory ranks visible title references, shared tags and shared projects', async t => {
  const f = await retrievalFixture(t);
  const origin = await f.seed('Origin document', { tags: ['one', 'two'], status: 'archived',
    body: 'See Setup_100% and 配置说明, plus abc and Private details and Old reference.' });
  const titles = ['Setup_100%', '配置说明', 'Two tags', 'One tag', 'Project newer', 'Project older'];
  const [first, second, both, one, projectNew, projectOld] = await Promise.all(titles.map((title, index) =>
    f.seed(title, { tags: index === 2 ? ['one', 'two'] : index === 3 ? ['two'] : [] })));
  await f.seed('SetupX100X');
  await f.seed('abc');
  await f.seed('Private details', { space: f.destination });
  await f.seed('Old reference', { status: 'archived' });
  await f.db.query(`
    update page set updated_at = case when id = any($1::uuid[]) then '2026-11-20Z'::timestamptz
      else '2026-11-19Z'::timestamptz end where id = any($2::uuid[])`,
  [[first, projectNew], [first, second, projectNew, projectOld]]);
  const project = await f.createProject('related');
  await f.db.query('insert into page_project (page_id, project_id) select unnest($1::uuid[]), $2',
    [[origin, first, projectNew, projectOld], project]);

  const { items } = await f.result('page/related', { id: origin }, f.readerKey);
  const explained = await f.result('page/related', { id: origin, include_reason: true }, f.readerKey);
  assert.deepEqual(explained.items, items.map((item: object, index: number) => ({
    ...item, reason: ['reference', 'reference', 'tag', 'tag', 'project'][index],
    ...(index === 2 || index === 3 ? { shared_tag_count: 4 - index } : {})
  })));
  assert.deepEqual(items, [first, second, both, one, projectNew].map((id, index) => ({ id, title: titles[index] })));
});
