import { ApiError } from '../src/shared/index.ts';
import { parseArgs } from 'node:util';
import { access } from '../src/access/index.ts';
import { createAgent, setAgentDefault, setAgentGrant } from '../src/access/index.ts';
import type { Actor } from '../src/access/index.ts';
import { createPool, database, lockReviewWrites } from '../src/shared/index.ts';
import { nameInput, parse, spaceInput } from '../src/shared/index.ts';

async function run() {
  const { values } = parseArgs({ options: {
    name: { type: 'string' }, manager: { type: 'string' }, tenant: { type: 'string' },
    'default-space': { type: 'string' }, grant: { type: 'string', multiple: true }
  } });
  const name = parse(nameInput, values.name);
  const manager = parse(nameInput, values.manager);
  const tenant = parse(nameInput, values.tenant ?? 'default');
  const pool = createPool();
  try {
    await database(pool).tx(async client => {
      await lockReviewWrites(client);
      const { rows: [user] } = await client.query<{ id: string; tenant_id: string; name: string }>(`
        select u.id, u.tenant_id, u.username as name from app_user u join tenant t on t.id = u.tenant_id
        where t.name = $1 and u.username = $2`, [tenant, manager]);
      if (!user) throw new Error('Active manager does not exist.');
      const actor: Actor = { ...user, principal_type: 'user' };
      const agent = await createAgent(client, actor, name);
      const rights = await access(client, actor);
      function findSpace(raw: string) {
        const id = rights.spaces.find(space => space.space === parse(spaceInput, raw))?.id;
        if (!id) throw new Error('Space is not visible to the manager.');
        return id;
      }
      for (const raw of values.grant ?? []) {
        const entry = /^(.*):(read|write)$/.exec(raw);
        if (!entry) throw new Error('Grant must end with :read or :write.');
        await setAgentGrant(client, actor, agent.id, findSpace(entry[1]), entry[2] === 'read' ? 'read' : 'write');
      }
      if (values['default-space']) await setAgentDefault(client, actor, agent.id, findSpace(values['default-space']));
    });
    console.log('Agent created.');
  } catch (error) {
    if (error instanceof ApiError && error.body.details.reason === 'agent_exists') {
      throw new Error(`Agent ${JSON.stringify(name)} already exists in tenant ${JSON.stringify(tenant)}. Use --name to choose a different name.`);
    }
    throw error;
  } finally {
    await pool.end();
  }
}

try {
  await run();
} catch (error) {
  const message = error instanceof Error && !('code' in error) ? error.message : 'Unable to create agent.';
  console.error(message);
  process.exitCode = 1;
}
