import { createHash } from 'node:crypto';
import { access } from '../access/index.ts';
import type { Context } from '../access/index.ts';
import { ApiError, parse } from '../shared/index.ts';
import { cardActive, cardFields, cardJoins } from './cards.ts';
import type { Card } from './cards.ts';
import { deltaInput } from './inputs.ts';

type Cursor = { acked_version: string; spaces_digest: string; needs_full: boolean; updated_at: string };
type Removal = { space: string; key: string; reason: 'deleted' | 'expired' };

export async function boardDelta({ db, actor }: Context, raw: unknown) {
  const { key_id: keyId, tenant_id: tenantId } = actor;
  if (!keyId) throw new ApiError('missing_authorization_header', 'Bearer key required');
  const { host, session_id: sessionId, ack, full: requestedFull } = parse(deltaInput, raw);
  const identity = [keyId, host, sessionId];
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.tx(async client => {
        await client.query('set transaction isolation level repeatable read');
        const { rows: [{ board_version: high, now }] } = await client.query<{ board_version: string; now: string }>(
          'select board_version, now()::text as now from tenant where id = $1', [tenantId]);
        const { read_space_ids: spaces } = await access(client, actor);
        const digest = createHash('sha256').update(spaces.sort().join(',')).digest('hex');
        const { rows: [cursor] } = await client.query<Cursor>(`
          select acked_version, spaces_digest, needs_full, updated_at::text
          from board_cursor where key_id = $1 and host = $2 and session_id = $3 for update`, identity);
        const full = !cursor || requestedFull === true || cursor.needs_full || cursor.spaces_digest !== digest;
        const version = Number(high);
        const acked = full ? 0 : Math.max(Number(cursor.acked_version), Math.min(ack ?? 0, version));

        const filters = full
          ? `and ${cardActive} $4`
          : `and (version > $5 or (status = 'active' and expires_at > $6 and expires_at <= $4))`;
        const { rows } = await client.query<{ card: Card; reason: Removal['reason'] | null }>(`
          with latest as (
            select distinct on (space_id, key) c.* from board_card c
            where tenant_id = $1 and space_id = any($2::uuid[]) and version <= $3
              ${filters}
            order by space_id, key, version desc
          )
          select ${cardFields} as card,
            case when c.status = 'deleted' then 'deleted' when c.expires_at <= $4 then 'expired' end as reason
          from latest c ${cardJoins} order by c.updated_at desc, c.id`,
        [tenantId, spaces, high, now, ...(full ? [] : [acked, cursor.updated_at])]);

        await client.query(`
          insert into board_cursor (key_id, host, session_id, tenant_id, acked_version, spaces_digest, updated_at)
          values ($1,$2,$3,$4,$5,$6,$7)
          on conflict (key_id, host, session_id) do update set acked_version = excluded.acked_version,
            spaces_digest = excluded.spaces_digest, needs_full = false, updated_at = excluded.updated_at`,
        [...identity, tenantId, acked, digest, now]);

        const cards: Card[] = [];
        const removed: Removal[] = [];
        for (const { card, reason } of rows) {
          if (reason) removed.push({ space: card.space, key: card.key, reason });
          else cards.push(card);
        }
        return { version, full, cards, removed };
      });
    } catch (error) {
      // The same cursor may have changed since this transaction's snapshot, including a concurrent insert.
      if ((error as { code?: string }).code !== '40001' || attempt >= 2) throw error;
    }
  }
}
