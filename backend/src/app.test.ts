import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { createApp } from './app.js';

test('GET /health returns an ok status', async () => {
  const server = createApp().listen(0);
  await once(server, 'listening');

  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://localhost:${port}/health`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  } finally {
    server.close();
  }
});
