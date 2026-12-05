import { stdin, stderr } from 'node:process';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { createPool, database } from '../src/shared/index.ts';
import { nameInput } from '../src/shared/index.ts';
import { hashPassword, newPasswordInput, usernameInput } from '../src/access/index.ts';

async function readPassword() {
  const hiddenOutput = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const terminal = stdin.isTTY === true;
  // In terminal mode readline manages raw input and restores the terminal on close.
  const input = createInterface({ input: stdin, output: hiddenOutput, terminal, crlfDelay: Infinity });
  try {
    if (terminal) stderr.write('Password: ');
    for await (const line of input) return line;
  } finally {
    input.close();
    if (terminal) stderr.write('\n');
  }
}

async function run() {
  const { values } = parseArgs({ options: { name: { type: 'string' }, reset: { type: 'boolean' }, tenant: { type: 'string' } } });
  const username = usernameInput.safeParse(values.name);
  if (!username.success) throw new Error('Provide a valid username with --name.');
  const tenant = nameInput.safeParse(values.tenant ?? 'default');
  if (!tenant.success) throw new Error('Provide a valid tenant name with --tenant.');
  const password = newPasswordInput.safeParse(await readPassword());
  if (!password.success) {
    throw new Error('Password must contain at least 12 characters and at most 72 bytes (bcrypt limit).');
  }

  const passwordHash = await hashPassword(password.data);
  const pool = createPool();
  let assignedAutomation = false;
  try {
    await database(pool).tx(async client => {
      const { rows: [workspace] } = await client.query<{ id: string }>(
        'select id from tenant where name = $1', [tenant.data]);
      if (!workspace) throw new Error('Tenant does not exist.');
      const params = [username.data, passwordHash, workspace.id];
      if (values.reset) {
        const { rows: [user] } = await client.query<{ id: string }>(`
          update app_user set password_hash = $2 where username = $1 and tenant_id = $3 returning id`, params);
        if (!user) throw new Error('User does not exist.');
        await client.query('delete from session where user_id = $1', [user.id]);
      } else {
        const { rows: [user] } = await client.query<{ id: string }>(`
          insert into app_user (username, password_hash, tenant_id) values ($1, $2, $3)
          on conflict (tenant_id, username) do nothing returning id`, params);
        if (!user) throw new Error(`User ${username.data} already exists. Use --reset to change the password.`);
        const { rowCount } = await client.query(`
          insert into space (tenant_id, kind, name) values ($1, 'user', $2)
          on conflict (tenant_id, kind, name) do nothing`, [workspace.id, username.data]);
        if (!rowCount) throw new Error(`The personal space for ${username.data} already exists. Choose a different --name.`);
        // A fresh install should run consolidation without a separate step, so the first user takes it on.
        const { rowCount: automation } = await client.query(`
          update tenant set automation_user_id = $2 where id = $1 and automation_user_id is null`, [workspace.id, user.id]);
        assignedAutomation = automation === 1;
      }
    });
    console.log(values.reset ? 'Password reset.' : 'User created.');
    if (assignedAutomation) console.log('Consolidation tasks will run as this user.');
  } finally {
    await pool.end();
  }
}

try {
  await run();
} catch (error) {
  // Do not print parser or database error objects that may contain arguments.
  let message = 'Unable to save user.';
  if (error instanceof Error) {
    if (!('code' in error)) message = error.message;
    else if (typeof error.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS')) {
      message = 'Use --name, optional --tenant and --reset. Enter the password on stdin.';
    }
  }
  stderr.write(`${message}\n`);
  process.exitCode = 1;
}
