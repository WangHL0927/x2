import { metrics } from '../shared/index.ts';
import type { Database } from '../shared/index.ts';
import { observed } from './status-range.ts';
import type { Period, Range } from './status-range.ts';

type Tokens = { input_tokens: number | null; cached_input_tokens: number | null; output_tokens: number | null };
type UsageRow = Tokens & { t: Date; model: string; provider_id: string | null; unknown_calls: number | null };
const tokenFields = ['input_tokens', 'cached_input_tokens', 'output_tokens'] as const;

function addNullable(total: number | null, next: number | null) {
  return next === null ? total : (total ?? 0) + next;
}

type CallCounts = { succeeded: number | null; failed: number | null; duration_p95_ms: number | null };
type CallRow = CallCounts & { t: Date; model: string | null; provider_id: string | null };

function groupUsage(rows: UsageRow[], calls: CallRow[], key: 'model' | 'provider',
  providerNames: Map<string, string>, covered: boolean) {
  const providerName = (id: string | null) => id === null ? null : providerNames.get(id) ?? null;
  const tokens = new Map<string, Tokens>();
  for (const row of rows) {
    const label = key === 'model' ? row.model : providerName(row.provider_id);
    if (label === null) continue;
    const total = tokens.get(label) ?? { input_tokens: null, cached_input_tokens: null, output_tokens: null };
    for (const field of tokenFields) total[field] = addNullable(total[field], row[field]);
    tokens.set(label, total);
  }
  const counts = new Map<string, CallCounts>();
  for (const { model, provider_id, succeeded, failed, duration_p95_ms } of calls) {
    const label = key === 'model' ? model : providerName(provider_id);
    if (label === null) continue;
    const total = counts.get(label);
    // Two provider IDs share a name only after a deleted provider's name is reused; max is close enough there.
    counts.set(label, total ? {
      succeeded: addNullable(total.succeeded, succeeded),
      failed: addNullable(total.failed, failed),
      duration_p95_ms: total.duration_p95_ms === null || duration_p95_ms === null
        ? total.duration_p95_ms ?? duration_p95_ms : Math.max(total.duration_p95_ms, duration_p95_ms)
    } : { succeeded, failed, duration_p95_ms });
  }
  const labels = new Set([...tokens.keys(), ...counts.keys()]);
  return labels.size ? Object.fromEntries([...labels].map(label => [label, {
    ...(tokens.get(label) ?? { input_tokens: null, cached_input_tokens: null, output_tokens: null }),
    ...(counts.get(label) ?? { succeeded: covered ? 0 : null, failed: null, duration_p95_ms: null })
  }])) : null;
}

async function usageRows(db: Database, tenantId: string, range: Range) {
  const names = [...tokenFields, 'unknown_calls'] as const;
  const series = await Promise.all(names.map(field =>
    metrics.series(db, { ...range, name: 'model_' + field, labels: { tenant_id: tenantId } })));
  const rows = new Map<string, UsageRow>();
  for (const [index, points] of series.entries()) {
    for (const point of points) {
      const { purpose, model, provider_id = null } = point.labels;
      const key = JSON.stringify([point.t, purpose, model, provider_id]);
      const row = rows.get(key) ?? { t: point.t, model, provider_id,
        input_tokens: null, cached_input_tokens: null, output_tokens: null, unknown_calls: null };
      row[names[index]] = point.value;
      rows.set(key, row);
    }
  }
  return [...rows.values()];
}

function jobRange(range: Range, since: Date | null): Range {
  return since !== null && range.from < since ? { ...range, from: since } : range;
}

function jobCovered(period: Period, range: Range, since: Date | null) {
  return (since === null || Date.parse(period.t) >= since.getTime()) && observed(period, range);
}

export async function usageSection(db: Database, tenantId: string, range: Range, show: Period[], since: Date | null) {
  const coveredRange = jobRange(range, since);
  const tokens = await usageRows(db, tenantId, range);
  const tokenProviders = [...new Set(tokens.flatMap(row => row.provider_id === null ? [] : [row.provider_id]))];
  const providers = await db.query<{ id: string; name: string }>(`
    with ids as (
      select fields->>'provider_id' as id from log_job
      where tenant_id = $1 and type = 'model_call' and time >= $2 and time < $3
        and fields->>'provider_id' is not null
      union select unnest($4::text[])
    )
    select ids.id, coalesce(p.name, latest.name) as name
    from ids
    left join model_provider p on p.tenant_id = $1 and p.id::text = ids.id
    left join lateral (
      select fields->>'provider' as name from log_job
      where tenant_id = $1 and type = 'model_call' and fields->>'provider_id' = ids.id
      order by time desc, id desc limit 1
    ) latest on p.id is null
    where coalesce(p.name, latest.name) is not null`, [tenantId, coveredRange.from, coveredRange.to, tokenProviders]);
  const providerNames = new Map(providers.map(({ id, name }) => [id, name]));
  const calls = await db.query<CallRow>(`
    with calls as (
      select date_trunc($4, time, 'UTC') as t, fields->>'model' as model,
        fields->>'provider_id' as provider_id, fields->>'outcome' as outcome, (fields->>'duration_ms')::float8 as duration
      from log_job where tenant_id = $1 and type = 'model_call' and time >= $2 and time < $3
    )
    select t, model, provider_id,
      case when count(outcome) > 0 then count(*) filter (where outcome = 'succeeded')::int end as succeeded,
      case when count(outcome) > 0 then count(*) filter (where outcome = 'failed')::int end as failed,
      round((percentile_cont(0.95) within group (order by duration))::numeric, 2)::float8 as duration_p95_ms
    from calls group by grouping sets ((t, model), (t, provider_id))`,
  [tenantId, coveredRange.from, coveredRange.to, range.bucket]);
  const tokensByTime = Map.groupBy(tokens, row => row.t.toISOString());
  const callsByTime = Map.groupBy(calls, row => row.t.toISOString());
  const series = show.map(period => {
    const entries = tokensByTime.get(period.t) ?? [];
    const covered = jobCovered(period, range, since);
    const stats = covered ? callsByTime.get(period.t) ?? [] : [];
    return {
      ...period, by_model: groupUsage(entries, stats, 'model', providerNames, covered),
      by_provider: groupUsage(entries, stats, 'provider', providerNames, covered),
      unknown_calls: entries.reduce((total, row) => addNullable(total, row.unknown_calls), null as number | null)
    };
  });
  return { bucket: range.bucket, series };
}

export async function workerSeries(db: Database, tenantId: string, range: Range, show: Period[], since: Date | null,
  workers: string[]) {
  const coveredRange = jobRange(range, since);
  const failures = await db.query<{ t: Date; name: string; failed: number }>(`
      select date_trunc($4, time, 'UTC') as t, name,
        count(*) filter (where fields->>'outcome' = 'failed')::int as failed
      from log_job where tenant_id = $1 and type = 'job_finished' and time >= $2 and time < $3
        and fields->>'outcome' in ('succeeded', 'failed')
      group by 1, 2`, [tenantId, coveredRange.from, coveredRange.to, range.bucket]);
  const names = new Set([...workers, ...failures.map(row => row.name)]);
  const byTime = Map.groupBy(failures, row => row.t.toISOString());
  return show.map(period => {
    if (!jobCovered(period, range, since)) return { ...period, by_worker: null };
    const values = new Map(byTime.get(period.t)?.map(({ name, failed }) => [name, failed]));
    return { ...period, by_worker: Object.fromEntries([...names].map(name => [name, { failed: values.get(name) ?? 0 }])) };
  });
}
