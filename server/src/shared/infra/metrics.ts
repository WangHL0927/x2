import type { PoolClient } from 'pg';
import type { Database } from '../db.ts';

const hour = 3_600_000;
const day = 24 * hour;
const streams = {
  biz: { table: 'metric_biz', width: '1 minute' },
  page: { table: 'metric_page', width: '1 hour' }
} as const;

type Stream = keyof typeof streams;
type Labels = Record<string, string>;
type Point = { name: string; labels: Labels; value: number };
type Event = { type: string; tenant_id: string };

// Metrics start when the schema was created: the baseline's applied_at (docs/decisions/01-storage-and-memory-model.md).
export const baselineMigration = '0001_baseline.sql';

function days(key: string, fallback: number, minimum = 1) {
  const value = process.env[key]?.trim();
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed > 2147483647 || (parsed !== 0 && parsed < minimum)) {
    throw new Error(`${key} must be 0 or an integer of at least ${minimum} days`);
  }
  return parsed;
}

export const retention = {
  log_access: days('LOG_RETENTION_ACCESS_DAYS', 180, 7),
  log_audit: days('LOG_RETENTION_AUDIT_DAYS', 0),
  log_job: days('LOG_RETENTION_JOB_DAYS', 90),
  metric_biz: days('METRIC_BIZ_RETENTION_DAYS', 365 * 3),
  metric_page: days('METRIC_PAGE_RETENTION_DAYS', 180, 30)
};

type Definition = {
  stream: string; type: string; metric: Stream; map(event: Event): Point[];
};
const derived = new Map<string, Definition>();

function defineDerived<T extends Event>(def: Omit<Definition, 'map'> & { map(event: T): Point[] }) {
  derived.set(`${def.stream}:${def.type}`, { ...def, map: event => def.map(event as T) });
}

function labelKey(labels: Labels) {
  return JSON.stringify(Object.fromEntries(Object.entries(labels).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
}

export async function accumulate(client: PoolClient, stream: string, event: Event, time: string) {
  const def = derived.get(`${stream}:${event.type}`);
  if (!def) return;
  const { table, width } = streams[def.metric];
  const points = def.map(event).map(point => ({ ...point, labels: labelKey(point.labels) }));
  points.sort((a, b) => {
    const left = a.name === b.name ? a.labels : a.name;
    const right = a.name === b.name ? b.labels : b.name;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  for (const { name, labels, value } of points) {
    await client.query(`
      insert into ${table} (time, name, labels, value)
      values (public.time_bucket($1::interval, $2::timestamptz), $3, $4::jsonb, $5)
      on conflict (name, labels, time) do update set value = ${table}.value + excluded.value`,
    [width, time, name, labels, value]);
  }
}

async function series(db: Database | PoolClient, { name, from, to, bucket, labels }: {
  name: string; from: Date; to: Date; bucket: 'hour' | 'day'; labels: Labels | Labels[];
}) {
  const { table, width } = name === 'page_recalls' ? streams.page : streams.biz;
  const cutoff = retention[table] ? new Date(Date.now() - retention[table] * day) : null;
  const sql = `
    select public.time_bucket($2::interval, metric.time) as t, labels, sum(value) as value
    from ${table} metric
    where name = $1 and metric.time >= public.time_bucket($3::interval, $4::timestamptz)
      and metric.time < public.time_bucket($3::interval, $5::timestamptz)
      and metric.time >= public.time_bucket($3::interval, greatest($7::timestamptz,
        (select applied_at from schema_migrations where filename = $8)))
      and labels @> any($6::jsonb[])
    group by 1, 2 order by 1`;
  const filters = Array.isArray(labels) ? labels : [labels];
  const params = [name, bucket === 'hour' ? '1 hour' : '1 day', width, from, to,
    filters.map(filter => JSON.stringify(filter)), cutoff, baselineMigration];
  type Row = { t: Date; labels: Labels; value: number };
  return 'one' in db ? db.query<Row>(sql, params) : (await db.query<Row>(sql, params)).rows;
}

export const metrics = { defineDerived, series };
