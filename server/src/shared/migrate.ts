import { readdir, readFile } from 'node:fs/promises';
import { createPool, database } from './db.ts';
import type { Database } from './db.ts';

export async function migrate(db: Database) {
  const directory = new URL('../../migrations/', import.meta.url);
  const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();

  return db.tx(async client => {
    await client.query("set local lock_timeout = '5s'");
    await client.query('select pg_advisory_xact_lock(hashtext(current_schema()), 1)');
    await client.query(`create table if not exists schema_migrations (
      filename text primary key,
      applied_at timestamptz not null default now()
    )`);
    const { rows } = await client.query<{ filename: string }>('select filename from schema_migrations');
    const applied = new Set(rows.map(row => row.filename));
    const ran: string[] = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      await client.query(await readFile(new URL(file, directory), 'utf8'));
      await client.query('insert into schema_migrations (filename) values ($1)', [file]);
      ran.push(file);
    }
    return ran;
  });
}

if (import.meta.main) {
  const pool = createPool();
  try {
    for (const file of await migrate(database(pool))) console.log(file);
  } finally {
    await pool.end();
  }
}
