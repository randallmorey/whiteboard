import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

import type { Path } from './paths.js';
import { assertError, newPath, startTestApi } from './testing.js';

const api = await startTestApi();
after(() => api.close());

const PATH_NOT_FOUND = {
  status: 404,
  body: { error: { code: 'not_found', message: 'The path was not found.' } },
};
const WHITEBOARD_NOT_FOUND = {
  status: 404,
  body: {
    error: { code: 'not_found', message: 'The whiteboard was not found.' },
  },
};

const COLORS = [
  'text-foreground',
  'text-danger-500',
  'text-warning-500',
  'text-success-500',
  'text-primary-500',
];
const WIDTHS = [2, 4, 8, 16];

const VALID_D = [
  'M10 20C1.5 2 3 4 5 6L7 8',
  'M10 20L10 20',
  'M-5 -3L4.25 8',
  'M0 0L9 0L9 9Z',
  'M0 0L1 1M5 5L6 6',
  'M1 1Z',
  'M1 1ZM2 2L3 3Z',
  'M-0 007L1.50 2.0',
  'M9999999.99 -9999999.99L0 0',
];

const INVALID_D = [
  '',
  'M1 1',
  'm1 1l2 2',
  'M1,1L2 2',
  'M1 1L2 2.123',
  'M1 1L1e21 2',
  'L1 1',
  'M1 1L2 2 ',
  ' M1 1L2 2',
  'M1 1L2 2\n',
  'M1 1L2 2\u0000',
  'M 1 1L2 2',
  'M1  1L2 2',
  'M1 1 L2 2',
  'M1 1L2 2 3 3',
  'M1 1L2 2ZZ',
  'M1 1L2 2ZL3 3',
  'M1 1C1 1 2 2',
  'M1 1L+2 2',
  'M1 1L.5 2',
  'M1 1L2. 2',
  'M1 1L12345678 2',
  'M1 1LNaN 2',
  'M1 1L1 2"/><script>',
  null,
  1,
  ['M1 1L2 2'],
  {},
];

const GROUP = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

const INVALID_IDS = [
  '',
  'not-a-uuid',
  '5F0C7A52-3D0F-4F0E-8A67-0A3C1C8F2B11',
  '5f0c7a523d0f4f0e8a670a3c1c8f2b11',
  '{5f0c7a52-3d0f-4f0e-8a67-0a3c1c8f2b11}',
  '5f0c7a52-3d0f-4f0e-8a67-0a3c1c8f2b1',
  ' 5f0c7a52-3d0f-4f0e-8a67-0a3c1c8f2b11',
];

/**
 * Creates valid path data of a certain length.
 *
 * @param length the length
 * @param end how the path data ends
 * @returns the path data
 */
function pathData(length: number, end = ''): string {
  const start = 'M0 0';
  let d = start + 'L1 1'.repeat((length - start.length - 11 - end.length) / 4);

  // One number has the digits to make up the difference.
  d += `L1 ${'1'.repeat(length - d.length - 3 - 4 - end.length)}L2 2${end}`;
  assert.equal(d.length, length);

  return d;
}

test('creating with an ID uses it', async () => {
  const { id, slug } = await api.createWhiteboard();
  const path = newPath(id);

  assert.deepEqual(await api.request('POST', '/api/paths', path), {
    status: 201,
    body: path,
  });
  assert.deepEqual(await api.request('GET', `/api/paths/${path.id}`), {
    status: 200,
    body: path,
  });
  assert.deepEqual(await api.listPaths(slug), [path]);
});

test('creating without an ID generates one', async () => {
  const { id: whiteboardId } = await api.createWhiteboard();
  const input: Partial<Path> = newPath(whiteboardId);
  delete input.id;

  const { status, body } = await api.request('POST', '/api/paths', input);
  const { id, ...rest } = body as Path;

  assert.equal(status, 201);
  assert.match(id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.deepEqual(rest, input);
});

test('any UUID version is accepted', async () => {
  const { id } = await api.createWhiteboard();

  for (const version of ['1', '4', '7', 'f']) {
    await api.createPath(id, {
      id: randomUUID().replace(/-4/, `-${version}`),
    });
  }
});

test('repeating a create returns the stored path unchanged', async () => {
  const { id, slug } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const different = {
    ...path,
    strokeColor: 'text-danger-500',
    strokeWidth: 16,
    d: 'M1 1L2 2',
  };

  for (const body of [path, different]) {
    assert.deepEqual(await api.request('POST', '/api/paths', body), {
      status: 200,
      body: path,
    });
  }

  assertError(
    await api.request('POST', '/api/paths', { ...path, strokeWidth: 3 }),
    422,
    'validation_failed',
    ['strokeWidth'],
  );
  assert.deepEqual(await api.listPaths(slug), [path]);
});

test('simultaneous creates with the same ID store one path', async () => {
  const { id, slug } = await api.createWhiteboard();
  const path = newPath(id);
  const responses = await Promise.all(
    Array.from({ length: 8 }, () => api.request('POST', '/api/paths', path)),
  );

  assert.deepEqual(
    responses.map(({ status }) => status).sort(),
    [200, 200, 200, 200, 200, 200, 200, 201],
  );
  assert.deepEqual(await api.listPaths(slug), [path]);
});

test('simultaneous creates and deletes of an ID never fail', async () => {
  const { id } = await api.createWhiteboard();
  const path = newPath(id);
  const responses = await Promise.all(
    Array.from({ length: 60 }, (_, i) =>
      i % 2
        ? api.request('DELETE', `/api/paths/${path.id}`)
        : api.request('POST', '/api/paths', path),
    ),
  );

  for (const { status } of responses) {
    assert.ok([200, 201, 204].includes(status));
  }
});

test('an ID in use in another whiteboard is a 409', async () => {
  const first = await api.createWhiteboard();
  const second = await api.createWhiteboard();
  const path = await api.createPath(first.id);

  assert.deepEqual(
    await api.request('POST', '/api/paths', {
      ...path,
      whiteboardId: second.id,
    }),
    {
      status: 409,
      body: {
        error: { code: 'id_taken', message: 'The ID is already in use.' },
      },
    },
  );
  assert.deepEqual(await api.listPaths(first.slug), [path]);
  assert.deepEqual(await api.listPaths(second.slug), []);
});

test('creating in an unknown whiteboard is a 404', async () => {
  const path = newPath(randomUUID());

  assert.deepEqual(
    await api.request('POST', '/api/paths', path),
    WHITEBOARD_NOT_FOUND,
  );

  // Validation comes first.
  assertError(
    await api.request('POST', '/api/paths', { ...path, d: 'M1 1' }),
    422,
    'validation_failed',
    ['d'],
  );
});

test('a new path can be created when its ID was deleted', async () => {
  const { id, slug } = await api.createWhiteboard();
  const other = await api.createWhiteboard();
  const path = await api.createPath(id);

  await api.request('DELETE', `/api/paths/${path.id}`);

  const again = await api.createPath(other.id, { id: path.id });

  assert.deepEqual(again, { ...path, whiteboardId: other.id });
  assert.deepEqual(await api.listPaths(slug), []);
});

test('each color and width is accepted', async () => {
  const { id } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const url = `/api/paths/${path.id}`;

  for (const strokeColor of COLORS) {
    assert.equal(
      (await api.createPath(id, { strokeColor })).strokeColor,
      strokeColor,
    );
    assert.deepEqual(await api.request('PATCH', url, { strokeColor }), {
      status: 200,
      body: { ...path, strokeColor },
    });
    path.strokeColor = strokeColor;
  }

  for (const strokeWidth of WIDTHS) {
    assert.equal(
      (await api.createPath(id, { strokeWidth })).strokeWidth,
      strokeWidth,
    );
    assert.deepEqual(await api.request('PATCH', url, { strokeWidth }), {
      status: 200,
      body: { ...path, strokeWidth },
    });
    path.strokeWidth = strokeWidth;
  }
});

test('invalid values are rejected', async () => {
  const { id } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const invalid: Record<string, unknown[]> = {
    strokeColor: ['', 'red', 'TEXT-FOREGROUND', 'text-danger-600', null, 4],
    strokeWidth: ['4', 0, 1, 3, 4.5, -2, 32, null, true, [4]],
    d: [...INVALID_D, pathData(100_001)],
    groupIds: [
      null,
      randomUUID(),
      {},
      [null],
      [1],
      ...INVALID_IDS.map((value) => [value]),
      [GROUP, GROUP],
      [GROUP, randomUUID(), GROUP],
      Array.from({ length: 101 }, () => randomUUID()),
    ],
  };

  for (const [field, values] of Object.entries(invalid)) {
    for (const value of values) {
      for (const response of [
        await api.request('POST', '/api/paths', {
          ...newPath(id),
          [field]: value,
        }),
        await api.request('PATCH', `/api/paths/${path.id}`, { [field]: value }),
      ]) {
        assertError(response, 422, 'validation_failed', [field]);
      }
    }
  }

  for (const field of ['id', 'whiteboardId']) {
    for (const value of [...INVALID_IDS, null, 1, {}]) {
      assertError(
        await api.request('POST', '/api/paths', {
          ...newPath(id),
          [field]: value,
        }),
        422,
        'validation_failed',
        [field],
      );
    }
  }

  assert.deepEqual(await api.request('GET', `/api/paths/${path.id}`), {
    status: 200,
    body: path,
  });
});

test('missing and unknown fields are rejected', async () => {
  const { id } = await api.createWhiteboard();

  assertError(
    await api.request('POST', '/api/paths', {}),
    422,
    'validation_failed',
    ['whiteboardId', 'strokeColor', 'strokeWidth', 'd'],
  );
  assert.deepEqual(
    await api.request('POST', '/api/paths', {
      ...newPath(id),
      strokeColor: 'red',
      fill: 'none',
    }),
    {
      status: 422,
      body: {
        error: {
          code: 'validation_failed',
          message: 'The request is invalid.',
          fields: {
            strokeColor:
              'Must be one of text-foreground, text-danger-500, text-warning-500, text-success-500, text-primary-500.',
            fill: 'Unknown field.',
          },
        },
      },
    },
  );
});

test('a path created without groups is in none', async () => {
  const { id, slug } = await api.createWhiteboard();
  const { groupIds, ...input } = newPath(id);

  assert.deepEqual(groupIds, []);
  assert.deepEqual(await api.request('POST', '/api/paths', input), {
    status: 201,
    body: { ...input, groupIds: [] },
  });
  assert.deepEqual(await api.request('GET', `/api/paths/${input.id}`), {
    status: 200,
    body: { ...input, groupIds: [] },
  });
  assert.deepEqual(await api.listPaths(slug), [{ ...input, groupIds: [] }]);
});

test('groups are stored in order, changed and cleared', async () => {
  const { id, slug } = await api.createWhiteboard();
  const outer = randomUUID();
  const deepest = Array.from({ length: 100 }, () => randomUUID());
  const path = await api.createPath(id, { groupIds: [outer, GROUP] });
  const url = `/api/paths/${path.id}`;

  assert.deepEqual(path.groupIds, [outer, GROUP]);

  for (const groupIds of [[GROUP], deepest, [outer, GROUP], []]) {
    assert.deepEqual(await api.request('PATCH', url, { groupIds }), {
      status: 200,
      body: { ...path, groupIds },
    });
    assert.deepEqual(await api.request('GET', url), {
      status: 200,
      body: { ...path, groupIds },
    });
  }

  // Other fields leave them be, and an ID may be in groups on several paths.
  const grouped = await api.createPath(id, { groupIds: [GROUP] });

  assert.deepEqual(
    await api.request('PATCH', `/api/paths/${grouped.id}`, { strokeWidth: 8 }),
    { status: 200, body: { ...grouped, strokeWidth: 8 } },
  );
  assert.deepEqual(await api.listPaths(slug), [
    { ...path, groupIds: [] },
    { ...grouped, strokeWidth: 8 },
  ]);
});

test('path data is stored byte for byte', async () => {
  const { id } = await api.createWhiteboard();

  for (const d of [
    ...VALID_D,
    pathData(100_000),
    pathData(100_000, 'Z'),
    `M0 0${'C1 2 3 4 5 6'.repeat(8000)}`,
    'M1 1Z'.repeat(20_000),
  ]) {
    const path = await api.createPath(id, { d });

    assert.equal(path.d, d);
    assert.deepEqual(await api.request('GET', `/api/paths/${path.id}`), {
      status: 200,
      body: path,
    });
  }
});

test('long invalid path data is rejected quickly', async () => {
  const { id } = await api.createWhiteboard();
  const started = performance.now();

  for (const part of ['L1 1', 'C1 2 3 4 5 6', 'M1 1Z', '1', 'M1 1L1234567 1']) {
    const d = `M0 0${part.repeat(Math.floor(99_000 / part.length))}!`;

    assertError(
      await api.request('POST', '/api/paths', { ...newPath(id), d }),
      422,
      'validation_failed',
      ['d'],
    );
  }

  assert.ok(performance.now() - started < 2000);
});

test('a PATCH changes only the given fields', async () => {
  const { id } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const url = `/api/paths/${path.id}`;
  let expected = path;

  for (const changes of [
    { strokeColor: 'text-danger-500' },
    { strokeWidth: 16 },
    { d: 'M1 1L2 2' },
    { strokeColor: 'text-primary-500', strokeWidth: 2, d: 'M3 3L4 4' },
    { groupIds: [GROUP] },
    {},
  ]) {
    expected = { ...expected, ...changes };
    assert.deepEqual(await api.request('PATCH', url, changes), {
      status: 200,
      body: expected,
    });
    assert.deepEqual(await api.request('GET', url), {
      status: 200,
      body: expected,
    });
  }
});

test('a PATCH rejects immutable and unknown fields and changes nothing', async () => {
  const { id } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const url = `/api/paths/${path.id}`;

  assert.deepEqual(await api.request('PATCH', url, { whiteboardId: id }), {
    status: 422,
    body: {
      error: {
        code: 'validation_failed',
        message: 'The request is invalid.',
        fields: { whiteboardId: "Can't be changed." },
      },
    },
  });
  assertError(
    await api.request('PATCH', url, {
      id: path.id,
      position: 1,
      strokeWidth: 8,
    }),
    422,
    'validation_failed',
    ['id', 'position'],
  );
  assert.deepEqual(await api.request('GET', url), { status: 200, body: path });
});

test('an unknown or malformed ID is a 404, or a 204 when deleting', async () => {
  for (const id of [randomUUID(), 'a/b', '\0', ...INVALID_IDS.slice(1)]) {
    const url = `/api/paths/${encodeURIComponent(id)}`;

    assert.deepEqual(await api.request('GET', url), PATH_NOT_FOUND);
    assert.deepEqual(
      await api.request('PATCH', url, { strokeWidth: 2 }),
      PATH_NOT_FOUND,
    );
    assert.deepEqual(await api.request('DELETE', url), {
      status: 204,
      body: undefined,
    });
  }
});

test('an ID in uppercase does not name a path', async () => {
  const { id } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const url = `/api/paths/${path.id.toUpperCase()}`;

  assert.deepEqual(await api.request('GET', url), PATH_NOT_FOUND);
  assert.equal((await api.request('DELETE', url)).status, 204);
  assert.equal((await api.request('GET', `/api/paths/${path.id}`)).status, 200);
});

test('deleting is idempotent', async () => {
  const { id, slug } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const url = `/api/paths/${path.id}`;

  for (let i = 0; i < 2; i += 1) {
    assert.deepEqual(await api.request('DELETE', url), {
      status: 204,
      body: undefined,
    });
  }

  assert.deepEqual(await api.request('GET', url), PATH_NOT_FOUND);
  assert.deepEqual(await api.listPaths(slug), []);
});

test('paths are listed in creation order', async () => {
  const first = await api.createWhiteboard();
  const second = await api.createWhiteboard();
  const paths: Path[] = [];

  assert.deepEqual(await api.listPaths(first.slug), []);

  for (let i = 0; i < 6; i += 1) {
    paths.push(await api.createPath(first.id, { d: `M${i} 0L1 1` }));
    await api.createPath(second.id);
  }

  assert.deepEqual(await api.listPaths(first.slug), paths);

  // Neither updates nor repeated creates change the order.
  for (const path of [...paths].reverse()) {
    path.d += 'Z';
    path.strokeWidth = 8;
    await api.request('PATCH', `/api/paths/${path.id}`, {
      d: path.d,
      strokeWidth: 8,
    });
    await api.request('POST', '/api/paths', path);
  }

  assert.deepEqual(await api.listPaths(first.slug), paths);

  // A path that's created again goes on top.
  const [bottom, ...others] = paths;

  assert.ok(bottom);
  await api.request('DELETE', `/api/paths/${bottom.id}`);
  assert.deepEqual(await api.listPaths(first.slug), others);
  await api.request('POST', '/api/paths', bottom);
  assert.deepEqual(await api.listPaths(first.slug), [...others, bottom]);
  assert.equal((await api.listPaths(second.slug)).length, 6);
});
