import type { PoolClient } from 'pg';
import { z } from 'zod';
import { budget, modelConfigInput, testChatModel } from '../ai/index.ts';
import { access, spaceName, writableSpace } from './access.ts';
import { createKey, requireUser, revokeKey } from './auth.ts';
import type { Actor } from './auth.ts';
import { ApiError, notFound } from '../shared/index.ts';
import { idInput, nameInput, parse, rev, uuid } from '../shared/index.ts';
import type { Context } from './auth.ts';
import { lockReviewWrites } from '../shared/index.ts';

const grantInput = idInput.extend({ space_id: uuid, access: z.enum(['read', 'write']) });
const revokeInput = idInput.extend({ space_id: uuid });
const modelInput = idInput.extend(modelConfigInput.shape).strict().extend({
  context_window: rev, max_output_tokens: rev
}).refine(({ context_window, max_output_tokens }) => budget(context_window, max_output_tokens).B > 0,
  { path: ['max_output_tokens'], message: 'Model context window must leave a positive input budget' });
const modelTestInput = idInput.extend(modelConfigInput.shape).strict().extend({
  context_window: z.unknown().optional(), max_output_tokens: z.unknown().optional()
});
const updateInput = idInput.extend({ default_space_id: uuid.nullable().optional(), disabled: z.boolean().optional() });

async function managed(client: PoolClient, actor: Actor, id: string, tenant: string) {
  const { rows: [agent] } = await client.query<{ id: string; tenant_id: string; default_space_id: string | null }>(`
    select id, tenant_id, default_space_id from agent
    where id = $1 and tenant_id = $2 and manager_user_id = $3 and not builtin for update`, [id, tenant, actor.id]);
  return agent ?? notFound();
}

export async function createAgent(client: PoolClient, actor: Actor, name: string) {
  requireUser(actor);
  const { tenant_id } = await access(client, actor);
  const { rows: [agent] } = await client.query<{ id: string; name: string }>(`
    insert into agent (tenant_id, name, manager_user_id) values ($1, $2, $3)
    on conflict (tenant_id, name, builtin) do nothing returning id, name`, [tenant_id, name, actor.id]);
  if (!agent) throw new ApiError('agent_exists', 'Agent already exists');
  const { rowCount } = await client.query(`
    insert into space (tenant_id, kind, name) values ($1, 'agent', $2)
    on conflict (tenant_id, kind, name) do nothing`, [tenant_id, name]);
  if (!rowCount) throw new ApiError('agent_exists', 'Agent space already exists');
  return agent;
}

export async function setAgentGrant(client: PoolClient, actor: Actor, id: string, spaceId: string, level: 'read' | 'write' | null) {
  const rights = await access(client, actor);
  const agent = await managed(client, actor, id, rights.tenant_id);
  if (level === null) {
    // The manager may remove a grant whose space is no longer visible to them.
    const { rowCount } = await client.query(`
      delete from space_grant where principal_type = 'agent' and principal_id = $1 and space_id = $2`, [id, spaceId]);
    if (!rowCount) notFound();
  } else {
    writableSpace(rights, spaceId);
    await client.query(`
      insert into space_grant (space_id, principal_type, principal_id, access) values ($1, 'agent', $2, $3)
      on conflict (space_id, principal_type, principal_id) do update set access = excluded.access`, [spaceId, id, level]);
  }
  if (level !== 'write' && agent.default_space_id === spaceId) {
    const agentRights = await access(client, { id, tenant_id: rights.tenant_id, principal_type: 'agent' });
    if (!agentRights.write_space_ids.includes(spaceId)) {
      await client.query('update agent set default_space_id = null where id = $1', [id]);
    }
  }
  return { id, space_id: spaceId };
}

export async function setAgentDefault(client: PoolClient, actor: Actor, id: string, spaceId: string | null) {
  const { tenant_id } = await access(client, actor);
  await managed(client, actor, id, tenant_id);
  if (spaceId) writableSpace(await access(client, { id, tenant_id, principal_type: 'agent' }), spaceId);
  await client.query('update agent set default_space_id = $2 where id = $1', [id, spaceId]);
}

export async function listAgents({ db, actor }: Context) {
  requireUser(actor);
  const rights = await access(db, actor);
  const items = await db.query(`
    with managed_agents as (
      select * from agent where tenant_id = $1 and (builtin or manager_user_id = $2)
    ), managed_keys as (
      select k.* from api_key k join managed_agents a
        on a.id = k.principal_id and a.tenant_id = k.tenant_id
      where k.principal_type = 'agent'
    ), activity as (
      select k.principal_id as agent_id, max(e.created_at) as last_used_at
      from (
        select key_id, time as created_at from log_access where tenant_id = $1 and tool in ('query', 'read')
          and time <= statement_timestamp()
        union all
        select key_id, created_at from draft where generated_from_draft_id is null
        union all
        select key_id, created_at from feedback
      ) e join managed_keys k on k.id = e.key_id
      where e.created_at <= statement_timestamp()
      group by k.principal_id
    )
    select a.id, a.name, a.builtin, a.default_space_id, a.disabled_at,
      (select jsonb_build_object('prompt', p.prompt, 'rev', p.rev,
        'updated_at', p.updated_at, 'updated_by', p.updated_by,
        'provider_id', p.provider_id, 'model', p.model, 'timeout_ms', p.timeout_ms,
        'context_window', p.context_window, 'max_output_tokens', p.max_output_tokens)
        from agent_profile p where p.agent_id = a.id) as profile,
      activity.last_used_at,
      coalesce((select jsonb_agg(jsonb_build_object('space_id', g.space_id, 'space', ${spaceName}, 'access', g.access)
        order by ${spaceName}) from space_grant g join space s on s.id = g.space_id
        where g.principal_id = a.id and g.principal_type = 'agent' and s.tenant_id = a.tenant_id), '[]') as grants,
      coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'revoked_at', k.revoked_at)
        order by k.created_at, k.id) from managed_keys k
        where k.principal_id = a.id), '[]') as keys
    from managed_agents a left join activity on activity.agent_id = a.id order by a.name`,
  [rights.tenant_id, actor.id]);
  return { items };
}

export async function testAgentModel(ctx: Context, raw: unknown) {
  const { db, actor } = ctx;
  requireUser(actor);
  const { id, ...config } = parse(modelTestInput, raw);
  if (!await db.one('select id from agent where id = $1 and tenant_id = $2 and builtin', [id, actor.tenant_id])) {
    notFound();
  }
  return testChatModel(ctx, config);
}

export async function saveAgentModel({ db, actor }: Context, raw: unknown) {
  requireUser(actor);
  const { id, provider_id, model, timeout_ms, context_window, max_output_tokens } = parse(modelInput, raw);
  try {
    const saved = await db.one(`update agent_profile p set provider_id = $3, model = $4, timeout_ms = $5,
      context_window = $6, max_output_tokens = $7, updated_by = $8
      from agent a where p.agent_id = $1 and a.id = p.agent_id and a.tenant_id = $2 and a.builtin returning p.agent_id`,
    [id, actor.tenant_id, provider_id, model, timeout_ms, context_window, max_output_tokens, actor.id]);
    if (!saved) notFound();
  } catch (error) {
    if ((error as { code?: string }).code === '23503') notFound();
    throw error;
  }
}

export async function manageAgent({ db, actor }: Context, raw: unknown,
  action: 'create' | 'update' | 'grant' | 'revoke-grant' | 'key-create' | 'key-revoke') {
  requireUser(actor);
  return db.tx(async client => {
    await lockReviewWrites(client);
    if (action === 'create') return createAgent(client, actor, parse(z.object({ name: nameInput }), raw).name);
    if (action === 'grant') {
      const input = parse(grantInput, raw);
      return setAgentGrant(client, actor, input.id, input.space_id, input.access);
    }
    if (action === 'revoke-grant') {
      const { id, space_id } = parse(revokeInput, raw);
      return setAgentGrant(client, actor, id, space_id, null);
    }
    if (action === 'update') {
      const input = parse(updateInput, raw);
      const { tenant_id } = await access(client, actor);
      await managed(client, actor, input.id, tenant_id);
      if (input.disabled === false) await client.query('update agent set disabled_at = null where id = $1', [input.id]);
      if (input.default_space_id !== undefined) await setAgentDefault(client, actor, input.id, input.default_space_id);
      if (input.disabled === true) {
        await client.query('update agent set disabled_at = coalesce(disabled_at, now()) where id = $1', [input.id]);
      }
      return { id: input.id };
    }
    const { tenant_id } = await access(client, actor);
    if (action === 'key-create') {
      const { id, name } = parse(idInput.extend({ name: nameInput }), raw);
      const agent = await managed(client, actor, id, tenant_id);
      return { key: (await createKey(client, name, { ...agent, principal_type: 'agent' })).key };
    }
    const { id, key_id } = parse(idInput.extend({ key_id: uuid }), raw);
    await managed(client, actor, id, tenant_id);
    return revokeKey(client, { id, tenant_id, principal_type: 'agent' }, key_id);
  });
}
