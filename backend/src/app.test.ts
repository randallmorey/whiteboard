import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

import { IN_MEMORY, openDatabase } from './db.js';
import {
  assertError,
  newPath,
  serve,
  startTestApi,
  uniqueSlug,
} from './testing.js';

const api = await startTestApi();
after(() => api.close());

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const BAD_REQUEST = {
  error: {
    code: 'bad_request',
    message: 'The request body must be a JSON object.',
  },
};

test('GET /api/health returns an ok status', async () => {
  assert.deepEqual(await api.request('GET', '/api/health'), {
    status: 200,
    body: { status: 'ok' },
  });
});

test('without a site, nothing is served outside /api', async () => {
  assert.equal((await fetch(`${api.origin}/health`)).status, 404);
});

test('when the database fails, /api/health works and the API returns a 500', async (t) => {
  // Every query fails, because the database has no tables.
  const offline = await serve(openDatabase(IN_MEMORY));
  const log = t.mock.method(console, 'error', () => undefined);

  try {
    assert.equal((await offline.request('GET', '/api/health')).status, 200);

    for (const [method, url, body] of [
      ['GET', '/api/whiteboards/a', undefined],
      ['PATCH', '/api/whiteboards/a', { slug: 'b' }],
      ['POST', '/api/paths', newPath(randomUUID())],
    ] as const) {
      log.mock.resetCalls();
      assert.deepEqual(
        await offline.request(method, url, body),
        {
          status: 500,
          body: {
            error: { code: 'internal_error', message: 'Something went wrong.' },
          },
        },
        `${method} ${url}`,
      );
      assert.equal(log.mock.callCount(), 1);
    }
  } finally {
    await offline.close();
  }
});

test('a body that is not a JSON object is a 400', async () => {
  const { id, slug } = await api.createWhiteboard();
  const path = await api.createPath(id);
  const endpoints = [
    ['POST', '/api/whiteboards'],
    ['PATCH', `/api/whiteboards/${slug}`],
    ['POST', '/api/paths'],
    ['PATCH', `/api/paths/${path.id}`],
  ] as const;

  for (const [method, url] of endpoints) {
    for (const raw of ['{"slug":', '[]', '[{}]', 'null', '"a"', '1', '', ' ']) {
      assert.deepEqual(
        await api.send(method, url, { raw, headers: JSON_HEADERS }),
        { status: 400, body: BAD_REQUEST },
        `${method} ${url} ${raw}`,
      );
    }

    // No body at all.
    assert.deepEqual(await api.send(method, url), {
      status: 400,
      body: BAD_REQUEST,
    });

    for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
      assert.deepEqual(
        await api.send(method, url, {
          raw: '{}',
          headers: { 'Content-Type': type },
        }),
        { status: 400, body: BAD_REQUEST },
      );
    }
  }
});

test('an unsupported charset or encoding, or bad compression, is a 400', async () => {
  for (const headers of [
    { 'Content-Type': 'application/json; charset=latin1' },
    { ...JSON_HEADERS, 'Content-Encoding': 'unknown' },
    { ...JSON_HEADERS, 'Content-Encoding': 'gzip' },
  ]) {
    assert.deepEqual(
      await api.send('POST', '/api/whiteboards', { raw: '{}', headers }),
      { status: 400, body: BAD_REQUEST },
    );
  }
});

test('a PATCH checks the body shape before existence', async () => {
  for (const url of [
    `/api/whiteboards/${uniqueSlug()}`,
    '/api/whiteboards/no%20spaces',
    '/api/paths/11111111-1111-4111-8111-111111111111',
    '/api/paths/not-a-uuid',
  ]) {
    assertError(await api.request('PATCH', url, []), 400, 'bad_request');
    assertError(await api.request('PATCH', url, {}), 404, 'not_found');
  }
});

test('requests without a body ignore one', async () => {
  const { slug } = await api.createWhiteboard();

  assert.deepEqual(
    await api.send('DELETE', `/api/whiteboards/${slug}`, {
      raw: '{',
      headers: JSON_HEADERS,
    }),
    { status: 204, body: undefined },
  );
});

test('a malformed URL encoding is a 400', async () => {
  for (const url of [
    '/api/whiteboards/%E0%A4%A',
    '/api/whiteboards/%/paths',
    '/api/paths/%zz',
  ]) {
    assertError(await api.request('GET', url), 400, 'bad_request');
  }
});

test('an unknown route or method is a 404', async () => {
  const { id, slug } = await api.createWhiteboard();
  const path = await api.createPath(id);

  for (const [method, url] of [
    ['GET', '/api'],
    ['GET', '/api/nothing'],
    ['GET', '/api/whiteboards'],
    ['GET', '/api/paths'],
    ['PUT', `/api/whiteboards/${slug}`],
    ['POST', `/api/whiteboards/${slug}/paths`],
    ['OPTIONS', `/api/whiteboards/${slug}`],
    ['PUT', `/api/paths/${path.id}`],
    ['OPTIONS', `/api/paths/${path.id}`],
  ] as const) {
    assertError(await api.request(method, url), 404, 'not_found');
  }
});

test('a body over 256 KiB is a 413', async () => {
  const { id } = await api.createWhiteboard();
  const path = newPath(id);
  const limit = 256 * 1024;
  const padding = limit - JSON.stringify({ ...path, pad: '' }).length;

  for (const [method, url] of [
    ['POST', '/api/whiteboards'],
    ['POST', '/api/paths'],
    ['PATCH', `/api/paths/${path.id}`],
  ] as const) {
    assert.deepEqual(
      await api.request(method, url, {
        ...path,
        pad: 'x'.repeat(padding + 1),
      }),
      {
        status: 413,
        body: {
          error: {
            code: 'payload_too_large',
            message: 'The request body is too large.',
          },
        },
      },
    );
  }

  // Exactly at the limit.
  assertError(
    await api.request('POST', '/api/paths', {
      ...path,
      pad: 'x'.repeat(padding),
    }),
    422,
    'validation_failed',
    ['pad'],
  );
});

test('a conditional request is not a 304', async () => {
  const { slug } = await api.createWhiteboard();
  const { status } = await api.send('GET', `/api/whiteboards/${slug}`, {
    headers: { 'If-None-Match': '*' },
  });

  assert.equal(status, 200);
});
