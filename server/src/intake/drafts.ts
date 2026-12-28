import { createHash } from 'node:crypto';
import { events } from '../shared/index.ts';
import { lockReviewWrites } from '../shared/index.ts';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { principalRef, requireUser, submitterJoins, submitterRef } from '../access/index.ts';
import { access, spaceName, writableSpace } from '../access/index.ts';
import type { Access, Principal, PrincipalRef } from '../access/index.ts';
import { projectByName } from '../catalog/index.ts';
import type { Actor } from '../access/index.ts';
import { ApiError, notFound } from '../shared/index.ts';
import type { Channel } from '../shared/index.ts';
import { idInput, parse } from '../shared/index.ts';
import { draftAttention, isOverview, textKey } from '../shared/index.ts';
import { writeTags } from '../memory/index.ts';
import type { TagState } from '../memory/index.ts';
import type { Context } from '../access/index.ts';
import type { Page } from '../memory/index.ts';
import type { Assessment } from '../ai/index.ts';
import { createPublishedPage, linkPublishedProjects, publishedKind } from './publish.ts';
import type { PageState } from './publish.ts';
import { consolidationComparison, publishConsolidation, validateConsolidation } from './consolidation.ts';
import { attachDetail, canJoinOverview, organizeComparison, publishOrganize, syncOverviews, validateOrganize } from './overviews.ts';
import type { OrganizePlan } from './overviews.ts';
import { enqueueOverviewRefresh, enqueueTask, requeueTask, setDraftTaskCooldown } from '../tasks/index.ts';
import type { TaskKind } from '../tasks/index.ts';
import type { ReviewError } from '../ai/index.ts';
import { draftListInput, draftRequeueInput, draftReviewInput, parseSubmit, tagsServerManaged } from './inputs.ts';
import type { draftState, proposedInput } from './inputs.ts';

type Proposed = Omit<z.infer<typeof proposedInput>, 'tags'> & { tags?: string[]; reason?: string };
export type Draft = {
  id: string;
  op: 'create' | 'update' | 'delete' | 'consolidate' | 'organize';
  space_id: string;
  target_page_id: string | null;
  base_rev: number | null;
  proposed: Proposed;
  projects: string[] | null;
  principal_type: Principal['principal_type'];
  principal_id: string;
  key_id: string | null;
  channel: Channel | null;
  state: z.infer<typeof draftState>;
  decided_at: Date | null;
  review_attempts: number;
  review_retry_at: Date | null;
  review_judgment_failures: number;
  review_error: string | null;
  decision: ReviewDecision | null;
  generated_from_draft_id: string | null;
  task_id: string | null;
  absorbed: { page_id: string; base_rev: number }[] | null;
  organize: OrganizePlan | null;
};

export const reviewJudgmentLimit = 3;

export function isGenerated(draft: Draft) {
  return !!(draft.generated_from_draft_id || draft.task_id);
}

type ReviewDecision = Omit<Assessment, 'action' | 'merge' | 'model' | 'tags' | 'tag_model' | 'tags_expected' | 'conflict_pages' | 'overview_page_id'> & {
  reviewer: PrincipalRef | null;
  target_page_title?: string;
  page_id?: string;
  prior_review?: ReviewDecision;
};

const draftProjectIds = `coalesce(d.projects, array(select pp.project_id from page_project pp where pp.page_id = p.id))`;
const draftProjects = `array(select pr.name from project pr where pr.id = any(${draftProjectIds}) order by pr.name)`;

function publicationFailed(context: Record<string, unknown>) {
  const error = new ApiError('publication_failed', 'Draft publication failed');
  error.body.details.context = context;
  return error;
}

async function draftReceipt(client: PoolClient, actor: Actor, key: string, digest: string, rights: Access, decide?: 'approve') {
  const { rows: [draft] } = await client.query<{ draft_id: string; state: Draft['state']; content_digest: string | null }>(`
    select d.id as draft_id, d.state, d.content_digest from draft d
    where d.principal_type = $1 and d.principal_id = $2 and d.idempotency_key = $3
      and d.space_id = any($4::uuid[])`,
  [actor.principal_type, actor.id, key, rights.write_space_ids]);
  if (!draft) return;
  if (draft.content_digest !== digest) throw new ApiError('idempotency_key_reused', 'Idempotency key was already used with different content');
  if (decide && draft.state !== 'approved') throw publicationFailed({ state: draft.state });
  return { draft_id: draft.draft_id };
}

export async function submit({ db, actor, channel }: Context, raw: unknown) {
  const { idempotency_key: key, expected_user_id, evidence = [], ...input } = parseSubmit(raw,
    channel === 'console' && actor.principal_type === 'user' && !actor.key_id);
  if (expected_user_id && (actor.principal_type !== 'user' || expected_user_id.toLowerCase() !== actor.id)) {
    throw new ApiError('session_changed', 'The signed-in account changed');
  }
  const digest = key ? createHash('sha256').update(JSON.stringify({ ...input, evidence })).digest('hex') : null;
  return db.tx(async client => {
    await lockReviewWrites(client);
    const rights = await access(client, actor);
    if (key && digest) {
      const received = await draftReceipt(client, actor, key, digest, rights, input.decide);
      if (received) return received;
    }
    let selected = input.space ? rights.spaces.find(s => s.space === input.space)?.id : rights.default_space_id;
    if (!input.space && input.op !== 'create') {
      // Without a space, an update or delete goes to the space that holds its target page.
      const { rows: [owner] } = await client.query<{ space_id: string }>(
        'select space_id from page where id = $1 and space_id = any($2::uuid[])', [input.target_page_id, rights.read_space_ids]);
      if (owner) selected = owner.space_id;
    }
    if (input.space && !selected) {
      const writable = rights.spaces.filter(s => s.access === 'write').map(s => s.space).join(', ') || 'none';
      throw new ApiError('not_found', `Space ${input.space} not found. Writable spaces: ${writable}`);
    }
    const spaceId = writableSpace(rights, selected ?? null);
    const target = input.op === 'create' ? null : input.target_page_id!;
    if (target) {
      const { rows: [page] } = await client.query<Pick<Page, 'kind' | 'title' | 'body' | 'status'>>(
        'select kind, title, body, status from page where id = $1 and space_id = $2', [target, spaceId]);
      if (!page) notFound();
      if (input.op === 'update' && page.status === 'archived') {
        throw new ApiError('target_not_active', 'Target page is not active');
      }
      if (input.proposed.tags !== undefined
          && editableFields.every(field => input.proposed[field] === undefined || input.proposed[field] === page[field])) {
        throw tagsServerManaged();
      }
    }
    let projects = null;
    if (input.projects !== undefined) {
      projects = await Promise.all(input.projects.map(name => projectByName(client, rights.tenant_id, name, 'projects')));
    }
    const proposed = input.op === 'delete' && input.reason !== undefined ? { reason: input.reason } : input.proposed;
    const { rows: [draft] } = await client.query<Draft>(`
      insert into draft (op, space_id, source_type, proposed, target_page_id, base_rev, evidence,
        principal_type, principal_id, key_id, channel, idempotency_key, explicit, projects, content_digest)
      values ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15)
      on conflict (principal_type, principal_id, idempotency_key) do nothing returning *`,
    [input.op, spaceId, input.source_type, proposed, target, target ? input.base_rev! : null,
      JSON.stringify(evidence), actor.principal_type, actor.id, actor.key_id ?? null, channel,
      key ?? null, input.explicit, projects?.map(project => project.id) ?? null, digest]);
    if (!draft) return (await draftReceipt(client, actor, key!, digest!, rights, input.decide)) ?? notFound();
    if (input.decide) {
      const { publicationError } = await decideDraft(client, rights, draft, {
        action: 'approve', reviewer_type: 'human', reason: input.reason!
      }, principalRef(actor), channel);
      if (publicationError) throw publicationFailed({ reason: publicationError });
    }
    return { draft_id: draft.id };
  });
}

const taskLink = `(select jsonb_build_object('id', t.id, 'kind', t.kind) from task t
  where t.id = d.task_id and t.space_id = d.space_id)`;

const draftDisplay = (visibleSpaces: '$1' | '$2') => `
  select d.id, d.op, d.space_id, d.proposed, d.target_page_id, d.base_rev,
    d.evidence, d.principal_type, d.principal_id, d.key_id, d.channel, d.state, d.created_at, d.decided_at, d.decision,
    d.projects, d.generated_from_draft_id, d.review_attempts, d.review_error, d.review_retry_at,
    d.review_judgment_failures, ${reviewJudgmentLimit} as review_judgment_limit, d.task_id, d.absorbed, d.organize,
    ${taskLink} as task, ${spaceName} as space, ${draftProjects} as project_names, p.title as target_title,
    coalesce(d.proposed->>'kind', p.kind) as kind,
    ${submitterRef} as subject,
    case when d.state = 'approved' then published.id end as page_id
  from draft d
  join space s on s.id = d.space_id
  ${submitterJoins}
  left join page p on p.id = d.target_page_id and p.space_id = d.space_id
  left join page published on published.id::text = d.decision->>'page_id'
    and published.space_id = any(${visibleSpaces}::uuid[])`;

type DraftDisplay = Draft & { space: string; project_names: string[]; subject: PrincipalRef;
  task: { id: string; kind: TaskKind } | null; review_judgment_limit: number };

export function decisionFields(decision: ReviewDecision): ReviewDecision {
  const { reason, reviewer_type, reviewer, model_outcome, run_id, duplicate_of, basis, grounds, result_id, conflicts_with, target_page_id,
    prompt_version, failure, context_space_ids, page_id, prior_review, revision } = decision;
  return {
    reason, reviewer_type, reviewer, model_outcome, run_id, duplicate_of, basis, grounds, result_id, conflicts_with, target_page_id,
    prompt_version, context_space_ids, page_id,
    ...(failure && { failure: { category: failure.category } }),
    ...(revision && { revision: { body: revision.body, target_space: revision.target_space,
      target_space_id: revision.target_space_id } }),
    ...(prior_review && { prior_review: decisionFields(prior_review) })
  };
}

async function formatDrafts(db: Context['db'] | PoolClient, rights: Access, drafts: DraftDisplay[], includePageTitles = false) {
  const ids = new Set<string>();
  const draftIds = new Set<string>();
  for (const draft of drafts) {
    if (draft.generated_from_draft_id) draftIds.add(draft.generated_from_draft_id);
    for (let decision = draft.decision; decision; decision = decision.prior_review ?? null) {
      if (decision.page_id) ids.add(decision.page_id);
      if (decision.duplicate_of) ids.add(decision.duplicate_of);
      if (decision.target_page_id) ids.add(decision.target_page_id);
      for (const id of decision.conflicts_with ?? []) ids.add(id);
    }
  }
  const sql = `
    select 'page' as type, id, title from page
      where id = any($1::uuid[]) and space_id = any($2::uuid[])
    union all
    select 'draft', d.id, coalesce(d.proposed->>'title', p.title)
      from draft d left join page p on p.id = d.target_page_id and p.space_id = d.space_id
      where d.id = any($3::uuid[]) and d.space_id = any($2::uuid[])`;
  const params = [[...ids], rights.read_space_ids, [...draftIds]];
  type Label = { type: 'page' | 'draft'; id: string; title: string | null };
  const labels = !ids.size && !draftIds.size ? [] : 'one' in db
    ? await db.query<Label>(sql, params) : (await db.query<Label>(sql, params)).rows;
  const titles = new Map(labels.map(({ type, id, title }) => [type + ':' + id, title]));
  const visible = new Set(labels.filter(({ type }) => type === 'page').map(({ id }) => id));
  function filter(decision: ReviewDecision | null): ReviewDecision | null {
    if (!decision) return null;
    const { context_space_ids, revision, target_page_id, page_id: _page, ...publicDecision } = decisionFields(decision);
    const hiddenContext = context_space_ids?.some(id => !rights.read_space_ids.includes(id));
    return {
      ...publicDecision,
      ...(target_page_id && visible.has(target_page_id) && { target_page_id }),
      ...(revision && !hiddenContext && rights.read_space_ids.includes(revision.target_space_id) && { revision }),
      ...(hiddenContext && { reason: 'review_context_not_visible', result_id: undefined, grounds: undefined }),
      ...(decision.duplicate_of && !visible.has(decision.duplicate_of) && { duplicate_of: null }),
      ...(decision.conflicts_with && { conflicts_with: decision.conflicts_with.filter(id => visible.has(id)) }),
      ...(decision.prior_review && { prior_review: filter(decision.prior_review)! })
    };
  }
  return drafts.map(({ project_names, subject, principal_type: _type, principal_id: _principal, key_id: _key, task_id: _task,
    absorbed: _absorbed, organize: _organize, space_id, generated_from_draft_id, ...draft }) => {
    const can_review = rights.write_space_ids.includes(space_id);
    const decision = filter(draft.decision);
    const references = [decision?.duplicate_of, decision?.target_page_id, ...(decision?.conflicts_with ?? [])];
    return {
      ...draft, submitter: subject, projects: project_names, decision,
      ...(includePageTitles && { page_titles: Object.fromEntries(references.flatMap(id => {
        const title = id && titles.get('page:' + id);
        return title == null || !id ? [] : [[id, title]];
      })) }),
      // A generated draft inherits the original draft's evidence.
      ...(generated_from_draft_id && !titles.has('draft:' + generated_from_draft_id) && { evidence: [] }),
      can_review
    };
  });
}

export async function readDraft({ db, actor }: Context, raw: unknown) {
  requireUser(actor);
  const { id } = parse(idInput, raw);
  const rights = await access(db, actor);
  const draft = await db.one<DraftDisplay>(`${draftDisplay('$2')}
    where d.id = $1 and d.space_id = any($2::uuid[])`, [id, rights.read_space_ids]);
  if (!draft) notFound();
  const [[display], followup_draft] = await Promise.all([
    formatDrafts(db, rights, [draft], true),
    db.one<{ id: string; title: string | null }>(`
      select d.id, coalesce(d.proposed->>'title', p.title) as title
      from draft d left join page p on p.id = d.target_page_id and p.space_id = d.space_id
      where d.generated_from_draft_id = $1 and not d.merge_obsolete and d.space_id = any($2::uuid[])`, [id, rights.read_space_ids])
  ]);
  if (draft.op === 'organize') return { ...display, followup_draft, organize: await organizeComparison(db, draft) };
  const canOverrule = display.can_review && draft.state === 'rejected' && draft.decision?.reviewer_type === 'ai';
  if (draft.op !== 'consolidate') return { ...display, followup_draft };
  if (!['pending', 'queued_human'].includes(draft.state) && !canOverrule) return { ...display, followup_draft };
  return { ...display, followup_draft, consolidate_pages: await consolidationComparison(db, draft) };
}

export async function listDrafts({ db, actor }: Context, raw: unknown) {
  requireUser(actor);
  const rights = await access(db, actor);
  const input = parse(draftListInput, raw);
  const { state, kind, q, submitter, project, attention } = input.filters ?? {};
  const values = (value: string | string[] | undefined) =>
    typeof value === 'string' ? [value] : value ?? null;
  const params = [rights.read_space_ids, values(state), input.rows, (input.page - 1) * input.rows,
    values(kind), q ?? null, submitter ?? null, values(project), attention ?? false];
  const date = input.sort;
  // Count and page over IDs before loading display data or resolving references.
  const page = `
    with matches as (
      select d.id, d.${date} as sort_at
      from draft d
      left join page p on p.id = d.target_page_id and p.space_id = d.space_id
      where d.space_id = any($1::uuid[])
        and ($2::text[] is null or d.state = any($2))
        and ($5::text[] is null or coalesce(d.proposed->>'kind', p.kind) = any($5))
        and ($6::text is null or strpos(lower(coalesce(d.proposed->>'title', '')), lower($6)) > 0
          or strpos(lower(coalesce(p.title, '')), lower($6)) > 0
          or strpos(lower(coalesce(d.proposed->>'body', '')), lower($6)) > 0)
        and ($7::text[] is null or (d.principal_type || ':' || d.principal_id::text) = any($7))
        and ($8::uuid[] is null or ${draftProjectIds} && $8)
        and (not $9::boolean or ${draftAttention})
    ), batch as (
      select * from matches order by sort_at desc nulls last, id limit $3 offset $4
    ), tally as (select count(*)::int as total from matches)`;
  const [{ total, items }] = await db.query<{ total: number; items: unknown[] }>(`
    ${page}, display as (
      select d.id, d.op, d.state, d.review_error, d.created_at, d.decided_at, d.channel, ${submitterRef} as submitter, batch.sort_at,
        coalesce(d.proposed->>'title', p.title) as title,
        jsonb_build_object('kind', d.proposed->>'kind') as proposed,
        case when p.id is not null then jsonb_build_object('kind', p.kind) end as target,
        merged.id as merge_target_id,
        merged.title as merge_target_title
      from batch join draft d on d.id = batch.id
      join space s on s.id = d.space_id
      ${submitterJoins}
      left join page p on p.id = d.target_page_id and p.space_id = d.space_id
      left join page merged on d.state = 'merged' and merged.id::text = d.decision->>'target_page_id'
        and merged.space_id = any($1::uuid[])
    )
    select total,
      (select coalesce(jsonb_agg(to_jsonb(display) - 'sort_at' order by sort_at desc nulls last, id), '[]')
        from display) as items
    from tally`, params);
  return { items, total };
}

type PublicationError = 'conflict' | 'target_not_active';
type Applied = { error: PublicationError } | {
  before?: PageState; after: PageState; changed: boolean; unchangedBody?: string;
};
const editableFields = ['kind', 'title', 'body'] as const;

async function applyDraft(client: PoolClient, draft: Draft): Promise<Applied> {
  const proposed = draft.proposed;
  if (draft.op === 'create') {
    const content = { kind: proposed.kind!, title: proposed.title!, body: proposed.body! };
    return { after: await createPublishedPage(client, draft.space_id, content, draft.id), changed: true };
  }
  const { rows: [page] } = await client.query<Pick<Page, 'id' | 'rev' | 'status' | 'kind' | 'title' | 'body'>>(`
    select id, rev, status, kind, title, body from page where id = $1 and space_id = $2 for update`,
  [draft.target_page_id, draft.space_id]);
  if (page?.status === 'archived' && draft.op === 'update') {
    return { error: 'target_not_active' };
  }
  if (!page || page.rev !== draft.base_rev || page.status === 'deleted') return { error: 'conflict' };
  const { id, rev, status } = page;
  const before = { id, rev, status };
  if (draft.op === 'delete') {
    const { rows: [after] } = await client.query<PageState>(`
      update page set status = 'deleted', superseded_by = null, rev = rev + 1, updated_at = now(), draft_id = $2
      where id = $1 returning id, rev, status`, [id, draft.id]);
    return { before, after, changed: true };
  }

  const title = proposed.title ?? page.title;
  const body = proposed.body ?? page.body;
  if (editableFields.every(field => proposed[field] === undefined || proposed[field] === page[field])) {
    return { before, after: before, changed: false, unchangedBody: page.body };
  }
  const kind = publishedKind(proposed.kind ?? page.kind, rev + 1, body);
  const { rows: [after] } = await client.query<PageState>(`
    update page set kind = $2, title = $3, body = $4, title_key = $5,
      rev = rev + 1, updated_at = now(), draft_id = $6
    where id = $1 returning id, rev, status`, [id, kind, title, body, textKey(title), draft.id]);
  return { before, after, changed: true, unchangedBody: proposed.body === undefined ? body : undefined };
}

// A newly published draft outdates part of these pages. Report it on the revision the reviewer read and let
// the usual feedback-driven correction fix them, at most once per page revision. What a correction finds gets
// a follow-up correction. What a follow-up finds stays a report, so two pages cannot keep rewriting each other.
async function reportConflicts(client: PoolClient, tenantId: string, draft: Draft, published: PageState,
  pages: NonNullable<Assessment['conflict_pages']>,
  { principal_type, principal_id, channel }: { principal_type: string; principal_id: string; channel: Channel }) {
  const { rows } = await client.query<{ id: string; page_id: string; rev: number }>(`
    insert into feedback (page_id, rev, type, principal_type, principal_id, note, channel, session_key)
    select p.id, p.rev, 'conflict', $2, $3, $4, $5, $6
    from page p join jsonb_to_recordset($1::jsonb) as seen(id uuid, rev int) on seen.id = p.id and seen.rev = p.rev
    where p.status = 'active' order by p.id
    on conflict (page_id, dedup_key) do nothing returning id, page_id, rev`,
  [JSON.stringify(pages), principal_type, principal_id,
    `与新发布的 page:${published.id}（版本 ${published.rev}）冲突，请对照该页更正。`, channel, `draft:${draft.id}`]);
  if (draft.task_id) {
    const { rows: [source] } = await client.query<{ followup: boolean }>(`
      select input @> '{"followup":true}' as followup from task where id = $1`, [draft.task_id]);
    if (source.followup) return;
  }
  for (const { id, page_id, rev } of rows) {
    await enqueueTask(client, { tenantId, kind: 'correct', pageIds: [page_id], expectedRev: rev,
      input: { feedback_ids: [id], auto: true, ...(draft.task_id && { followup: true as const }) } });
  }
}

export async function decideDraft(client: PoolClient, rights: Access, draft: Draft,
  { action, merge, tags, tag_model, tags_expected, conflict_pages, overview_page_id, ...note }: Assessment, reviewer: PrincipalRef, channel: Channel, overrule = false) {
  if (action !== 'reject' || note.reviewer_type !== 'rule' || note.reason !== 'submitter_lost_write') {
    writableSpace(rights, draft.space_id);
  }
  const { id } = draft;
  const approve = action === 'approve';
  const revision = approve ? note.revision : undefined;
  const attribution = { principal_type: reviewer.type, principal_id: reviewer.id, channel };

  let outcome: Draft['state'] = approve ? 'approved' : 'rejected';
  let event: string = action;
  let result: Applied | undefined;

  const group = draft.op === 'consolidate'
    ? await validateConsolidation(client, draft, rights.tenant_id, true) : undefined;
  const organized = draft.op === 'organize' ? await validateOrganize(client, draft, rights.tenant_id, true) : undefined;
  if ((draft.op === 'consolidate' && !group) || (draft.op === 'organize' && !organized)) result = { error: 'conflict' };
  if (action === 'merge' && merge && note.target_page_id && !isGenerated(draft)) {
    const spaceId = writableSpace(rights, merge.target_space_id);
    const { rows: [target] } = await client.query<{ id: string; kind: string }>(`
      select p.id, p.kind from page p where p.id = $1 and p.space_id = $2 and p.status = 'active' and p.rev = $3
        and not ${isOverview('p')} for update`,
    [note.target_page_id, spaceId, merge.base_rev]);
    if (!target) {
      result = { error: 'conflict' };
    } else {
      await client.query(`
        insert into draft (op, space_id, target_page_id, base_rev, proposed,
          source_type, evidence, principal_type, principal_id, key_id, channel, generated_from_draft_id)
        select 'update', $2, $3, $4, $5::jsonb, source_type,
          evidence || jsonb_build_array(jsonb_build_object('locator', $6::text)),
          principal_type, principal_id, key_id, 'review', id
        from draft where id = $1`,
      [id, spaceId, note.target_page_id, merge.base_rev,
        JSON.stringify({ body: merge.body, title: merge.title, tags: merge.tags,
          // A qualifying pinned draft merged into an unpinned topic page pins that page.
          ...(draft.proposed.kind === 'rule' && target.kind !== 'rule' && { kind: 'rule' }) }), `draft:${id}`]);
      outcome = 'merged';
      event = note.model_outcome ?? action;
    }
  }
  const { rows: [corrected] } = draft.op === 'update' && draft.task_id
    ? await client.query<{ body: string }>('select body from page where id = $1', [draft.target_page_id]) : { rows: [] };
  const auditContext = { ...attribution, tenantId: rights.tenant_id, spaceId: draft.space_id, reason: id };
  let overviewId: string | undefined;
  if (approve && !result) {
    const publication = revision ? {
      ...draft, space_id: writableSpace(rights, revision.target_space_id),
      proposed: {
        ...draft.proposed, ...(revision.title !== undefined && { title: revision.title }),
        ...(revision.kind !== undefined && { kind: revision.kind }), body: revision.body
      }
    } : draft;
    if (draft.op === 'create' && overview_page_id) {
      if (await canJoinOverview(client, overview_page_id, publication.space_id)) overviewId = overview_page_id;
      // The page was unpinned to become a detail. Without the overview it stays pinned.
      else if (draft.proposed.kind === 'rule') publication.proposed.kind = 'rule';
    }
    result = organized ? await publishOrganize(client, draft, organized, auditContext, note.model)
      : group ? await publishConsolidation(client, rights.tenant_id, draft, group, attribution, note.model)
      : await applyDraft(client, publication);
  }

  let decisionReason = note.reason;
  let pageBefore: PageState | null = null;
  let pageAfter: PageState | null = null;
  let publicationError: PublicationError | undefined;
  if (result && 'error' in result) {
    publicationError = result.error;
    outcome = 'rejected';
    event = 'reject';
    decisionReason = publicationError;
  } else if (result) {
    pageBefore = result.before ?? null;
    pageAfter = result.after;
    if (revision) event = 'approve_revise';
    if (draft.op === 'create' || (draft.op === 'update' && draft.projects !== null)) {
      await linkPublishedProjects(client, rights.tenant_id, pageAfter.id, draft.projects ?? []);
    }
    if (overviewId) await attachDetail(client, { ...auditContext, spaceId: revision?.target_space_id ?? draft.space_id }, overviewId, pageAfter.id);
    if (result.changed && draft.op !== 'organize') {
      await syncOverviews(client, auditContext, [pageAfter.id, ...(draft.absorbed ?? []).map(page => page.page_id)], corrected?.body);
    }
    if (!result.changed) event = 'update_unchanged';
    if (draft.op === 'organize') {
      if (!pageBefore) await enqueueTask(client, { kind: 'refresh_tags', tenantId: rights.tenant_id, pageIds: [pageAfter.id] });
    } else if (draft.op !== 'delete') {
      const suggested = draft.op === 'consolidate' ? draft.proposed.tags : tags ?? draft.proposed.tags;
      const applied = suggested === undefined ? null : await writeTags(client, pageAfter.id, suggested, {
        reason: 'review', ...attribution, model: tag_model ?? note.model
      }, tags_expected);
      if (draft.op !== 'consolidate' && (note.reviewer_type !== 'ai' || (revision && !tags)
          || (draft.op === 'create' && !applied?.tags.length))) {
        await enqueueTask(client, { kind: 'refresh_tags', tenantId: rights.tenant_id, pageIds: [pageAfter.id] });
      }
    }
    if (conflict_pages?.length && result.changed) {
      const spaceId = revision?.target_space_id ?? draft.space_id;
      await reportConflicts(client, rights.tenant_id, draft, pageAfter,
        conflict_pages.filter(page => page.space_id === spaceId), attribution);
    }
  }

  if (overrule) event = publicationError ? 'overrule_failed' : 'overrule';
  const decision = decisionFields({
    ...note, reviewer: note.reviewer_type === 'rule' ? null : reviewer, reason: decisionReason,
    ...(pageAfter && { page_id: pageAfter.id }),
    ...(draft.decision && { prior_review: draft.decision })
  });
  const persist = !overrule || !publicationError || draft.op === 'consolidate';
  if (persist) {
    // A title- or kind-only approval still needs the published body for later recovery.
    const body = result && !('error' in result) && draft.proposed.body === undefined
      ? result.unchangedBody : undefined;
    await client.query(`
      update draft set state = $1, decision = $2::jsonb, decided_at = now(), review_retry_at = null,
        proposed = case when $4::text is null then proposed else proposed || jsonb_build_object('body', $4::text) end
      where id = $3`, [outcome, decision, id, body ?? null]);
    if (draft.task_id && outcome === 'rejected') {
      // A page that changed since it was nominated for retirement needs new feedback, not another attempt.
      const conflict = publicationError === 'conflict' || (note.reviewer_type === 'rule' && note.reason === 'conflict');
      if (conflict && draft.op !== 'delete' && draft.op !== 'organize') {
        await requeueTask(client, draft.task_id);
      } else {
        // An arrangement whose pages changed is dropped whole. The next scan proposes one for the new revisions.
        await setDraftTaskCooldown(client, draft.task_id, decision.reason !== 'ai_failed' && !(conflict && draft.op === 'organize'));
      }
    }
    // Runs once the draft no longer holds the overview.
    const touched = pageAfter?.id ?? draft.target_page_id;
    if (touched) await enqueueOverviewRefresh(client, rights.tenant_id, touched);
  }
  await events.write('audit', {
    tenant_id: rights.tenant_id, space_id: draft.space_id, type: 'draft_decided', subject_id: id, ...attribution,
    fields: {
      object_type: 'draft', event, reason: decisionReason, model: note.model,
      before: { state: draft.state, page: pageBefore, ...(revision && { space: draft.space_id }) },
      after: { state: persist ? outcome : draft.state, decision, page: pageAfter,
        ...(revision && { space: pageAfter ? revision.target_space : draft.space_id }) }
    }
  }, client);
  return { draft_id: id, state: outcome, decision, publicationError,
    page_id: pageAfter?.id ?? (outcome === 'merged' ? note.target_page_id : draft.target_page_id),
    rev: pageAfter?.rev ?? null };
}

export async function requeueDrafts({ db, actor, channel }: Context, raw: unknown) {
  requireUser(actor);
  const { ids } = parse(draftRequeueInput, raw);
  const requested = [...new Set(ids)];
  return db.tx(async client => {
    await lockReviewWrites(client);
    const rights = await access(client, actor);
    const { rows: drafts } = await client.query<Pick<Draft, 'id' | 'space_id' | 'state'> & { before: object }>(
      `select id, space_id, state, jsonb_build_object('state', state, 'decision', decision,
        'review_attempts', review_attempts, 'review_judgment_failures', review_judgment_failures,
        'review_error', review_error, 'review_retry_at', review_retry_at) as before
      from draft where id = any($1::uuid[]) and space_id = any($2::uuid[]) for update`,
      [requested, rights.read_space_ids]);
    if (drafts.length !== requested.length) notFound();
    for (const draft of drafts) writableSpace(rights, draft.space_id);
    const eligible = new Set(drafts.filter(draft => draft.state === 'queued_human').map(draft => draft.id));
    const requeued = requested.filter(id => eligible.has(id));
    if (requeued.length) {
      for (const { id, space_id, before } of drafts.filter(draft => eligible.has(draft.id))) {
        await events.write('audit', {
          tenant_id: rights.tenant_id, space_id, type: 'requeue', subject_id: id,
          principal_type: actor.principal_type, principal_id: actor.id, channel,
          fields: { object_type: 'draft', event: 'requeue', reason: 'requeued_for_ai', before,
            after: { state: 'pending', review_attempts: 0, review_judgment_failures: 0,
              review_retry_at: null, review_error: null } }
        }, client);
      }
      await client.query(`
        update draft set state = 'pending', decision = null, decided_at = null, review_attempts = 0,
          review_judgment_failures = 0, review_error = null, review_retry_at = null where id = any($1::uuid[])`, [requeued]);
    }
    return { requeued };
  });
}

export async function reviewDraft({ db, actor, channel }: Context, raw: unknown, action: 'approve' | 'reject' | 'overrule') {
  requireUser(actor);
  const { id, reason } = parse(draftReviewInput, raw);
  const overrule = action === 'overrule';
  const approve = action !== 'reject';
  const reviewed = await db.tx(async client => {
    await lockReviewWrites(client);
    const rights = await access(client, actor);
    const { rows: [draft] } = await client.query<DraftDisplay>(`
      ${draftDisplay('$2')} where d.id = $1 and d.space_id = any($2::uuid[]) for update of d`,
    [id, rights.read_space_ids]);
    if (!draft) notFound();
    if (overrule) {
      if (draft.state !== 'rejected' || draft.decision?.reviewer_type !== 'ai') {
        throw new ApiError('draft_not_ai_rejected', 'Only AI rejections can be overruled');
      }
      if (draft.op === 'delete') {
        throw new ApiError('draft_delete_cannot_overrule', 'Deletion drafts cannot be overruled');
      }
    } else if (draft.state !== 'pending' && draft.state !== 'queued_human') {
      throw new ApiError('draft_already_decided', 'Draft has already been decided');
    }

    const note: Assessment = {
      action: approve ? 'approve' : 'reject', reviewer_type: 'human', reason
    };
    const prior = draft.decision;
    if (approve && !overrule && prior?.revision) {
      const { revision, context_space_ids } = prior;
      writableSpace(rights, revision.target_space_id);
      if (context_space_ids?.some(id => !rights.read_space_ids.includes(id))) {
        throw new ApiError('review_context_not_visible', 'Review context is not visible');
      }
      const tenant_id = rights.tenant_id;
      const submitter: Principal = { id: draft.principal_id, principal_type: draft.principal_type, tenant_id };
      if (!(await access(client, submitter)).write_space_ids.includes(revision.target_space_id)) {
        throw new ApiError('revise_target_not_writable', 'Submitter cannot write to the revised draft destination');
      }
      note.revision = revision;
      note.context_space_ids = context_space_ids;
    }
    const result = await decideDraft(client, rights, draft, note, principalRef(actor), channel, overrule);
    const [display] = await formatDrafts(client, rights, [{ ...draft, decision: result.decision }]);
    return { state: result.state, decision: display.decision, page_id: result.page_id, publicationError: result.publicationError };
  });
  const { publicationError, ...result } = reviewed;
  if (overrule && publicationError) {
    // The failed attempt is committed to audit before returning the conflict.
    throw publicationFailed({ reason: publicationError });
  }
  return result;
}
