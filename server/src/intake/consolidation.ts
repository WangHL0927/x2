import { events } from '../shared/index.ts';
import type { PoolClient } from 'pg';
import { access } from '../access/index.ts';
import type { AuditAttribution, Database } from '../shared/index.ts';
import type { Draft } from './drafts.ts';
import { textKey } from '../shared/index.ts';
import { pageManifestColumns } from '../memory/index.ts';
import type { Page, PageManifest } from '../memory/index.ts';
import { maxConsolidatePages } from '../tasks/index.ts';
import { linkPublishedProjects, publishedKind } from './publish.ts';
import type { PageState } from './publish.ts';

type Member = { page_id: string; base_rev: number };
type Original = PageManifest & Pick<Page, 'kind' | 'status'> & { body: string | null };

function consolidationMembers(draft: Draft): Member[] {
  if (!draft.target_page_id || draft.base_rev === null || !Array.isArray(draft.absorbed)) return [];
  return [{ page_id: draft.target_page_id, base_rev: draft.base_rev }, ...draft.absorbed];
}

async function originals(db: Database | PoolClient, draft: Draft, lock: boolean, includeBody = false) {
  const members = consolidationMembers(draft);
  const sql = `select ${pageManifestColumns}, p.kind, p.status, case when $3 then p.body end as body from page p
    where p.id = any($1::uuid[]) and p.space_id = $2 order by p.id ${lock ? 'for update' : ''}`;
  const params = [members.map(page => page.page_id), draft.space_id, includeBody];
  return 'one' in db ? db.query<Original>(sql, params) : (await db.query<Original>(sql, params)).rows;
}

export async function consolidationComparison(db: Database, draft: Draft) {
  const pages = new Map((await originals(db, draft, false, true)).map(page => [page.id, page]));
  return consolidationMembers(draft).map(({ page_id: id, base_rev }) => {
    const page = pages.get(id);
    return { id, base_rev, ...(page?.status === 'active' && page.rev === base_rev && { title: page.title, body: page.body }) };
  });
}

export async function validateConsolidation(db: Database | PoolClient, draft: Draft, tenantId: string, lock = false) {
  const members = consolidationMembers(draft);
  const revs = new Map(members.map(page => [page.page_id, page.base_rev]));
  if (revs.size < 2 || revs.size > maxConsolidatePages || revs.size !== members.length || draft.principal_type !== 'user' || draft.key_id !== null) return;
  const pages = await originals(db, draft, lock);
  const target = pages.find(page => page.id === draft.target_page_id);
  if (!target || pages.length !== revs.size) return;
  const pinned = target.kind === 'rule';
  if (draft.proposed.kind !== (pinned ? 'rule' : 'knowledge') || pages.some(page =>
    page.status !== 'active' || page.is_overview || (page.kind === 'rule') !== pinned || page.rev !== revs.get(page.id))) return;
  const principal = await access(db, { id: draft.principal_id, tenant_id: tenantId, principal_type: 'user' });
  if (!principal.write_space_ids.includes(draft.space_id)) return;
  return { target, pages };
}

export async function publishConsolidation(client: PoolClient, tenantId: string, draft: Draft,
  group: NonNullable<Awaited<ReturnType<typeof validateConsolidation>>>, attribution: AuditAttribution, model?: string) {
  const { pages, target } = group;
  const { title, body } = draft.proposed;
  const kind = publishedKind(target.kind, target.rev + 1, body!);
  const before = { id: target.id, rev: target.rev, status: target.status };
  const { rows: [after] } = await client.query<PageState>(`
    update page set title = $2, body = $3, title_key = $4, kind = $6, rev = rev + 1, updated_at = now(), draft_id = $5
    where id = $1 returning id, rev, status`, [target.id, title, body, textKey(title!), draft.id, kind]);
  const memberIds = pages.map(page => page.id);
  const { rows: projects } = await client.query<{ project_id: string }>(
    'select distinct project_id from page_project where page_id = any($1::uuid[])', [memberIds]);
  await linkPublishedProjects(client, tenantId, target.id, projects.map(row => row.project_id));
  const absorbed = memberIds.filter(id => id !== target.id);
  await client.query(`
    update page set status = 'archived', superseded_by = $2, kind = $4, rev = rev + 1, updated_at = now(), draft_id = $3
    where id = any($1::uuid[])`, [absorbed, target.id, draft.id, kind]);
  await client.query('update page set superseded_by = $2 where superseded_by = any($1::uuid[])', [absorbed, target.id]);
  const { rows: updated } = await client.query<PageState & { superseded_by: string | null }>(`
    select id, rev, status, superseded_by from page where id = any($1::uuid[])`, [memberIds]);
  const previous = new Map(pages.map(({ id, rev, status }) => [id, { id, rev, status }]));
  for (const page of updated) {
    const event = page.id === target.id ? 'consolidate_target' : 'consolidate_absorbed';
    await events.write('audit', { tenant_id: tenantId, space_id: draft.space_id, type: event,
      subject_id: page.id, ...attribution, fields: { object_type: 'page', event, reason: draft.id, model,
        before: previous.get(page.id), after: page } }, client);
  }
  return { before, after, changed: true };
}
