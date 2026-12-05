import assert from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { createAgent } from '../src/access/agents.ts';
import { createKey } from '../src/access/auth.ts';
import type { Actor } from '../src/access/auth.ts';
import type { Principal } from '../src/access/access.ts';

export async function fixtureUser(client: PoolClient, name: string, password: string | null = null, tenant = 'default') {
  const { rows: [user] } = await client.query<Actor>(`
    insert into app_user (tenant_id, username, password_hash)
    select id, $2, $3 from tenant where name = $1
    returning id, tenant_id, username as name, 'user' as principal_type`, [tenant, name, password]);
  await client.query("insert into space (tenant_id, kind, name) values ($1, 'user', $2)", [user.tenant_id, name]);
  return user;
}

export async function fixtureAgent(client: PoolClient, manager: Actor, name: string): Promise<Actor> {
  const agent = await createAgent(client, manager, name);
  return { ...agent, tenant_id: manager.tenant_id, principal_type: 'agent' };
}

export async function fixtureSpace(client: PoolClient, name: string, ...principals: Principal[]) {
  const tenant = principals[0].tenant_id;
  const { rows: [space] } = await client.query<{ id: string }>(`
    insert into space (tenant_id, kind, name) values ($1, 'team', $2) returning id`, [tenant, name]);
  for (const principal of principals) {
    await client.query(`insert into space_grant (space_id, principal_type, principal_id, access)
      values ($1, $2, $3, 'write')`, [space.id, principal.principal_type, principal.id]);
  }
  return space.id;
}

export async function fixtureKey(client: PoolClient, actor: Principal, name: string) {
  return (await createKey(client, name, actor)).key;
}

// Tests create and drop their own schemas, so they run only against the local fixture database.
export function testDatabaseUrl() {
  const url = new URL(process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:54319/x2');
  assert.deepEqual([url.hostname, url.port, url.pathname], ['127.0.0.1', '54319', '/x2'],
    'Tests require the local PostgreSQL fixture database at 127.0.0.1:54319/x2');
  return url;
}

export function embeddingVector(...components: number[]) {
  return [...components, ...Array(1024 - components.length).fill(0)] as number[];
}

export function embeddingResponse(input: string[], vector = embeddingVector(1)) {
  return { data: input.map((_text, index) => ({ index, embedding: vector })), usage: { total_tokens: input.length * 5 } };
}
