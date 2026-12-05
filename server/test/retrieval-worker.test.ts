import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runIndexBatch } from '../src/memory/index-worker.ts';
import { embeddingVector } from './fixtures.ts';
import { mockModels, retrievalFixture } from './retrieval-fixtures.ts';

test('index discards in-flight vectors after a revision', async t => {
  const f = await retrievalFixture(t);
  const id = await f.seed('Retry index', { kind: 'rule', body: 'Old body' });
  let switchWhat = 'rev';
  mockModels(t, async () => {
    if (switchWhat === 'rev') await f.db.query("update page set rev = rev + 1, body = 'New body' where id = $1", [id]);
  });
  assert.equal((await runIndexBatch(f.db, {})).processed, 0);
  assert.equal(await f.db.one('select text from page_chunk where page_id = $1', [id]), null);
  switchWhat = 'nothing';
  assert.equal((await runIndexBatch(f.db, {})).processed, 1);
  assert.deepEqual(await f.db.one('select text from page_chunk where page_id = $1', [id]), { text: 'New body' });
});

test('changing only the embedding endpoint excludes old vectors until reindexing', async t => {
  const f = await retrievalFixture(t);
  mockModels(t);
  const id = await f.seed('Endpoint-specific index', { body: 'Indexed content' });
  await runIndexBatch(f.db, {});
  const search = async () => (await f.mcp('query', { q: '%_!' })).hits.map((hit: { id: string }) => hit.id);
  assert.deepEqual(await search(), [id]);

  const { items: [{ id: providerId, name }] } = await f.result('provider/list', {});
  await f.result('provider/save', {
    id: providerId, name, base_url: 'https://fixture.invalid/other/v1', api_key: 'fixture-provider-key'
  });
  assert.deepEqual(await search(), []);
  await runIndexBatch(f.db, {});
  assert.deepEqual(await search(), [id]);
});

test('an index round removes chunks for a deleted page', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const id = await f.seed('Page to delete');
  await f.chunks(id, embeddingVector(1));
  await f.db.query("update page set status = 'deleted', rev = rev + 1 where id = $1", [id]);

  await runIndexBatch(f.db, {});
  assert.equal(await f.db.one('select 1 from page_chunk where page_id = $1', [id]), null);
});
