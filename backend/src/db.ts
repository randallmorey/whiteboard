import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

/**
 * The database file when `DATABASE_PATH` is unset.  This works from both
 * `src/` and `dist/`.
 */
const DEFAULT_PATH = fileURLToPath(
  new URL('../data/whiteboard.db', import.meta.url),
);

/**
 * The path that opens a private, in-memory database.
 */
export const IN_MEMORY = ':memory:';

/**
 * How long a write waits for another process's write to finish,
 * in milliseconds, before it fails.
 */
const BUSY_TIMEOUT = 5000;

/**
 * The SQLite extended result codes that the application handles.
 */
export const SQLITE_ERROR = {
  foreignKeyViolation: 787,
  uniqueViolation: 2067,
} as const;

/**
 * The database.  Every query runs synchronously, so a transaction never
 * spans an `await`.
 */
export type Database = DatabaseSync;

/**
 * Opens a database, creating its file and folder if needed.
 *
 * @param path the path of the file, or `:memory:`
 * @returns the database
 */
export function openDatabase(
  path = process.env.DATABASE_PATH || DEFAULT_PATH,
): Database {
  if (path !== IN_MEMORY) {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }

  const db = new DatabaseSync(path);

  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT}`);
  // SQLite doesn't enforce foreign keys unless asked to, on every connection.
  db.exec('PRAGMA foreign_keys = ON');
  // Readers don't block the writer, and the reverse.
  db.exec('PRAGMA journal_mode = WAL');

  return db;
}

/**
 * Runs a query and returns its first row.
 *
 * @param db the database
 * @param sql the query, with `?1`, `?2`… for the parameters
 * @param params the parameters, where `undefined` means `NULL`
 * @returns the row, or `undefined` if there is none
 */
export function queryOne<T>(
  db: Database,
  sql: string,
  ...params: (SQLInputValue | undefined)[]
): T | undefined {
  return db.prepare(sql).get(...params.map((value) => value ?? null)) as
    T | undefined;
}

/**
 * Runs a query and returns all its rows.
 *
 * @param db the database
 * @param sql the query, with `?1`, `?2`… for the parameters
 * @param params the parameters, where `undefined` means `NULL`
 * @returns the rows
 */
export function queryAll<T>(
  db: Database,
  sql: string,
  ...params: (SQLInputValue | undefined)[]
): T[] {
  return db.prepare(sql).all(...params.map((value) => value ?? null)) as T[];
}

/**
 * Checks whether an error is a certain SQLite error.
 *
 * @param error what was thrown
 * @param code the SQLite extended result code
 * @returns whether it has that code
 */
export function isSqliteError(error: unknown, code: number): boolean {
  return (
    error instanceof Error &&
    'errcode' in error &&
    (error as { errcode: unknown }).errcode === code
  );
}
