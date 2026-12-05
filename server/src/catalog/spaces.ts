import { access } from '../access/index.ts';
import type { Context } from '../access/index.ts';

export async function listSpaces({ db, actor }: Context, { page, rows }: { page: number; rows: number }) {
  const rights = await access(db, actor);
  const items = rights.spaces.slice((page - 1) * rows, page * rows);
  const counts = await db.query<{ space_id: string; page_count: number }>(`
    select space_id, count(*)::int as page_count from page where status <> 'deleted'
      and space_id = any($1::uuid[]) group by space_id`, [items.map(item => item.id)]);
  const bySpace = new Map(counts.map(row => [row.space_id, row.page_count]));
  return {
    items: items.map(({ kind: _kind, ...item }) => ({ ...item, page_count: bySpace.get(item.id) ?? 0 })),
    total: rights.spaces.length
  };
}
