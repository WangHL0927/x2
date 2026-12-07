import { ApiError } from '../shared/index.ts';
import type { Database } from '../shared/index.ts';
import type { ModelSettings } from './model-client.ts';
import { readModelSettings } from './model-providers.ts';
import type { RunBudget } from './run-budget.ts';

type RerankResult = { index: number; relevance_score: number };

export function rerankClient(settings: ModelSettings) {
  const url = new URL(settings.baseURL);
  url.pathname = url.pathname.replace(/\/$/, '') + '/reranks';

  return async (query: string, documents: string[], signal?: AbortSignal, budget?: RunBudget) => {
    const timeout = AbortSignal.timeout(budget?.reserve(settings.timeout) ?? settings.timeout);
    const signals = [timeout, ...(signal ? [signal] : []), ...(budget ? [budget.signal] : [])];
    const requestSignal = AbortSignal.any(signals);
    requestSignal.throwIfAborted();
    let response: Response;
    let results: RerankResult[] | undefined;
    try {
      response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: requestSignal,
        headers: { authorization: `Bearer ${settings.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: settings.model, query, documents, top_n: documents.length })
      });
      if (response.status === 200) results = (await response.json())?.results;
      requestSignal.throwIfAborted();
    } catch (error) {
      if (signal?.aborted || budget?.signal.aborted) throw error;
      if (timeout.aborted) throw new ApiError('ai_timeout', 'Model provider request timed out');
      if (error instanceof SyntaxError) throw new ApiError('ai_invalid_response', 'Invalid rerank response');
      throw new ApiError('ai_call_failed', 'Model provider request failed');
    }
    if (response.status !== 200) {
      const status = response.status;
      if (status === 401 || status === 403) throw new ApiError('ai_auth_failed', 'Model provider authentication failed');
      if (status === 408) throw new ApiError('ai_timeout', 'Model provider request timed out');
      if (status === 429) throw new ApiError('ai_rate_limited', 'Model provider rate limit exceeded');
      if (status >= 500) throw new ApiError('ai_provider_error', 'Model provider failed to process the request');
      throw new ApiError('ai_http_error', 'Model provider rejected the request');
    }
    if (!Array.isArray(results) || results.length !== documents.length
      || !results.every(item => item && Number.isInteger(item.index) && item.index >= 0
        && item.index < documents.length && Number.isFinite(item.relevance_score))
      || new Set(results.map(item => item.index)).size !== documents.length) {
      throw new ApiError('ai_invalid_response', 'Invalid rerank response');
    }
    return new Map(results.map(({ index, relevance_score }) => [index, relevance_score]));
  };
}

export async function loadReranker(db: Database, tenantId: string) {
  const settings = await readModelSettings(db, tenantId, 'rerank');
  return settings && rerankClient(settings);
}
