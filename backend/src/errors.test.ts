import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import express from 'express';

import { handleError } from './errors.js';

test('an error after the response has started cuts it short', async (t) => {
  const log = t.mock.method(console, 'error', () => undefined);
  const failure = new Error('Failed midway');
  const app = express();

  // Express doesn't log the error too.
  app.set('env', 'test');
  app.get('/', (_req, res) => {
    res.write('partial');
    throw failure;
  });
  app.use(handleError);

  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');

  const { port } = server.address() as AddressInfo;

  // The connection may drop before or after the client sees the headers.
  await assert.rejects(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/`);
    await response.text();
  });
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments),
    [[failure]],
  );
});
