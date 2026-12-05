import pg from 'pg';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { log, sqlstate } from './infra/logger.ts';

export function createPool(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000
  });
  pool.on('error', error => log.error('postgres_idle_client_error', sqlstate(error)));
  return pool;
}

export function database(pool: Pool) {
  async function query<T extends QueryResultRow>(sql: string, params?: unknown[]): Promise<T[]> {
    return (await pool.query<T>(sql, params)).rows;
  }

  async function one<T extends QueryResultRow>(sql: string, params?: unknown[]): Promise<T | null> {
    return (await query<T>(sql, params))[0] ?? null;
  }

  async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        broken = true;
        log.error('postgres_rollback_failed', sqlstate(rollbackError));
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async function withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      const result = await fn(client);
      client.release();
      return result;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  return { query, one, tx, withClient };
}

export type Database = ReturnType<typeof database>;

export async function lockReviewWrites(client: PoolClient) {
  await client.query('select pg_advisory_xact_lock(hashtext(current_schema()), 2)');
}
