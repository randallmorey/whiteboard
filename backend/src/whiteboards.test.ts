import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { assertError, startTestApi, uniqueSlug } from './testing.js';
import type { Whiteboard } from './whiteboards.js';

const api = await startTestApi();
after(() => api.close());

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NOT_FOUND = {
  status: 404,
  body: {
    error: { code: 'not_found', message: 'The whiteboard was not found.' },
  },
};
const SLUG_TAKEN = {
  status: 409,
  body: {
    error: { code: 'slug_taken', message: 'The slug is already in use.' },
  },
};

// 100 characters, starting like no other test's slugs.
const LONGEST_SLUG = uniqueSlug().padEnd(100, 'x');

const INVALID_SLUGS = [
  '',
  'no spaces!',
  ' a',
  'a ',
  'a\n',
  'a/b',
  'a.b',
  'a\u0000',
  'é',
  'ſ',
  `${LONGEST_SLUG}x`,
  'api',
  'assets',
  'tests',
  null,
  1,
  true,
  [],
  ['a'],
  {},
];

test('creating without a slug generates one', async () => {
  const first = await api.createWhiteboard();
  const second = await api.createWhiteboard();

  for (const whiteboard of [first, second]) {
    assert.deepEqual(Object.keys(whiteboard).sort(), ['id', 'slug']);
    assert.match(whiteboard.id, UUID);
    assert.match(whiteboard.slug, /^[23456789a-hjkmnp-z]{12}$/);
  }

  assert.notEqual(first.id, second.id);
  assert.notEqual(first.slug, second.slug);
});

test('creating with a slug uses it, once', async () => {
  const slug = uniqueSlug();
  const { status, body } = await api.request('POST', '/api/whiteboards', {
    slug,
  });

  assert.equal(status, 201);
  assert.match((body as Whiteboard).id, UUID);
  assert.deepEqual(body, { id: (body as Whiteboard).id, slug });

  assert.deepEqual(
    await api.request('POST', '/api/whiteboards', { slug }),
    SLUG_TAKEN,
  );
  assert.deepEqual(await api.request('GET', `/api/whiteboards/${slug}`), {
    status: 200,
    body,
  });
});

test('simultaneous creates with the same slug make one whiteboard', async () => {
  const slug = uniqueSlug();
  const responses = await Promise.all(
    Array.from({ length: 8 }, () =>
      api.request('POST', '/api/whiteboards', { slug }),
    ),
  );

  assert.deepEqual(
    responses.map(({ status }) => status).sort(),
    [201, 409, 409, 409, 409, 409, 409, 409],
  );
});

test('slugs may have up to 100 of the allowed characters', async () => {
  for (const slug of [LONGEST_SLUG, `-_09azAZ${uniqueSlug()}`]) {
    const { status, body } = await api.request('POST', '/api/whiteboards', {
      slug,
    });

    assert.equal(status, 201);
    assert.equal((body as Whiteboard).slug, slug);
  }
});

test('slugs may be a single character', async () => {
  const { status } = await api.request('POST', '/api/whiteboards', {
    slug: '-',
  });

  // It may be there from an earlier run against the same database.
  assert.ok(status === 201 || status === 409);
});

test('slugs are case-sensitive', async () => {
  const slug = uniqueSlug();
  const lower = slug.toLowerCase();

  assert.notEqual(slug, lower);
  assert.equal(
    (await api.request('POST', '/api/whiteboards', { slug })).status,
    201,
  );
  assert.deepEqual(
    await api.request('GET', `/api/whiteboards/${lower}`),
    NOT_FOUND,
  );
  assert.equal(
    (await api.request('POST', '/api/whiteboards', { slug: lower })).status,
    201,
  );

  // Reserved words are too.
  const { status } = await api.request('POST', '/api/whiteboards', {
    slug: 'API',
  });

  assert.ok(status === 201 || status === 409);
});

test('invalid slugs are rejected', async () => {
  const { slug: current } = await api.createWhiteboard();

  for (const slug of INVALID_SLUGS) {
    for (const response of [
      await api.request('POST', '/api/whiteboards', { slug }),
      await api.request('PATCH', `/api/whiteboards/${current}`, { slug }),
    ]) {
      assertError(response, 422, 'validation_failed', ['slug']);
    }
  }

  assert.deepEqual(
    await api.request('POST', '/api/whiteboards', { slug: 'no spaces!' }),
    {
      status: 422,
      body: {
        error: {
          code: 'validation_failed',
          message: 'The request is invalid.',
          fields: {
            slug: 'Must be 1 to 100 letters, digits, hyphens or underscores.',
          },
        },
      },
    },
  );
});

test('unknown and immutable fields are rejected', async () => {
  const { id, slug } = await api.createWhiteboard();

  for (const [method, url] of [
    ['POST', '/api/whiteboards'],
    ['PATCH', `/api/whiteboards/${slug}`],
  ] as const) {
    assertError(
      await api.send(method, url, {
        raw: `{ "id": "${id}", "name": null, "toString": 1, "__proto__": {} }`,
        headers: { 'Content-Type': 'application/json' },
      }),
      422,
      'validation_failed',
      ['id', 'name', 'toString', '__proto__'],
    );
  }
});

test('reading an unknown or malformed slug is a 404 and creates nothing', async () => {
  const slug = uniqueSlug();

  for (const url of [slug, slug, 'api', 'no%20spaces', 'a%2Fb', '%00', 'é']) {
    assert.deepEqual(
      await api.request('GET', `/api/whiteboards/${url}`),
      NOT_FOUND,
    );
    assert.deepEqual(
      await api.request('GET', `/api/whiteboards/${url}/paths`),
      NOT_FOUND,
    );
  }
});

test('renaming keeps the ID and the paths', async () => {
  const { id, slug } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const renamed = { id, slug: uniqueSlug() };

  assert.deepEqual(
    await api.request('PATCH', `/api/whiteboards/${slug}`, {
      slug: renamed.slug,
    }),
    { status: 200, body: renamed },
  );
  assert.deepEqual(
    await api.request('GET', `/api/whiteboards/${renamed.slug}`),
    { status: 200, body: renamed },
  );
  assert.deepEqual(await api.listPaths(renamed.slug), [path]);

  // The old slug is free.
  assert.deepEqual(
    await api.request('GET', `/api/whiteboards/${slug}`),
    NOT_FOUND,
  );
  assert.equal(
    (await api.request('POST', '/api/whiteboards', { slug })).status,
    201,
  );
});

test('renaming to the same slug, or not at all, changes nothing', async () => {
  const whiteboard = await api.createWhiteboard();
  const url = `/api/whiteboards/${whiteboard.slug}`;

  for (const body of [{}, { slug: whiteboard.slug }]) {
    assert.deepEqual(await api.request('PATCH', url, body), {
      status: 200,
      body: whiteboard,
    });
  }
});

test('renaming to a taken slug is a 409', async () => {
  const first = await api.createWhiteboard();
  const second = await api.createWhiteboard();

  assert.deepEqual(
    await api.request('PATCH', `/api/whiteboards/${second.slug}`, {
      slug: first.slug,
    }),
    SLUG_TAKEN,
  );
  assert.deepEqual(
    await api.request('GET', `/api/whiteboards/${second.slug}`),
    { status: 200, body: second },
  );
});

test('renaming an unknown whiteboard is a 404', async () => {
  for (const slug of [uniqueSlug(), 'no%20spaces']) {
    assert.deepEqual(
      await api.request('PATCH', `/api/whiteboards/${slug}`, {
        slug: uniqueSlug(),
      }),
      NOT_FOUND,
    );
  }
});

test('deleting also deletes the paths, and is idempotent', async () => {
  const { id, slug } = await api.createWhiteboard();
  const other = await api.createWhiteboard();
  const path = await api.createPath(id);
  const otherPath = await api.createPath(other.id);

  for (let i = 0; i < 2; i += 1) {
    assert.deepEqual(await api.request('DELETE', `/api/whiteboards/${slug}`), {
      status: 204,
      body: undefined,
    });
  }

  assert.deepEqual(
    await api.request('GET', `/api/whiteboards/${slug}`),
    NOT_FOUND,
  );
  assertError(
    await api.request('GET', `/api/paths/${path.id}`),
    404,
    'not_found',
  );
  assert.deepEqual(await api.listPaths(other.slug), [otherPath]);
});

test('deleting an unknown or malformed slug is a 204', async () => {
  for (const slug of [uniqueSlug(), 'no%20spaces', '%00']) {
    assert.equal(
      (await api.request('DELETE', `/api/whiteboards/${slug}`)).status,
      204,
    );
  }
});
