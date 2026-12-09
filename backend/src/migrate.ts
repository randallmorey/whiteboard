import { readdir, readFile } from 'node:fs/promises';

import { type Database, queryAll, queryOne } from './db.js';

/**
 * Where the migrations are.  This works from both `src/` and `dist/`.
 */
const MIGRATIONS = new URL('../migrations/', import.meta.url);

/**
 * Runs one migration in a transaction and records it, unless another
 * connection applied it first.  `BEGIN IMMEDIATE` takes the write lock,
 * so only one connection at a time gets past it.  It all runs synchronously,
 * so the transaction never spans an `await`.
 *
 * @param db the database
 * @param name the file name of the migration
 * @param sql its content
 * @returns whether it was applied
 */
function apply(db: Database, name: string, sql: string): boolean {
  db.exec('BEGIN IMMEDIATE');

  try {
    const applied = queryOne(
      db,
      'SELECT 1 FROM schema_migrations WHERE name = ?1',
      name,
    );

    if (!applied) {
      db.exec(sql);
      queryOne(db, 'INSERT INTO schema_migrations (name) VALUES (?1)', name);
    }

    db.exec('COMMIT');

    return !applied;
  } catch (error) {
    // Some errors end the transaction already.
    if (db.isTransaction) {
      db.exec('ROLLBACK');
    }

    throw new Error(`Migration ${name} failed`, { cause: error });
  }
}

/**
 * Brings the database schema up to date by applying the migrations that it
 * doesn't have yet, in name order.  It's safe to run concurrently, from any
 * number of connections and processes.
 *
 * @param db the database
 * @param directory where the migrations are
 * @returns the names of the migrations that were applied
 */
export async function migrate(
  db: Database,
  directory = MIGRATIONS,
): Promise<string[]> {
  const files = await readdir(directory);
  const names = files.filter((name) => name.endsWith('.sql')).sort();

  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT NOT NULL PRIMARY KEY) STRICT',
  );

  const applied = new Set(
    queryAll<{ name: string }>(db, 'SELECT name FROM schema_migrations').map(
      ({ name }) => name,
    ),
  );
  const done: string[] = [];

  for (const name of names.filter((name) => !applied.has(name))) {
    const sql = await readFile(new URL(name, directory), 'utf8');

    if (apply(db, name, sql)) {
      done.push(name);
    }
  }

  return done;
}
