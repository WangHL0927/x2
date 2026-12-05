import { parseArgs } from 'node:util';
import { createPool, database } from '../src/shared/index.ts';
import { nameInput } from '../src/shared/index.ts';
import { usernameInput } from '../src/access/index.ts';

async function run() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { tenant: { type: 'string', default: 'default' } }
  });
  const tenant = nameInput.safeParse(values.tenant);
  const username = usernameInput.safeParse(positionals[0]);
  if (!tenant.success || !username.success || positionals.length !== 1) {
    throw new Error('Use [--tenant <name>] <username>.');
  }

  const pool = createPool();
  try {
    const result = await database(pool).one(`
      update tenant t set automation_user_id = u.id
      from (select id, tenant_id from app_user
        where username = $2 for share) u
      where t.name = $1 and t.id = u.tenant_id
      returning t.id`, [tenant.data, username.data]);
    if (!result) throw new Error('The tenant or user does not exist.');
    console.log('Automation user configured.');
  } finally {
    await pool.end();
  }
}

try {
  await run();
} catch (error) {
  const message = error instanceof Error && !('code' in error)
    ? error.message : 'Unable to set automation user. Use [--tenant <name>] <username>.';
  console.error(message);
  process.exitCode = 1;
}
