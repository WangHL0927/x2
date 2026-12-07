import { ApiError, parse } from '../shared/index.ts';
import { EmbeddingError, embeddingSettings } from './embedding.ts';
import { chatErrorCode, modelClient } from './model-client.ts';
import { apiKeyRequired, connectionInput, modelConfigInput, providerConnection } from './model-providers.ts';
import type { ModelConfig, ModelTarget } from './model-providers.ts';
import { rerankClient } from './rerank.ts';

const testErrors: Record<ReturnType<typeof chatErrorCode>, string> = {
  ai_auth_failed: 'Model provider authentication failed',
  ai_rate_limited: 'Model provider rate limit exceeded',
  ai_timeout: 'Model provider request timed out',
  ai_provider_error: 'Model provider failed to process the request',
  ai_http_error: 'Model provider rejected the request',
  ai_context_exceeded: 'Model context length exceeded',
  ai_call_failed: 'Model provider request failed'
};

function modelTestError(code: ReturnType<typeof chatErrorCode>) {
  return { ok: false as const, ...new ApiError(code, testErrors[code]).toObject() };
}

export async function testModelProvider(ctx: ModelTarget, raw: unknown) {
  const { id, base_url, api_key } = parse(connectionInput, raw);
  const key = api_key || (id && (await providerConnection(ctx, id, base_url)).apiKey);
  if (!key) throw apiKeyRequired();
  try {
    const client = modelClient(base_url, key, 10_000);
    const result = await client.models.list();
    if (!Array.isArray(result.data)) throw new Error('Invalid models response');
  } catch (error) {
    return modelTestError(chatErrorCode(error));
  }
  return { ok: true as const };
}

export async function testEmbeddingConfig(ctx: ModelTarget, raw: unknown) {
  const { provider_id, model, timeout_ms } = parse(modelConfigInput, raw);
  const settings = { ...await providerConnection(ctx, provider_id), model, timeout: timeout_ms };
  try {
    await embeddingSettings(settings).embed(['test']);
  } catch (error) {
    if (error instanceof EmbeddingError) {
      if (error.code === 'embedding_auth_failed') return modelTestError('ai_auth_failed');
      if (error.failure === 'timeout') return modelTestError('ai_timeout');
      if (error.retryAfterSeconds !== undefined) return modelTestError('ai_rate_limited');
      if (error.failure === 'provider') return modelTestError('ai_provider_error');
    }
    return modelTestError(chatErrorCode(error));
  }
  return { ok: true as const };
}

export async function testChatModel(ctx: ModelTarget, { provider_id, model, timeout_ms }: ModelConfig) {
  const { baseURL, apiKey } = await providerConnection(ctx, provider_id);
  try {
    const client = modelClient(baseURL, apiKey, timeout_ms);
    const result = await client.chat.completions.create({
      model, messages: [{ role: 'user', content: 'test' }], max_tokens: 1
    });
    if (!result?.choices?.length) throw new Error('Invalid chat completion response');
  } catch (error) {
    return modelTestError(chatErrorCode(error));
  }
  return { ok: true as const };
}

export async function testRerankConfig(ctx: ModelTarget, raw: unknown, signal?: AbortSignal) {
  const { provider_id, model, timeout_ms } = parse(modelConfigInput, raw);
  const rerank = rerankClient({ ...await providerConnection(ctx, provider_id), model, timeout: timeout_ms });
  try {
    await rerank('test', ['test', 'another document'], signal);
  } catch (error) {
    return error instanceof ApiError
      ? { ok: false as const, ...error.toObject() }
      : modelTestError('ai_call_failed');
  }
  return { ok: true as const };
}
