import type { PoolClient } from 'pg';
import type { Context } from '../access/index.ts';
import { parse } from '../shared/index.ts';
import { deleteCard, listCards, setCard } from './cards.ts';
import { boardInput, boardListInput } from './inputs.ts';

export { boardRoutes } from './routes.ts';
export { boardInput, boardListInput } from './inputs.ts';

export async function boardList(ctx: Context, raw: unknown) {
  const { space } = parse(boardListInput, raw);
  const { items } = await listCards(ctx, { space, status: 'active' });
  return { items };
}

export async function board(ctx: Context, raw: unknown) {
  const input = parse(boardInput, raw);
  switch (input.op) {
    case 'list': return boardList(ctx, { space: input.space });
    case 'set': return setCard(ctx, input);
    case 'delete': return deleteCard(ctx, input);
  }
}

export async function cleanBoard(client: PoolClient) {
  const cards = await client.query(`delete from board_card
    where coalesce(ended_at, expires_at) < now() - interval '720 hours'`);
  const cursors = await client.query(`delete from board_cursor
    where updated_at < now() - interval '168 hours'`);
  return Boolean(cards.rowCount || cursors.rowCount);
}
