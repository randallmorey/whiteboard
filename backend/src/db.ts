import pg from 'pg';

/**
 * The database that `docker compose up db` starts.
 */
const DEFAULT_URL =
  'postgres://whiteboard:whiteboard@localhost:5432/whiteboard';

/**
 * The Postgres error codes that the application handles.
 */
export const PG_ERROR = {
  foreignKeyViolation: '23503',
  uniqueViolation: '23505',
} as const;

/**
 * Creates a connection pool.  It connects when it's first used.
 *
 * @param connectionString the URL of the database
 * @returns the pool
 */
export function createPool(
  connectionString = process.env.DATABASE_URL || DEFAULT_URL,
): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 5000,
  });

  // Without a listener, losing an idle connection would end the process.  The
  // pool replaces the connection when it's next needed.
  pool.on('error', (error) => {
    console.error('Lost an idle database connection:', error.message);
  });

  return pool;
}

/**
 * Checks whether an error is a certain Postgres error.
 *
 * @param error what was thrown
 * @param code the Postgres error code
 * @returns whether it has that code
 */
export function isPgError(error: unknown, code: string): boolean {
  return error instanceof pg.DatabaseError && error.code === code;
}
