import { retrievalStatus } from '../memory/index.ts';
import { loadEmbedding } from '../ai/index.ts';
import type { Embedding } from '../ai/index.ts';
import type { Access } from '../access/index.ts';
import { access } from '../access/index.ts';
import { requireUser } from '../access/index.ts';
import type { Actor } from '../access/index.ts';
import type { Database } from '../shared/index.ts';
import type { Context } from '../access/index.ts';
import { configurationReviewErrors, getModelSecretKey } from '../ai/index.ts';
import type { PoolClient } from 'pg';
import { accessLogOwner, accessLogOwnerJoins } from '../shared/index.ts';
import { jobs, workerFailureLimit } from '../shared/index.ts';
import { cleanBoard } from '../board/index.ts';
import { baselineMigration, metrics, retention } from '../shared/index.ts';
import type { StatusInput } from './inputs.ts';
import { usageSection, workerSeries } from './job-series.ts';
import { addDays, bucketWidth, dayString, observed, periods, statusRange } from './status-range.ts';
import type { Period, Range } from './status-range.ts';
import { draftOpen, indexFailed, needsReview, qualityTypes, readyTasks, taskOpen } from '../shared/index.ts';

const utcDay = (date: Date) => new Date(dayString(date) + 'T00:00:00Z');
const zeroHitLimit = 100;
const coldPageDays = 30;

const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;

type Scope = { now: Date; accessSince: Date; taskLaunchDay: string };
type DraftCounts = {
  pending: number; processing: number; queued_human: number; oldest_wait_minutes: number | null;
};
type StatusCounts = DraftCounts & {
  failed_tasks: number; ready_tasks: number; configuration_pauses: number;
};

function byTime<T extends { t: Date }>(items: T[]) {
  return new Map(items.map(item => [item.t.toISOString(), item]));
}

function byDay<T extends { day: string }>(items: T[]) {
  return new Map(items.map(item => [item.day, item]));
}

async function statusCounts(db: Database, rights: Access, now: Date) {
  return (await db.one<StatusCounts>(`
    with counts as (
      select count(*) filter (where ${draftOpen})::int as pending, count(*) filter (where state = 'pending')::int as processing,
        count(*) filter (where state = 'queued_human')::int as queued_human,
        count(*) filter (where state = 'pending' and review_error = any($3::text[]))::int as configuration_pauses,
        floor(extract(epoch from ($4::timestamptz - min(created_at) filter (where ${draftOpen}))) / 60)::int as oldest_wait_minutes
      from draft where space_id = any($1::uuid[]) and ${draftOpen}
    )
    select counts.*,
      (select count(*)::int from task where space_id = any($1::uuid[]) and state = 'failed') as failed_tasks,
      (select count(*)::int from task where tenant_id = $2 and ${readyTasks}) as ready_tasks
    from counts`, [rights.read_space_ids, rights.tenant_id, configurationReviewErrors, now]))!;
}

// Only conditions that need someone to act; each notice carries what the console needs to point at the fix.
export type Notice =
  | { type: 'embedding_not_configured' | 'automation_user_missing' | 'model_secret_key_missing' }
  | { type: 'worker_failing'; worker: string; failures: number; error: string | null }
  | { type: 'worker_stalled'; worker: string }
  | { type: 'drafts_configuration_paused' | 'drafts_queued_human'
      | 'tasks_failed' | 'pages_index_failed' | 'pages_needs_review'; count: number };

async function statusNotices(db: Database, rights: Access, base: StatusCounts, workers: ReturnType<typeof jobs.health>,
  embeddingConfigured: boolean, indexFailedPages: number): Promise<Notice[]> {
  const attention = await db.one<{ needs_review: number; automation_user: boolean }>(`
    select (select count(*)::int from page p
        where p.status = 'active' and p.space_id = any($1::uuid[]) and ${needsReview}) as needs_review,
      (select automation_user_id is not null from tenant where id = $2) as automation_user`,
  [rights.read_space_ids, rights.tenant_id]);
  const failing = workers.filter(worker => worker.consecutive_failures >= workerFailureLimit);
  const counted = (type: Extract<Notice, { count: number }>['type'], count: number): Notice[] =>
    count ? [{ type, count }] : [];
  return [
    ...(getModelSecretKey() ? [] : [{ type: 'model_secret_key_missing' } as const]),
    ...(embeddingConfigured ? [] : [{ type: 'embedding_not_configured' } as const]),
    ...failing.map(worker => ({ type: 'worker_failing' as const, worker: worker.name,
      failures: worker.consecutive_failures, error: worker.last_error })),
    ...workers.filter(worker => !worker.healthy && !failing.includes(worker))
      .map(worker => ({ type: 'worker_stalled' as const, worker: worker.name })),
    ...counted('drafts_configuration_paused', base.configuration_pauses),
    ...counted('drafts_queued_human', base.queued_human),
    ...counted('tasks_failed', base.failed_tasks),
    ...counted('pages_index_failed', indexFailedPages),
    ...(attention!.automation_user ? [] : [{ type: 'automation_user_missing' } as const]),
    ...counted('pages_needs_review', attention!.needs_review)
  ];
}

type DraftPeriod = {
  t: Date; submitted: number; approved: number; rejected: number; merged: number;
};

async function draftSeries(db: Database, rights: Access, range: Range) {
  return db.query<DraftPeriod>(`
    with submitted as (
      select date_trunc($4, created_at, 'UTC') as t, count(*)::int as submitted
      from draft where space_id = any($1::uuid[]) and created_at >= $2 and created_at < $3 group by 1
    ), decided as (
      select date_trunc($4, decided_at, 'UTC') as t,
        count(*) filter (where state = 'approved')::int as approved,
        count(*) filter (where state = 'rejected')::int as rejected,
        count(*) filter (where state = 'merged')::int as merged
      from draft where space_id = any($1::uuid[]) and decided_at >= $2 and decided_at < $3
        and state in ('approved', 'rejected', 'merged') group by 1
    )
    select t, submitted, approved, rejected, merged from submitted full join decided using (t)`,
  [rights.read_space_ids, range.from, range.to, range.bucket]);
}

const currentHealth = `
  select count(*)::int as active_pages,
    count(*) filter (where p.kind = 'fragment')::int as fragment_pages
  from page p where p.status = 'active'`;

async function recordDailyStatus(client: PoolClient) {
  const { rowCount } = await client.query(`
    with day as (select public.time_bucket('1 day', now()) - interval '24 hours' as time),
    missing as materialized (
      select s.id, day.time from space s cross join day
      join schema_migrations migration on migration.filename = $1
      where day.time > public.time_bucket('1 day', migration.applied_at)
        and not exists (select 1 from metric_biz m
          where m.name = 'health_active_pages' and m.time = day.time and m.labels = jsonb_build_object('space_id', s.id))
    )
    insert into metric_biz (time, name, labels, value)
    select missing.time, point.name, jsonb_build_object('space_id', missing.id), point.value
    from missing cross join lateral (${currentHealth} and p.space_id = missing.id) health
    cross join lateral (values ('health_active_pages', health.active_pages),
      ('health_fragment_pages', health.fragment_pages)) point(name, value)
    on conflict (name, labels, time) do nothing`, [baselineMigration]);
  return rowCount ?? 0;
}

export const metricsIntervalMs = bucketWidth.hour;

export async function runMetricsBatch(db: Database, signal: AbortSignal) {
  const startedAt = new Date();
  let tenantId: string | undefined;
  let changed = false;
  let failed = false;
  try {
    await db.tx(async client => {
      await client.query("set local lock_timeout = '5s'");
      const { rows: [lock] } = await client.query<{ acquired: boolean }>(
        'select pg_try_advisory_xact_lock(hashtext(current_schema()), 3) as acquired');
      if (!lock.acquired || signal.aborted) return;
      const { rows: [tenant] } = await client.query<{ id: string }>("select id from tenant where name = 'default'");
      tenantId = tenant?.id;
      changed = (await recordDailyStatus(client)) > 0;
      if (!signal.aborted) {
        const deleted = await client.query('delete from session where expires_at < now()');
        const boardChanged = await cleanBoard(client);
        changed ||= boardChanged || (deleted.rowCount ?? 0) > 0;
      }
      for (const [table, days] of Object.entries(retention)) {
        if (signal.aborted) break;
        if (!days) continue;
        const dropped = await client.query(`
          select public.drop_chunks($1::regclass, older_than => now() - $2::int * interval '24 hours')`,
        [table, days]);
        changed ||= (dropped.rowCount ?? 0) > 0;
      }
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (tenantId && (changed || failed)) {
      await jobs.record(db, tenantId, 'metrics', signal.aborted ? 'cancelled' : failed ? 'failed' : 'succeeded',
        startedAt, failed ? 'metrics_job_failed' : null);
    }
  }
  return {};
}

async function healthSnapshots(db: Database, rights: Access, range: Range) {
  const labels = rights.read_space_ids.map(space_id => ({ space_id }));
  const reads = await Promise.all(['health_active_pages', 'health_fragment_pages'].map(name =>
    metrics.series(db, { ...range, name, labels })));
  const totals = new Map<string, { active_pages: number | null; fragment_pages: number | null }>();
  for (const [index, points] of reads.entries()) {
    const field = index === 0 ? 'active_pages' : 'fragment_pages';
    for (const point of points) {
      const day = dayString(point.t);
      const row = totals.get(day) ?? { active_pages: null, fragment_pages: null };
      row[field] = (row[field] ?? 0) + point.value;
      totals.set(day, row);
    }
  }
  return totals;
}

async function healthSection(db: Database, rights: Access, scope: Scope, range: Range, show: Period[], untaggedPages: number) {
  const [counts, history, changes, topics] = await Promise.all([
    db.one<{ needs_review: number; cold_pages: number }>(`
      select count(*) filter (where ${needsReview})::int as needs_review,
        count(*) filter (where p.created_at < $2 and not exists (
          select 1 from metric_page m where m.name = 'page_recalls' and m.value > 0
            and m.time >= $2 and m.time <= $3 and m.labels->>'page_id' = p.id::text
        ))::int as cold_pages
      from page p where p.status = 'active' and p.space_id = any($1::uuid[])`,
    [rights.read_space_ids, addDays(scope.now, -coldPageDays), scope.now]),
    healthSnapshots(db, rights, { ...range, from: utcDay(range.from), to: utcDay(range.to) }),
    db.query<{ day: string; new_pages: number; quality_feedback: number; absorbed_pages: number }>(`
      with events as (
        select created_at, 'page' as type from page where space_id = any($1::uuid[]) and created_at >= $2 and created_at < $3
        union all
        select f.created_at, 'feedback' from feedback f join page p on p.id = f.page_id
        where p.space_id = any($1::uuid[]) and f.created_at >= $2 and f.created_at < $3 and f.type in ${qualityTypes}
        union all
        select p.updated_at, 'absorbed' from page p
        where p.space_id = any($1::uuid[]) and p.updated_at >= $2 and p.updated_at < $3
          and p.status = 'archived' and p.superseded_by is not null
      )
      select ((created_at at time zone 'UTC')::date)::text as day,
        count(*) filter (where type = 'page')::int as new_pages,
        count(*) filter (where type = 'feedback')::int as quality_feedback,
        count(*) filter (where type = 'absorbed')::int as absorbed_pages
      from events group by 1`, [rights.read_space_ids, range.from, range.to]),
    db.one<{ count: number }>(`select
      (select count(*) from task where space_id = any($1::uuid[]) and kind = 'consolidate' and ${taskOpen})::int
      + (select count(*) from draft where space_id = any($1::uuid[]) and op = 'consolidate' and ${draftOpen})::int as count`,
    [rights.read_space_ids])
  ]);
  const changeByDay = byDay(changes);
  const series = show.map(period => {
    const day = period.t.slice(0, 10);
    const snapshot = history.get(day);
    const change = changeByDay.get(day);
    const covered = observed(period, range);
    return {
      ...period, active_pages: covered ? snapshot?.active_pages ?? null : null,
      fragment_ratio: covered && snapshot?.fragment_pages != null && snapshot.active_pages != null
        ? ratio(snapshot.fragment_pages, snapshot.active_pages) : null,
      new_pages: covered ? change?.new_pages ?? 0 : null,
      quality_feedback: covered ? change?.quality_feedback ?? 0 : null,
      absorbed_pages: covered && day >= scope.taskLaunchDay ? change?.absorbed_pages ?? 0 : null
    };
  });
  return {
    counts: { ...counts!, untagged_pages: untaggedPages, pending_topics: topics!.count },
    bucket: range.bucket, series
  };
}

type RetrievalPeriod = {
  t: Date; queries: number; known_hits: number; zero_hits: number; known_degraded: number; degraded: number;
  latency_p50_ms: number | null; latency_p95_ms: number | null;
};

// Preserve the raw log query while excluding the whitespace-only queries treated as browsing by textKey.
const browseWhitespace = String.raw`U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'`;
const queryFilter = `r.channel = 'mcp' and r.tool = 'query' and btrim(r.query, ${browseWhitespace}) <> ''`;
function retrievalPeriods(db: Database, rights: Access, { from, to, bucket }: Range) {
  return Promise.all([
    db.query<RetrievalPeriod>(`
      select date_trunc($4, r.time, 'UTC') as t, count(*)::int as queries,
        count(hit_count)::int as known_hits, count(*) filter (where hit_count = 0)::int as zero_hits,
        count(degraded)::int as known_degraded, count(*) filter (where degraded)::int as degraded,
        round((percentile_cont(0.5) within group (order by (r.fields->>'duration_ms')::float8))::numeric, 2)::float8
          as latency_p50_ms,
        round((percentile_cont(0.95) within group (order by (r.fields->>'duration_ms')::float8))::numeric, 2)::float8
          as latency_p95_ms
      from log_access r
      where ${queryFilter} and r.tenant_id = $1
        and r.time >= $2 and r.time < $3 group by 1`, [rights.tenant_id, from, to, bucket]),
    db.query<{ t: Date; helpful: number; irrelevant: number }>(`
      select date_trunc($4, f.created_at, 'UTC') as t,
        count(*) filter (where f.type = 'helpful')::int as helpful,
        count(*) filter (where f.type = 'irrelevant')::int as irrelevant
      from feedback f join page p on p.id = f.page_id
      where p.space_id = any($1::uuid[]) and f.created_at >= $2 and f.created_at < $3
        and f.type in ('helpful', 'irrelevant') and f.request_id is not null and exists (
          select 1 from log_access r where r.tenant_id = $5 and r.request_id = f.request_id and ${queryFilter}
            and r.time >= $2::timestamptz - interval '168 hours' and r.time < $3
            and r.time between f.created_at - interval '168 hours' and f.created_at
            and r.principal_type = f.principal_type and r.principal_id = f.principal_id
            and r.key_id is not distinct from f.key_id
        )
      group by 1`, [rights.read_space_ids, from, to, bucket, rights.tenant_id])
  ]);
}

async function retrievalSection(db: Database, rights: Access, actor: Actor, scope: Scope, range: Range, show: Period[]) {
  const covered = { ...range, from: range.from < scope.accessSince ? scope.accessSince : range.from };
  const [[queries, votes], zeroHits] = await Promise.all([
    retrievalPeriods(db, rights, covered),
    db.query<{ query: string; count: number; last_at: Date; sources: string[]; total: number }>(`
      select btrim(r.query) as query, count(*)::int as count, max(r.time) as last_at,
        array_agg(distinct coalesce(a.name, k.name, r.channel) order by coalesce(a.name, k.name, r.channel)) as sources,
        sum(count(*)) over ()::int as total
      from log_access r ${accessLogOwnerJoins}
      left join api_key k on k.id = r.key_id and k.tenant_id = r.tenant_id
      where ${queryFilter} and r.tenant_id = $1 and ${accessLogOwner}
        and r.hit_count = 0 and r.time >= $3 and r.time < $4
      group by btrim(r.query)
      order by count desc, last_at desc limit $5`, [rights.tenant_id, actor.id, covered.from, covered.to, zeroHitLimit])
  ]);
  const queryByTime = byTime(queries);
  const voteByTime = byTime(votes);
  const series = show.map(period => {
    const q = queryByTime.get(period.t);
    const f = voteByTime.get(period.t);
    const start = Date.parse(period.t);
    const covered = start >= scope.accessSince.getTime() && observed(period, range);
    const empty = start + bucketWidth[range.bucket] <= scope.now.getTime() ? 0 : null;
    return {
      ...period, queries: covered ? q?.queries ?? empty : null,
      zero_hit_rate: covered && q ? ratio(q.zero_hits, q.known_hits) : null,
      helpful: f?.helpful ?? (covered ? empty : null), irrelevant: f?.irrelevant ?? (covered ? empty : null),
      degraded_rate: covered && q ? ratio(q.degraded, q.known_degraded) : null,
      latency_p50_ms: covered ? q?.latency_p50_ms ?? null : null,
      latency_p95_ms: covered ? q?.latency_p95_ms ?? null : null
    };
  });
  return {
    bucket: range.bucket, series,
    counts: { zero_hit_queries: zeroHits[0]?.total ?? 0,
      useful_feedback: votes.reduce((sum, row) => sum + row.helpful, 0),
      irrelevant_feedback: votes.reduce((sum, row) => sum + row.irrelevant, 0) },
    lists: { zero_hit_queries: zeroHits.map(({ query, count, last_at, sources }) =>
      ({ query, count, last_at: last_at.toISOString(), sources })) }
  };
}

async function draftsSection(db: Database, rights: Access, range: Range, show: Period[], base: DraftCounts) {
  const rows = await draftSeries(db, rights, range);
  const { pending, processing, queued_human, oldest_wait_minutes } = base;
  const rowsByTime = byTime(rows);
  return {
    counts: { pending, processing, queued_human, oldest_wait_minutes },
    bucket: range.bucket, series: show.map(period => {
      const row = rowsByTime.get(period.t);
      const covered = observed(period, range);
      return {
        ...period,
        submitted: covered ? row?.submitted ?? 0 : null,
        approved: covered ? row?.approved ?? 0 : null,
        rejected: covered ? row?.rejected ?? 0 : null,
        merged: covered ? row?.merged ?? 0 : null
      };
    })
  };
}

async function workersSection(db: Database, rights: Access, range: Range, show: Period[], since: Date | null, embedding: Embedding,
  workers: ReturnType<typeof jobs.health>, vectors: Awaited<ReturnType<typeof retrievalStatus>>, base: StatusCounts) {
  const [series, indexFailures] = await Promise.all([
    workerSeries(db, rights.tenant_id, range, show, since, workers.map(worker => worker.name)),
    db.query<{ id: string; title: string }>(`
      select p.id, p.title from page p
      where p.status = 'active' and ${indexFailed()} and p.space_id = any($2::uuid[])
      order by p.updated_at desc, p.id limit 20`, [embedding.modelLabel, rights.read_space_ids])
  ]);
  return {
    workers,
    counts: { pending_reviews: base.processing, pending_vectors: vectors.pages_pending_embedding,
      index_failed_pages: vectors.pages_index_failed, ready_tasks: base.ready_tasks },
    lists: { index_failed_pages: indexFailures },
    bucket: range.bucket, series
  };
}

const storageGroups = {
  memory: ['page', 'page_chunk', 'page_project', 'project', 'task', 'consolidate_scan'],
  drafts: ['draft', 'feedback'],
  conversations: ['conversation', 'agent_run', 'conversation_message', 'agent_file'],
  logs: ['log_access', 'log_audit', 'log_job'],
  metrics: ['metric_biz', 'metric_page']
};

type StorageTable = { name: string; bytes: number; rows: number };
type StorageGroup = { key: keyof typeof storageGroups | 'other'; bytes: number; rows?: number; tables: StorageTable[] };

async function storageSection(db: Database, tenantId: string) {
  const defaultTenant = await db.one("select id from tenant where id = $1 and name = 'default'", [tenantId]);
  if (!defaultTenant) return;
  const entries = Object.entries(storageGroups) as [keyof typeof storageGroups, string[]][];
  const [database, tableSizes] = await Promise.all([
    db.one<{ database_bytes: number }>('select pg_database_size(current_database())::float8 as database_bytes'),
    db.query<StorageTable>(`
      select name,
        (case when name = any($2::text[]) then public.hypertable_size(c.oid)
          else pg_total_relation_size(c.oid) end)::float8 as bytes,
        (case when name = any($2::text[]) then public.approximate_row_count(c.oid)
          else greatest(c.reltuples::float8, 0) end) as rows
      from unnest($1::text[]) as tables(name) join pg_class c on c.oid = name::regclass`,
    [entries.flatMap(([, names]) => names), [...storageGroups.logs, ...storageGroups.metrics]])
  ]);
  const { database_bytes } = database!;
  const tablesByName = new Map(tableSizes.map(table => [table.name, table]));
  const groups: StorageGroup[] = entries.map(([key, names]) => {
    const tables = names.map(name => tablesByName.get(name)!);
    return {
      key,
      bytes: tables.reduce((total, table) => total + table.bytes, 0),
      rows: tables.reduce((total, table) => total + table.rows, 0),
      tables
    };
  });
  const groupedBytes = groups.reduce((total, group) => total + group.bytes, 0);
  groups.push({ key: 'other', bytes: Math.max(0, database_bytes - groupedBytes), tables: [] });
  return { database_bytes, groups };
}

export async function consoleStatus({ db, actor }: Context, input: StatusInput) {
  requireUser(actor);
  const now = new Date();
  const requested = statusRange(input, now);
  const selected = new Set(input.sections);
  const [rights, migration, embedding] = await Promise.all([access(db, actor),
    db.one<{ applied_at: Date }>("select applied_at from schema_migrations where filename = $1", [baselineMigration]),
    loadEmbedding(db, actor.tenant_id)
  ]);
  const launch = migration!.applied_at;
  const retainedSince = retention.log_access ? addDays(now, -retention.log_access) : launch;
  const scope: Scope = { now, accessSince: retainedSince > launch ? retainedSince : launch, taskLaunchDay: dayString(launch) };
  const jobSince = retention.log_job ? addDays(now, -retention.log_job) : null;
  const range = { ...requested, to: requested.to < now ? requested.to : now };
  const daily = { ...range, bucket: 'day' as const };
  const show = periods(requested);
  const showDaily = requested.bucket === 'day' ? show : periods({ ...requested, bucket: 'day' });
  const [base, vectors] = await Promise.all([
    statusCounts(db, rights, now),
    retrievalStatus(db, rights.read_space_ids, embedding)
  ]);
  const workerHealth = jobs.health(base.ready_tasks > 0, now);
  const [notices, drafts, usage, health, retrieval, workers, storage] = await Promise.all([
    statusNotices(db, rights, base, workerHealth, embedding.configured, vectors.pages_index_failed),
    selected.has('drafts') ? draftsSection(db, rights, range, show, base) : undefined,
    selected.has('usage') ? usageSection(db, rights.tenant_id, range, show, jobSince) : undefined,
    selected.has('health') ? healthSection(db, rights, scope, daily, showDaily, vectors.pages_untagged) : undefined,
    selected.has('retrieval') ? retrievalSection(db, rights, actor, scope, range, show) : undefined,
    selected.has('workers') ? workersSection(db, rights, range, show, jobSince, embedding, workerHealth, vectors, base) : undefined,
    selected.has('storage') ? storageSection(db, rights.tenant_id) : undefined
  ]);
  return { notices, sections: {
    ...(drafts && { drafts }), ...(usage && { usage }), ...(health && { health }), ...(retrieval && { retrieval }),
    ...(workers && { workers }), ...(storage && { storage })
  } };
}
