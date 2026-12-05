import type { Actor } from '../access/index.ts';
import { access } from '../access/index.ts';
import type { Database } from '../shared/index.ts';
import { notFound } from '../shared/index.ts';
import type { AnalysisStatus } from '../ai/index.ts';
import type { Message } from './conversations.ts';

type ReplayDecision = { run_id?: string; reason: string; context_space_ids?: string[] };
type ReplayRun = { id: string; error: string | null; decision?: { state: string; reason: string } };

type AnalysisReplay = {
  run_id: string; tool_call_id: string; visible: boolean; status: AnalysisStatus;
  requests: number; tokens: number | null;
};

const latestRun = `left join lateral (
  select id, started_at, finished_at from agent_run where conversation_id = c.id
  order by attempt desc limit 1
) latest on true`;

const runMetrics = (tenant: '$1' | '$2') => `
  round(extract(epoch from latest.finished_at - latest.started_at) * 1000)::int as duration_ms,
  (select count(*)::int from conversation_message m where m.conversation_id = c.id
    and m.run_id = latest.id and m.role = 'assistant') as steps,
  (select sum(coalesce((fields->>'input_tokens')::bigint, 0) + coalesce((fields->>'output_tokens')::bigint, 0))::int
    from log_job where tenant_id = ${tenant} and type = 'model_call' and subject_id = latest.id
      and time >= latest.started_at and (latest.finished_at is null or time <= latest.finished_at)
      and (fields->>'input_tokens' is not null or fields->>'output_tokens' is not null)) as tokens`;

export async function listBuiltinConversations(db: Database, actor: Actor, agentId: string, page: number, rows: number) {
  const rights = await access(db, actor);
  const exists = await db.one('select id from agent where tenant_id = $1 and id = $2 and builtin', [actor.tenant_id, agentId]);
  if (!exists) notFound();
  return db.one(`
    with visible as (
      select c.id, c.title, c.updated_at, coalesce(d.state, t.state) as state,
        case when d.id is not null then jsonb_build_object('draft_id', d.id)
          else jsonb_build_object('task_id', t.id, 'kind', t.kind, 'page_count', cardinality(t.page_ids)) end as subject
      from conversation c
      left join draft d on d.id = c.draft_id
      left join task t on t.id = c.task_id and t.tenant_id = c.tenant_id
      where c.tenant_id = $1 and c.agent_id = $2 and coalesce(d.space_id, t.space_id) = any($3::uuid[])
    ), batch as (
      select * from visible order by updated_at desc, id desc offset $4 limit $5
    ), items as (
      select c.*, ${runMetrics('$1')} from batch c ${latestRun}
    )
    select (select count(*)::int from visible) as total,
      coalesce(jsonb_agg((to_jsonb(items) - 'subject') || subject order by updated_at desc, id desc), '[]') as items from items`,
  [actor.tenant_id, agentId, rights.read_space_ids, (page - 1) * rows, rows]);
}

export async function conversationByDraft(db: Database, actor: Actor, draftId: string) {
  const rights = await access(db, actor);
  const found = await db.one<{ id: string | null }>(`
    select c.id from draft d left join conversation c on c.draft_id = d.id and c.tenant_id = $3
    where d.id = $1 and d.space_id = any($2::uuid[])`, [draftId, rights.read_space_ids, actor.tenant_id]);
  if (!found) notFound();
  return found.id ? { id: found.id } : null;
}

export async function getBuiltinConversation(db: Database, actor: Actor, id: string) {
  const rights = await access(db, actor);
  const conversation = await db.one<{
    messages: Message[]; files: { path: string; content: string }[];
    runs: ReplayRun[]; draft_state: string | null; decision: ReplayDecision | null;
    analysis: AnalysisReplay[]; hidden_parent: boolean; draft_id: string | null; task_id: string | null;
    duration_ms: number | null; steps: number; tokens: number | null;
  }>(`
    select c.id, c.agent_id, a.name as agent_name, c.draft_id, c.task_id, c.title, c.updated_at,
      d.state as draft_state, d.decision, ${runMetrics('$2')},
      coalesce((select jsonb_agg(to_json(m) order by m.seq) from conversation_message m
        where m.conversation_id = c.id), '[]') as messages,
      coalesce((select jsonb_agg(jsonb_build_object('path', f.path, 'content', f.content) order by f.path)
        from agent_file f where f.conversation_id = c.id), '[]') as files,
      coalesce((select jsonb_agg(r order by r.attempt) from (
        select id, status, error, started_at, finished_at, attempt, profile_rev
        from agent_run where conversation_id = c.id) r), '[]') as runs,
      coalesce((select jsonb_agg(to_jsonb(ar)) from (
        select r.id as run_id, a.tool_call_id, a.space_ids <@ $3::uuid[] as visible, a.status,
          usage.requests, usage.tokens
        from agent_run r join agent_result a on a.run_id = r.id
        cross join lateral (
          select count(*)::int as requests,
            sum(coalesce((fields->>'input_tokens')::bigint, 0) + coalesce((fields->>'output_tokens')::bigint, 0))
              filter (where fields->>'input_tokens' is not null or fields->>'output_tokens' is not null) as tokens
          from log_job where tenant_id = $2 and type = 'model_call' and subject_id = r.id
            and tool_call_id = a.tool_call_id and time >= r.started_at
            and (r.finished_at is null or time <= r.finished_at)
        ) usage
        where r.conversation_id = c.id
      ) ar), '[]') as analysis,
      (parent.id is not null and not (parent.space_id = any($3::uuid[]))) as hidden_parent
    from conversation c join agent a on a.id = c.agent_id and a.builtin
    left join draft d on d.id = c.draft_id left join draft parent on parent.id = d.generated_from_draft_id
    left join task t on t.id = c.task_id and t.tenant_id = c.tenant_id
    ${latestRun}
    where c.id = $1 and c.tenant_id = $2 and coalesce(d.space_id, t.space_id) = any($3::uuid[])`,
  [id, actor.tenant_id, rights.read_space_ids]);
  if (!conversation) notFound();
  const { messages, files, analysis, hidden_parent, draft_id, task_id, runs, draft_state, decision, ...metadata } = conversation;
  const readable = new Set(rights.spaces.map(({ space }) => space));
  const hiddenRuns = new Set(analysis.filter(call => !call.visible).map(call => call.run_id));
  const subrequests = new Map(analysis.map(call => [call.run_id + '/' + call.tool_call_id, call]));
  const referencedPages = new Map<string, Set<string>>();
  const referencedDrafts = new Map<string, Set<string>>();

  function remember(references: Map<string, Set<string>>, id: string | undefined, runId: string) {
    if (!id) return;
    const runs = references.get(id) ?? new Set<string>();
    runs.add(runId);
    references.set(id, runs);
  }

  for (const message of messages) {
    if (hidden_parent) {
      hiddenRuns.add(message.run_id);
      continue;
    }
    if (message.role === 'assistant' || !message.content) continue;
    const input = JSON.parse(message.content) as {
      space?: string; pinned?: { space: string }[]; hits?: { space: string }[]; related_pages?: { space: string }[];
      writable_spaces?: string[];
      superseded_by?: { id: string }; origin?: { kind: string; draft_id?: string };
    };
    if ((input.space !== undefined && !readable.has(input.space))
        || input.pinned?.some(({ space }) => !readable.has(space))
        || (input.hits ?? input.related_pages)?.some(({ space }) => !readable.has(space))
        || input.writable_spaces?.some(space => !readable.has(space))) {
      hiddenRuns.add(message.run_id);
    }
    if (message.role === 'tool') {
      remember(referencedPages, input.superseded_by?.id, message.run_id);
      if (input.origin?.kind === 'draft') remember(referencedDrafts, input.origin.draft_id, message.run_id);
    }
  }

  if (referencedPages.size || referencedDrafts.size) {
    const visible = await db.query<{ type: 'page' | 'draft'; id: string }>(`
      select 'page' as type, id from page where id = any($1::uuid[]) and space_id = any($3::uuid[])
      union all
      select 'draft', d.id from draft d left join draft parent on parent.id = d.generated_from_draft_id
        where d.id = any($2::uuid[]) and d.space_id = any($3::uuid[])
          and (parent.id is null or parent.space_id = any($3::uuid[]))`,
    [[...referencedPages.keys()], [...referencedDrafts.keys()], rights.read_space_ids]);
    for (const { type, id } of visible) (type === 'page' ? referencedPages : referencedDrafts).delete(id);
    for (const runs of [...referencedPages.values(), ...referencedDrafts.values()]) {
      for (const runId of runs) hiddenRuns.add(runId);
    }
  }
  // Resumed runs can retain file contents in their messages even after the files are deleted.
  const hasWorkingDirectory = files.length > 0
    || messages.some(message => message.tool_calls?.some(tool => tool.name === 'delete_file'));
  let hiddenFiles = hidden_parent;
  for (const message of messages) {
    if (hiddenRuns.has(message.run_id)) hiddenFiles = true;
    if (hiddenFiles && hasWorkingDirectory) hiddenRuns.add(message.run_id);
  }
  // Assistant text and tool arguments can repeat any input supplied earlier in their run.
  const replayRuns = runs.map(run => {
    if (draft_state && decision?.run_id === run.id) {
      const hidden = hidden_parent || decision.context_space_ids?.some(id => !rights.read_space_ids.includes(id));
      return { ...run, decision: { state: draft_state, reason: hidden ? 'review_context_not_visible' : decision.reason } };
    }
    if (draft_state === 'pending' && run.error) {
      return { ...run, decision: { state: draft_state, reason: run.error } };
    }
    return run;
  });
  return { ...metadata, runs: replayRuns, ...(task_id ? { task_id } : { draft_id }), files: hiddenFiles ? [] : files,
    messages: messages.filter(message => !hiddenRuns.has(message.run_id)).map(message => !message.tool_calls
      ? message : { ...message, tool_calls: message.tool_calls.map(call => {
        const result = subrequests.get(message.run_id + '/' + call.id);
        if (!result) return call;
        const { requests, tokens, status } = result;
        return { ...call, analysis: { requests, tokens, status } };
      }) }) };
}
