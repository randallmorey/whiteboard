import { readdir, readFile } from 'node:fs/promises';

import type { Pool, PoolClient } from 'pg';

/**
 * Where the migrations are.  This works from both `src/` and `dist/`.
 */
const MIGRATIONS = new URL('../migrations/', import.meta.url);

/**
 * An arbitrary key for the advisory lock that migrations run under.
 */
const LOCK_KEY = 4_815_162_342;

/**
 * Runs one migration in a transaction and records it.
 *
 * @param client the connection to use
 * @param name the file name of the migration
 * @param sql its content
 */
async function apply(
  client: PoolClient,
  name: string,
  sql: string,
): Promise<void> {
  await client.query('BEGIN');

  try {
    await client.query(sql);
    await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [
      name,
    ]);
    await client.query('COMMIT');
  } catch (error) {
    throw new Error(`Migration ${name} failed`, { cause: error });
  }
}

/**
 * Brings the database schema up to date by applying the migrations that it
 * doesn't have yet, in name order.  It's safe to run concurrently.
 *
 * @param pool the database
 * @param directory where the migrations are
 * @returns the names of the migrations that were applied
 */
export async function migrate(
  pool: Pool,
  directory = MIGRATIONS,
): Promise<string[]> {
  const files = await readdir(directory);
  const names = files.filter((name) => name.endsWith('.sql')).sort();
  const client = await pool.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)',
    );

    const { rows } = await client.query<{ name: string }>(
      'SELECT name FROM schema_migrations',
    );
    const applied = new Set(rows.map(({ name }) => name));
    const pending = names.filter((name) => !applied.has(name));

    for (const name of pending) {
      await apply(
        client,
        name,
        await readFile(new URL(name, directory), 'utf8'),
      );
    }

    return pending;
  } finally {
    // Closing the connection, rather than returning it to the pool, releases
    // the lock and rolls back a failed migration in every case.
    client.release(true);
  }
}
