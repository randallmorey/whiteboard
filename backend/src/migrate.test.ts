import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import type { Pool } from 'pg';

import { createPool } from './db.js';
import { migrate } from './migrate.js';
import { TEST_DATABASE_URL } from './testing.js';

/**
 * Runs a function with a new, empty database on the test server.
 *
 * @param run the function
 */
async function withDatabase(run: (pool: Pool) => Promise<void>): Promise<void> {
  const name = `migrate_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = name;

  const admin = createPool(TEST_DATABASE_URL);

  try {
    await admin.query(`CREATE DATABASE ${name}`);
    const pool = createPool(url.href);

    try {
      await run(pool);
    } finally {
      await pool.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    }
  } finally {
    await admin.end();
  }
}

test('migrating twice is a no-op', async () => {
  await withDatabase(async (pool) => {
    assert.deepEqual(await migrate(pool), ['001_init.sql']);
    await pool.query("INSERT INTO whiteboards (slug) VALUES ('kept')");

    assert.deepEqual(await migrate(pool), []);
    const { rows } = await pool.query('SELECT slug FROM whiteboards');
    assert.deepEqual(rows, [{ slug: 'kept' }]);
  });
});

test('concurrent migrations succeed and apply everything once', async () => {
  await withDatabase(async (pool) => {
    const results = await Promise.all([
      migrate(pool),
      migrate(pool),
      migrate(pool),
      migrate(pool),
    ]);

    assert.deepEqual(results.flat(), ['001_init.sql']);
    const { rows } = await pool.query('SELECT name FROM schema_migrations');
    assert.deepEqual(rows, [{ name: '001_init.sql' }]);
  });
});

test('a failed migration is rolled back, and can be retried', async () => {
  const path = await mkdtemp(join(tmpdir(), 'whiteboard-migrations-'));
  const directory = pathToFileURL(`${path}/`);

  try {
    await writeFile(new URL('001_a.sql', directory), 'CREATE TABLE a ();');
    await writeFile(
      new URL('002_b.sql', directory),
      'CREATE TABLE b (); SELECT * FROM missing;',
    );

    await withDatabase(async (pool) => {
      await assert.rejects(migrate(pool, directory), /002_b\.sql/);

      const { rows } = await pool.query('SELECT name FROM schema_migrations');
      assert.deepEqual(rows, [{ name: '001_a.sql' }]);

      await writeFile(new URL('002_b.sql', directory), 'CREATE TABLE b ();');
      assert.deepEqual(await migrate(pool, directory), ['002_b.sql']);
    });
  } finally {
    await rm(path, { recursive: true });
  }
});
