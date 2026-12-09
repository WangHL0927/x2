// Table state checks that several directories need (docs/decisions/10-code-and-dependencies.md).
// Aliases follow the queries that use them: d = draft, t = task, p = page; task checks use bare columns.

// Draft
export const draftOpen = "state in ('pending', 'queued_human')";
export const draftAttention = "(d.state = 'queued_human' or (d.state = 'pending' and d.review_error is not null))";
export const openDraftPages = `array[d.target_page_id] || array(
  select (item->>'page_id')::uuid from jsonb_array_elements(coalesce(d.absorbed, '[]'::jsonb)) item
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
export const bodyTask = "kind in ('consolidate', 'correct')";
export const readyTasks = `${taskOpen} and ${ready}`;

// Page
export const indexFailed = (model = '$1') =>
  `(p.index_attempts >= 3 and p.index_error_rev is not distinct from p.rev and p.index_error_model is not distinct from ${model})`;
export const qualityTypes = "('wrong', 'stale', 'conflict', 'superseded')";
export const hasNegativeFeedback = `exists (select 1 from feedback f where f.page_id = p.id and f.rev = p.rev
  and f.type in ${qualityTypes})`;
export const needsReview = `(${hasNegativeFeedback} or coalesce((
  select t.state = 'failed' or t.result @> '{"no_change": true}'
  from task t where t.kind = 'correct' and t.space_id = p.space_id and t.page_ids @> array[p.id]
  order by t.created_at desc, t.id desc limit 1
), false))`;

// Retrieval attribution, with the same whitespace definition used for browsing in textKey.
export const queryWhitespace = String.raw`U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'`;
export const searchQuery = `r.tool = 'query' and btrim(r.query, ${queryWhitespace}) <> ''`;
export const mcpSearchQuery = `r.channel = 'mcp' and ${searchQuery}`;
export const feedbackAttribution = `r.request_id = f.request_id
  and r.time between f.created_at - interval '168 hours' and f.created_at
  and r.principal_type = f.principal_type and r.principal_id = f.principal_id
  and r.key_id is not distinct from f.key_id`;
