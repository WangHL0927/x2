import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { access } from '../access/index.ts';
import { requireUser } from '../access/index.ts';
import type { Database, Kind } from '../shared/index.ts';
import { loadEmbedding, shortBodyLimit } from '../ai/index.ts';
import type { Context } from '../access/index.ts';
import { submit } from '../intake/index.ts';
import { correctionFeedbackLimit, enqueueOverviewRefresh, enqueueTask, logTaskError, maxConsolidatePages } from '../tasks/index.ts';
import { bodyTask, draftOpen, isOverview, log, openDraftPages, staleDetail, taskOpen, unarrangedPage } from '../shared/index.ts';
import { enqueueTagEvidence } from './tag-evidence.ts';

type Group = { page_ids: string[] };
type Candidate = { id: string; kind: Kind };
type Edge = { p: string; q: string };

const unoccupiedPage = (taskKind = 'true') => `
  not exists (select from task where space_id = p.space_id and ${taskKind} and ${taskOpen}
    and page_ids && array[p.id])
  and not exists (select from draft d where d.space_id = p.space_id and ${draftOpen}
    and (${openDraftPages}) && array[p.id])`;

function scanSettings(env: NodeJS.ProcessEnv) {
  const hour = Number(env.CONSOLIDATE_SCAN_HOUR_UTC || 18);
  const similarity = Number(env.CONSOLIDATE_MIN_SIMILARITY || 0.8);
  return {
    hour: Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : 18,
    similarity: similarity >= 0 && similarity <= 1 ? similarity : 0.8
  };
}

export function groupConsolidationCandidates(candidates: Candidate[], edges: Edge[], pinned = false) {
  const groups = new Set(candidates.map(page => [page]));
  const byPage = new Map([...groups].flatMap(group => group.map(page => [page.id, group] as const)));
  const neighbors = new Map(candidates.map(page => [page.id, new Set<string>()]));
  for (const { p, q } of edges) {
    neighbors.get(p)!.add(q);
    neighbors.get(q)!.add(p);
  }
  // The scan supplies edges in descending similarity, then ascending p and q.
  for (const edge of edges) {
    const left = byPage.get(edge.p)!;
    const right = byPage.get(edge.q)!;
    if (left === right) continue;
    let connections = 0;
    for (const page of left) {
      for (const other of right) {
        if (neighbors.get(page.id)!.has(other.id)) connections++;
      }
    }
    if (2 * connections < left.length * right.length) continue;
    groups.delete(right);
    left.push(...right);
    for (const page of right) byPage.set(page.id, left);
  }
  const accepted: Group[] = [];
  for (const group of groups) {
    if (group.length > maxConsolidatePages) {
      log.warn('consolidate_group_skipped', { pages: group.length });
      continue;
    }
    // Two pages are worth a look when one may repeat the other. A topic needs three.
    const minimum = pinned || group.some(page => page.kind === 'fragment') ? 2 : 3;
    if (group.length < minimum) continue;
    accepted.push({ page_ids: group.map(page => page.id).sort() });
  }
  return accepted;
}

async function scanSpace(client: PoolClient, spaceId: string,
  model: string, similarity: number, pinned: boolean) {
  const { rows: candidates } = await client.query<Candidate>(`
    select p.id, p.kind
    from page p
    where p.space_id = $1 and p.status = 'active'
      and p.embedding_rev = p.rev and p.embedding_model = $2
      and (p.kind = 'rule') = $3
      and ${unarrangedPage} and ${unoccupiedPage(bodyTask)}
    order by p.id`, [spaceId, model, pinned]);
  const { rows: edges } = await client.query<Edge>(`
    with candidates as materialized (
      select id, tags from page where id = any($1::uuid[]) and (kind = 'rule') = $3
    ), pairs as (
      select a.id as p, b.id as q,
        max(1 - (ac.embedding operator(public.<=>) bc.embedding)) as sim,
        cardinality(array(select unnest(a.tags) intersect select unnest(b.tags))) as shared_tags
      from candidates a join candidates b on a.id < b.id
      join page_chunk ac on ac.page_id = a.id join page_chunk bc on bc.page_id = b.id
      group by a.id, b.id, a.tags, b.tags
    )
    select p, q from pairs where sim >= $2 or (sim >= 0.6 and shared_tags >= 2)
    order by sim desc, p, q`, [candidates.map(page => page.id), similarity, pinned]);
  return groupConsolidationCandidates(candidates, edges, pinned);
}

// Conflicts reported on the current revision that never got a correction: a correction found them, or the page was busy.
// What a follow-up correction finds stays a report, so two pages cannot keep rewriting each other.
async function findLeftoverConflicts(client: PoolClient, spaceIds: string[]) {
  const { rows } = await client.query<{ id: string; rev: number; feedback_ids: string[] }>(`
    select p.id, p.rev, (array_agg(f.id order by f.created_at, f.id))[1:${correctionFeedbackLimit}] as feedback_ids
    from feedback f join page p on p.id = f.page_id and p.rev = f.rev
    join draft d on f.session_key = 'draft:' || d.id
    left join task source on source.id = d.task_id
    where p.space_id = any($1::uuid[]) and p.status = 'active' and f.type = 'conflict'
      and not coalesce(source.input @> '{"followup":true}', false)
      and not exists (select from page_reviews r
        where r.page_id = p.id and r.rev = p.rev and r.confirmed_at >= f.created_at)
      and not exists (select from task t where t.kind = 'correct' and t.space_id = p.space_id
        and t.page_ids = array[p.id] and t.page_revs = array[p.rev] and t.input @> '{"auto":true}')
    group by p.id, p.rev order by p.id`, [spaceIds]);
  return rows;
}

async function findOversized(client: PoolClient, spaceIds: string[]) {
  const { rows } = await client.query<{ id: string }>(`
    select p.id from page p where p.space_id = any($1::uuid[]) and p.status = 'active'
      and char_length(p.body) > $2 and ${unarrangedPage} and ${unoccupiedPage(bodyTask)}
    order by p.id`, [spaceIds, shortBodyLimit]);
  return rows;
}

async function findStaleOverviews(client: PoolClient, spaceIds: string[]) {
  const { rows } = await client.query<{ id: string }>(`
    select distinct p.overview_id as id from page p where p.space_id = any($1::uuid[]) and ${staleDetail('p')}
    order by id`, [spaceIds]);
  return rows;
}

async function findStaleFragments(client: PoolClient, tenantId: string, spaceIds: string[], groupedPageIds: string[], now: Date) {
  const { rows } = await client.query<{ id: string; rev: number }>(`
    select p.id, p.rev from page p
    where p.space_id = any($1::uuid[]) and p.status = 'active' and p.kind = 'fragment' and p.overview_id is null
      and p.updated_at < $2::timestamptz - 30 * interval '24 hours'
      and p.id <> all($3::uuid[])
      and ${unoccupiedPage()}
      and (select coalesce(sum(m.value), 0) from metric_page m
        where m.name = 'page_recalls' and m.labels = jsonb_build_object('tenant_id', $4::uuid, 'page_id', p.id)
          and m.time >= date_trunc('day', $2::timestamptz, 'UTC') - 29 * interval '24 hours'
          and m.time < public.time_bucket('1 hour', $2::timestamptz) + interval '1 hour') = 0
      and not exists (select from draft d where d.op = 'delete' and d.target_page_id = p.id and d.base_rev = p.rev)
    order by p.updated_at, p.id
    limit 20`, [spaceIds, now, groupedPageIds, tenantId]);
  return rows;
}

async function findStalePinned(client: PoolClient, tenantId: string, spaceIds: string[], groupedPageIds: string[], now: Date) {
  const { rows } = await client.query<{ id: string; rev: number }>(`
    select p.id, p.rev from page p
    where p.space_id = any($1::uuid[]) and p.status = 'active' and p.kind = 'rule' and not ${isOverview('p')}
      and p.updated_at < $2::timestamptz - 90 * interval '24 hours'
      and p.id <> all($3::uuid[])
      and ${unoccupiedPage()}
      and (select coalesce(sum(m.value), 0) from metric_page m
        where m.name = 'page_recalls' and m.labels = jsonb_build_object('tenant_id', $4::uuid, 'page_id', p.id)
          and m.time >= date_trunc('day', $2::timestamptz, 'UTC') - 89 * interval '24 hours'
          and m.time < public.time_bucket('1 hour', $2::timestamptz) + interval '1 hour') = 0
      and not exists (select from draft d where d.op = 'update' and d.target_page_id = p.id
        and d.base_rev = p.rev and d.proposed->>'kind' = 'knowledge')
    order by p.updated_at, p.id
    limit 10`, [spaceIds, now, groupedPageIds, tenantId]);
  return rows;
}

function reportScanError(error: unknown): never {
  logTaskError('scan_failed', error);
  throw error;
}

export async function scanConsolidation(db: Database, env: NodeJS.ProcessEnv, now: Date,
  onFailure: (tenantId: string) => Promise<void>, signal: AbortSignal) {
  const settings = scanSettings(env);
  if (now.getUTCHours() < settings.hour || signal.aborted) return;
  const day = now.toISOString().slice(0, 10);
  const tenants = await db.query<{ id: string }>(`
    select t.id from tenant t left join consolidate_scan scan on scan.tenant_id = t.id
    where t.automation_user_id is not null and (scan.last_scan_day is null or scan.last_scan_day < $1::date)
    order by t.id`, [day]).catch(reportScanError);
  for (const { id } of tenants) {
    if (signal.aborted) break;
    const failed = await db.withClient(async client => {
      // The tenant lock excludes other scanners without opening a transaction
      // or sharing any lock with the publishing and feedback paths.
      const { rows: [lock] } = await client.query<{ locked: boolean }>(
        'select pg_try_advisory_lock(hashtext($1), 15) as locked', [id]);
      if (!lock.locked) return false;
      try {
        const { rows: [tenant] } = await client.query<{ automation_user_id: string; username: string }>(`
          select t.automation_user_id, u.username from tenant t
          join app_user u on u.id = t.automation_user_id and u.tenant_id = t.id
          left join consolidate_scan scan on scan.tenant_id = t.id
          where t.id = $1 and (scan.last_scan_day is null or scan.last_scan_day < $2::date)`, [id, day]);
        if (!tenant) return false;
        const { modelLabel } = await loadEmbedding(db, id);
        if (!modelLabel) return false;
        const principalId = tenant.automation_user_id;
        const actor = { id: principalId, tenant_id: id, principal_type: 'user' as const, name: tenant.username };
        const rights = await access(client, actor);
        for (const page of await findLeftoverConflicts(client, rights.write_space_ids)) {
          await db.tx(tx => enqueueTask(tx, {
            tenantId: id, principalId, kind: 'correct', pageIds: [page.id], expectedRev: page.rev,
            input: { feedback_ids: page.feedback_ids, auto: true, followup: true }
          }));
        }
        // Changes one structure at a time: a page queued for a split is occupied when groups are formed.
        for (const page of await findStaleOverviews(client, rights.write_space_ids)) {
          await db.tx(tx => enqueueOverviewRefresh(tx, id, page.id));
        }
        for (const page of await findOversized(client, rights.write_space_ids)) {
          await db.tx(tx => enqueueTask(tx, {
            tenantId: id, principalId, kind: 'organize', pageIds: [page.id], input: { mode: 'split' }
          }));
        }
        const groups: Group[] = [];
        for (const spaceId of rights.write_space_ids) {
          for (const pinned of [false, true]) {
            groups.push(...await scanSpace(client, spaceId, modelLabel, settings.similarity, pinned));
          }
        }
        const groupedPageIds: string[] = [];
        for (const group of groups) {
          const taskId = await db.tx(tx => enqueueTask(tx, {
            tenantId: id, principalId, kind: 'organize', pageIds: group.page_ids, input: { mode: 'group' }
          }));
          if (!taskId) continue;
          groupedPageIds.push(...group.page_ids);
        }
        const staleFragments = await findStaleFragments(client, id, rights.write_space_ids, groupedPageIds, now);
        for (const page of staleFragments) {
          await submit({ db, actor, request_id: randomUUID(), channel: 'curate' }, {
            op: 'delete', target_page_id: page.id, base_rev: page.rev,
            reason: '碎片 30 天未被检索召回，也没有可并入的相似页', source_type: 'agent_inference'
          });
        }
        const stalePinned = await findStalePinned(client, id, rights.write_space_ids, groupedPageIds, now);
        for (const page of stalePinned) {
          await submit({ db, actor, request_id: randomUUID(), channel: 'curate' }, {
            op: 'update', target_page_id: page.id, base_rev: page.rev, proposed: { kind: 'knowledge' },
            source_type: 'agent_inference', evidence: [{ locator: 'scan:stale-pinned' }]
          });
        }
        if (!signal.aborted) await enqueueTagEvidence(db, client, id, principalId, rights.write_space_ids);
        await client.query(`
          insert into consolidate_scan (tenant_id, last_scan_day) values ($1, $2)
          on conflict (tenant_id) do update set last_scan_day = excluded.last_scan_day, last_error = null`, [id, day]);
        return false;
      } catch (error) {
        logTaskError('scan_failed', error);
        await client.query(`
          insert into consolidate_scan (tenant_id, last_scan_day, last_error) values ($1, $2, 'scan_failed')
          on conflict (tenant_id) do update set last_scan_day = excluded.last_scan_day,
            last_error = excluded.last_error`, [id, day]);
        return true;
      } finally {
        await client.query('select pg_advisory_unlock(hashtext($1), 15)', [id]);
      }
    }).catch(reportScanError);
    if (failed) await onFailure(id);
  }
}

export async function taskSummary({ db, actor }: Context) {
  requireUser(actor);
  const rights = await access(db, actor);
  const [scan, counts] = await Promise.all([
    db.one<{ last_scan_day: string; last_error: string | null }>(`
      select last_scan_day::text, last_error from consolidate_scan where tenant_id = $1`, [rights.tenant_id]),
    db.one<{ merged_pages: number; rejected: number; pending: number }>(`
      select
        coalesce(sum((select cardinality(t.page_ids) - 1 from task t where t.id = d.task_id and t.kind = 'consolidate'))
          filter (where state = 'approved' and decided_at >= now() - interval '30 days'), 0)::int as merged_pages,
        count(*) filter (where state = 'rejected' and decided_at >= now() - interval '30 days')::int as rejected,
        count(*) filter (where ${draftOpen})::int as pending
      from draft d where d.task_id is not null and d.space_id = any($1::uuid[])`, [rights.read_space_ids])
  ]);
  return { last_scan_day: scan?.last_scan_day ?? null, last_error: scan?.last_error ?? null, ...counts! };
}
