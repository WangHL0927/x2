import type { PoolClient } from 'pg';
import type { output } from 'zod';
import { access, spaceName, writableSpace } from '../access/index.ts';
import type { Context } from '../access/index.ts';
import { ApiError, events, invalidField, notFound } from '../shared/index.ts';
import { maxBoardHours } from './inputs.ts';
import type { deleteInput, listInput, setInput } from './inputs.ts';

type Card = {
  space: string; key: string; name: string | null; description: string | null;
  type: 'text' | 'number'; text: string; data: { value: number; unit?: string } | null;
  expires_at: string; updated_at: string; updated_by: { type: 'user' | 'agent'; name: string | null };
};
type End = { reason: 'deleted' | 'expired'; ended_at: string };

export const cardFields = `jsonb_build_object(
  'space', ${spaceName}, 'key', c.key, 'name', c.name, 'description', c.description,
  'type', c.type, 'text', c.text, 'data', c.data, 'expires_at', c.expires_at,
  'updated_at', c.updated_at, 'updated_by', jsonb_build_object(
    'type', c.updated_by_type, 'name', coalesce(u.username, a.name)))`;
export const cardJoins = `join space s on s.id = c.space_id
  left join app_user u on c.updated_by_type = 'user' and u.id = c.updated_by_id and u.tenant_id = c.tenant_id
  left join agent a on c.updated_by_type = 'agent' and a.id = c.updated_by_id and a.tenant_id = c.tenant_id`;
export const cardActive = `c.status = 'active' and c.expires_at >`;
export type { Card };

type ListInput = Omit<output<typeof listInput>, 'page' | 'rows'> & { page?: number; rows?: number };

export async function listCards({ db, actor }: Context, input: ListInput) {
  const rights = await access(db, actor);
  const ids = input.space ? rights.spaces.filter(space => space.space === input.space).map(space => space.id)
    : rights.read_space_ids;
  const ended = input.status === 'ended';
  const result = await db.one<{ items: (Card | (Card & End))[]; total: number }>(`
    with matching as (
      select c.* from board_card c where c.tenant_id = $1 and c.space_id = any($2::uuid[])
        and ${ended ? 'not' : ''} (${cardActive} now())
    ), paged as (
      select * from matching
      order by ${ended ? 'least(ended_at, expires_at)' : 'updated_at'} desc, id
      limit $3 offset $4
    )
    select (select count(*)::int from matching) as total,
      coalesce(jsonb_agg(${cardFields}${ended ? ` || jsonb_build_object(
        'reason', case when c.ended_at < c.expires_at then 'deleted' else 'expired' end,
        'ended_at', least(c.ended_at, c.expires_at))` : ''}
        order by ${ended ? 'least(c.ended_at, c.expires_at)' : 'c.updated_at'} desc, c.id), '[]') as items
    from paged c ${cardJoins}`,
  [actor.tenant_id, ids, input.rows ?? null, ((input.page ?? 1) - 1) * (input.rows ?? 0)]);
  return result!;
}

async function writeCard<T>(ctx: Context, input: output<typeof deleteInput>,
  write: (client: PoolClient, target: { version: string; now: string; spaceId: string;
    current: { id: string; active: boolean; card: Card } | undefined }) => Promise<T>) {
  const { db, actor } = ctx;
  return db.tx(async client => {
    // The tenant row stays locked until commit, so later versions cannot become visible first.
    const { rows: [{ board_version: version }] } = await client.query<{ board_version: string }>(`
      update tenant set board_version = board_version + 1 where id = $1 returning board_version`, [actor.tenant_id]);
    const rights = await access(client, actor);
    const spaceId = writableSpace(rights, input.space === undefined
      ? rights.default_space_id : rights.spaces.find(space => space.space === input.space)?.id ?? null);
    const { rows: [{ now }] } = await client.query<{ now: string }>('select clock_timestamp()::text as now');
    const { rows: [current] } = await client.query<{ id: string; active: boolean; card: Card }>(`
      select c.id, c.expires_at > $3 as active, ${cardFields} as card
      from board_card c ${cardJoins}
      where c.space_id = $1 and c.key = $2 and c.status = 'active' for update of c`, [spaceId, input.key, now]);
    return write(client, { version, now, spaceId, current });
  });
}

async function audit(client: PoolClient, { actor, channel }: Context, id: string, spaceId: string,
  event: 'set' | 'delete', before: Card | null, after: Card | null) {
  await events.write('audit', {
    type: 'board_' + event, tenant_id: actor.tenant_id, subject_id: id, space_id: spaceId,
    principal_type: actor.principal_type, principal_id: actor.id, channel,
    fields: { object_type: 'board', event, reason: event, before, after }
  }, client);
}

export async function setCard(ctx: Context, input: output<typeof setInput>) {
  const { actor } = ctx;
  const { key, name = null, description = null, type, text, data = null, ttl_hours, expires_at } = input;
  return writeCard(ctx, input, async (client, { current, spaceId, now, version }) => {
    const { rows: [{ expires_at: expiresAt, valid }] } = await client.query<{ expires_at: string; valid: boolean }>(`
      select expiry::text as expires_at,
        expiry > $1::timestamptz and expiry <= $1::timestamptz + $4::int * interval '1 hour' as valid
      from (select coalesce($2::timestamptz, $1::timestamptz + $3::float8 * interval '1 hour') as expiry) expiry`,
    [now, expires_at, ttl_hours, maxBoardHours]);
    if (!valid) throw invalidField(expires_at === undefined ? 'ttl_hours' : 'expires_at',
      'Expiry must be in the future and no more than 30 days away');

    const fields = [name, description, type, text, data, expiresAt, version,
      actor.principal_type, actor.id, actor.key_id ?? null, now];
    let id: string;
    if (current?.active) {
      if (input.create_only) throw new ApiError('board_card_exists', 'An active card already uses this key');
      ({ rows: [{ id }] } = await client.query<{ id: string }>(`
        update board_card set (name, description, type, text, data, expires_at, version,
          updated_by_type, updated_by_id, updated_key_id, updated_at)
          = ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) where id = $12 returning id`, [...fields, current.id]));
    } else {
      if (current) await client.query("update board_card set status = 'deleted', ended_at = $2 where id = $1",
        [current.id, now]);
      const { rows: [{ count }] } = await client.query<{ count: number }>(`
        select count(*)::int as count from board_card c where c.space_id = $1 and ${cardActive} $2`, [spaceId, now]);
      if (count >= 50) throw new ApiError('board_card_limit', 'Space already has 50 active cards');
      ({ rows: [{ id }] } = await client.query<{ id: string }>(`
        insert into board_card (name, description, type, text, data, expires_at, version,
          updated_by_type, updated_by_id, updated_key_id, updated_at, tenant_id, space_id, key,
          created_by_type, created_by_id, created_key_id, created_at, status)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$8,$9,$10,$11,'active') returning id`,
      [...fields, actor.tenant_id, spaceId, key]));
    }
    const { rows: [{ card }] } = await client.query<{ card: Card }>(
      `select ${cardFields} as card from board_card c ${cardJoins} where c.id = $1`, [id]);
    await audit(client, ctx, id, spaceId, 'set', current?.active ? current.card : null, card);
    return card;
  });
}

export async function deleteCard(ctx: Context, input: output<typeof deleteInput>) {
  const { actor } = ctx;
  return writeCard(ctx, input, async (client, { current, spaceId, now, version }) => {
    if (!current?.active) return notFound();
    await client.query(`update board_card set status = 'deleted', ended_at = $2, updated_at = $2, version = $3,
      updated_by_type = $4, updated_by_id = $5, updated_key_id = $6 where id = $1`,
    [current.id, now, version, actor.principal_type, actor.id, actor.key_id ?? null]);
    await audit(client, ctx, current.id, spaceId, 'delete', current.card, null);
    return current.card;
  });
}
