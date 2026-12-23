import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { IN_MEMORY, openDatabase, queryAll, queryOne } from './db.js';

test('the default file is DATABASE_PATH, or in data/ if unset or empty', (t) => {
  const { DATABASE_PATH } = process.env;
  // Stops before the file is opened, as it could be the developer's own.
  const stop = new Error('Stopped');
  const mkdir = t.mock.method(fs, 'mkdirSync', () => {
    throw stop;
  });

  syncBuiltinESMExports();
  t.after(() => {
    mkdir.mock.restore();
    syncBuiltinESMExports();

    if (DATABASE_PATH === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = DATABASE_PATH;
    }
  });

  const data = fileURLToPath(new URL('../data', import.meta.url));

  for (const [value, folder] of [
    ['/some/folder/file.db', '/some/folder'],
    ['', data],
    [undefined, data],
  ] as const) {
    if (value === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = value;
    }

    assert.throws(() => openDatabase(), stop);
    assert.deepEqual(mkdir.mock.calls.at(-1)?.arguments, [
      folder,
      { recursive: true },
    ]);
  }
});

test('an undefined parameter is NULL', (t) => {
  const db = openDatabase(IN_MEMORY);
  t.after(() => db.close());

  const sql = 'SELECT ?1 IS NULL AS missing, ?2 AS value';

  assert.deepEqual(
    { ...queryOne<object>(db, sql, undefined, 'a') },
    {
      missing: 1,
      value: 'a',
    },
  );
  assert.deepEqual(
    queryAll<object>(db, sql, undefined, 'a').map((row) => ({ ...row })),
    [{ missing: 1, value: 'a' }],
  );
});
