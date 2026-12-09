import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { type Database, openDatabase, queryAll } from './db.js';
import { migrate } from './migrate.js';

/**
 * Runs a function with a new, empty folder.
 *
 * @param run the function, given the path of the folder
 */
async function withFolder(run: (path: string) => Promise<void>): Promise<void> {
  const path = await mkdtemp(join(tmpdir(), 'whiteboard-migrate-'));

  try {
    await run(path);
  } finally {
    await rm(path, { recursive: true });
  }
}

/**
 * Runs a function with connections to a new, empty database file.
 *
 * @param count how many connections to open
 * @param run the function
 */
async function withDatabase(
  count: number,
  run: (...connections: Database[]) => Promise<void>,
): Promise<void> {
  await withFolder(async (path) => {
    const connections = Array.from({ length: count }, () =>
      openDatabase(join(path, 'test.db')),
    );

    try {
      await run(...connections);
    } finally {
      for (const db of connections) {
        db.close();
      }
    }
  });
}

/**
 * Lists the values of a column, as plain values.
 *
 * @param db the database
 * @param sql a query of one column
 * @returns the values
 */
function column(db: Database, sql: string): unknown[] {
  return queryAll<Record<string, unknown>>(db, sql).map(
    (row) => Object.values(row)[0],
  );
}

test('migrating twice is a no-op', async () => {
  await withDatabase(1, async (db) => {
    assert.deepEqual(await migrate(db), ['001_init.sql']);
    db.exec(
      "INSERT INTO whiteboards (id, slug) VALUES ('00000000-0000-4000-8000-000000000000', 'kept')",
    );

    assert.deepEqual(await migrate(db), []);
    assert.deepEqual(column(db, 'SELECT slug FROM whiteboards'), ['kept']);
  });
});

test('concurrent migrations succeed and apply everything once', async () => {
  await withDatabase(4, async (...connections) => {
    const results = await Promise.all(connections.map((db) => migrate(db)));

    assert.deepEqual(results.flat(), ['001_init.sql']);
    assert.deepEqual(
      column(connections[0]!, 'SELECT name FROM schema_migrations'),
      ['001_init.sql'],
    );
  });
});

test('a failed migration is rolled back, and can be retried', async () => {
  await withFolder(async (path) => {
    const directory = pathToFileURL(`${path}/`);

    await writeFile(new URL('001_a.sql', directory), 'CREATE TABLE a (x);');
    await writeFile(
      new URL('002_b.sql', directory),
      'CREATE TABLE b (x); SELECT * FROM missing;',
    );

    await withDatabase(1, async (db) => {
      await assert.rejects(migrate(db, directory), /002_b\.sql/);

      assert.deepEqual(column(db, 'SELECT name FROM schema_migrations'), [
        '001_a.sql',
      ]);
      assert.deepEqual(
        column(db, "SELECT name FROM sqlite_schema WHERE name IN ('a', 'b')"),
        ['a'],
      );

      await writeFile(new URL('002_b.sql', directory), 'CREATE TABLE b (x);');
      assert.deepEqual(await migrate(db, directory), ['002_b.sql']);
    });
  });
});

test('the schema enforces foreign keys and deletes paths with their board', async () => {
  await withDatabase(1, async (db) => {
    await migrate(db);

    const board = '00000000-0000-4000-8000-000000000001';
    /**
     * Inserts a path.
     *
     * @param id the ID of the path
     * @param whiteboardId the ID of its whiteboard
     */
    const insertPath = (id: string, whiteboardId: string): void => {
      db.prepare(
        `INSERT INTO paths (id, whiteboard_id, stroke_color, stroke_width, d)
         VALUES (?1, ?2, 'text-foreground', 2, 'M0 0Z')`,
      ).run(id, whiteboardId);
    };

    assert.throws(
      () => insertPath('00000000-0000-4000-8000-000000000002', board),
      /FOREIGN KEY/,
    );

    db.prepare("INSERT INTO whiteboards (id, slug) VALUES (?1, 'b')").run(
      board,
    );
    insertPath('00000000-0000-4000-8000-000000000002', board);
    db.prepare('DELETE FROM whiteboards WHERE id = ?1').run(board);

    assert.deepEqual(column(db, 'SELECT id FROM paths'), []);
  });
});
