import type { PoolClient } from 'pg';
import { feedbackAttribution, qualityTypes, queryWhitespace, searchQuery, tagLimit, visibleReviewContext } from '../shared/index.ts';
import { access } from '../access/index.ts';
import { scanConsolidation } from './consolidate-scan.ts';
import { lockReviewWrites } from '../shared/index.ts';
import type { Database } from '../shared/index.ts';
import { recordModelUsage } from '../ai/index.ts';
import { jobs } from '../shared/index.ts';
import { metrics } from '../shared/index.ts';
import type { ModelUsage } from '../ai/index.ts';
import type { Page } from '../memory/index.ts';
import { builtinProfile, curatorTools, loadCurator, loadOrganizer, loadEmbedding, loadTagger,
  RunBudget, RunBudgetError, runBudgetReasons } from '../ai/index.ts';
import { positiveInteger } from '../shared/index.ts';
import type { ReviewFailure } from '../ai/index.ts';
import { BuiltinInterrupted, builtinRunTimeMs, pageManifestColumns, startBuiltinRun, tagVocabulary, writeTags } from '../memory/index.ts';
import {
  claimOverviewVersions, claimTask, enqueueTask, failTaskInternally, finishTaskRow, lockClaim, logTaskError, renewTask, rescheduleTask, taskPrincipal, TaskLeaseLost
} from '../tasks/index.ts';
import type { Task } from '../tasks/index.ts';
import { arrange, materialInput, readMaterial } from './organize.ts';
import type { Arrangement, ArrangeOutcome } from './organize.ts';

export const taskIntervalMs = 30_000;
const renewMs = 120_000;
const retryable = new Set(['ai_timeout', 'ai_call_failed', 'ai_rate_limited', 'ai_provider_error']);
const runBudgetFailure = new Set<string>(runBudgetReasons);

type Snapshot = Pick<Page, 'id' | 'kind' | 'title' | 'rev' | 'status' | 'updated_at' | 'tags'> & {
  chars: number;
  headings: string[];
  body: string | null;
  tags_locked: boolean;
  is_overview: boolean;
};
type Feedback = { id: string; note: string };
type ModelOutput = { tags: string[] } | { title: string; body: string; tags: string[]; reason: string }
  | { no_change: true; reason: string } | { retire: true; reason: string } | ArrangeOutcome;

const noChange = (reason: string) => ({ no_change: true as const, reason });

async function readTaskPages(client: PoolClient, task: Task) {
  const { rows } = await client.query<Snapshot>(`
    select ${pageManifestColumns}, p.kind, p.status, p.tags_locked,
      case when $3 then p.body end as body
    from page p where p.space_id = $1 and p.id = any($2::uuid[]) order by p.id for update`,
  [task.space_id, task.page_ids, task.kind === 'refresh_tags']);
  return rows;
}

// A refresh rewrites single lines of an overview, so an edit to other lines does not invalidate it.
const ignoresRevision = (task: Task) => task.kind === 'refresh_tags' || task.input.mode === 'refresh';

function matches(task: Task, pages: Snapshot[], revs?: number[]) {
  const pinned = pages[0]?.kind === 'rule';
  return pages.length === task.page_ids.length && pages.every((page, index) =>
    page.status === 'active' && (task.kind !== 'consolidate' || (!page.is_overview && (page.kind === 'rule') === pinned))
      && (!revs || page.rev === revs[index]));
}

async function chooseTarget(client: PoolClient, task: Task) {
  const { rows: [{ from, to }] } = await client.query<{ from: Date; to: Date }>(`
    select date_trunc('day', now(), 'UTC') - 29 * interval '24 hours' as from,
      public.time_bucket('1 hour', now()) + interval '1 hour' as to`);
  const recalls = await metrics.series(client, { name: 'page_recalls', from, to, bucket: 'day',
    labels: task.page_ids.map(page_id => ({ tenant_id: task.tenant_id, page_id })) });
  const totals = new Map<string, number>();
  for (const row of recalls) totals.set(row.labels.page_id, (totals.get(row.labels.page_id) ?? 0) + row.value);
  const { rows: [target] } = await client.query<{ id: string }>(`
    with helpful as (
      select f.page_id, count(distinct f.session_key) as sessions
      from feedback f where f.page_id = any($1::uuid[]) and f.type = 'helpful'
        and f.created_at >= $3 and f.created_at <= now()
        and exists (
          select from log_access r where r.tenant_id = $4 and ${feedbackAttribution} and ${searchQuery}
            and r.time >= $3::timestamptz - interval '168 hours'
            and r.fields->'returned' @> jsonb_build_array(jsonb_build_object('id', f.page_id, 'rev', f.rev))
        )
      group by f.page_id
    )
    select p.id from page p left join helpful h on h.page_id = p.id where p.id = any($1::uuid[])
    order by coalesce(h.sessions, 0) desc, coalesce(($2::jsonb->>p.id::text)::float8, 0) desc,
      char_length(p.body) desc, p.created_at, p.id limit 1`,
  [task.page_ids, Object.fromEntries(totals), from, task.tenant_id]);
  return target.id;
}

async function previousRejection(client: PoolClient, task: Task, readable: string[]) {
  const { rows: [latest] } = await client.query<{ reason: string | null }>(`
    select case when d.state = 'rejected' then
      case when ${visibleReviewContext('d.decision', '$5')} then d.decision->>'reason'
        else 'review_context_not_visible' end end as reason
    from task prior join draft d on d.task_id = prior.id
    where prior.tenant_id = $1 and prior.space_id = $2 and prior.dedup_key = $3 and prior.id <> $4
    order by d.created_at desc, d.id desc limit 1`,
  [task.tenant_id, task.space_id, task.dedup_key, task.id, readable]);
  return latest?.reason ?? undefined;
}

async function prepareTask(db: Database, task: Task, budget?: RunBudget) {
  return db.tx(async client => {
    await lockReviewWrites(client);
    if (!await lockClaim(client, task)) return;
    const pages = await readTaskPages(client, task);
    const readable = matches(task, pages, ignoresRevision(task) ? undefined : task.page_revs);
    const target = readable && task.kind === 'consolidate' ? await chooseTarget(client, task) : pages[0]?.id;
    const rights = await access(client, taskPrincipal(task));
    budget?.checkActive();
    if (!rights.write_space_ids.includes(task.space_id)) {
      await finishTaskRow(client, task, 'failed', { error: 'principal_unauthorized' });
      return;
    }
    const due = readable && (task.input.mode !== 'refresh' || await claimOverviewVersions(client, task));
    const material = due && task.kind === 'organize' ? await readMaterial(client, task) : undefined;
    if (!readable || !target || (task.kind === 'organize' && !material)) {
      await finishTaskRow(client, task, 'done', noChange('stale'));
      return;
    }
    const feedback = task.kind === 'correct' && task.input.feedback_ids?.length
      ? (await client.query<Feedback>(`
        select id, note from feedback where id = any($1::uuid[]) and page_id = $2 and rev = $3
          and type in ${qualityTypes} and btrim(note, ${queryWhitespace}) <> ''
        order by created_at, id`, [task.input.feedback_ids, target, task.page_revs[0]])).rows
      : [];
    if (task.kind === 'correct' && !task.input.instruction && !feedback.length) {
      await finishTaskRow(client, task, 'done', noChange('no_feedback'));
      return;
    }
    const previous_rejection = task.kind === 'consolidate' ? await previousRejection(client, task, rights.read_space_ids) : undefined;
    if (await lockClaim(client, task)) return { pages, target, feedback, previous_rejection, material };
  });
}

type TaskSnapshot = NonNullable<Awaited<ReturnType<typeof prepareTask>>>;
type CuratorRun = Awaited<ReturnType<typeof startBuiltinRun>>;

async function applyTask(db: Database, task: Task, snapshot: TaskSnapshot | undefined,
  outcome: ModelOutput, signal: AbortSignal, budget?: RunBudget, run?: CuratorRun) {
  await db.tx(async client => {
    await lockReviewWrites(client);
    if (!await lockClaim(client, task)) return;
    const error = 'error' in outcome ? outcome.error : null;
    signal.throwIfAborted();
    if (error !== 'run_deadline') budget?.checkActive();
    if (error && runBudgetFailure.has(error)) {
      await finishTaskRow(client, task, 'failed', { error });
    } else {
      await publishTask(client, task, snapshot!, outcome);
    }
    if (run) await run.finish(client, error);
    else if (error !== 'run_deadline') budget?.checkActive();
    signal.throwIfAborted();
  });
}

async function publishTask(client: PoolClient, task: Task, snapshot: TaskSnapshot, outcome: ModelOutput) {
  const rights = await access(client, taskPrincipal(task));
  if (!rights.write_space_ids.includes(task.space_id)) {
    await finishTaskRow(client, task, 'failed', { error: 'principal_unauthorized' });
    return;
  }
  const pages = await readTaskPages(client, task);
  if (!matches(task, pages, task.input.mode === 'refresh' ? undefined : snapshot.pages.map(page => page.rev))) {
    await finishTaskRow(client, task, 'done', noChange('stale'));
    return;
  }
  if ('error' in outcome) {
    if (retryable.has(outcome.error) && task.attempts < 3) {
      await rescheduleTask(client, task, outcome.retryAfterSeconds ?? 0);
    } else {
      await finishTaskRow(client, task, 'failed', { error: outcome.error });
    }
    return;
  }
  if ('no_change' in outcome) {
    await finishTaskRow(client, task, 'done', outcome, true);
    return;
  }
  if (task.kind === 'refresh_tags' && 'tags' in outcome) {
    const { tags, tags_locked } = snapshot.pages[0];
    const saved = await writeTags(client, pages[0].id, outcome.tags,
      { reason: `task:${task.id}`, principal_type: 'user', principal_id: task.principal_id, channel: 'curate' }, { tags, tags_locked });
    await finishTaskRow(client, task, 'done', saved ? { tags: saved.tags } : noChange('tags_conflict'));
    return;
  }
  if ('duplicates' in outcome) {
    // Not settled: when the merge fails for a technical reason, a later scan may ask again, up to the attempt limit.
    await finishTaskRow(client, task, 'done', { duplicates: outcome.duplicates.length });
    for (const pageIds of outcome.duplicates) {
      await enqueueTask(client, { tenantId: task.tenant_id, principalId: task.principal_id, kind: 'consolidate', pageIds });
    }
    return;
  }
  if ('plan' in outcome) {
    await insertArrangement(client, task, outcome);
    await finishTaskRow(client, task, 'done', null);
    return;
  }
  const retire = 'retire' in outcome;
  if (!retire && !('body' in outcome)) throw new Error('Task response did not include draft content');
  const target = pages.find(page => page.id === snapshot.target)!;
  const { reason } = outcome;
  const kind = target.kind === 'rule' ? 'rule'
    : task.kind === 'consolidate' ? 'knowledge' : target.kind === 'fragment' ? undefined : target.kind;
  const evidence = [
    ...pages.map(page => ({ locator: `page:${page.id}` })),
    ...snapshot.feedback.map(({ id, note }) => ({ locator: `feedback:${id}`, snippet: note })),
    { locator: `task:${task.id}`, snippet: reason }
  ];
  const absorbed = task.kind === 'consolidate'
    ? pages.filter(page => page.id !== target.id).map(page => ({ page_id: page.id, base_rev: page.rev }))
    : null;
  await client.query(`
    insert into draft (op, space_id, target_page_id, base_rev, proposed, evidence, principal_type, principal_id,
      source_type, absorbed, task_id, channel)
    values ($1, $2, $3, $4, $5, $6::jsonb, 'user', $7, 'agent_inference', $8::jsonb, $9, 'curate')`,
  [retire ? 'delete' : task.kind === 'consolidate' ? 'consolidate' : 'update', task.space_id, target.id, target.rev,
    retire ? { reason } : { kind, title: outcome.title, body: outcome.body, tags: outcome.tags },
    JSON.stringify(evidence), task.principal_id, absorbed === null ? null : JSON.stringify(absorbed), task.id]);
  await finishTaskRow(client, task, 'done', null);
}

async function insertArrangement(client: PoolClient, task: Task, { plan, target, title, kind, reason }: Arrangement) {
  const pageIds = new Set([...task.page_ids, ...(target ? [target.id] : []),
    ...('entries' in plan ? plan.entries.map(entry => entry.page_id) : [])]);
  await client.query(`
    insert into draft (op, space_id, target_page_id, base_rev, proposed, evidence, principal_type, principal_id,
      source_type, organize, task_id, channel)
    values ('organize', $1, $2, $3, $4, $5::jsonb, 'user', $6, 'agent_inference', $7, $8, 'curate')`,
  [task.space_id, target?.id ?? null, target?.rev ?? null, { kind, title },
    JSON.stringify([...[...pageIds].map(id => ({ locator: `page:${id}` })), { locator: `task:${task.id}`, snippet: reason }]),
    task.principal_id, plan, task.id]);
}

export async function executeTask(db: Database, task: Task, signal: AbortSignal,
  trackUsage?: (call: ModelUsage) => Promise<void>) {
  try {
    await runClaim(db, task, signal, trackUsage);
  } catch (error) {
    // A claim lost during output writes rolls back the entire publishing transaction.
    if (!(error instanceof TaskLeaseLost || error instanceof BuiltinInterrupted)) throw error;
  }
}

async function runClaim(db: Database, task: Task, signal: AbortSignal,
  trackUsage?: (call: ModelUsage) => Promise<void>) {
  const deadline = Date.now() + builtinRunTimeMs;
  const kind = task.kind;
  const profile = kind === 'refresh_tags' ? null : await builtinProfile(db, task.tenant_id, 'curator');
  const lost = new AbortController();
  const modelSignal = AbortSignal.any([signal, lost.signal]);
  const budget = profile ? new RunBudget(deadline, profile.max_requests, modelSignal) : undefined;
  let renewal: Promise<void> | undefined;
  let renewalFailure: { error: unknown } | undefined;
  let timer: NodeJS.Timeout | undefined;
  let run: CuratorRun | undefined;
  let stopHeartbeat: (() => void) | undefined;
  let snapshot: TaskSnapshot | undefined;
  try {
    const organizer = kind === 'organize' && profile ? await loadOrganizer(profile) : undefined;
    const model = kind === 'refresh_tags' ? await loadTagger(db, task.tenant_id, 'task')
      : organizer ?? (profile && kind !== 'organize' ? await loadCurator(kind, profile) : { unavailable: 'ai_not_configured' } as const);
    const tag_vocabulary = await tagVocabulary(db, task.space_id);
    if (signal.aborted) return;
    snapshot = await prepareTask(db, task, budget);
    if (!snapshot || signal.aborted) return;
    if ('unavailable' in model) {
      await applyTask(db, task, snapshot, { error: model.unavailable }, modelSignal, budget);
      return;
    }
    timer = setInterval(() => {
      if (renewal) return;
      renewal = renewTask(db, task).then(active => {
        if (!active) lost.abort();
      }, error => {
        renewalFailure = { error };
        lost.abort();
      }).finally(() => { renewal = undefined; });
    }, renewMs).unref();
    let output: ModelOutput;
    const [{ id, kind: pageKind, title, body, rev, tags, tags_locked }] = snapshot.pages;
    if ('tag' in model) {
      const evidence = task.page_revs[0] === rev ? task.input.evidence : undefined;
      const remove = tags_locked ? [] : evidence?.remove.filter(term => tags.includes(term));
      const lowerTags = tags.map(tag => tag.toLowerCase());
      const add = tags_locked && tags.length >= tagLimit ? []
        : evidence?.add.filter(term => !lowerTags.includes(term.toLowerCase()));
      const context = { id, kind: pageKind, title, body, tags, tags_locked, tag_vocabulary,
        ...(evidence && (remove?.length || add?.length) && { evidence: { remove, add } }) };
      output = await model.tag(context, modelSignal, trackUsage);
    } else {
      if (kind === 'refresh_tags' || !budget) throw new Error('Curator profile missing');
      const pages = snapshot.pages.map(({ id, title, rev, chars, headings, tags, updated_at }) =>
        ({ id, title, rev, chars, headings, tags, updated_at }));
      const targetId = snapshot.target;
      const target = pages.find(page => page.id === targetId)!;
      const { material } = snapshot;
      const context = material ? { mode: material.mode, ...materialInput(material) } : kind === 'consolidate'
        ? { target_page_id: targetId, pages, previous_rejection: snapshot.previous_rejection }
        : { page: target, instruction: task.input.instruction, feedback: snapshot.feedback };
      const embedding = await loadEmbedding(db, task.tenant_id);
      const active = await db.tx(async tx => {
        if (modelSignal.aborted || !await lockClaim(tx, task)) return;
        const { rows: [principal] } = await tx.query<{ username: string }>(
          'select username from app_user where id = $1', [task.principal_id]);
        return startBuiltinRun(db, tx, {
          actor: { ...taskPrincipal(task), name: principal.username },
          owner: { column: 'task_id', id: task.id },
          title: target.title,
          ai: model, embedding, runBudget: budget, channel: 'curate',
          input: { ...context, ...(!material && { tag_vocabulary }), stage: kind }
        });
      });
      if (!active) return;
      run = active;
      stopHeartbeat = active.startHeartbeat();
      if (kind === 'organize') {
        if (!material || !organizer || 'unavailable' in organizer) throw new Error('Organize material missing');
        output = await arrange(active, organizer, material);
      } else if ('prompt' in model) {
        const end = curatorTools[kind];
        const result = await active.stage(kind, model.prompt, {
          spec: end.spec,
          async parse(call) {
            const data = end.parse(call);
            if ('no_change' in data || 'retire' in data) return data;
            const body = await active.submissionBody(data);
            return { tags: data.tags, reason: data.reason, title: data.title ?? target.title, body };
          }
        });
        output = 'error' in result ? result : result.data;
      } else {
        throw new Error('Curator prompt missing');
      }
    }
    clearInterval(timer);
    await renewal;
    if (!modelSignal.aborted) await applyTask(db, task, snapshot, output, modelSignal, budget, run);
  } catch (error) {
    if (modelSignal.aborted) return;
    if (!(error instanceof RunBudgetError)) throw error;
    await applyTask(db, task, snapshot, { error: error.code }, modelSignal, budget, run);
  } finally {
    clearInterval(timer);
    stopHeartbeat?.();
    budget?.close();
    await renewal;
    if (renewalFailure) throw renewalFailure.error;
  }
}

export async function runTaskBatch(db: Database, env: NodeJS.ProcessEnv, signal: AbortSignal, now = new Date()) {
  const runs = new Map<string, { error: string | null }>();
  function job(tenant: string) {
    const existing = runs.get(tenant);
    if (existing) return existing;
    const run = { error: null };
    runs.set(tenant, run);
    return run;
  }
  try {
    await scanConsolidation(db, env, now, async tenant => { job(tenant).error = 'scan_failed'; }, signal);
    const size = positiveInteger(env.TASK_BATCH_SIZE, 5);
    for (let index = 0; index < size && !signal.aborted; index++) {
      const claimed = await claimTask(db);
      if (!claimed) break;
      const { task, expired } = claimed;
      const run = job(task.tenant_id);
      try {
        if (!expired) await executeTask(db, task, signal, call =>
          recordModelUsage(db, task.tenant_id, call));
      } catch (error) {
        run.error ??= 'task_batch_error';
        logTaskError('task_execution_error', error);
        await failTaskInternally(db, task);
      }
    }
    return [...runs.values()].find(run => run.error)?.error ?? null;
  } catch (error) {
    for (const run of runs.values()) run.error ??= 'task_batch_error';
    throw error;
  } finally {
    await Promise.all([...runs].map(([tenantId, run]) =>
      jobs.record(db, tenantId, 'task', signal.aborted ? 'cancelled' : run.error ? 'failed' : 'succeeded', now, run.error)));
  }
}
