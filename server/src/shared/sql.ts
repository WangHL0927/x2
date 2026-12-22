// Table state checks that several directories need (docs/decisions/10-code-and-dependencies.md).
// Aliases follow the queries that use them: d = draft, t = task, p = page; task checks use bare columns.

// Draft
export const draftOpen = "state in ('pending', 'queued_human')";
export const draftAttention = "(d.state = 'queued_human' or (d.state = 'pending' and d.review_error is not null))";
export const openDraftPages = `array[d.target_page_id] || array(
  select (item->>'page_id')::uuid from jsonb_array_elements(coalesce(d.absorbed, '[]'::jsonb)
    || case when d.organize->>'mode' = 'group' then d.organize->'entries' else '[]'::jsonb end) item
)`;

export const visibleReviewContext = (decision: string, readable: string) =>
  `array(select jsonb_array_elements_text(${decision}->'context_space_ids')) <@ ${readable}::text[]`;

// Task
export const expiredTaskRun = `exists (
  select 1 from conversation c join agent_run r on r.conversation_id = c.id
  where c.task_id = task.id and r.status = 'running' and r.lease_until <= clock_timestamp()
)`;
const ready = `((state = 'queued' and run_after <= now()) or
  (state = 'running' and (lease_until <= now() or ${expiredTaskRun})))`;
export const taskOpen = "state in ('queued', 'running')";
export const bodyTask = "kind in ('consolidate', 'correct', 'organize')";
export const readyTasks = `${taskOpen} and ${ready}`;

// Page
export const isOverview = (alias: string) => `exists (select from page member where member.overview_id = ${alias}.id)`;
// The overview line does not describe the detail's current revision.
export const staleDetail = (alias: string) => `(${alias}.overview_id is not null and ${alias}.overview_rev is distinct from ${alias}.rev)`;
export const indexFailed = (model = '$1') =>
  `(p.index_attempts >= 3 and p.index_error_rev is not distinct from p.rev and p.index_error_model is not distinct from ${model})`;
export const qualityTypes = "('wrong', 'stale', 'conflict', 'superseded')";
export const hasNegativeFeedback = `exists (select 1 from feedback f where f.page_id = p.id and f.rev = p.rev
  and f.type in ${qualityTypes})`;
// Feedback belongs to a revision. An acknowledged correction stays acknowledged across edits,
// but retrying the same task can produce a new generation. Select the newest task before testing its outcome.
export const pageReviewState = `
  select f.total as feedback_total, c.id as correction_id, c.generation as correction_generation,
    r.confirmed_by, r.confirmed_at,
    case when c.id is not null then jsonb_build_object('id', c.id, 'outcome', c.outcome) end as latest_correction,
    jsonb_build_object('rev', p.rev, 'feedback_total', f.total,
      'correction_id', c.id, 'correction_generation', c.generation) as snapshot,
    p.status = 'active' and (
      (f.total > 0 and (r.rev is distinct from p.rev or r.feedback_total is distinct from f.total))
      or (c.id is not null and (r.correction_id is distinct from c.id
        or r.correction_generation is distinct from c.generation))
    ) as needs_review
  from (select count(*)::int as total from feedback f
    where f.page_id = p.id and f.rev = p.rev and f.type in ${qualityTypes}) f
  left join (
    select t.id, t.generation, case when t.state = 'failed' then 'failed'
      when t.result @> '{"no_change": true}' then 'no_change' end as outcome
    from task t where t.kind = 'correct' and t.space_id = p.space_id and t.page_ids[1] = p.id
    order by t.created_at desc, t.id desc limit 1
  ) c on c.outcome is not null
  left join page_reviews r on r.page_id = p.id`;
export const needsReview = `(select review.needs_review from lateral (${pageReviewState}) review)`;

export function coldPageWindow(now: Date): [Date, Date] {
  return [new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000), now];
}

export const coldPagePredicate = (alias: string, from: string, to: string) =>
  `(${alias}.created_at < ${from} and not exists (
    select 1 from metric_page m where m.name = 'page_recalls' and m.value > 0
      and m.time between ${from} and ${to} and m.labels->>'page_id' = ${alias}.id::text
  ))`;

export const untaggedPagePredicate = (alias: string) => `cardinality(${alias}.tags) = 0`;

// Retrieval attribution, with the same whitespace definition used for browsing in textKey.
export const queryWhitespace = String.raw`U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'`;
export const searchQuery = `r.tool = 'query' and btrim(r.query, ${queryWhitespace}) <> ''`;
export const mcpSearchQuery = `r.channel = 'mcp' and ${searchQuery}`;
export const feedbackAttribution = `r.request_id = f.request_id
  and r.time between f.created_at - interval '168 hours' and f.created_at
  and r.principal_type = f.principal_type and r.principal_id = f.principal_id
  and r.key_id is not distinct from f.key_id`;
// Neither an overview nor its detail, nor a page released from an overview by hand and unchanged since.
export const unarrangedPage = `p.overview_id is null and p.overview_rev is distinct from p.rev and not ${isOverview('p')}`;
