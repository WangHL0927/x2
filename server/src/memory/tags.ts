import { events } from '../shared/index.ts';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { access, writableSpace } from '../access/index.ts';
import { requireUser } from '../access/index.ts';
import { ApiError, notFound } from '../shared/index.ts';
import { parse, uuid } from '../shared/index.ts';
import { normalizeTags, tagLimit } from '../shared/index.ts';
import type { AuditAttribution, Database } from '../shared/index.ts';
import type { Context } from '../access/index.ts';

export type TagState = { tags: string[]; tags_locked: boolean };
type TagChange = AuditAttribution & { model?: string } & (
  | { reason: 'console'; locked?: boolean }
  | { reason: 'review' | 'backfill' | `task:${string}` }
);

function sameTags(a: string[], b: string[]) {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

export async function writeTags(tx: PoolClient, pageId: string, next: string[], change: TagChange, expected?: TagState) {
  const { rows: [page] } = await tx.query<TagState & { space_id: string; tenant_id: string }>(`
    select p.tags, p.tags_locked, p.space_id, s.tenant_id
    from page p join space s on s.id = p.space_id where p.id = $1 for update of p`, [pageId]);
  if (!page) notFound();
  const { space_id, tenant_id, ...before } = page;
  if (expected && (before.tags_locked !== expected.tags_locked || !sameTags(before.tags, expected.tags))) {
    if (change.reason === 'console') throw new ApiError('tags_conflict', '标签已被修改');
    return null;
  }
  const normalized = normalizeTags(next);
  const tags = change.reason !== 'console' && before.tags_locked
    ? [...new Set([...before.tags, ...normalized])].slice(0, tagLimit) : normalized;
  const tags_locked = change.reason === 'console' ? change.locked ?? true : before.tags_locked;
  const after = { tags, tags_locked };
  if (!sameTags(tags, before.tags) || tags_locked !== before.tags_locked) {
    await tx.query('update page set tags = $2, tags_locked = $3 where id = $1', [pageId, tags, tags_locked]);
    await events.write('audit', { type: 'tags_changed', subject_id: pageId, tenant_id,
      space_id, principal_type: change.principal_type, principal_id: change.principal_id, channel: change.channel,
      fields: { object_type: 'page', event: 'tags_changed', model: change.model,
        reason: change.reason, before, after } }, tx);
  }
  return after;
}

const setTagsInput = z.object({
  id: uuid, tags: z.unknown(), locked: z.boolean().optional(),
  expected: z.object({ tags: z.array(z.string()), tags_locked: z.boolean() })
});

export async function setPageTags({ db, actor, channel }: Context, raw: unknown) {
  requireUser(actor);
  const { id, tags, locked, expected } = parse(setTagsInput, raw);
  const next = normalizeTags(tags);
  return db.tx(async tx => {
    const rights = await access(tx, actor);
    const { rows: [page] } = await tx.query<{ space_id: string; status: string }>(`
      select space_id, status from page
      where id = $1 and space_id = any($2::uuid[]) and status <> 'deleted' for update`,
    [id, rights.read_space_ids]);
    if (!page) notFound();
    writableSpace(rights, page.space_id);
    if (page.status !== 'active') throw new ApiError('page_not_active', '页面已归档');
    return (await writeTags(tx, id, next, {
      reason: 'console', principal_type: actor.principal_type, principal_id: actor.id, channel, locked
    }, expected))!;
  });
}

export function tagVocabulary(db: Database, spaceId: string) {
  return db.query<{ tag: string; count: number }>(`
    select tag, count(*)::int as count from page cross join lateral unnest(tags) as tag
    where space_id = $1 and status = 'active'
    group by tag order by count desc, tag limit 50`, [spaceId]);
}
