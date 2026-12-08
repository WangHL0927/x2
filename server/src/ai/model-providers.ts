import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ApiError, idInput, notFound, parse, rev, text, uuid } from '../shared/index.ts';
import type { Database } from '../shared/index.ts';
import { modelBaseURL } from './model-client.ts';
import type { ModelSettings } from './model-client.ts';

type BuiltinName = 'reviewer' | 'curator' | 'assistant';
type Profile = { agent_id: string; prompt: string | null; rev: number; max_requests: number;
  context_window: number; max_output_tokens: number };
export type BuiltinProfile = Profile & ModelSettings;
type ModelRow = { id: string; base_url: string; api_key_ciphertext: string; name: string; model: string; timeout_ms: number };

export const connectionInput = z.object({
  id: uuid.optional(),
  base_url: z.string().trim().transform((value, ctx) => {
    const normalized = modelBaseURL(value);
    if (normalized) return normalized;
    ctx.addIssue({ code: 'custom', message: 'A model endpoint must be an HTTP(S) URL without credentials' });
    return z.NEVER;
  }),
  api_key: z.string().trim().max(8192).regex(/^[^\u0000]*$/u).optional()
});
const providerInput = connectionInput.extend({ name: text(255).trim().min(1) });
export const modelConfigInput = z.object({ provider_id: uuid, model: text(255).trim().min(1), timeout_ms: rev });
export type ModelConfig = z.infer<typeof modelConfigInput>;
const embeddingConfigInput = modelConfigInput.extend({ min_similarity: z.number().gte(0).lt(1).nullable().default(null) });
type EmbeddingConfig = z.infer<typeof embeddingConfigInput>;
export type ModelTarget = { db: Database; actor: { tenant_id: string } };

const providerFields = 'id, name, base_url, api_key_hint, created_at, updated_at';
const embeddingFields = 'provider_id, model, timeout_ms, min_similarity';
type Provider = { id: string; name: string; base_url: string; api_key_hint: string; created_at: Date; updated_at: Date };

export function apiKeyRequired() {
  return new ApiError('invalid_input', 'An API key is required', [{ field: 'api_key', reason: 'required' }]);
}

export function getModelSecretKey(env = process.env) {
  const value = env.X2_SECRET_KEY;
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const key = Buffer.from(value, 'base64');
  return key.toString('base64') === value ? key : null;
}

function requireModelSecretKey() {
  const key = getModelSecretKey();
  if (!key) throw new ApiError('model_secret_key_missing', 'X2_SECRET_KEY is missing or invalid');
  return key;
}

function encryptModelKey(apiKey: string, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function decryptModelKey(value: string, key: Buffer) {
  const bytes = Buffer.from(value, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
}

function modelKeyHint(apiKey: string) {
  const chars = Array.from(apiKey);
  return chars.length > 4 ? chars.slice(-4).join('') : '';
}

type EmbeddingModelSettings = ModelSettings & { minSimilarity: number };
type CacheEntry = { expires: number; settings: Promise<EmbeddingModelSettings | null> };
const cache = new WeakMap<Database, Map<string, CacheEntry>>();

function invalidateModelSettings(db: Database, tenantId: string) {
  cache.get(db)?.delete(tenantId);
}

function modelSettings(row: ModelRow, key: Buffer): ModelSettings | null {
  try {
    return { baseURL: row.base_url, apiKey: decryptModelKey(row.api_key_ciphertext, key),
      provider: row.name, provider_id: row.id, model: row.model, timeout: row.timeout_ms };
  } catch {
    return null;
  }
}

export async function builtinProfile(db: Database, tenantId: string, name: BuiltinName): Promise<BuiltinProfile | null> {
  const key = getModelSecretKey();
  if (!key) return null;
  const row = await db.one<Profile & ModelRow>(`
    select c.agent_id, c.prompt, c.rev, c.max_requests, c.context_window, c.max_output_tokens,
      p.id, p.base_url, p.api_key_ciphertext, p.name, c.model, c.timeout_ms
    from agent a join agent_profile c on c.agent_id = a.id
    join model_provider p on (p.tenant_id, p.id) = (c.tenant_id, c.provider_id)
    where a.tenant_id = $1 and a.builtin and a.name = $2`, [tenantId, name]);
  if (!row) return null;
  const settings = modelSettings(row, key);
  if (!settings) return null;
  const { agent_id, prompt, rev, max_requests, context_window, max_output_tokens } = row;
  return { ...settings, agent_id, prompt, rev, max_requests, context_window, max_output_tokens };
}

async function readModelSettings(db: Database, tenantId: string) {
  const key = getModelSecretKey();
  if (!key) return null;
  const row = await db.one<ModelRow & Pick<EmbeddingConfig, 'min_similarity'>>(`
    select p.id, p.base_url, p.api_key_ciphertext, p.name, c.model, c.timeout_ms, c.min_similarity
    from embedding_config c join model_provider p on (p.tenant_id, p.id) = (c.tenant_id, c.provider_id)
    where c.tenant_id = $1`, [tenantId]);
  if (!row) return null;
  const settings = modelSettings(row, key);
  return settings && { ...settings, minSimilarity: row.min_similarity ?? 0 };
}

export function loadModelSettings(db: Database, tenantId: string) {
  let tenants = cache.get(db);
  if (!tenants) cache.set(db, tenants = new Map());
  const cached = tenants.get(tenantId);
  if (cached && cached.expires > Date.now()) return cached.settings;

  const entry: CacheEntry = { expires: Date.now() + 30_000, settings: readModelSettings(db, tenantId) };
  tenants.set(tenantId, entry);
  return entry.settings.catch(error => {
    if (tenants.get(tenantId) === entry) tenants.delete(tenantId);
    throw error;
  });
}

export async function listModelProviders({ db, actor }: ModelTarget) {
  return { items: await db.query<Provider>(`select ${providerFields} from model_provider
    where tenant_id = $1 order by name, id`, [actor.tenant_id]) };
}

export async function getModelProvider({ db, actor }: ModelTarget, raw: unknown) {
  const { id } = parse(idInput, raw);
  return await db.one<Provider>(`select ${providerFields} from model_provider
    where tenant_id = $1 and id = $2`, [actor.tenant_id, id]) ?? notFound();
}

export async function saveModelProvider({ db, actor }: ModelTarget, raw: unknown) {
  const { id, name, base_url, api_key } = parse(providerInput, raw);
  if (!id && !api_key) throw apiKeyRequired();
  const ciphertext = api_key ? encryptModelKey(api_key, requireModelSecretKey()) : null;
  const hint = api_key ? modelKeyHint(api_key) : null;
  const tenant = actor.tenant_id;
  try {
    const row = id
      ? await db.tx(async client => {
        const { rows: [current] } = await client.query<{ base_url: string }>(
          'select base_url from model_provider where tenant_id = $1 and id = $2 for update', [tenant, id]);
        if (!current) notFound();
        if (!api_key) {
          if (base_url !== current.base_url) throw apiKeyRequired();
          requireModelSecretKey();
        }
        const { rows: [updated] } = await client.query<Provider>(`update model_provider set name = $3, base_url = $4,
          api_key_ciphertext = coalesce($5, api_key_ciphertext), api_key_hint = coalesce($6, api_key_hint), updated_at = now()
          where tenant_id = $1 and id = $2 returning ${providerFields}`, [tenant, id, name, base_url, ciphertext, hint]);
        return updated;
      })
      : await db.one<Provider>(`insert into model_provider (tenant_id, name, base_url, api_key_ciphertext, api_key_hint)
          values ($1, $2, $3, $4, $5) returning ${providerFields}`, [tenant, name, base_url, ciphertext, hint]);
    if (!row) notFound();
    invalidateModelSettings(db, tenant);
    return row;
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new ApiError('provider_name_exists', 'Provider name already exists');
    }
    throw error;
  }
}

export async function deleteModelProvider({ db, actor }: ModelTarget, raw: unknown) {
  const { id } = parse(idInput, raw);
  try {
    if (!await db.one('delete from model_provider where tenant_id = $1 and id = $2 returning id', [actor.tenant_id, id])) {
      notFound();
    }
    invalidateModelSettings(db, actor.tenant_id);
  } catch (error) {
    if ((error as { code?: string }).code === '23503') {
      throw new ApiError('provider_in_use', 'Provider is used by a model configuration');
    }
    throw error;
  }
}

export async function providerConnection({ db, actor }: ModelTarget, id: string, requestedBaseURL?: string) {
  const provider = await db.one<{ id: string; name: string; base_url: string; api_key_ciphertext: string }>(
    'select id, name, base_url, api_key_ciphertext from model_provider where tenant_id = $1 and id = $2', [actor.tenant_id, id]);
  if (!provider) notFound();
  if (requestedBaseURL !== undefined && requestedBaseURL !== provider.base_url) throw apiKeyRequired();
  const key = requireModelSecretKey();
  try {
    return { provider: provider.name, provider_id: provider.id,
      baseURL: provider.base_url, apiKey: decryptModelKey(provider.api_key_ciphertext, key) };
  } catch {
    throw new ApiError('model_api_key_unavailable', 'The provider API key could not be decrypted');
  }
}

export async function getEmbeddingConfig({ db, actor }: ModelTarget) {
  return db.one<EmbeddingConfig>(`select ${embeddingFields} from embedding_config where tenant_id = $1`, [actor.tenant_id]);
}

export async function saveEmbeddingConfig({ db, actor }: ModelTarget, raw: unknown) {
  const { provider_id, model, timeout_ms, min_similarity } = parse(embeddingConfigInput, raw);
  try {
    const row = await db.one<EmbeddingConfig>(`insert into embedding_config (tenant_id, provider_id, model, timeout_ms, min_similarity)
      values ($1, $2, $3, $4, $5)
      on conflict (tenant_id) do update set provider_id = excluded.provider_id,
        model = excluded.model, timeout_ms = excluded.timeout_ms, min_similarity = excluded.min_similarity
      returning ${embeddingFields}`, [actor.tenant_id, provider_id, model, timeout_ms, min_similarity]);
    invalidateModelSettings(db, actor.tenant_id);
    return row!;
  } catch (error) {
    if ((error as { code?: string }).code === '23503') notFound();
    throw error;
  }
}
