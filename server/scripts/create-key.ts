import { ApiError } from '../src/shared/index.ts';
import { parseArgs } from 'node:util';
import { createKey } from '../src/access/index.ts';
import { createPool, database } from '../src/shared/index.ts';
import { nameInput, parse } from '../src/shared/index.ts';
import type { Principal } from '../src/access/index.ts';

async function run() {
  const { values } = parseArgs({
    options: { user: { type: 'string' }, agent: { type: 'string' }, name: { type: 'string' }, tenant: { type: 'string' } }
  });
  if (Boolean(values.user) === Boolean(values.agent)) throw new Error('Specify either --user or --agent.');
  const type = values.user ? 'user' : 'agent';
  const name = parse(nameInput, values.user ?? values.agent);
  const tenant = parse(nameInput, values.tenant ?? 'default');
  const keyName = parse(nameInput, values.name ?? name);
  const pool = createPool();
  try {
    const result = await database(pool).tx(async client => {
      const table = type === 'user' ? 'app_user' : 'agent';
      const column = type === 'user' ? 'username' : 'name';
      const { rows: [principal] } = await client.query<Omit<Principal, 'principal_type'>>(`
        select p.id, p.tenant_id from ${table} p join tenant t on t.id = p.tenant_id
        where t.name = $1 and p.${column} = $2${type === 'agent' ? ' and p.disabled_at is null and not p.builtin' : ''}`, [tenant, name]);
      if (!principal) throw new Error('Active principal does not exist.');
      return createKey(client, keyName, { ...principal, principal_type: type });
    });
    console.log(result.key);
  } catch (error) {
    if (error instanceof ApiError && error.body.details.reason === 'key_exists') {
      throw new Error(`This ${type} already has a key named ${JSON.stringify(keyName)}. Use --name to choose a new name.`);
    }
    throw error;
  } finally {
    await pool.end();
  }
}

try {
  await run();
} catch (error) {
  const message = error instanceof Error && !('code' in error) ? error.message : 'Unable to create key.';
  console.error(message);
  process.exitCode = 1;
}
