import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { Database } from '../db.ts';
import { ApiError, invalidField } from '../errors.ts';
import { visibleReviewContext } from '../sql.ts';
import { accumulate, metrics } from './metrics.ts';
import { log, sqlstate } from './logger.ts';

type Stream = 'access' | 'audit' | 'job';
export type Channel = 'console' | 'api' | 'mcp' | 'assistant' | 'review' | 'curate';
type Event = { tenant_id: string; subject_id?: string; time?: Date };
export type AuditAttribution = { principal_type: 'user' | 'agent'; principal_id: string; channel: Channel };
type TypedEvent = Event & { type: string };
type AccessEvent = Event & AuditAttribution & {
  request_id: string; key_id?: string; tool: 'query' | 'read';
  query: string | null; hit_count: number | null; degraded: boolean | null;
  fields: {
    returned: { id: string; rev: number; recalled?: boolean }[];
    duration_ms?: number;
    project_status?: 'omitted' | 'resolved' | 'unknown';
    project_id?: string;
    project_name?: string;
  };
};
type AuditEvent = TypedEvent & AuditAttribution & {
  space_id: string;
  fields: { object_type: 'page' | 'draft' | 'board'; event: string; reason: string; before: unknown; after: unknown; model?: string };
};
type JobFinished = TypedEvent & {
  type: 'job_finished'; name: string;
  fields: { outcome: 'succeeded' | 'failed' | 'cancelled'; duration_ms: number; error?: string };
};
type ModelCall = TypedEvent & {
  type: 'model_call'; name: string; tool_call_id?: string;
  fields: JobFinished['fields'] & {
    model: string; provider: string; provider_id: string | null;
    input_tokens: number | null; cached_input_tokens: number | null; output_tokens: number | null;
  };
};
type JobEvent = JobFinished | ModelCall;
type Events = { access: AccessEvent; audit: AuditEvent; job: JobEvent };

const columns = {
  access: ['request_id', 'principal_type', 'principal_id', 'key_id', 'channel', 'tool', 'query', 'hit_count', 'degraded'],
  audit: ['type', 'space_id', 'principal_type', 'principal_id', 'channel'],
  job: ['type', 'name']
} as const;

metrics.defineDerived<ModelCall>({
  stream: 'job', type: 'model_call', metric: 'biz',
  map({ tenant_id, name: purpose, fields }) {
    const { model, provider_id, outcome, input_tokens, cached_input_tokens, output_tokens } = fields;
    const tokens = { input_tokens, cached_input_tokens, output_tokens };
    const labels = { tenant_id, purpose, model, ...(provider_id && { provider_id }) };
    const points = Object.entries(tokens).flatMap(([key, value]) =>
      value === null ? [] : [{ name: 'model_' + key, labels, value }]);
    if (points.length || outcome !== 'succeeded') return points;
    return [{ name: 'model_unknown_calls', labels, value: 1 }];
  }
});

metrics.defineDerived<AccessEvent & { type: AccessEvent['tool'] }>({
  stream: 'access', type: 'query', metric: 'page',
  map(event) {
    if ((event.channel !== 'mcp' && event.channel !== 'assistant') || event.tool !== 'query') return [];
    const pages = new Set(event.fields.returned.filter(page => page.recalled === true).map(page => page.id));
    return [...pages].map(page_id => ({ name: 'page_recalls', labels: { tenant_id: event.tenant_id, page_id }, value: 1 }));
  }
});

async function insert<S extends Stream>(client: PoolClient, stream: S, event: Events[S]) {
  const names = ['tenant_id', 'subject_id', 'fields', ...columns[stream],
    ...('tool_call_id' in event ? ['tool_call_id'] : []), ...(event.time ? ['time'] : [])];
  const values = names.map(name => event[name as keyof typeof event]);
  const { rows: [{ time }] } = await client.query<{ time: string }>(`
    insert into log_${stream} (${names.join(', ')})
    values (${names.map((_, index) => '$' + (index + 1)).join(', ')}) returning time::text`, values);
  await accumulate(client, stream, { ...event, type: 'tool' in event ? event.tool : event.type }, time);
}

function write(stream: 'audit', event: AuditEvent, client: PoolClient): Promise<void>;
function write<S extends 'access' | 'job'>(stream: S, event: Events[S], db: Database): Promise<void>;
async function write<S extends Stream>(stream: S, event: Events[S], connection: PoolClient | Database) {
  if (stream === 'audit') {
    if ('tx' in connection) throw new Error('Audit events require a transaction client');
    return insert(connection, stream, event);
  }
  if (!('tx' in connection)) throw new Error('Access and job events manage their own transaction');
  try {
    await connection.tx(client => insert(client, stream, event));
  } catch (error) {
    log.warn('event_write_failed', { stream, type: 'tool' in event ? event.tool : event.type, ...sqlstate(error) });
  }
}

export const accessLogOwner = `((r.principal_type = 'user' and r.principal_id = $2)
  or (not a.builtin and a.manager_user_id = $2)
  or (a.builtin and exists (select 1 from tenant where id = r.tenant_id and automation_user_id = $2)))`;
export const accessLogOwnerJoins = `left join agent a on r.principal_type = 'agent'
  and a.id = r.principal_id and a.tenant_id = r.tenant_id`;

// See docs/decisions/09-infra-and-observability.md. Audit before/after contain page bodies and
// cross-space references. Access returned lists recalled pages. Keep both out of responses.
const hidden = {
  access: " #- '{fields,returned}'",
  audit: ` #- '{fields,before}' #- '{fields,after}'
    || case when ${visibleReviewContext("(r.fields #> '{after,decision}')", '$2')}
      then '{}'::jsonb else jsonb_build_object('fields', (r.fields - 'before' - 'after')
        || '{"reason":"review_context_not_visible"}'::jsonb) end`,
  job: ''
} as const;

const conditions = {
  access: accessLogOwner,
  audit: 'r.space_id = any($2::uuid[])',
  job: "r.type in ('job_finished', 'model_call') and $2::uuid is not null"
} as const;

const cursorDate = z.iso.datetime({ offset: true });
const cursorPattern = /^([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?)([+-][0-9]{2}(?::[0-9]{2})?)\|([1-9][0-9]{0,18})$/;

function decodeCursor(cursor: string | undefined) {
  if (!cursor) return [null, null];
  const match = cursorPattern.exec(Buffer.from(cursor, 'base64url').toString());
  if (!match) throw new ApiError('invalid_input', 'Invalid log cursor');
  const [, timestamp, offset, id] = match;
  const iso = timestamp.replace(' ', 'T') + (offset.length === 3 ? offset + ':00' : offset);
  if (!cursorDate.safeParse(iso).success || BigInt(id) > 9223372036854775807n) {
    throw new ApiError('invalid_input', 'Invalid log cursor');
  }
  return [timestamp + offset, id];
}

async function query(db: Database, stream: Stream, { access, actorId, type, worker, from, to, limit, cursor }: {
  access: { tenant_id: string; read_space_ids: string[] }; actorId: string; type?: string; worker?: string;
  from: string; to: string;
  limit: number; cursor?: string;
}) {
  if (Date.parse(from) > Date.parse(to)) throw invalidField('from', 'Invalid time range', 'invalid_range');
  const [time, id] = decodeCursor(cursor);
  const rows = await db.query<{ cursor_time: string; id: string; item: object }>(`
    select r.time::text as cursor_time, r.id::text, v.item
    from log_${stream} r ${stream === 'access' ? accessLogOwnerJoins : ''}
    cross join lateral (select jsonb_strip_nulls(to_jsonb(r) - 'id' - 'tenant_id'${hidden[stream]}) as item) v
    where r.tenant_id = $1 and ${conditions[stream]}
      and r.time >= $3 and r.time < $4 and ($5::text is null or r.${stream === 'access' ? 'tool' : 'type'} = $5)
      ${stream === 'job' ? 'and ($9::text is null or r.name = $9)' : ''}
      and ($6::timestamptz is null or (r.time, r.id) < ($6::timestamptz, $7::bigint))
    order by r.time desc, r.id desc limit $8`,
  [access.tenant_id, stream === 'audit' ? access.read_space_ids : actorId,
    from, to, type ?? null, time, id, limit + 1, ...(stream === 'job' ? [worker ?? null] : [])]);
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    items: rows.slice(0, limit).map(row => row.item),
    next_cursor: last ? Buffer.from(`${last.cursor_time}|${last.id}`).toString('base64url') : null
  };
}

export const events = { write, query };
