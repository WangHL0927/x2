import { createHash } from 'node:crypto';
import OpenAI from 'openai';
import { TARGET_CHARS } from './chunking.ts';
import type { ChunkText } from './chunking.ts';
import type { Database } from '../shared/index.ts';
import { modelClient, retryAfterSeconds } from './model-client.ts';
import type { ModelSettings } from './model-client.ts';
import { loadModelSettings } from './model-providers.ts';
import { withModelUsage } from './model-usage.ts';
import type { ModelUsage } from './model-usage.ts';
import { RunBudgetError } from './run-budget.ts';
import type { RunBudget } from './run-budget.ts';

const embeddingDimensions = 1024;
export const embeddingBatchSize = 20;

export function chunkEmbeddingInput(title: string, { heading_path, text }: ChunkText) {
  const heading = heading_path ? `${title} > ${heading_path}` : title;
  return `${heading}\n\n${text}`;
}

type ErrorCode = 'embedding_not_configured' | 'embedding_auth_failed' | 'embedding_failed';
type Failure = 'configuration' | 'transient' | 'input' | 'timeout' | 'provider';

export class EmbeddingError extends Error {
  readonly code: ErrorCode;
  readonly failure: Failure;
  readonly retryAfterSeconds?: number;

  constructor(code: ErrorCode, failure: Failure, retryAfterSeconds?: number) {
    super(code);
    this.code = code;
    this.failure = failure;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function embeddingModelLabel(model: string, normalizedBaseURL: string) {
  const endpoint = createHash('sha256').update(normalizedBaseURL).digest('hex').slice(0, 8);
  return `${model}@${embeddingDimensions}#${endpoint}`;
}

export function embeddingSettings(settings: ModelSettings | null, env = process.env) {
  const modelLabel = settings && embeddingModelLabel(settings.model, settings.baseURL);
  const client = settings && modelClient(settings.baseURL, settings.apiKey, settings.timeout);
  const minSimilarity = Number(env.RETRIEVAL_MIN_SIMILARITY ?? 0);

  async function embed(input: string[], signal?: AbortSignal, track?: (call: ModelUsage) => void | Promise<void>,
    budget?: RunBudget, keep = 0) {
    if (!settings || !client || !modelLabel) throw new EmbeddingError('embedding_not_configured', 'configuration');
    if (!input.length || input.length > embeddingBatchSize) throw new RangeError('Invalid embedding batch size');
    if (budget) input = input.map(text => Array.from(text).slice(0, TARGET_CHARS).join(''));
    const timeout = budget?.reserve(settings.timeout, keep) ?? settings.timeout;
    const requestSignal = budget?.signal ?? signal;
    return withModelUsage('embedding', modelLabel, settings, track, async call => {
      function fail(code: ErrorCode, failure: Failure, retry?: number): never {
        call.error = code;
        throw new EmbeddingError(code, failure, retry);
      }

      let raw: OpenAI.CreateEmbeddingResponse;
      try {
        raw = await client.embeddings.create({ model: settings.model, input, dimensions: embeddingDimensions, encoding_format: 'float' },
          { signal: requestSignal, timeout });
        budget?.checkActive();
      } catch (error) {
        if (budget && requestSignal?.aborted) {
          call.cancelled = true;
          throw requestSignal.reason;
        }
        if (timeout < settings.timeout && error instanceof OpenAI.APIConnectionTimeoutError) {
          call.error = 'run_deadline';
          throw new RunBudgetError('run_deadline');
        }
        if (error instanceof RunBudgetError) {
          call.error = error.code;
          throw error;
        }
        if (error instanceof OpenAI.APIUserAbortError || requestSignal?.aborted) {
          call.cancelled = true;
          throw new EmbeddingError('embedding_failed', 'transient');
        }
        if (error instanceof OpenAI.APIError && error.status !== undefined) {
          const retry = retryAfterSeconds(error.headers?.get('retry-after'));
          if (error.status === 401 || error.status === 403) {
            fail('embedding_auth_failed', 'configuration', retry);
          }
          const failure = error.status === 429 ? 'transient' : error.status === 408 ? 'timeout' : 'provider';
          return fail('embedding_failed', failure, retry);
        }
        const failure = error instanceof OpenAI.APIConnectionTimeoutError ? 'timeout'
          : error instanceof OpenAI.APIConnectionError ? 'transient' : error instanceof SyntaxError ? 'input' : 'provider';
        return fail('embedding_failed', failure);
      }
      call.usage = raw?.usage;
      const data = raw?.data;
      if (!Array.isArray(data) || data.length !== input.length || !data.every((item, index) =>
        item?.index === index && Array.isArray(item.embedding) && item.embedding.length === embeddingDimensions
        // pgvector stores float32 values. Reject overflow and vectors that would become zero on storage.
        && item.embedding.every((value: number) => Number.isFinite(value) && Number.isFinite(Math.fround(value)))
        && item.embedding.some((value: number) => Math.fround(value) !== 0))) {
        fail('embedding_failed', 'input');
      }
      return data.map(item => item.embedding);
    });
  }

  return { modelLabel, configured: client !== null, minSimilarity: Number.isFinite(minSimilarity) ? minSimilarity : 0, embed };
}

export async function loadEmbedding(db: Database, tenantId: string, env = process.env) {
  return embeddingSettings(await loadModelSettings(db, tenantId), env);
}

export type Embedding = ReturnType<typeof embeddingSettings>;
