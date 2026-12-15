import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { runMetricsBatch } from '../src/observe/index.ts';
import { fixtureAgent, fixtureKey } from './fixtures.ts';
import { retrievalFixture } from './retrieval-fixtures.ts';

const session = { host: 'claude', session_id: 'board-session' };
const card = (key: string, text = key) => ({ key, text, ttl_hours: 1 });
const keys = (cards: { key: string }[]) => cards.map(({ key }) => key).sort();

test('board delta 2a starts with all and only the visible active cards', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  for (const key of ['open-one', 'open-two', 'expired', 'deleted']) await f.result('board/set', card(key));
  await f.db.query("update board_card set expires_at = now() where key = 'expired'");
  await f.result('board/delete', { key: 'deleted' });
  await f.result('board/set', { ...card('private'), space: 'team:retrieval-hidden' }, f.readerKey);
  const result = await f.result('board/delta', { ...session, host: 'cursor' });
  assert.equal(result.full, true);
  assert.deepEqual(keys(result.cards), ['open-one', 'open-two']);
  assert.deepEqual(result.removed, []);
});

test('board delta 2b delivers another agent’s updates independently on the same personal space', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const space = 'user:' + f.user.name;
  const second = await f.db.tx(async client => {
    const first = (await client.query<{ id: string }>(
      "select id from agent where name = 'retrieval-agent' and not builtin")).rows[0];
    const agent = await fixtureAgent(client, f.user, 'board-peer');
    await client.query(`insert into space_grant
      select id, 'agent', principal_id, 'write'
      from space cross join unnest($2::uuid[]) principal_id where tenant_id = $1 and kind = 'user' and name = $3`,
    [f.user.tenant_id, [first.id, agent.id], f.user.name]);
    return fixtureKey(client, agent, 'board-peer');
  });
  const a = await f.result('board/delta', session, f.agentKey);
  const b = await f.result('board/delta', session, second);
  await f.result('board/set', { ...card('from-a'), space }, f.agentKey);
  const receivedByB = await f.result('board/delta', { ...session, ack: b.version }, second);
  assert.equal(receivedByB.full, false);
  assert.deepEqual(receivedByB.cards.map((item: { space: string; text: string }) => [item.space, item.text]),
    [[space, 'from-a']]);
  await f.result('board/set', { ...card('from-b'), space }, second);
  const receivedByA = await f.result('board/delta', { ...session, ack: a.version }, f.agentKey);
  assert.equal(receivedByA.full, false);
  assert.deepEqual(keys(receivedByA.cards), ['from-a', 'from-b']);
});

test('board delta 2c delivers deletion, time-only expiry and the final state after recreation', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const space = 'user:' + f.user.name;
  for (const key of ['deleted', 'expired', 'recreated']) await f.result('board/set', card(key));
  const initial = await f.result('board/delta', session);
  await f.result('board/delta', { ...session, ack: initial.version });
  // Move the expiry into the interval without incrementing the version, as happens with passing time.
  await f.db.query(`update board_card set expires_at =
    (select updated_at + interval '1 microsecond' from board_cursor where session_id = $1)
    where key = 'expired'`, [session.session_id]);
  await f.result('board/delete', { key: 'deleted' });
  await f.result('board/delete', { key: 'recreated' });
  await f.result('board/set', card('recreated', 'new state'));
  const result = await f.result('board/delta', session);
  assert.deepEqual(result.cards.map(({ key, text }: { key: string; text: string }) => [key, text]),
    [['recreated', 'new state']]);
  assert.deepEqual(result.removed.sort((a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key)), [
    { space, key: 'deleted', reason: 'deleted' },
    { space, key: 'expired', reason: 'expired' }
  ]);
});

async function waitFor<T>(read: () => Promise<T | null>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (value !== null) return value;
    await setTimeout(10);
  }
  assert.fail('Expected board transaction did not reach the lock');
}

test('board delta 2d does not miss a write across interleaved transactions and an ack', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  const initial = await f.result('board/delta', session);
  await f.db.query(`create function hold_first_board_insert() returns trigger language plpgsql as $$
    begin
      perform pg_advisory_xact_lock(hashtext(current_schema()), 98);
      return new;
    end $$;
    create trigger hold_first_board_insert before insert on board_card for each row
      when (new.key = 'first') execute function hold_first_board_insert()`);
  const pending: Promise<unknown>[] = [];
  let middle: { version: number; cards: { key: string }[] } | undefined;
  try {
    await f.db.tx(async client => {
      const { rows: [{ pid }] } = await client.query<{ pid: number }>(
        'select pg_backend_pid() as pid, pg_advisory_xact_lock(hashtext(current_schema()), 98)');
      const first = f.result('board/set', card('first'));
      pending.push(first);
      void first.catch(() => {});
      const blockedBy = (pid: number) => f.db.one<{ pid: number }>(`
        select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid)) order by pid limit 1`, [pid]);
      const blocked = await waitFor(() => blockedBy(pid));
      let secondFinished = false;
      const second = f.result('board/set', card('second')).finally(() => { secondFinished = true; });
      pending.push(second);
      void second.catch(() => {});
      // The correct writer waits. If it can commit independently, put delta after that commit.
      await waitFor(async () => secondFinished ? true : blockedBy(blocked.pid));
      middle = await f.result('board/delta', { ...session, ack: initial.version });
    });
  } finally {
    await Promise.all(pending);
  }
  assert.ok(middle);
  const next = await f.result('board/delta', { ...session, ack: middle.version });
  assert.deepEqual(keys([...middle.cards, ...next.cards]), ['first', 'second']);
});

test('board delta 2e repeats unacknowledged changes and stops after ack', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  await f.result('board/delta', session);
  await f.result('board/set', card('pending'));
  const first = await f.result('board/delta', session);
  const repeated = await f.result('board/delta', session);
  assert.deepEqual(keys(first.cards), ['pending']);
  assert.deepEqual(repeated, first);
  const acked = await f.result('board/delta', { ...session, ack: first.version });
  assert.equal(acked.full, false);
  assert.deepEqual(acked.cards, []);
  assert.deepEqual(acked.removed, []);
});

test('board delta 2f sends a full snapshot when read access changes', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  await f.result('board/set', { ...card('shared'), space: 'team:retrieval-tests' });
  await f.result('board/set', { ...card('global'), space: 'global' });
  const initial = await f.result('board/delta', session, f.readerKey);
  assert.deepEqual(keys(initial.cards), ['global', 'shared']);
  await f.db.query("delete from space_grant where space_id = $1 and access = 'read'", [f.space]);
  const after = await f.result('board/delta', { ...session, ack: initial.version }, f.readerKey);
  assert.equal(after.full, true);
  assert.deepEqual(keys(after.cards), ['global']);
  assert.deepEqual(after.removed, []);
});

test('board 3 hourly metrics retains recent history and cursors and removes old rows', async t => {
  const f = await retrievalFixture(t, { configureModels: false });
  for (const key of ['old-expired', 'old-deleted', 'recent-ended', 'active']) {
    await f.result('board/set', card(key));
  }
  for (const key of ['old-deleted', 'recent-ended']) await f.result('board/delete', { key });
  await f.db.query(`update board_card set ended_at = now() - interval '31 days'
    where key = 'old-deleted'`);
  await f.db.query(`update board_card set expires_at = now() - interval '31 days'
    where key = 'old-expired'`);
  await f.result('board/delta', { ...session, session_id: 'old-session' });
  await f.result('board/delta', session);
  await f.db.query("update board_cursor set updated_at = now() - interval '8 days' where session_id = 'old-session'");
  await runMetricsBatch(f.db, new AbortController().signal);
  assert.deepEqual(await f.db.query('select key from board_card order by key'), [
    { key: 'active' }, { key: 'recent-ended' }
  ]);
  assert.deepEqual(await f.db.query('select session_id from board_cursor'), [{ session_id: session.session_id }]);
});

test('concurrent create-only posts preserve the first active card and allow reusing an ended key', async t => {
  const f = await retrievalFixture(t);
  const create = (text: string) => f.post('board/set', { ...card('same', text), create_only: true });
  const responses = await Promise.all([create('one'), create('two')]);
  assert.deepEqual(responses.map(r => r.statusCode).sort(), [200, 409]);
  assert.equal(responses.find(r => r.statusCode === 409)!.json().details.reason, 'board_card_exists');
  const saved = responses.find(r => r.statusCode === 200)!.json().result;
  assert.deepEqual((await f.result('board/list', {})).items, [saved]);
  assert.equal((await f.result('board/set', card('same', 'edited'))).text, 'edited');
  await f.result('board/delete', { key: 'same' });
  assert.equal((await create('replacement')).json().result.text, 'replacement');
});
