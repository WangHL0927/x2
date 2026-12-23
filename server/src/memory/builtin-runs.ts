import type { PoolClient } from 'pg';
import type { Actor } from '../access/index.ts';
import type { BuiltinModel, ChatMessage, Embedding, ModelUsage, RequestInput, ToolCall } from '../ai/index.ts';
import type { RunBudget } from '../ai/index.ts';
import { estimateRequest, jsonBytes, readPageLimit, recordModelUsage, reviewLoopFailure, ReviewModelError, RunBudgetError, runLoop } from '../ai/index.ts';
import { runTool, toolSpecs } from './agent-tools.ts';
import { createLongTaskTools, listAgentFiles } from './agent-files.ts';
import type { Database } from '../shared/index.ts';

export const builtinRunTimeMs = 30 * 60_000;
const omitted = '（已省略，需要时重新读取或看工作目录）';
const compactable = new Set(['read', 'read_draft', 'query']);

function compactContext(request: RequestInput, mainTarget: number) {
  const { messages } = request;
  let estimate = estimateRequest(request);
  if (estimate <= mainTarget) return messages;

  const keepFrom = messages.filter(message => message.role === 'assistant').length - 2;
  const calls = new Set<string>();
  let round = 0;
  return messages.map(message => {
    if (message.role === 'assistant') {
      round++;
      calls.clear();
      for (const call of message.tool_calls ?? []) {
        if (call.type === 'function' && compactable.has(call.function.name)) calls.add(call.id);
      }
    }
    if (estimate > mainTarget && round < keepFrom && message.role === 'tool' && calls.has(message.tool_call_id)) {
      const replacement = { ...message, content: omitted };
      const saved = jsonBytes(message) - jsonBytes(replacement);
      if (saved > 0) {
        estimate -= saved;
        return replacement;
      }
    }
    return message;
  });
}

export class BuiltinInterrupted extends Error {}

type StageTool = { spec: NonNullable<Parameters<typeof runLoop>[0]['end']>['spec'];
  execute(call: ToolCall): Promise<string> };

type RunInput = {
  actor: Actor;
  owner: { column: 'draft_id' | 'task_id'; id: string };
  title: string;
  ai: BuiltinModel;
  embedding: Embedding;
  runBudget: RunBudget;
  channel: 'review' | 'curate';
  input: Record<string, unknown>;
  draftBody?: string;
  draftOutline?: { input: () => Record<string, unknown>; system: string;
    end: NonNullable<Parameters<typeof runLoop>[0]['end']>['spec'] };
};

export async function startBuiltinRun(db: Database, tx: PoolClient,
  { actor, owner, title, ai, embedding, runBudget, channel, input, draftBody, draftOutline }: RunInput) {
  const leaseMs = ai.timeout;
  const deadline = new Date(runBudget.deadline);
  const lastRequest = () => runBudget.remainingRequests === 1;
  runBudget.checkActive();
  const { rows: [conversation] } = await tx.query<{ id: string }>(`
    insert into conversation (tenant_id, agent_id, ${owner.column}, title) values ($1, $2, $3, $4)
    on conflict (${owner.column}) do update set updated_at = now() returning id`,
  [actor.tenant_id, ai.agentId, owner.id, Array.from(title.trim()).slice(0, 100).join('') || owner.id]);
  const conversationId = conversation.id;
  const { rows: [{ id: runId, attempt }] } = await tx.query<{ id: string; attempt: number }>(`
    insert into agent_run (conversation_id, model, attempt, profile_rev, lease_until)
    select $1, $2, coalesce(max(attempt), 0) + 1, $3,
      least(clock_timestamp() + $4 * interval '1 millisecond', $5::timestamptz)
    from agent_run where conversation_id = $1
    returning id, attempt`, [conversationId, ai.model, ai.profileRev, leaseMs, deadline]);
  const files = attempt > 1 ? await listAgentFiles(tx, conversationId) : [];
  const serialize = (input: Record<string, unknown>) => JSON.stringify(files.length ? { ...input, files } : input);
  const directory = createLongTaskTools(db, conversationId, lockRun, draftBody);
  const tools = [...toolSpecs, ...directory.tools.map(tool => tool.spec)];
  let initial = serialize(input);
  if (draftOutline) {
    const { system, end } = draftOutline;
    const last = lastRequest();
    const estimate = estimateRequest({
      messages: [{ role: 'system', content: system }, { role: 'user', content: initial }],
      tools: last ? [end] : [...tools, end],
      toolChoice: last ? { type: 'function', function: { name: end.function.name } } : undefined
    });
    if (estimate > ai.B) initial = serialize(draftOutline.input());
  }
  await tx.query(`
    insert into conversation_message (conversation_id, run_id, seq, role, content)
    values ($1, $2, (select coalesce(max(seq), 0) + 1 from conversation_message where conversation_id = $1),
      'user', $3)`, [conversationId, runId, initial]);
  runBudget.checkActive();
  const messages: ChatMessage[] = [{ role: 'user', content: initial }];

  function startHeartbeat() {
    let renewing = false;
    let stopped = false;
    const timer = setInterval(async () => {
      if (renewing || runBudget.signal.aborted || Date.now() >= runBudget.deadline) return;
      renewing = true;
      try {
        const renewed = await db.one(`update agent_run
          set lease_until = least(clock_timestamp() + $2 * interval '1 millisecond', $3::timestamptz)
          where id = (select id from agent_run where id = $1 for update)
            and status = 'running' and lease_until > clock_timestamp() returning id`,
        [runId, leaseMs, deadline]);
        if (!renewed && !stopped && Date.now() < runBudget.deadline) runBudget.cancel(new BuiltinInterrupted());
      } catch (error) {
        if (!stopped) runBudget.cancel(error);
      } finally {
        renewing = false;
      }
    }, Math.max(1, Math.min(30_000, Math.floor(leaseMs / 3)))).unref();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  async function lockRun(tx: PoolClient, deadlineFailure = false) {
    runBudget.checkCancellation();
    const { rows: [lease] } = await tx.query<{ active: boolean; expired: boolean; deadline_lease: boolean }>(`
      with locked as materialized (select status, lease_until from agent_run where id = $1 for update)
      select status = 'running' and lease_until > clock_timestamp() as active,
        clock_timestamp() >= $2 as expired,
        status = 'running' and lease_until = $2 as deadline_lease from locked`, [runId, deadline]);
    runBudget.checkCancellation();
    // Only the holder whose lease reached the deadline can record a deadline failure after it.
    if (!lease?.active && !lease?.deadline_lease) {
      const error = new BuiltinInterrupted();
      runBudget.cancel(error);
      throw error;
    }
    if (!deadlineFailure) {
      if (lease.expired) throw new RunBudgetError('run_deadline');
      runBudget.checkActive();
    }
  }

  function requireStageBudget() {
    runBudget.checkActive();
    if (!runBudget.remainingRequests) throw new RunBudgetError('run_stage_budget');
  }

  async function append(role: 'user' | 'assistant' | 'tool', content: string | null,
    calls: ToolCall[] | null = null, callId: string | null = null) {
    await db.tx(async tx => {
      await lockRun(tx);
      await tx.query(`
        insert into conversation_message (conversation_id, run_id, seq, role, content, tool_calls, tool_call_id)
        values ($1, $2, (select coalesce(max(seq), 0) + 1 from conversation_message where conversation_id = $1),
          $3, $4, $5, $6)`, [conversationId, runId, role, content, calls && JSON.stringify(calls), callId]);
      await lockRun(tx);
    });
  }

  async function stage<T>(purpose: Parameters<BuiltinModel['reply']>[0], system: string,
    end: NonNullable<Parameters<typeof runLoop<T>>[0]['end']>,
    input?: Record<string, unknown>, observe?: (result: unknown, tool: string) => Promise<void>, stageTools: StageTool[] = [],
    baseTools = tools) {
    const { signal } = runBudget;
    let usage: ModelUsage | undefined;
    async function flushUsage(error?: string) {
      if (!usage) return;
      await recordModelUsage(db, actor.tenant_id, error && (usage.outcome === 'succeeded' || error === 'ai_timeout')
        ? { ...usage, outcome: 'failed', error } : usage, runId);
      usage = undefined;
    }
    try {
      if (input) {
        requireStageBudget();
        const content = JSON.stringify(input);
        await append('user', content);
        messages.push({ role: 'user', content });
      }
      const result = await runLoop({
        system, messages, tools: [...baseTools, ...stageTools.map(tool => tool.spec)], end, lastRequest, signal,
        model: (messages, tools, choice) => ai.reply(purpose,
          compactContext({ messages, tools, toolChoice: choice }, ai.mainTarget), tools, choice, runBudget,
          call => { usage = call; }),
        message: append,
        execute: (call, request) => stageTools.find(tool => tool.spec.function.name === call.name)?.execute(call)
          ?? runTool({ db, actor, request_id: runId, channel, embedding, runBudget,
          readLimit: () => readPageLimit(ai.mainTarget, estimateRequest({
            ...request, messages: compactContext(request, ai.mainTarget)
          }))
        }, call, signal, observe, directory.tools),
        step: flushUsage
      });
      runBudget.checkActive();
      if ('value' in result) return { data: result.value };
      throw new Error('Built-in agent loop returned without an end tool');
    } catch (error) {
      const failure = reviewLoopFailure(error, ai.model, ai.prompt_version);
      await flushUsage(failure.error);
      return failure;
    } finally {
      await flushUsage();
    }
  }

  // A separate request without tools or earlier messages. It is still part of the recorded conversation.
  async function ask<T>(purpose: Parameters<BuiltinModel['reply']>[0], system: string,
    tool: { spec: StageTool['spec']; parse(call: ToolCall): T }, input: Record<string, unknown>) {
    let usage: ModelUsage | undefined;
    try {
      const content = JSON.stringify({ ...input, stage: purpose });
      await append('user', content);
      const reply = await ai.reply(purpose, [{ role: 'system', content: system }, { role: 'user', content }], [tool.spec],
        { type: 'function', function: { name: tool.spec.function.name } }, runBudget, call => { usage = call; });
      await append('assistant', reply.content, reply.toolCalls.length ? reply.toolCalls : null);
      const [call] = reply.toolCalls;
      if (call?.name !== tool.spec.function.name) throw new ReviewModelError('ai_invalid_response');
      const data = tool.parse(call);
      await append('tool', '{}', null, call.id);
      return { data };
    } catch (error) {
      const failure = reviewLoopFailure(error, ai.model, ai.prompt_version);
      if (usage?.outcome === 'succeeded') usage = { ...usage, outcome: 'failed', error: failure.error };
      return failure;
    } finally {
      if (usage) await recordModelUsage(db, actor.tenant_id, usage, runId);
    }
  }

  async function submissionBody(data: { sections: string[] } | { body: string }) {
    const body = 'sections' in data ? await directory.assembleSections(data.sections) : data.body;
    if (!body?.trim()) throw new ReviewModelError('ai_invalid_response');
    return body;
  }

  async function finish(tx: PoolClient, error: string | null, cancelled = false) {
    const deadlineFailure = error === 'run_deadline';
    await lockRun(tx, deadlineFailure);
    await tx.query('update conversation set updated_at = now() where id = $1', [conversationId]);
    await lockRun(tx, deadlineFailure);
    await tx.query(`update agent_run set status = $2, error = $3, finished_at = now(), lease_until = null where id = $1`,
      [runId, cancelled ? 'cancelled' : error ? 'failed' : 'succeeded', error]);
    runBudget.checkCancellation();
    if (!deadlineFailure) runBudget.checkActive();
  }

  return { runId, stage, ask, submissionBody, startHeartbeat, requireStageBudget, finish, lockRun };
}
