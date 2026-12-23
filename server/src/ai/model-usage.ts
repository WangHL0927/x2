import type { Database } from '../shared/index.ts';
import { events } from '../shared/index.ts';
import { log, sqlstate } from '../shared/index.ts';

export type AnalysisPurpose = 'check_delete_coverage';

type Usage = {
  purpose: AnalysisPurpose | 'review' | 'revise' | 'merge' | 'consolidate' | 'correct' | 'review_overview' | 'organize' | 'write_entry' | 'check_entry' | 'embedding' | 'tagging' | 'task' | 'chat' | 'chat_title' | 'chat_compact';
  model: string;
  provider: string;
  provider_id: string | null;
  created_at: Date;
  usage: unknown;
  outcome: 'succeeded' | 'failed' | 'cancelled';
  duration_ms: number;
  error?: string;
};

export type ModelCall = { usage?: unknown; error?: string; cancelled?: boolean };

function tokenCount(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function modelTokens(raw: unknown, purpose: Usage['purpose']) {
  const usage = raw as {
    total_tokens?: unknown;
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown } | null;
    prompt_cache_hit_tokens?: unknown;
  } | null;
  return {
    input_tokens: tokenCount(usage?.prompt_tokens)
      ?? (purpose === 'embedding' ? tokenCount(usage?.total_tokens) : null),
    output_tokens: tokenCount(usage?.completion_tokens),
    cached_input_tokens: tokenCount(usage?.prompt_tokens_details?.cached_tokens) ?? tokenCount(usage?.prompt_cache_hit_tokens)
  };
}

export async function withModelUsage<T>(purpose: Usage['purpose'], model: string,
  { provider, provider_id }: Pick<Usage, 'provider' | 'provider_id'>,
  track: ((call: Usage) => void | Promise<void>) | undefined,
  run: (call: ModelCall) => Promise<T>) {
  const created_at = new Date();
  const start = performance.now();
  const call: ModelCall = {};
  try {
    return await run(call);
  } finally {
    if (track) {
      try {
        const outcome = call.cancelled ? 'cancelled' : call.error ? 'failed' : 'succeeded';
        await track({ purpose, model, provider, provider_id, created_at, usage: call.usage, outcome,
          duration_ms: Math.round(performance.now() - start), ...(outcome === 'failed' && { error: call.error }) });
      } catch (error) {
        log.warn('metrics_write_failed', { operation: 'record_model_usage', ...sqlstate(error) });
      }
    }
  }
}

export async function recordModelUsage(db: Database, tenantId: string, call: Usage, subjectId?: string, toolCallId?: string) {
  await events.write('job', { tenant_id: tenantId, type: 'model_call', name: call.purpose, subject_id: subjectId,
    time: call.created_at, ...(toolCallId !== undefined && { tool_call_id: toolCallId }), fields: { model: call.model, provider: call.provider, provider_id: call.provider_id,
      ...modelTokens(call.usage, call.purpose),
      outcome: call.outcome, duration_ms: call.duration_ms, ...(call.error && { error: call.error }) } }, db);
}

export type ModelUsage = Usage;
