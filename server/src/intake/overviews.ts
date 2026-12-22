import type { PoolClient } from 'pg';
import { access } from '../access/index.ts';
import { blockProblems, detailBody, markdownBlocks, overviewEntries, removeOverviewEntries, renderOverview,
  setOverviewEntries, writeTags } from '../memory/index.ts';
import type { Page } from '../memory/index.ts';
import { bodyTask, draftOpen, events, isOverview, openDraftPages, taskOpen, textKey } from '../shared/index.ts';
import type { AuditAttribution, Database } from '../shared/index.ts';
import { maxConsolidatePages } from '../tasks/index.ts';
import type { Draft } from './drafts.ts';
import { createPublishedPage, linkPublishedProjects } from './publish.ts';
import type { PageState } from './publish.ts';

type PlannedEntry = { page_id: string; rev: number; entry: string };
// Split details name blocks of the original page at base_rev, so publication copies the text itself.
export type OrganizePlan =
  | { mode: 'group'; intro: string; entries: PlannedEntry[] }
  | { mode: 'split'; intro: string; details: { title: string; entry: string; blocks: number[] }[] }
  | { mode: 'refresh'; entries: (PlannedEntry & { before: string | null })[] };

export const maxOverviewEntries = maxConsolidatePages;

type Row = Pick<Page, 'id' | 'kind' | 'status' | 'title' | 'body' | 'rev' | 'tags'> & {
  overview_id: string | null; overview_rev: number | null; is_overview: boolean;
};

async function query<T extends object>(db: Database | PoolClient, sql: string, params: unknown[]) {
  return 'one' in db ? db.query<T>(sql, params) : (await db.query<T>(sql, params)).rows;
}

const plannedEntries = (plan: OrganizePlan | null) => plan && 'entries' in plan ? plan.entries : [];

function planRows(db: Database | PoolClient, draft: Draft, lock = false) {
  const ids = plannedEntries(draft.organize).map(entry => entry.page_id);
  return query<Row>(db, `
    select p.id, p.kind, p.status, p.title, p.body, p.rev, p.tags, p.overview_id, p.overview_rev, ${isOverview('p')} as is_overview
    from page p where p.id = any($1::uuid[]) and p.space_id = $2 order by p.id ${lock ? 'for update' : ''}`,
  [draft.target_page_id ? [...ids, draft.target_page_id] : ids, draft.space_id]);
}

export async function organizeComparison(db: Database, draft: Draft) {
  const plan = draft.organize!;
  const pages = new Map((await planRows(db, draft)).map(page => [page.id, page]));
  if (plan.mode !== 'split') {
    return { ...plan, entries: plan.entries.map(entry => ({ ...entry, title: pages.get(entry.page_id)?.title })) };
  }
  const original = pages.get(draft.target_page_id!);
  const blocks = original?.rev === draft.base_rev ? markdownBlocks(original.body) : undefined;
  return { mode: plan.mode, intro: plan.intro, entries: plan.details.map(({ title, entry, blocks: numbers }) =>
    ({ title, entry, ...(blocks && { body: detailBody(blocks, numbers) }) })) };
}

async function openSlots(db: Database | PoolClient, overviewId: string) {
  const [{ count }] = await query<{ count: number }>(db,
    'select count(*)::int as count from page where overview_id = $1', [overviewId]);
  return maxOverviewEntries - count;
}

// Background arrangement gives way: another task or draft on any of these pages wins.
async function occupied(db: Database | PoolClient, draft: Draft, ids: string[]) {
  const [{ busy }] = await query<{ busy: boolean }>(db, `
    select exists (select from task where space_id = $1 and ${bodyTask} and ${taskOpen}
        and page_ids && $2::uuid[] and id is distinct from $3)
      or exists (select from draft d where d.space_id = $1 and ${draftOpen}
        and (${openDraftPages}) && $2::uuid[] and d.id <> $4) as busy`, [draft.space_id, ids, draft.task_id, draft.id]);
  return busy;
}

type ValidOrganize = { target?: Row; pages: Row[] };

export async function validateOrganize(db: Database | PoolClient, draft: Draft, tenantId: string,
  lock = false): Promise<ValidOrganize | undefined> {
  const plan = draft.organize;
  if (!plan || draft.principal_type !== 'user' || draft.key_id !== null) return;
  const rows = await planRows(db, draft, lock);
  const target = rows.find(page => page.id === draft.target_page_id);
  if (draft.target_page_id && target?.status !== 'active') return;
  const byId = new Map(rows.map(page => [page.id, page]));
  let pages: Row[] = [];
  if (plan.mode === 'split') {
    if (!target || target.rev !== draft.base_rev || target.overview_id || target.is_overview
        || plan.details.length > maxOverviewEntries
        || blockProblems(markdownBlocks(target.body).length, plan.details).length) return;
  } else if (plan.mode === 'group') {
    pages = plan.entries.flatMap(({ page_id, rev }) => {
      const page = byId.get(page_id);
      return page?.status === 'active' && page.rev === rev && !page.overview_id && page.overview_rev !== rev && !page.is_overview
        ? [page] : [];
    });
    if (!pages.length || pages.length !== plan.entries.length) return;
    if (target ? !target.is_overview || await openSlots(db, target.id) < pages.length
      : pages.length > maxOverviewEntries) return;
  } else {
    if (!target?.is_overview) return;
    // Skip a detail that left the overview, and a line that someone has rewritten or checked against a later revision.
    const lines = overviewEntries(target.body);
    pages = plan.entries.flatMap(({ page_id, rev, before }) => {
      const page = byId.get(page_id);
      return page?.status === 'active' && page.overview_id === target.id && (page.overview_rev ?? 0) <= rev
        && (lines.get(page_id)?.entry ?? null) === before ? [page] : [];
    });
    if (!pages.length) return;
  }
  const claimed = [...(target ? [target.id] : []), ...(plan.mode === 'group' ? pages.map(page => page.id) : [])];
  if (await occupied(db, draft, claimed)) return;
  const principal = await access(db, { id: draft.principal_id, tenant_id: tenantId, principal_type: 'user' });
  if (!principal.write_space_ids.includes(draft.space_id)) return;
  return { target, pages };
}

type Audit = AuditAttribution & { tenantId: string; spaceId: string; reason: string };

function audit(client: PoolClient, { tenantId, spaceId, reason, ...attribution }: Audit, event: string, pageId: string,
  before: object | null, after: object) {
  return events.write('audit', { tenant_id: tenantId, space_id: spaceId, type: event, subject_id: pageId, ...attribution,
    fields: { object_type: 'page', event, reason, before, after } }, client);
}

async function joinOverview(client: PoolClient, context: Audit, overviewId: string, pageId: string, rev: number | null) {
  await client.query('update page set overview_id = $2, overview_rev = $3 where id = $1', [pageId, overviewId, rev]);
  await audit(client, context, 'overview_attached', pageId, { overview_id: null }, { overview_id: overviewId });
}

export async function canJoinOverview(client: PoolClient, overviewId: string, spaceId: string) {
  const { rowCount } = await client.query(`
    select p.id from page p where p.id = $1 and p.space_id = $2 and p.status = 'active' and ${isOverview('p')}
    for update`, [overviewId, spaceId]);
  return !!rowCount && await openSlots(client, overviewId) > 0;
}

// The line itself is written by the refresh that follows.
export function attachDetail(client: PoolClient, context: Audit, overviewId: string, pageId: string) {
  return joinOverview(client, context, overviewId, pageId, null);
}

async function saveOverviewBody(client: PoolClient, id: string, body: string) {
  const { rows: [page] } = await client.query<PageState>(`
    update page set body = $2, rev = rev + 1, updated_at = now() where id = $1 returning id, rev, status`, [id, body]);
  return page;
}

export async function publishOrganize(client: PoolClient, draft: Draft, { target, pages }: ValidOrganize,
  context: Audit, model?: string): Promise<{ before?: PageState; after: PageState; changed: boolean }> {
  const plan = draft.organize!;
  const before = target && { id: target.id, rev: target.rev, status: target.status };
  const titles = new Map(pages.map(page => [page.id, page.title]));
  const lines = plannedEntries(plan).filter(({ page_id }) => titles.has(page_id))
    .map(({ page_id: id, rev, entry }) => ({ id, rev, entry, title: titles.get(id)! }));

  if (plan.mode === 'refresh') {
    const body = setOverviewEntries(target!.body, lines);
    for (const { id, rev } of lines) {
      await client.query('update page set overview_rev = $2 where id = $1', [id, rev]);
    }
    const changed = body !== target!.body;
    return { before, after: changed ? await saveOverviewBody(client, target!.id, body) : before!, changed };
  }

  if (plan.mode === 'group') {
    let after: PageState;
    if (target) {
      after = await saveOverviewBody(client, target.id, setOverviewEntries(target.body, lines));
    } else {
      const title = draft.proposed.title!;
      const { rows: [created] } = await client.query<PageState>(`
        insert into page (space_id, kind, title, body, title_key, draft_id)
        values ($1, 'knowledge', $2, $3, $4, $5) returning id, rev, status`,
      [draft.space_id, title, renderOverview(plan.intro, lines), textKey(title), draft.id]);
      after = created;
      await linkPublishedProjects(client, context.tenantId, after.id, await pageProjects(client, pages.map(page => page.id)));
    }
    for (const { id, rev } of lines) await joinOverview(client, context, after.id, id, rev);
    return { before, after, changed: true };
  }

  const original = target!;
  const blocks = markdownBlocks(original.body);
  const projects = await pageProjects(client, [original.id]);
  const details = [];
  for (const { title, entry, blocks: numbers } of plan.details) {
    const page = await createPublishedPage(client, draft.space_id,
      { kind: 'knowledge', title, body: detailBody(blocks, numbers) }, draft.id);
    await linkPublishedProjects(client, context.tenantId, page.id, projects);
    if (original.tags.length) {
      await writeTags(client, page.id, original.tags, { reason: 'review', principal_type: context.principal_type,
        principal_id: context.principal_id, channel: context.channel, model });
    }
    await joinOverview(client, context, original.id, page.id, page.rev);
    details.push({ id: page.id, title, entry });
  }
  const title = draft.proposed.title!;
  const { rows: [after] } = await client.query<PageState>(`
    update page set title = $2, body = $3, title_key = $4, kind = $5, rev = rev + 1, updated_at = now(), draft_id = $6
    where id = $1 returning id, rev, status`, [original.id, title, renderOverview(plan.intro, details), textKey(title),
    original.kind === 'rule' ? 'rule' : 'knowledge', draft.id]);
  return { before, after, changed: true };
}

async function pageProjects(client: PoolClient, ids: string[]) {
  const { rows } = await client.query<{ project_id: string }>(
    'select distinct project_id from page_project where page_id = any($1::uuid[])', [ids]);
  return rows.map(row => row.project_id);
}

// Bring membership in line with what was just published. No model is involved.
export async function syncOverviews(client: PoolClient, context: Audit, pageIds: string[],
  correctedBody?: string) {
  const { rows: left } = await client.query<{ id: string; overview_id: string }>(`
    with gone as (select id, overview_id from page where id = any($1::uuid[]) and overview_id is not null and status <> 'active')
    update page p set overview_id = null, overview_rev = null from gone where p.id = gone.id
    returning p.id, gone.overview_id`, [pageIds]);
  for (const overviewId of new Set(left.map(page => page.overview_id))) {
    const { rows: [overview] } = await client.query<Row>(`
      select p.*, ${isOverview('p')} as is_overview from page p where p.id = $1 for update of p`, [overviewId]);
    const body = removeOverviewEntries(overview.body, left.filter(page => page.overview_id === overviewId).map(page => page.id));
    if (body !== overview.body) await saveOverviewBody(client, overviewId, body);
    if (!overview.is_overview && overview.status === 'active') {
      const { rows: [after] } = await client.query<PageState>(`
        update page set status = 'archived', rev = rev + 1, updated_at = now() where id = $1 returning id, rev, status`, [overviewId]);
      await audit(client, context, 'overview_archived', overviewId,
        { id: overviewId, rev: overview.rev, status: overview.status }, after);
    }
  }

  // Deleting an overview or removing a line by an edit releases details. Keeping the revision stops the daily scan
  // from gathering them again until they change.
  const { rows: overviews } = await client.query<Pick<Row, 'id' | 'status' | 'body'>>(`
    select p.id, p.status, p.body from page p where p.id = any($1::uuid[]) and ${isOverview('p')}`, [pageIds]);
  const released: { id: string; overview_id: string }[] = [];
  for (const { id, status, body } of overviews) {
    // A correction did not decide to release a page, and nobody compared its lines with the details.
    // The refresh writes every line it dropped or changed again.
    if (status === 'active' && correctedBody !== undefined) {
      const lines = overviewEntries(body);
      const kept = [...overviewEntries(correctedBody)].flatMap(([page, { text }]) => lines.get(page)?.text === text ? [page] : []);
      await client.query('update page set overview_rev = null where overview_id = $1 and id <> all($2::uuid[])', [id, kept]);
      continue;
    }
    released.push(...(await client.query<{ id: string; overview_id: string }>(`
      update page set overview_id = null, overview_rev = rev
      where overview_id = $1 and ($2 or (overview_rev is not null and id <> all($3::uuid[])))
      returning id, $1::uuid as overview_id`, [id, status !== 'active', [...overviewEntries(body).keys()]])).rows);
  }
  for (const { id, overview_id } of [...left, ...released]) {
    await audit(client, context, 'overview_released', id, { overview_id }, { overview_id: null });
  }
}
