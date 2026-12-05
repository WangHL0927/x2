import { readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { log, sqlstate } from '../shared/index.ts';
import type { Database } from '../shared/index.ts';
import type { ToolCall } from './agent-loop.ts';
import { estimateRequest, jsonBytes } from './budget.ts';
import type { ChatMessage } from './chat-model.ts';
import { recordModelUsage } from './model-usage.ts';
import type { AnalysisPurpose, ModelUsage } from './model-usage.ts';
import { endTool, ReviewModelError } from './review-ai.ts';
import type { BuiltinModel } from './review-ai.ts';
import { RunBudgetError } from './run-budget.ts';
import type { RunBudget } from './run-budget.ts';

export type AnalysisStatus = 'running' | 'complete' | 'incomplete' | 'failed';
export type AnalysisRuntime = {
  db: Database;
  tenantId: string;
  runId: string;
  ai: BuiltinModel;
  runBudget: RunBudget;
  lockRun(tx: PoolClient): Promise<void>;
};

export type AnalysisOutcome<Result> = {
  status: Exclude<AnalysisStatus, 'running'>;
  result: Result;
};

export function boundedAnalysisResult(base: object, details: Record<string, unknown[]>) {
  const result = { ...base };
  for (const [key, items] of Object.entries(details)) {
    const selected: unknown[] = [];
    for (const item of items) {
      if (jsonBytes({ ...result, [key]: [...selected, item] }) <= 1_000) selected.push(item);
    }
    if (selected.length) Object.assign(result, { [key]: selected });
  }
  return JSON.stringify(result);
}

export async function runAnalysis<Result>(runtime: AnalysisRuntime, call: ToolCall,
  tool: {
    name: AnalysisPurpose;
    initial: { input: object; spaceIds: string[] };
    execute(run: AnalysisExecution): Promise<AnalysisOutcome<Result>>;
    short(resultId: string, outcome: AnalysisOutcome<Result>): string;
  }) {
  const { db, runId, lockRun } = runtime;
  const key = [runId, call.id];
  await db.tx(async tx => {
    await lockRun(tx);
    await tx.query(`insert into agent_result (run_id, tool_call_id, tool, input, space_ids, status)
      values ($1, $2, $3, $4, $5, 'running')`, [...key, tool.name, tool.initial.input, tool.initial.spaceIds]);
    await lockRun(tx);
  });

  const run: AnalysisExecution = {
    async read<T>(prepare: (tx: PoolClient) => Promise<{
      input: object; spaceIds: string[]; read(tx: PoolClient): Promise<T>;
    }>) {
      const read = await db.tx(async tx => {
        await lockRun(tx);
        const { input, spaceIds, read } = await prepare(tx);
        await tx.query(`update agent_result set input = $3, space_ids = $4, updated_at = now()
          where run_id = $1 and tool_call_id = $2 and status = 'running'`, [...key, input, spaceIds]);
        await lockRun(tx);
        return read;
      });
      return db.tx(async tx => {
        await lockRun(tx);
        const data = await read(tx);
        await lockRun(tx);
        return data;
      });
    },
    stage: definition => createStage(runtime, call.id, tool.name, definition)
  };
  try {
    const outcome = await tool.execute(run);
    const short = tool.short(call.id, outcome);
    await db.tx(async tx => {
      await lockRun(tx);
      await tx.query(`update agent_result set status = $3, result = $4, updated_at = now()
        where run_id = $1 and tool_call_id = $2 and status = 'running'`, [...key, outcome.status, outcome.result]);
      await lockRun(tx);
    });
    return short;
  } catch (error) {
    // A cancelled or expired run cannot publish a successful result.
    await db.query(`update agent_result set status = $3, updated_at = now()
      where run_id = $1 and tool_call_id = $2 and status = 'running'`,
    [...key, error instanceof RunBudgetError ? 'incomplete' : 'failed']).catch(writeError => {
      log.warn('analysis_status_write_failed', { ...sqlstate(writeError) });
    });
    throw error;
  }
}

type StageDefinition<Input extends z.ZodType, Output extends z.ZodType, Verified> = {
  prompt: string;
  name: string;
  input: Input;
  output: Output;
  expectedOutput(input: z.infer<Input>): number;
  verify(input: z.infer<Input>, output: z.infer<Output>): Verified | undefined;
  split(input: z.infer<Input>): z.infer<Input>[] | undefined;
};

export type AnalysisBatchCounts = { planned: number; complete: number; failed: number; skipped: number };
type Receipt<Input, Verified> = { input: Input; data?: Verified };
type AnalysisStage<Input, Verified> = {
  available: number;
  fits(input: Input, room?: number): boolean;
  run(input: Input): Promise<Receipt<Input, Verified>[]>;
  counts: AnalysisBatchCounts;
};
export type AnalysisExecution = {
  read<T>(prepare: (tx: PoolClient) => Promise<{
    input: object; spaceIds: string[]; read(tx: PoolClient): Promise<T>;
  }>): Promise<T>;
  stage<Input extends z.ZodType, Output extends z.ZodType, Verified>(
    definition: StageDefinition<Input, Output, Verified>): Promise<AnalysisStage<z.infer<Input>, Verified>>;
};

async function createStage<Input extends z.ZodType, Output extends z.ZodType, Verified>(
  { db, tenantId, runId, ai, runBudget, lockRun }: AnalysisRuntime, callId: string, purpose: AnalysisPurpose,
  definition: StageDefinition<Input, Output, Verified>
): Promise<AnalysisStage<z.infer<Input>, Verified>> {
  const end = endTool(definition.name, definition.output);
  const tools = [end.spec];
  const toolChoice = { type: 'function' as const, function: { name: definition.name } };
  const system = await readFile(new URL(definition.prompt, import.meta.url), 'utf8').catch(() => '');
  if (!system.trim()) throw new ReviewModelError('ai_prompt_unavailable');
  const messagesFor = (input?: z.infer<Input>): ChatMessage[] => [
    { role: 'system', content: system }, { role: 'user', content: input === undefined ? '' : JSON.stringify(input) }
  ];
  const available = ai.B - estimateRequest({ messages: messagesFor(), tools, toolChoice });
  function fits(input: z.infer<Input>, room = 0) {
    return estimateRequest({ messages: messagesFor(input), tools, toolChoice }) <= ai.B - room
      && definition.expectedOutput(input) <= ai.maxOutput;
  }

  const counts: AnalysisBatchCounts = { planned: 0, complete: 0, failed: 0, skipped: 0 };
  async function run(input: z.infer<Input>, retry = false): Promise<Receipt<z.infer<Input>, Verified>[]> {
    counts.planned++;
    runBudget.checkActive();
    if (runBudget.remainingRequests <= 1) {
      counts.skipped++;
      return [{ input }];
    }
    if (!fits(input)) {
      counts.failed++;
      return [{ input }];
    }
    await db.tx(lockRun);
    let usage: ModelUsage | undefined;
    let retryParts: z.infer<Input>[] | undefined;
    try {
      const { toolCalls } = await ai.reply(purpose, messagesFor(definition.input.parse(input)), tools,
        toolChoice, runBudget, call => { usage = call; }, true);
      if (toolCalls.length !== 1 || toolCalls[0].name !== definition.name) {
        throw new ReviewModelError('ai_invalid_response');
      }
      const verified = definition.verify(input, end.parse(toolCalls[0]));
      if (verified === undefined) throw new ReviewModelError('ai_invalid_references');
      counts.complete++;
      return [{ input, data: verified }];
    } catch (error) {
      if (error instanceof RunBudgetError && error.code === 'run_request_quota') {
        counts.skipped++;
        return [{ input }];
      }
      if (!(error instanceof ReviewModelError)) throw error;
      if (usage?.outcome === 'succeeded') usage = { ...usage, outcome: 'failed', error: error.code };
      if (error.code === 'ai_context_exceeded' && !retry) retryParts = definition.split(input);
      if (!retryParts && ['ai_context_exceeded', 'ai_output_truncated', 'ai_invalid_json',
        'ai_invalid_response', 'ai_invalid_references'].includes(error.code)) {
        counts.failed++;
        return [{ input }];
      }
      if (!retryParts) throw error;
    } finally {
      if (usage) await recordModelUsage(db, tenantId, usage, runId, callId);
    }
    // The retry halves replace the original batch in the coverage plan.
    counts.planned--;
    const verified: Receipt<z.infer<Input>, Verified>[] = [];
    for (const part of retryParts) verified.push(...await run(part, true));
    return verified;
  }

  return { available, fits, run, counts };
}

export function quoteIn(text: string, quote: string) {
  const normalize = (value: string) => value.replace(/\s+/gu, ' ').trim();
  const normalized = normalize(quote);
  return normalized.length > 0 && normalize(text).includes(normalized);
}

export function packAnalysis<T>(items: T[], fits: (items: T[]) => boolean) {
  const batches: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    if (current.length && !fits([...current, item])) {
      batches.push(current);
      current = [];
    }
    current.push(item);
  }
  if (current.length) batches.push(current);
  return batches;
}
