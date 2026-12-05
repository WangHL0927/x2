import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Principal } from './access.ts';
import type { Channel, Database } from '../shared/index.ts';
import type { Embedding, RunBudget } from '../ai/index.ts';
import { ApiError, notFound } from '../shared/index.ts';

export type Actor = Principal & { name: string; key_id?: string };

export type PrincipalRef = { type: Principal['principal_type']; id: string; name: string | null };

export function principalRef({ id, principal_type, name }: Actor): PrincipalRef {
  return { type: principal_type, id, name };
}

export async function builtinPrincipal(client: PoolClient, tenantId: string, name: 'reviewer' | 'curator') {
  const { rows: [principal] } = await client.query<PrincipalRef>(
    "select 'agent' as type, id, name from agent where tenant_id = $1 and name = $2 and builtin", [tenantId, name]);
  return principal;
}

export type Context = {
  db: Database;
  actor: Actor;
  request_id: string;
  channel: Channel;
  embedding?: Embedding;
  runBudget?: RunBudget;
  readLimit?: () => number;
};

export function credentialHash(token: string) {
  return createHash('sha256').update(token).digest();
}

export async function authenticate(db: Database, header: string | undefined) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '')?.[1];
  if (token) {
    const actor = await db.one<Actor>(`
      select k.id as key_id, k.principal_id as id, k.principal_type, k.tenant_id,
        coalesce(u.username, a.name) as name
      from api_key k
      left join app_user u on k.principal_type = 'user' and u.id = k.principal_id
        and u.tenant_id = k.tenant_id
      left join agent a on k.principal_type = 'agent' and a.id = k.principal_id
        and a.tenant_id = k.tenant_id and a.disabled_at is null and not a.builtin
      where k.key_hash = $1 and k.revoked_at is null and (u.id is not null or a.id is not null)`,
    [credentialHash(token)]);
    if (actor) return actor;
  }
  throw new ApiError(header ? 'invalid_api_key' : 'missing_authorization_header', 'Unauthorized');
}

export function requireUser(actor: Actor) {
  if (actor.principal_type !== 'user') throw new ApiError('user_required', 'User access required');
}

export const submitterName = 'coalesce(submitting_agent.name, submitting_user.username)';
export const submitterRef = `jsonb_build_object('type', d.principal_type, 'id', d.principal_id, 'name', ${submitterName})`;

export const submitterJoins = `left join agent submitting_agent on d.principal_type = 'agent'
    and submitting_agent.id = d.principal_id and submitting_agent.tenant_id = s.tenant_id
  left join app_user submitting_user on d.principal_type = 'user'
    and submitting_user.id = d.principal_id and submitting_user.tenant_id = s.tenant_id`;

export async function createKey(client: PoolClient, name: string, principal: Principal) {
  const key = randomBytes(32).toString('base64url');
  const { rows: [record] } = await client.query<{ id: string; name: string }>(`
    insert into api_key (name, key_hash, tenant_id, principal_type, principal_id)
    select $1, $2, $3, $4, $5 where $4 <> 'agent' or exists (
      select 1 from agent where id = $5 and tenant_id = $3 and not builtin)
    on conflict (tenant_id, principal_type, principal_id, name) do nothing returning id, name`,
  [name, credentialHash(key), principal.tenant_id, principal.principal_type, principal.id]);
  if (!record) throw new ApiError('key_exists', 'Key name already exists');
  return { ...record, key };
}

export async function listUserKeys({ db, actor }: Context) {
  requireUser(actor);
  const items = await db.query(`
    select id, name, revoked_at from api_key
    where tenant_id = $1 and principal_type = 'user' and principal_id = $2
    order by created_at, id`, [actor.tenant_id, actor.id]);
  return { items };
}

export async function revokeKey(client: Database | PoolClient, principal: Principal, keyId: string) {
  const sql = `update api_key set revoked_at = coalesce(revoked_at, now())
    where id = $1 and principal_id = $2 and principal_type = $3 and tenant_id = $4 returning id`;
  const params = [keyId, principal.id, principal.principal_type, principal.tenant_id];
  const key = 'one' in client ? await client.one(sql, params) : (await client.query(sql, params)).rows[0];
  if (!key) notFound();
  return { id: keyId };
}
