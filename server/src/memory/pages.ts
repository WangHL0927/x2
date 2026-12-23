import { Jieba } from '@node-rs/jieba';
import { dict } from '@node-rs/jieba/dict.js';
import type { z } from 'zod';
import { spaceName, access, spaceAccessSql } from '../access/index.ts';
import type { Access } from '../access/index.ts';
import { submitterJoins, submitterRef } from '../access/index.ts';
import { findProjectByName, projectByName } from '../catalog/index.ts';
import type { Context, PrincipalRef } from '../access/index.ts';
import type { Database } from '../shared/index.ts';
import { ApiError, notFound } from '../shared/index.ts';
import { parse } from '../shared/index.ts';
import type { Kind } from '../shared/index.ts';
import { loadEmbedding, EmbeddingError } from '../ai/index.ts';
import type { Embedding } from '../ai/index.ts';
import { enqueueTask } from '../tasks/index.ts';
import { textKey } from '../shared/index.ts';
import { events } from '../shared/index.ts';
import { feedbackBatchInput, feedbackItemInput, feedbackRequestIdPattern, memoryQueryInput, queryInput, readInput, relatedInput } from './inputs.ts';
import { hasNegativeFeedback, isOverview, needsReview, staleDetail, pageReviewState, qualityTypes, queryWhitespace } from '../shared/index.ts';
import { coldPagePredicate, coldPageWindow, untaggedPagePredicate } from '../shared/index.ts';

const jieba = Jieba.withDict(dict);

export type Content = { kind: Kind; title: string; body: string };
export type Page = Content & {
  id: string;
  space_id: string;
  rev: number;
  status: 'active' | 'archived' | 'deleted';
  created_at: Date;
  updated_at: Date;
  tags: string[];
};

export type PageManifest = Pick<Page, 'id' | 'title' | 'rev' | 'tags' | 'updated_at'> & {
  chars: number;
  headings: string[];
  overview_id: string | null;
  is_overview: boolean;
};

// Use headings from the current indexed revision, preserving their order within the page.
export const pageManifestColumns = `p.id, p.title, p.rev, p.tags, p.updated_at, char_length(p.body) as chars,
  array(select heading_path from page_chunk where page_id = p.id and p.embedding_rev = p.rev and heading_path <> ''
    group by heading_path order by min(ordinal)) as headings,
  p.overview_id, ${isOverview('p')} as is_overview`;

const agentReadLimit = 20_000;

function logRead(ctx: Context, tool: 'query' | 'read', q: string | null,
  returned: { id: string; rev: number; recalled?: boolean }[], degraded: boolean | null = null,
  details?: { durationMs: number; project: { id: string; name: string } | null | undefined }) {
  const { actor, channel } = ctx;
  // Only external queries accept a project hint. Never log unrecognized input.
  const project = details?.project;
  const scope = !details || (channel !== 'mcp' && channel !== 'api' && channel !== 'console') ? {}
    : project ? { project_status: 'resolved' as const, project_id: project.id, project_name: project.name }
    : { project_status: project === undefined ? 'omitted' as const : 'unknown' as const };
  return events.write('access', {
    tenant_id: actor.tenant_id, subject_id: tool === 'read' ? returned[0].id : undefined,
    request_id: ctx.request_id, principal_type: actor.principal_type, principal_id: actor.id, key_id: actor.key_id,
    channel: ctx.channel, tool, query: q, hit_count: tool === 'query' ? returned.length : null, degraded,
    fields: { returned, ...(details && { duration_ms: details.durationMs }), ...scope }
  }, ctx.db);
}

const pageProjects = `array(select pr.name from page_project pp join project pr on pr.id = pp.project_id
  where pp.page_id = p.id order by pr.name)`;

const projectMatch = `exists (select 1 from page_project pp where pp.page_id = p.id and pp.project_id = $7)`;

function visibleDrafts(spaces: '$1') {
  return `left join draft d on d.id = p.draft_id and d.space_id = any(${spaces}::uuid[])
    left join draft original on original.id = d.generated_from_draft_id and original.space_id = any(${spaces}::uuid[])`;
}

const draftVisible = 'd.id is not null and (d.generated_from_draft_id is null or original.id is not null)';
type Origin = { kind: 'hidden' | 'system' }
  | { kind: 'draft'; draft_id: string; submitter: PrincipalRef };

const originSql = `case
  when p.draft_id is null then '{"kind":"system"}'::jsonb
  when ${draftVisible} then jsonb_build_object('kind', 'draft', 'draft_id', d.id,
    'submitter', ${submitterRef})
  else '{"kind":"hidden"}'::jsonb end`;

function snippet(body: string, terms: string[], exactAt: number) {
  let at = Math.max(0, exactAt - 1);
  if (exactAt <= 0 && terms.length) {
    const lower = body.toLowerCase();
    const positions = terms.map(term => lower.indexOf(term.toLowerCase())).filter(index => index >= 0);
    if (positions.length) at = Array.from(body.slice(0, Math.min(...positions))).length;
  }
  const chars = Array.from(body);
  const start = Math.max(0, at - 60);
  return (start ? '…' : '') + chars.slice(start, start + 240).join('')
    + (chars.length > start + 240 ? '…' : '');
}

type MatchRoute = 'keyword' | 'vector';
type Hit = Pick<Page, 'id' | 'rev' | 'space_id' | 'title' | 'body' | 'kind' | 'updated_at' | 'tags'> & {
  projects: string[];
  exact_at: number;
  matched_by: MatchRoute[];
  similarity: number | null;
  chunk_text: string | null;
  chunk_heading: string | null;
  manifest?: PageManifest;
  source_type?: string | null;
  observed_at?: string[] | null;
  has_negative_feedback?: boolean;
  needs_review?: boolean;
  latest_correction?: { id: string; outcome: 'failed' | 'no_change' } | null;
  change?: 'created' | 'updated';
  absorbed_count?: number;
};

export function queryTerms(text: string) {
  const key = textKey(text);
  return [...new Set([key, ...jieba.cut(key).map(textKey)].filter(term => /[\p{L}\p{N}]/u.test(term)))];
}

const shortCommit = /^[a-f0-9]{7,39}$/;
const identifierFormats = [
  shortCommit, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,
  /^#\d{1,12}$/, /^[a-z][a-z0-9_]*[-_]\d+$/, /^e\d{3,}$/,
  /^(?=.*\d{3})(?=.*\d[a-z])[a-z0-9]{8,}$/
];

// Only literal ASCII identifiers enter the database pattern. Never strip a repository from repo#123.
function identifierQuery(key: string, projectId: string | null) {
  const tokens = key.match(/(?<![a-z0-9_#-])(?:#\d+|[a-z0-9][a-z0-9_-]{2,63})(?![a-z0-9_-])/g) ?? [];
  const ids = [...new Set(tokens.filter(token => identifierFormats.some(format => format.test(token))))];
  if (!ids.length) return;
  // Issue numbers repeat across repositories. Only boost them in a question within a known project.
  const standalone = ids.includes(key);
  const scopedIssue = !standalone && ids.every(id => id.startsWith('#'));
  if (scopedIssue && !projectId) return;
  const literals = standalone || scopedIssue ? ids : ids.filter(id => !id.startsWith('#'));
  const alternatives = literals.map(id => shortCommit.test(id) ? `${id}(?:[a-f0-9]{${40 - id.length}})?` : id);
  const pattern = `(?<![a-z0-9_#-])(?:${alternatives.join('|')})(?![a-z0-9_-])`;
  // A bare number can also be a date or an ordinary search term.
  return { pattern, scopedIssue, only: standalone && !/^\d+$/.test(key) };
}

async function searchMatches(db: Database, spaceIds: string[],
  input: Omit<z.infer<typeof memoryQueryInput>, 'spaces' | 'project' | 'q'>,
  projectId: string | null, mode: 'memory' | 'review' | 'httpUser' | 'httpAgent', terms: string[], titleQuery: string,
  embedding: Embedding, vector: number[] | null, browse: boolean, excludeIds: string[] = [], readableSpaceIds = spaceIds,
  options: { coldWindow?: ReturnType<typeof coldPageWindow>; identifier?: ReturnType<typeof identifierQuery>; pinning?: boolean } = {}) {
  const { coldWindow, identifier, pinning } = options;
  const related = mode === 'review';
  const http = mode === 'httpUser' || mode === 'httpAgent';
  const visible = `p.space_id = any($1::uuid[]) and p.status = 'active'
    and p.id <> all($6::uuid[]) and ($8::text is null or p.kind = $8)
    ${input.project_only ? `and ${projectMatch}` : ''}
    ${pinning && projectId && !input.project_only ? `and (${projectMatch} or not exists (
      select from page_project pp join project pr on pr.id = pp.project_id
      where pp.page_id = p.id and not pr.is_default
    ))` : ''}
    ${input.has_negative_feedback ? `and ${hasNegativeFeedback}` : ''}
    ${input.needs_review ? `and ${needsReview}` : ''}
    ${coldWindow ? `and ${coldPagePredicate('p', '$15', '$16')}` : ''}
    ${input.untagged ? `and ${untaggedPagePredicate('p')}` : ''}`;
  const orderFields = input.sort === 'updated' ? ['updated_at desc', 'id']
    : ['exact_match desc', 'in_project desc', 'score desc', 'updated_at desc', 'id'];
  const inProject = input.project_only ? 'true' : projectMatch;

  // exact_at is a one-based body position, -1 for title/tag only, or 0 for no identifier match.
  const result = await db.query<{ total: number } & (Hit | { id: null })>(`
    with eligible as (
      select p.id, p.tags, p.title_key, p.updated_at, ${inProject} as in_project, p.embedding_model,
        case when $13::text is null ${identifier?.scopedIssue ? `or not ${inProject}` : ''} then 0
          else coalesce(nullif(regexp_instr(p.body, $13, 1, 1, 0, 'i'), 0),
            case when p.title_key ~* $13 or array_to_string(p.tags, ' ') ~* $13 then -1 else 0 end)
        end as exact_at
      from page p where ${visible}
    ),
    keyword as (
      select p.id, matches.term_count, row_number() over (
        order by (p.exact_at <> 0) desc, matches.score desc nulls last, p.updated_at desc, p.id
      ) as rank
      from eligible p cross join lateral (
        select sum(score) as score, count(*) as term_count from (
          select (case when term = any(p.tags) then 3 else 0 end)
            + (case when (char_length(term) >= 2 or term = $12) and position(term in p.title_key) > 0
              then 1 else 0 end) as score
          from unnest($2::text[]) as term
        ) scores where score > 0
      ) matches where p.exact_at <> 0 or matches.term_count > 0
      order by rank limit 50
    ),
    vector as (
      select p.id, best.ordinal, round((1 - best.distance)::numeric, 4)::float8 as similarity,
        row_number() over (order by best.distance, p.id) as rank
      from eligible p cross join lateral (
        select c.ordinal, c.embedding operator(public.<=>) $3::public.vector as distance
        from page_chunk c where c.page_id = p.id and $3::public.vector is not null
          and p.embedding_model = $9
        order by distance, c.ordinal limit 1
      ) best where ($10::float8 = 0 or 1 - best.distance >= $10)
      order by rank limit 50
    ),
    matched as (
      select id, coalesce(1::float8 / (60 + k.rank), 0) + coalesce(1::float8 / (60 + v.rank), 0) as score,
        array_remove(array[case when k.rank is not null then 'keyword' end,
          case when v.rank is not null then 'vector' end], null) as matched_by, v.ordinal, v.similarity, k.term_count
      from keyword k full join vector v using (id)
    ),
    candidates as (
      select e.id, e.in_project, e.updated_at, e.exact_at, e.exact_at <> 0 as exact_match, m.score, coalesce(m.matched_by, '{}'::text[]) as matched_by,
        m.ordinal, m.similarity
      from eligible e left join matched m on m.id = e.id
      where $11 or (m.id is not null ${related ? '' : `and (
        e.exact_at <> 0 or m.similarity is not null or $3::public.vector is null or e.embedding_model is distinct from $9
          or m.term_count >= least(2, cardinality($2::text[]))
      )`})
    )
    select tally.total, p.id, p.rev, p.space_id, p.title, p.body, p.tags,
      p.kind, p.updated_at, batch.exact_at, batch.matched_by, batch.similarity, c.text as chunk_text, c.heading_path as chunk_heading,
      ${pageProjects} as projects
      ${related ? `, (select row_to_json(m) from (select ${pageManifestColumns}) m) as manifest,
        case when ${draftVisible} then d.source_type end as source_type,
        case when ${draftVisible} then jsonb_path_query_array(d.evidence,
          '$[*].observed_at ? (@.type() == "string")') end as observed_at` : ''}
      ${mode === 'httpUser' ? ', review.latest_correction, review.needs_review' : ''}
      ${http ? `,
        ${mode === 'httpUser' ? 'review.feedback_total > 0' : hasNegativeFeedback} as has_negative_feedback,
        case when p.rev = 1 then 'created' else 'updated' end as change,
        (select count(*)::int from page absorbed
          where absorbed.status = 'archived' and absorbed.superseded_by = p.id
            and absorbed.space_id = any($14::uuid[])) as absorbed_count` : ''}
    from (select count(*)::int as total from candidates) tally
    left join (
      select * from candidates order by ${orderFields.join(', ')} limit $4 offset $5
    ) batch on true
    left join page p on p.id = batch.id
    left join page_chunk c on p.embedding_rev = p.rev and c.page_id = p.id and c.ordinal = batch.ordinal
    ${mode === 'httpUser' ? `left join lateral (${pageReviewState}) review on true` : ''}
    ${related ? visibleDrafts('$1') : ''}
    order by ${orderFields.map(field => 'batch.' + field).join(', ')}`,
  [spaceIds, terms, vector && JSON.stringify(vector), input.rows, (input.page - 1) * input.rows,
    excludeIds, projectId, input.kind ?? null, embedding.modelLabel, embedding.minSimilarity, browse, titleQuery, identifier?.pattern ?? null,
    ...(http ? [readableSpaceIds] : []), ...(coldWindow ?? [])]);

  const hits = result.filter(row => row.id !== null).map(({ total, ...hit }) => hit);
  return { hits, total: result[0].total };
}

export async function relatedReviewPages(db: Database, rights: Access, title: string, body: string, tags: string[],
  excludeId: string | null, embedding: Embedding, budget: NonNullable<Context['runBudget']>) {
  const terms = [...new Set([title, ...tags].flatMap(queryTerms))];
  const [vector] = await embedding.embed([`${title}\n\n${body}`], undefined, undefined, budget);
  const { hits } = await searchMatches(db, rights.read_space_ids,
    { rows: 5, page: 1 }, null, 'review', terms, textKey(title), embedding, vector, false, excludeId ? [excludeId] : []);
  return hits.map(({ manifest, kind, space_id, source_type, observed_at }) => ({
    ...manifest!, kind, space_id,
    ...(source_type && { source_type }),
    ...(observed_at?.length && { observed_at })
  }));
}

export async function query(ctx: Context, raw: unknown, signal?: AbortSignal) {
  const started = performance.now();
  const { db, actor } = ctx;
  const http = ctx.channel === 'console' || ctx.channel === 'api';
  const input: z.infer<typeof memoryQueryInput> = http ? parse(memoryQueryInput, raw) : { ...parse(queryInput, raw), page: 1 };
  const coldWindow = input.cold ? coldPageWindow(new Date()) : undefined;
  const rights = await access(db, actor);
  const selected = rights.spaces.filter(space => input.spaces === undefined || input.spaces.includes(space.space));
  const lookup = http ? projectByName : findProjectByName;
  const project = input.project ? await lookup(db, rights.tenant_id, input.project) : undefined;
  const projectId = project?.id ?? null;
  const spaceIds = selected.map(space => space.id);
  const embedding = ctx.embedding ?? await loadEmbedding(db, rights.tenant_id);
  const key = textKey(input.q);
  const identifier = identifierQuery(key, projectId);
  const terms = identifier?.only ? [] : queryTerms(input.q);
  const browse = key === '';
  let vector: number[] | null = null;
  let degraded: boolean | null = null;
  if (!browse && !identifier?.only) {
    try {
      [vector] = await embedding.embed([input.q], signal, undefined, ctx.runBudget, 1);
      degraded = false;
    } catch (error) {
      if (!(error instanceof EmbeddingError)) throw error;
      degraded = true;
    }
  }
  const mode = !http ? 'memory' : actor.principal_type === 'user' ? 'httpUser' : 'httpAgent';
  const options = { coldWindow, identifier };
  const pinned = browse || input.kind ? [] : (await searchMatches(db, spaceIds,
    { ...input, kind: 'rule', rows: 3, page: 1 }, projectId, mode,
    terms, key, embedding, vector, browse, [], rights.read_space_ids, { ...options, pinning: true })).hits;
  const { hits, total } = await searchMatches(db, spaceIds, input, projectId, mode,
    terms, key, embedding, vector, browse, pinned.map(hit => hit.id), rights.read_space_ids, options);
  const spaceNames = new Map(selected.map(space => [space.id, space.space]));
  const mapHit = (hit: Hit) => queryHit(hit, spaceNames.get(hit.space_id)!, terms);
  const metadata = { request_id: ctx.request_id, ...(degraded && { degraded }), ...(browse && { browse: true as const }) };
  const result = { ...metadata, pinned: pinned.map(mapHit), hits: hits.map(mapHit), ...(http && { total }) };
  if (!input.project_only && !input.has_negative_feedback && !input.needs_review && !input.cold && !input.untagged) {
    const durationMs = Number((performance.now() - started).toFixed(2));
    const returned = [...pinned, ...hits].map(({ id, rev, matched_by, similarity }, index) => ({
      id, rev, recalled: !browse, rank: index + 1, matched_by, similarity, pinned: index < pinned.length
    }));
    void logRead(ctx, 'query', input.q, returned, degraded, { durationMs, project });
  }
  return result;
}

function queryHit(hit: Hit, space: string, terms: string[]) {
  const { space_id, body, exact_at, chunk_text, chunk_heading, matched_by, similarity, ...fields } = hit;
  const vectorHit = matched_by.includes('vector');
  return { ...fields, space, snippet: snippet(exact_at > 0 ? body : chunk_text ?? body, vectorHit ? [] : terms, exact_at),
    ...(exact_at <= 0 && chunk_heading !== null && { snippet_heading: chunk_heading }) };
}

const readLimit = 100000;

export function readBody(body: string, offset: number, limit = agentReadLimit) {
  const chars = Array.from(body);
  const end = offset + limit;
  return { body: chars.slice(offset, end).join(''), next_offset: end < chars.length ? end : null };
}

export async function read(ctx: Context, raw: unknown) {
  const { db, actor } = ctx;
  const input = parse(readInput, raw);
  const rights = await access(db, actor);
  const http = ctx.channel === 'console' || ctx.channel === 'api';
  const userReview = http && actor.principal_type === 'user';
  const page = await db.one<Omit<Page, 'space_id' | 'created_at'> & {
    origin: Origin; space: string;
    superseded_by: { id: string; title?: string; status: Page['status'] } | null;
    overview: { id: string; title: string } | null;
    stale_details: { id: string; title: string }[] | null;
    projects: string[]; evidence_snippet?: string | null; tags_locked?: boolean; recalls_30d?: number;
  }>(`
    select p.id, p.kind, p.status, p.title, p.body, p.rev, p.updated_at, p.tags,
      ${spaceName} as space, ${pageProjects} as projects, ${originSql} as origin,
      case when successor.id is not null then jsonb_build_object('id', successor.id, 'status', successor.status)
        || case when successor.status = 'deleted' then '{}'::jsonb
            else jsonb_build_object('title', successor.title) end end as superseded_by,
      (select jsonb_build_object('id', o.id, 'title', o.title) from page o where o.id = p.overview_id) as overview,
      (select jsonb_agg(jsonb_build_object('id', detail.id, 'title', detail.title) order by detail.title, detail.id)
        from page detail where detail.overview_id = p.id and ${staleDetail('detail')}) as stale_details
      ${userReview ? `, review.latest_correction, jsonb_build_object(
        'needs_review', review.needs_review, 'snapshot', review.snapshot,
        'confirmed_by', review.confirmed_by, 'confirmed_at', review.confirmed_at) as review` : ''}
      ${http ? `, stats.feedback, stats.noted_quality_feedback, p.tags_locked,
        (select coalesce(sum(m.value), 0) from metric_page m
          where m.name = 'page_recalls' and m.labels = jsonb_build_object('tenant_id', $3::uuid, 'page_id', p.id)
            and m.time >= date_trunc('day', now(), 'UTC') - 29 * interval '24 hours'
            and m.time < public.time_bucket('1 hour', now()) + interval '1 hour') as recalls_30d,
        case when ${draftVisible} then (select btrim(e->>'snippet') from jsonb_array_elements(d.evidence) e
          where btrim(coalesce(e->>'snippet', '')) <> '' limit 1) end as evidence_snippet` : ''}
    from page p join space s on s.id = p.space_id
    ${visibleDrafts('$1')} ${submitterJoins}
    ${userReview ? `cross join lateral (${pageReviewState}) review` : ''}
    ${http ? `cross join lateral (
      select coalesce(jsonb_object_agg(type, count), '{}'::jsonb) as feedback,
        coalesce(sum(noted), 0)::int as noted_quality_feedback
      from (
        select type, count(*)::int as count,
          count(*) filter (where type in ${qualityTypes} and btrim(note, ${queryWhitespace}) <> '') as noted
        from feedback where page_id = p.id and rev = p.rev group by type
      ) counts
    ) stats` : ''}
    left join page successor on successor.id = p.superseded_by and successor.space_id = any($1::uuid[])
    where p.space_id = any($1::uuid[]) and p.id = $2 and p.status <> 'deleted'`,
  [rights.read_space_ids, input.id, ...(http ? [actor.tenant_id] : [])]);
  if (!page) notFound();
  if (input.offset > 0 && input.rev !== undefined && input.rev !== page.rev) {
    const error = new ApiError('page_changed', 'Page changed');
    error.body.details.context = { rev: page.rev };
    throw error;
  }
  void logRead(ctx, 'read', null, [{ id: page.id, rev: page.rev }]);
  const { superseded_by, overview, stale_details, ...current } = page;
  const internal = ctx.channel === 'assistant' || ctx.channel === 'review' || ctx.channel === 'curate';
  return { ...current, ...(superseded_by && { superseded_by }), ...(overview && { overview }),
    ...(stale_details && { stale_details }), request_id: ctx.request_id,
    ...readBody(current.body, input.offset, internal ? ctx.readLimit?.() : readLimit) };
}

export async function relatedPages({ db, actor }: Context, raw: unknown) {
  const { id, include_reason } = parse(relatedInput, raw);
  const rights = await access(db, actor);
  const result = await db.one<{ items: unknown[] }>(`
    with origin as (
      select id, lower(body) as body, tags from page
      where id = $1 and status <> 'deleted' and space_id = any($2::uuid[])
    ), matches as (
      select p.id, p.title, p.updated_at,
        char_length(p.title) >= 4 and strpos(origin.body, lower(p.title)) > 0 as referenced,
        (select count(*) from (select unnest(origin.tags) intersect select unnest(p.tags)) shared) as shared_tags,
        exists (select from page_project source join page_project candidate using (project_id)
          where source.page_id = origin.id and candidate.page_id = p.id) as same_project
      from origin cross join page p
      where p.id <> origin.id and p.status = 'active' and p.space_id = any($2::uuid[])
    ), ranked as (
      select id, title, updated_at,
        case when referenced then 1 when shared_tags > 0 then 2 else 3 end as priority,
        case when not referenced then shared_tags else 0 end as tag_rank
      from matches where referenced or shared_tags > 0 or same_project
      order by priority, tag_rank desc, updated_at desc, id limit 5
    )
    select coalesce((select jsonb_agg(jsonb_build_object('id', id, 'title', title) ||
      case when $3 then jsonb_build_object('reason', case priority
        when 1 then 'reference' when 2 then 'tag' else 'project' end) ||
        case when priority = 2 then jsonb_build_object('shared_tag_count', tag_rank) else '{}'::jsonb end
      else '{}'::jsonb end
      order by priority, tag_rank desc, updated_at desc, id) from ranked), '[]') as items
    from origin`, [id, rights.read_space_ids, include_reason ?? false]);
  return result ?? notFound();
}

type FeedbackItem = z.infer<typeof feedbackItemInput>;
type FeedbackMetadata = Omit<z.infer<typeof feedbackBatchInput>, 'items'>;
type FeedbackFailure = 'not_found' | 'request_not_found' | 'request_page_mismatch';
type FeedbackRow = {
  page_id: string;
  rev: number;
  trigger_correct: boolean | null;
  position: number;
  reason: FeedbackFailure | null;
  feedback_id: string | null;
  // Orders advisory locks when one batch spans spaces.
  space: string;
};

function missingFeedbackAttribution(item: FeedbackItem) {
  if ((item.type === 'helpful' || item.type === 'irrelevant') && !item.request_id) {
    return new ApiError('request_id_required', 'Relevance feedback requires request_id');
  }
}

function feedbackFailure(reason: FeedbackFailure) {
  switch (reason) {
    case 'not_found': return new ApiError(reason, 'Resource not found');
    case 'request_not_found': return new ApiError(reason, 'Attributed read request is unavailable');
    case 'request_page_mismatch': return new ApiError(reason, 'Page revision was absent from the read result');
  }
}

function acceptedFeedback() {
  return { accepted: true as const };
}

async function writeFeedback({ db, actor, channel }: Context, items: (FeedbackItem & { position: number })[],
  metadata: FeedbackMetadata) {
  // Batch retries must return the saved receipt even when a concurrent insert was invisible to this
  // statement's snapshot. Upsert by key after reducing each group to its first valid item.
  const sql = `
    with visible_spaces as (${spaceAccessSql}),
    incoming as (
      select i.*, case when $4::uuid is null then 'user:' || $1::uuid
        else coalesce($7::text, 'key:' || $4::uuid || ':' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD'))
      end as session_key
      from jsonb_to_recordset($5::jsonb) as i(position int, page_id uuid, rev int, type text,
        note text, request_id text)
    ),
    checked as materialized (
      select i.*, ${spaceName} as space,
        feedback_dedup_key(coalesce($4::uuid, $1::uuid), session_key, i.rev, i.type, i.request_id) as dedup_key,
        case
          when rights.id is null or i.rev > p.rev then 'not_found'
          when i.request_id is not null and trace.total <> 1 then 'request_not_found'
          when i.request_id is not null and not trace.matched then 'request_page_mismatch'
        end as reason
      from incoming i
      left join page p on p.id = i.page_id
      left join space s on s.id = p.space_id
      left join visible_spaces rights on rights.id = p.space_id
      left join lateral (
        select count(*) as total, bool_or(matched) as matched
        from (
          select fields->'returned' @> jsonb_build_array(jsonb_build_object('id', i.page_id, 'rev', i.rev)) as matched
          from log_access
          where request_id = i.request_id and tenant_id = $2
            and octet_length(request_id) = 36 and request_id ~ '${feedbackRequestIdPattern}'
            and time >= now() - interval '168 hours' and time <= clock_timestamp()
            and principal_type = $3 and principal_id = $1::uuid and key_id is not distinct from $4::uuid
          limit 2
        ) candidates
      ) trace on true
    ),
    saved as (
      insert into feedback (page_id, rev, type, principal_type, principal_id, key_id, note, channel, session_key, request_id)
      select distinct on (page_id, dedup_key) page_id, rev, type, $3, $1::uuid, $4::uuid, note, $6, session_key, request_id
      from checked where reason is null
      order by page_id, dedup_key, position
      on conflict (page_id, dedup_key) do update set note = coalesce(nullif(excluded.note, ''), feedback.note)
      returning id, page_id, dedup_key, rev,
        (xmax = 0 and note is not null and type in ${qualityTypes}) as trigger_correct
    )
    select c.position, c.reason, saved.id as feedback_id, c.space,
      saved.page_id, saved.rev, saved.trigger_correct
    from checked c
    left join saved on saved.page_id = c.page_id and saved.dedup_key = c.dedup_key
    order by c.position`;
  const params = [actor.id, actor.tenant_id, actor.principal_type, actor.key_id ?? null,
    JSON.stringify(items.map(({ position, page_id, rev, type, note, request_id }) => ({
      position, page_id, rev, type, note: note?.trim() ? note.toWellFormed() : null, request_id
    }))), channel, metadata.session_id ?? null];
  const automatic = channel === 'api' || channel === 'mcp';
  if (channel !== 'console' && !automatic) return db.query<FeedbackRow>(sql, params);
  return db.tx(async client => {
    const { rows } = await client.query<FeedbackRow>(sql, params);
    const triggered = new Set<string>();
    // Batches can include multiple spaces. Acquire advisory locks in a stable order.
    const eligible = rows.filter(row => row.trigger_correct && row.feedback_id);
    eligible.sort((a, b) => a.space < b.space ? -1 : a.space > b.space ? 1 : a.position - b.position);
    for (const row of eligible) {
      if (triggered.has(row.feedback_id!)) continue;
      triggered.add(row.feedback_id!);
      await enqueueTask(client, { tenantId: actor.tenant_id, kind: 'correct', pageIds: [row.page_id],
        expectedRev: row.rev, input: { feedback_ids: [row.feedback_id!], ...(automatic && { auto: true }) } });
    }
    return rows;
  });
}

export async function feedback(ctx: Context, raw: unknown) {
  const { items, ...metadata } = parse(feedbackBatchInput, raw);
  const valid: (FeedbackItem & { position: number })[] = [];
  const receipts: (ReturnType<ApiError['toObject']> | ReturnType<typeof acceptedFeedback>)[] = [];
  for (const [position, rawItem] of items.entries()) {
    try {
      const item = parse(feedbackItemInput, rawItem);
      const missing = missingFeedbackAttribution(item);
      if (missing) throw missing;
      valid.push({ ...item, position });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      receipts[position] = error.toObject();
    }
  }
  if (valid.length) {
    for (const row of await writeFeedback(ctx, valid, metadata)) {
      receipts[row.position] = row.reason ? feedbackFailure(row.reason).toObject() : acceptedFeedback();
    }
  }
  return { items: receipts };
}
