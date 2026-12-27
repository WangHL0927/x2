import { lockReviewWrites, log, sqlstate } from '../shared/index.ts';
import { visibleReviewContext } from '../shared/index.ts';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { access, spaceName, writableSpace } from '../access/index.ts';
import type { Access, Principal } from '../access/index.ts';
import { requireUser } from '../access/index.ts';
import { ApiError, emptyResult, invalidField, notFound } from '../shared/index.ts';
import { idInput, listPagination, parse, uuid } from '../shared/index.ts';
import type { Kind } from '../shared/index.ts';
import type { Database } from '../shared/index.ts';
import type { Context } from '../access/index.ts';
import { bodyTask, draftOpen, expiredTaskRun, isOverview, openDraftPages, staleDetail, qualityTypes, queryWhitespace, readyTasks, taskOpen } from '../shared/index.ts';

const taskKind = z.enum(['consolidate', 'correct', 'refresh_tags', 'organize']);
const taskState = z.enum(['queued', 'running', 'done', 'failed', 'dismissed']);
export type TaskKind = z.infer<typeof taskKind>;
type TaskState = z.infer<typeof taskState>;
type TagEvidence = { feedback_ids: string[]; remove: string[]; add: string[] };
type TagEvidenceCandidates = Record<'remove' | 'add', Map<string, string[]>>;
export type OrganizeMode = 'group' | 'split' | 'refresh';
type TaskInput = { instruction?: string; feedback_ids?: string[]; rerun?: boolean; auto?: true; followup?: true; evidence?: TagEvidence;
  mode?: OrganizeMode };
type TaskResult = { no_change: true; reason: string } | { error: string } | { tags: string[] }
  | { duplicates: number };
export type Task = {
  id: string; tenant_id: string; kind: TaskKind; space_id: string; page_ids: string[]; page_revs: number[];
  input: TaskInput; principal_id: string;
  state: TaskState; attempts: number; generation: number; lease_until: Date | null; dedup_key: string;
};

const attemptLimit = 3;
const lease = "interval '10 minutes'";
export const correctionFeedbackLimit = 10;
const tagEvidenceTermLimit = 20;

export const maxConsolidatePages = 30;
export const taskPrincipal = (task: Task): Principal => ({
  id: task.principal_id, tenant_id: task.tenant_id, principal_type: 'user'
});

function automationUser(client: PoolClient, tenantId: string) {
  return client.query<{ id: string | null }>(
    'select automation_user_id as id from tenant where id = $1', [tenantId]).then(({ rows }) => rows[0]?.id ?? null);
}

function lockTaskSpace(client: PoolClient, spaceId: string) {
  return client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [spaceId]);
}



type Enqueue = {
  tenantId: string; kind: TaskKind; pageIds: string[]; input?: TaskInput;
  principalId?: string; requester?: Access; expectedRev?: number; retry?: Task;
  tagEvidence?: TagEvidenceCandidates;
};

function mergeTagEvidence(candidates: TagEvidenceCandidates, previous?: TagEvidence): TagEvidence | undefined {
  const evidence: TagEvidence = {
    feedback_ids: [...(previous?.feedback_ids ?? [])],
    remove: [...(previous?.remove ?? [])], add: [...(previous?.add ?? [])]
  };
  const ids = new Set(evidence.feedback_ids);
  for (const direction of ['remove', 'add'] as const) {
    const terms = evidence[direction];
    for (const [term, supports] of candidates[direction]) {
      if (!terms.includes(term)) {
        if (terms.length >= tagEvidenceTermLimit) continue;
        terms.push(term);
      }
      for (const id of supports) ids.add(id);
    }
  }
  if (ids.size === evidence.feedback_ids.length) return;
  return { ...evidence, feedback_ids: [...ids] };
}

// A publication can advance an open refresh to a new revision. Keep its consumed IDs as history.
const clearTagCandidates = `case when input ? 'evidence' then
  jsonb_set(input, '{evidence}', input->'evidence' || '{"remove":[],"add":[]}'::jsonb)
  else input end`;

function invalidPageCount() {
  return invalidField('page_ids', 'Invalid number of pages for this task', 'invalid_page_count');
}

export async function enqueueTask(client: PoolClient, options: Enqueue): Promise<string | null> {
  const { tenantId, kind, requester, retry } = options;
  let input = options.input ?? {};
  const pageIds = [...new Set(options.pageIds.map(id => id.toLowerCase()))].sort();
  const consolidate = kind === 'consolidate';
  const reject = (error: ApiError) => {
    if (requester) throw error;
    return null;
  };
  const grouped = consolidate || input.mode === 'group';
  if (grouped ? pageIds.length < 2 || pageIds.length > maxConsolidatePages : pageIds.length !== 1) {
    return reject(invalidPageCount());
  }
  const principalId = options.principalId ?? await automationUser(client, tenantId);
  if (!principalId) return null;
  const { rows: [initial] } = await client.query<{ space_id: string }>(
    'select space_id from page where id = $1', [pageIds[0]]);
  if (!initial) return reject(new ApiError('not_found', 'Resource not found'));
  await lockTaskSpace(client, initial.space_id);
  const { rows: pages } = await client.query<{
    id: string; space_id: string; rev: number; status: string; kind: Kind; is_overview: boolean;
  }>(`
    select p.id, p.space_id, p.rev, p.status, p.kind, ${isOverview('p')} as is_overview
    from page p join space s on s.id = p.space_id
    where p.id = any($1::uuid[]) and s.tenant_id = $2 order by p.id`, [pageIds, tenantId]);
  if (pages.length !== pageIds.length || (requester && pages.some(p => !requester.read_space_ids.includes(p.space_id)))) {
    return reject(new ApiError('not_found', 'Resource not found'));
  }
  const first = pages[0];
  if (pages.some(page => page.space_id !== first.space_id)) {
    return reject(invalidField('page_ids', 'Pages must belong to the same space', 'mixed_space'));
  }
  const pinned = first.kind === 'rule';
  if (consolidate && ((pinned && requester && !retry) || pages.some(page => (page.kind === 'rule') !== pinned))) {
    return reject(new ApiError('page_pinned', 'Pinned pages cannot be consolidated'));
  }
  if (consolidate && pages.some(page => page.is_overview)) {
    return reject(new ApiError('page_is_overview', 'Overview pages cannot be consolidated'));
  }
  if (requester) writableSpace(requester, first.space_id);
  const rights = requester && options.principalId && !retry ? requester
    : await access(client, { id: principalId, tenant_id: tenantId, principal_type: 'user' });
  if (!rights.write_space_ids.includes(first.space_id)) {
    if (!requester) log.warn('task_enqueue_denied', { kind, space_id: first.space_id });
    return reject(new ApiError('space_read_only', 'Task principal cannot write the space'));
  }
  if (pages.some(page => page.status !== 'active') ||
      (options.expectedRev !== undefined && first.rev !== options.expectedRev)) {
    return reject(new ApiError('page_not_active', 'Page is not active'));
  }
  const overlap = new ApiError('task_overlap', 'A task or draft already uses these pages');
  const revs = pages.map(page => page.rev);
  if (kind === 'correct' && input.auto) {
    const { rows: [prior] } = await client.query<{ id: string }>(`
      select id from task where tenant_id = $1 and space_id = $2 and kind = 'correct'
        and page_ids = $3::uuid[] and page_revs @> $4::int[] and input @> '{"auto":true}'
      order by created_at desc, id desc limit 1`, [tenantId, first.space_id, pageIds, revs]);
    if (prior) {
      const feedbackId = input.feedback_ids![0];
      const saved = await client.query(`
        update task set input = jsonb_set(input, '{feedback_ids}',
          coalesce(input->'feedback_ids', '[]'::jsonb) || jsonb_build_array($3::text))
        where id = $1 and state = 'queued' and page_revs = $2::int[] and not (input ? 'instruction')
          and input @> '{"auto":true}' and not coalesce(input->'feedback_ids' ? $3, false)
          and jsonb_array_length(coalesce(input->'feedback_ids', '[]'::jsonb)) < $4`,
      [prior.id, revs, feedbackId, correctionFeedbackLimit]);
      return saved.rowCount ? prior.id : null;
    }
  }
  if (kind === 'refresh_tags') {
    const { rows: [existing] } = await client.query<Task>(`
      select * from task where space_id = $1 and kind = 'refresh_tags'
        and ${taskOpen} and page_ids && $2::uuid[] for update`, [first.space_id, pageIds]);
    if (existing) {
      if (retry) return reject(overlap);
      if (options.tagEvidence) {
        if (existing.state !== 'queued' || existing.page_revs[0] !== first.rev) return null;
        const evidence = mergeTagEvidence(options.tagEvidence, existing.input.evidence);
        if (!evidence) return null;
        const saved = await client.query(`
          update task set input = jsonb_set(input, '{evidence}', $3::jsonb)
          where id = $1 and state = 'queued' and page_revs = $2::int[]`,
        [existing.id, revs, JSON.stringify(evidence)]);
        return saved.rowCount ? existing.id : null;
      }
      if (existing.page_revs[0] !== first.rev) {
        await client.query(`
          update task set page_revs = $2, input = case when state = 'running'
            then (${clearTagCandidates}) || '{"rerun":true}'::jsonb
            else ${clearTagCandidates} end where id = $1`, [existing.id, revs]);
      }
      return existing.id;
    }
  } else {
    const { rows: [busy] } = await client.query<{ blocked: boolean }>(`
      select (
        exists (select from task where space_id = $1 and ${bodyTask} and ${taskOpen} and page_ids && $2::uuid[])
        or exists (select from draft d where space_id = $1 and ${draftOpen}
          and (${openDraftPages}) && $2::uuid[])
      ) as blocked`, [first.space_id, pageIds]);
    if (busy.blocked) return reject(overlap);
  }
  let dedup = kind + ':' + pageIds.join(',');
  if (kind === 'organize') {
    const versions = input.mode === 'refresh' ? await staleDetails(client, first.id) : pages;
    if (!versions.length) return reject(new ApiError('task_state_invalid', 'Overview is current'));
    dedup = organizeKey(input.mode!, first.id, versions);
    if (!requester && await exhausted(client, dedup, first.space_id)) return null;
    if (retry) await client.query('update task set dedup_key = $2 where id = $1', [retry.id, dedup]);
  } else if (!requester && !options.input?.feedback_ids?.length) {
    const { rows: [latest] } = await client.query<{ cooling: boolean }>(`
      select cooldown_until is not null and page_revs = $4::int[] as cooling
      from task where tenant_id = $1 and space_id = $2 and dedup_key = $3
      order by created_at desc, id desc limit 1`, [tenantId, first.space_id, dedup, revs]);
    if (latest?.cooling) return null;
  }
  if (retry) {
    await requeueTask(client, retry.id, revs);
    return retry.id;
  }
  if (options.tagEvidence) {
    const evidence = mergeTagEvidence(options.tagEvidence);
    if (!evidence) return null;
    input = { ...input, evidence };
  }
  const { rows: [task] } = await client.query<{ id: string }>(`
    insert into task (tenant_id, kind, space_id, page_ids, page_revs, input,
      principal_id, dedup_key)
    values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
  [tenantId, kind, first.space_id, pageIds, revs, input, principalId, dedup]);
  return task.id;
}

type PageVersion = { id: string; rev: number };

export function organizeKey(mode: OrganizeMode, pageId: string, versions: PageVersion[]) {
  const pages = versions.map(({ id, rev }) => `${id}@${rev}`).join(',');
  return `organize:${mode}:${mode === 'refresh' ? `${pageId}:` : ''}${pages}`;
}

// The key names page revisions. A settled answer, or three attempts without one, waits for a new revision.
// An arrangement that gave way to other work does not count.
async function exhausted(client: PoolClient, key: string, spaceId: string, exceptId: string | null = null) {
  const { rows: [prior] } = await client.query<{ done: boolean }>(`
    select coalesce(bool_or(t.cooldown_until is not null), false) or count(*) filter (where t.state = 'failed'
        or t.result ? 'duplicates'
        or exists (select from draft d where d.task_id = t.id and d.decision->>'reason' = 'ai_failed')) >= $3 as done
    from task t where t.space_id = $1 and t.dedup_key = $2 and t.id is distinct from $4`,
  [spaceId, key, attemptLimit, exceptId]);
  return prior.done;
}

// Details can change again while a refresh waits. It answers for the revisions it reads, not those it was queued for.
export async function claimOverviewVersions(client: PoolClient, task: Task) {
  const [overviewId] = task.page_ids;
  const versions = await staleDetails(client, overviewId);
  if (!versions.length) return false;
  const key = organizeKey('refresh', overviewId, versions);
  if (key === task.dedup_key) return true;
  if (await exhausted(client, key, task.space_id, task.id)) return false;
  await client.query('update task set dedup_key = $2 where id = $1', [task.id, key]);
  return true;
}

async function staleDetails(client: PoolClient, overviewId: string) {
  return (await client.query<PageVersion>(`
    select p.id, p.rev from page p where p.overview_id = $1 and ${staleDetail('p')} order by p.id`, [overviewId])).rows;
}

// Accepts an overview or one of its details. A task or draft that holds the overview picks up the change when it ends.
export async function enqueueOverviewRefresh(client: PoolClient, tenantId: string, pageId: string) {
  const { rows: [overview] } = await client.query<{ id: string }>(`
    select o.id from page page join page o on o.id = coalesce(page.overview_id, page.id)
    where page.id = $1 and exists (select from page p where p.overview_id = o.id and ${staleDetail('p')})`, [pageId]);
  return overview ? enqueueTask(client, {
    tenantId, kind: 'organize', pageIds: [overview.id], input: { mode: 'refresh' }
  }) : null;
}

const claim = `id = $1 and generation = $2 and state = 'running' and lease_until > clock_timestamp()`;
export class TaskLeaseLost extends Error {}
const rerun = "kind = 'refresh_tags' and input @> '{\"rerun\":true}'::jsonb";

async function failTaskRun(client: PoolClient, taskId: string, error: string) {
  await client.query(`
    with finished as (
      update agent_run r set status = 'failed', error = $2, finished_at = now(), lease_until = null
      from conversation c where c.task_id = $1 and r.conversation_id = c.id and r.status = 'running'
      returning c.id
    )
    update conversation c set updated_at = now() from finished f where c.id = f.id`, [taskId, error]);
}

export async function claimTask(db: Database) {
  return db.tx(async client => {
    const { rows: [task] } = await client.query<Task>(`
      select * from task where ${readyTasks}
      order by run_after, created_at, id limit 1 for update skip locked`);
    if (!task) return null;
    if (task.state === 'running' && task.kind !== 'refresh_tags') await failTaskRun(client, task.id, 'interrupted');
    if (task.attempts >= attemptLimit) {
      await finishTaskRow(client, task.id, 'failed', { error: 'lease_expired' });
      return { task, expired: true };
    }
    const { rows: [claimed] } = await client.query<Task>(`
      update task set state = 'running', attempts = attempts + 1, generation = generation + 1,
        lease_until = clock_timestamp() + ${lease} where id = $1 returning *`, [task.id]);
    return { task: claimed, expired: false };
  });
}


export async function renewTask(db: Database, task: Task) {
  return !!(await db.one(`
    update task set lease_until = clock_timestamp() + ${lease}
    where ${claim} returning id`, [task.id, task.generation]));
}

export async function lockClaim(client: PoolClient, task: Task) {
  return !!(await client.query(`select id from task where ${claim} for update`, [task.id, task.generation])).rowCount;
}

// A bare ID is used only by expiry recovery, which already owns the locked row.
export async function finishTaskRow(client: PoolClient, task: Task | string, state: 'done' | 'failed',
  result: TaskResult | null, cooldown = false) {
  const id = typeof task === 'string' ? task : task.id;
  const generation = typeof task === 'string' ? null : task.generation;
  const saved = await client.query(`
    update task set state = case when ${rerun} then 'queued' else $2 end,
      attempts = case when ${rerun} then 0 else attempts end,
      input = input - 'rerun', run_after = now(), lease_until = null,
      result = case when ${rerun} then null else $3::jsonb end,
      cooldown_until = case when $4 and not (${rerun}) then now() + interval '7 days' else null end
    where id = $1 and ($5::int is null
      or (state = 'running' and generation = $5 and lease_until > clock_timestamp()))`,
  [id, state, result, cooldown, generation]);
  if (!saved.rowCount) throw new TaskLeaseLost();
}

export function logTaskError(event: 'task_execution_error' | 'scan_failed', error: unknown) {
  const name = error instanceof Error ? error.constructor.name : 'NonError';
  log.error(event, {
    error_class: /^[A-Za-z_$][\w$]{0,63}$/.test(name) ? name : 'Error',
    ...sqlstate(error)
  });
}

export async function failTaskInternally(db: Database, task: Task) {
  await db.tx(async client => {
    const failed = await client.query(`
      update task set state = 'failed', result = '{"error":"internal_error"}'::jsonb,
        input = input - 'rerun', lease_until = null, cooldown_until = null
      where ${claim} and not (${expiredTaskRun})`, [task.id, task.generation]);
    if (failed.rowCount && task.kind !== 'refresh_tags') await failTaskRun(client, task.id, 'internal_error');
  });
}

export async function rescheduleTask(client: PoolClient, task: Task, retryAfter: number) {
  const delay = Math.max(60 * 2 ** (task.attempts - 1), retryAfter);
  const saved = await client.query(`
    update task set state = 'queued', lease_until = null, run_after = now() + $3 * interval '1 second'
    where ${claim}`, [task.id, task.generation, delay]);
  if (!saved.rowCount) throw new TaskLeaseLost();
}

export async function requeueTask(client: PoolClient, taskId: string, revs?: number[]) {
  await client.query(`
    update task t set state = 'queued', page_revs = coalesce($2::int[], array(
        select p.rev from unnest(t.page_ids) with ordinality as entry(id, ordinal)
        left join page p on p.id = entry.id and p.space_id = t.space_id order by entry.ordinal
      )), attempts = 0, run_after = now(), result = null, cooldown_until = null, lease_until = null,
      input = case when t.kind = 'refresh_tags' and t.page_revs <> $2::int[]
        then ${clearTagCandidates} else input end
    where t.id = $1 and t.state <> 'running'
      and ($2::int[] is not null or not (
        t.kind = 'correct' and t.input ? 'feedback_ids' and not (t.input ? 'instruction')
      ))`, [taskId, revs ?? null]);
}

export async function setDraftTaskCooldown(client: PoolClient, taskId: string, cooldown: boolean) {
  await client.query(`
    update task set cooldown_until = case when $2 then now() + interval '7 days' end where id = $1`, [taskId, cooldown]);
}

const createInput = z.object({
  kind: taskKind.exclude(['organize']), page_ids: z.array(uuid), return_id: z.boolean().optional(),
  instruction: z.string().trim().min(1).refine(value =>
    value.isWellFormed() && !value.includes('\u0000') && Array.from(value).length <= 2000).optional()
});
const listInput = listPagination.extend({
  rows: z.number().int().min(1).max(100).default(20),
  id: uuid.optional(), state: z.union([taskState, z.array(taskState).min(1).max(taskState.options.length)]).optional(), kind: taskKind.optional()
});
const taskDisplay = (readable: '$1' | '$2') => `select t.id, t.kind, t.state, ${spaceName} as space, t.attempts,
  c.id as conversation_id,
  t.result,
  (select count(*)::int from draft d where d.task_id = t.id and d.space_id = t.space_id) as draft_count,
  (t.state in ('queued', 'failed') or
    (t.state = 'running' and coalesce(t.lease_until <= clock_timestamp(), false))) as can_dismiss,
  t.state in ('failed', 'dismissed') as can_retry,
  jsonb_strip_nulls(jsonb_build_object('instruction', t.input->'instruction', 'mode', t.input->'mode')) as input,
  case when d.id is not null then jsonb_strip_nulls(jsonb_build_object('id', d.id, 'state', d.state,
    'reason', case when d.state = 'rejected' then
      case when ${visibleReviewContext('d.decision', readable)} then d.decision->>'reason'
        else 'review_context_not_visible' end end,
    'page', case when published.id is not null
      then jsonb_build_object('id', published.id, 'title', published.title) end)) end as draft,
  coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title) order by entry.ordinal)
    from unnest(t.page_ids) with ordinality entry(id, ordinal)
    join page p on p.id = entry.id and p.space_id = t.space_id), '[]'::jsonb) as pages,
  t.created_at
  from task t join space s on s.id = t.space_id
  left join conversation c on c.task_id = t.id and c.tenant_id = t.tenant_id
  left join lateral (
    select id, state, decision, space_id from draft
    where task_id = t.id and space_id = t.space_id and t.state = 'done'
      and t.result is null
    order by created_at desc, id desc limit 1
  ) d on true
  left join page published on published.id::text = d.decision->>'page_id' and published.space_id = d.space_id`;

async function taskItem(client: PoolClient, id: string, rights: Access) {
  const { rows: [item] } = await client.query(`${taskDisplay('$2')} where t.id = $1 and t.space_id = any($2::uuid[])`,
    [id, rights.read_space_ids]);
  return item ?? notFound();
}

export async function listTasks({ db, actor }: Context, raw: unknown) {
  requireUser(actor);
  const { id, state, kind, page, rows } = parse(listInput, raw);
  const rights = await access(db, actor);
  const states = typeof state === 'string' ? [state] : state ?? null;
  const filter = `t.space_id = any($1::uuid[]) and ($2::text[] is null or t.state = any($2))
    and ($3::text is null or t.kind = $3) and ($4::uuid is null or t.id = $4)`;
  const params = [rights.read_space_ids, states, kind ?? null, id ?? null];
  const [items, total] = await Promise.all([
    db.query(`${taskDisplay('$1')} where ${filter} order by t.created_at desc, t.id desc limit $5 offset $6`,
      [...params, rows, (page - 1) * rows]),
    db.one<{ count: number }>(`select count(*)::int as count from task t where ${filter}`, params)
  ]);
  return { items, total: total!.count };
}

export async function createTask({ db, actor }: Context, raw: unknown) {
  requireUser(actor);
  const input = parse(createInput, raw);
  if (input.kind !== 'correct' && input.instruction !== undefined) {
    throw new ApiError('invalid_input', 'Only correction tasks accept an instruction',
      [{ field: 'instruction', reason: 'unsupported' }]);
  }
  return db.tx(async client => {
    const rights = await access(client, actor);
    let taskInput: TaskInput = { instruction: input.instruction };
    if (input.kind === 'correct' && input.instruction === undefined) {
      // Without an instruction, correct from the quality feedback on the page's current revision.
      const { rows: [page] } = await client.query<{ feedback_ids: string[] }>(`
        select array(
          select f.id::text from feedback f where f.page_id = p.id and f.rev = p.rev
            and f.type in ${qualityTypes} and btrim(f.note, ${queryWhitespace}) <> ''
          order by f.created_at desc, f.id desc limit ${correctionFeedbackLimit}
        ) as feedback_ids
        from page p where p.id = $1 and p.space_id = any($2::uuid[])`,
      [input.page_ids[0], rights.read_space_ids]);
      if (page && !page.feedback_ids.length) {
        throw new ApiError('invalid_input', 'Correction tasks require an instruction or page feedback',
          [{ field: 'instruction', reason: 'required' }]);
      }
      taskInput = { feedback_ids: page?.feedback_ids ?? [] };
    }
    const id = await enqueueTask(client, {
      tenantId: actor.tenant_id, kind: input.kind, pageIds: input.page_ids,
      input: taskInput, requester: rights, principalId: actor.id
    });
    if (!id) notFound();
    return input.return_id ? { id } : emptyResult;
  });
}

export async function changeTask({ db, actor }: Context, raw: unknown, action: 'retry' | 'dismiss') {
  requireUser(actor);
  const { id } = parse(idInput, raw);
  return db.tx(async client => {
    const rights = await access(client, actor);
    const { rows: [initial] } = await client.query<{ space_id: string }>(
      'select space_id from task where id = $1 and tenant_id = $2', [id, actor.tenant_id]);
    if (!initial) notFound();
    writableSpace(rights, initial.space_id);
    // Publishing holds the task before it takes the space lock, so wait for it before holding the space.
    await lockReviewWrites(client);
    await lockTaskSpace(client, initial.space_id);
    const { rows: [task] } = await client.query<Task & { expired: boolean }>(`
      select *, lease_until <= clock_timestamp() as expired from task where id = $1 for update`, [id]);
    const invalid = new ApiError('task_state_invalid', 'Invalid task state for this action');
    if (action === 'retry') {
      if (task.state !== 'failed' && task.state !== 'dismissed') throw invalid;
      await enqueueTask(client, {
        tenantId: actor.tenant_id, kind: task.kind, pageIds: task.page_ids,
        requester: rights, principalId: task.principal_id, retry: task,
        ...(task.kind === 'organize' && { input: task.input }),
        // Feedback-driven corrections belong to one revision; a retry must not take a later revision's quota.
        ...(task.kind === 'correct' && task.input.auto && { expectedRev: task.page_revs[0] })
      });
    } else {
      if (!(task.state === 'queued' || task.state === 'failed' || (task.state === 'running' && task.expired))) {
        throw invalid;
      }
      if (task.state === 'running' && task.kind !== 'refresh_tags') await failTaskRun(client, task.id, 'interrupted');
      await client.query(`
        update task set state = 'dismissed', generation = generation + 1, lease_until = null,
          input = input - 'rerun' where id = $1`, [id]);
    }
    return taskItem(client, id, rights);
  });
}
