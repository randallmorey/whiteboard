import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { after, mock, test, type TestContext } from 'node:test';

import { WebSocket } from 'ws';

import {
  ChangeHub,
  HEARTBEAT_INTERVAL,
  MAX_BUFFERED_BYTES,
} from './changes.js';
import {
  assertError,
  newPath,
  startTestApi,
  type TestSocket,
  uniqueSlug,
  waitFor,
} from './testing.js';

const api = await startTestApi();
after(() => api.close());

/**
 * Opens a socket on a whiteboard, and closes it after the test.
 *
 * @param t the test
 * @param slug the slug of the whiteboard
 * @param clientId the ID that the client's writes carry
 * @returns the open socket
 */
async function connect(
  t: TestContext,
  slug: string,
  clientId = randomUUID(),
): Promise<TestSocket> {
  const socket = await api.connect(slug, clientId);

  t.after(() => socket.socket.close());

  return socket;
}

/**
 * Makes the header that marks a write as a client's.
 *
 * @param clientId the client's ID
 * @returns the header
 */
function from(clientId: string): Record<string, string> {
  return { 'X-Client-Id': clientId };
}

test('a write reaches the other sockets on the board, but not its own', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const clientA = randomUUID();
  const a = await connect(t, slug, clientA);
  const b = await connect(t, slug);
  const path = newPath(whiteboardId);

  assert.equal(
    (await api.request('POST', '/api/paths', path, from(clientA))).status,
    201,
  );
  assert.deepEqual(await b.next(), { id: path.id });

  for (const changes of [{ strokeWidth: 16 }, {}]) {
    assert.equal(
      (
        await api.request(
          'PATCH',
          `/api/paths/${path.id}`,
          changes,
          from(clientA),
        )
      ).status,
      200,
    );
    assert.deepEqual(await b.next(), { id: path.id });
  }

  assert.equal(
    (
      await api.request(
        'DELETE',
        `/api/paths/${path.id}`,
        undefined,
        from(clientA),
      )
    ).status,
    204,
  );
  assert.deepEqual(await b.next(), { id: path.id, deleted: true });

  await a.expectNone();
  await b.expectNone();
});

test('a write without a valid client ID reaches every socket', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const clientA = randomUUID();
  const sockets = [
    await connect(t, slug, clientA),
    await connect(t, slug, randomUUID()),
  ];
  const path = await api.createPath(whiteboardId);

  for (const socket of sockets) {
    assert.deepEqual(await socket.next(), { id: path.id });
  }

  // Not lowercase, so not a client ID.
  await api.request(
    'PATCH',
    `/api/paths/${path.id}`,
    { d: 'M0 0L1 1' },
    from(clientA.toUpperCase()),
  );

  for (const socket of sockets) {
    assert.deepEqual(await socket.next(), { id: path.id });
  }
});

test('writes that change nothing send nothing', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const socket = await connect(t, slug);
  const path = await api.createPath(whiteboardId);

  assert.deepEqual(await socket.next(), { id: path.id });

  // The idempotent repeat of a create.
  assert.equal((await api.request('POST', '/api/paths', path)).status, 200);

  // Deleting a path that isn't there.
  for (const id of [randomUUID(), 'not-a-uuid']) {
    assert.equal((await api.request('DELETE', `/api/paths/${id}`)).status, 204);
  }

  // Failed writes.
  assertError(
    await api.request('PATCH', `/api/paths/${path.id}`, { strokeWidth: 3 }),
    422,
    'validation_failed',
    ['strokeWidth'],
  );
  assertError(
    await api.request('PATCH', `/api/paths/${randomUUID()}`, {}),
    404,
    'not_found',
  );
  assertError(
    await api.request('POST', '/api/paths', newPath(randomUUID())),
    404,
    'not_found',
  );

  await socket.expectNone();

  // A deleted path is deleted only once.
  await api.request('DELETE', `/api/paths/${path.id}`);
  await api.request('DELETE', `/api/paths/${path.id}`);
  assert.deepEqual(await socket.next(), { id: path.id, deleted: true });
  await socket.expectNone();
});

test('sockets on another board get nothing', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const other = await api.createWhiteboard();
  const socket = await connect(t, slug);
  const otherSocket = await connect(t, other.slug);
  const path = await api.createPath(whiteboardId);

  await api.request('PATCH', `/api/paths/${path.id}`, {});
  await api.request('DELETE', `/api/paths/${path.id}`);

  assert.deepEqual(await socket.next(), { id: path.id });
  assert.deepEqual(await socket.next(), { id: path.id });
  assert.deepEqual(await socket.next(), { id: path.id, deleted: true });
  await otherSocket.expectNone();
});

test('a renamed board keeps its sockets', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const socket = await connect(t, slug);

  await api.request('PATCH', `/api/whiteboards/${slug}`, {
    slug: uniqueSlug(),
  });

  const path = await api.createPath(whiteboardId);

  assert.deepEqual(await socket.next(), { id: path.id });
});

test('the socket joins the board before it opens', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();

  await connect(t, slug);

  assert.equal(api.hub.rooms.get(whiteboardId)?.size, 1);
});

test('an upgrade is refused for a bad client ID, board or path', async () => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const clientId = randomUUID();
  const changes = `/api/whiteboards/${slug}/changes`;

  assert.equal(
    (await api.upgrade(`${changes}?clientId=${clientId}`)).status,
    101,
  );

  for (const query of [
    '',
    '?clientId=',
    '?clientid=' + clientId,
    `?clientId=${clientId.toUpperCase()}`,
    `?clientId=${clientId.replaceAll('-', '')}`,
    '?clientId=not-a-uuid',
  ]) {
    assertError(await api.upgrade(`${changes}${query}`), 400, 'bad_request');
  }

  for (const path of [
    `/api/whiteboards/${uniqueSlug()}/changes`,
    `/api/whiteboards/${slug.toUpperCase()}/changes`,
    '/api/whiteboards/no%20spaces/changes',
    '/api/whiteboards/%zz/changes',
    `/api/whiteboards/${'a'.repeat(101)}/changes`,
    `/api/whiteboards/${slug}/changes/`,
    `/api/whiteboards/${slug}/changes/more`,
    `/api/whiteboards/${slug}/paths`,
    `/api/whiteboards/${slug}`,
    `/api/whiteboards/${whiteboardId}/changes`,
    '/api/health',
    '/api/nothing',
    '/api',
    `/whiteboards/${slug}/changes`,
    '/',
  ]) {
    assertError(
      await api.upgrade(`${path}?clientId=${clientId}`),
      404,
      'not_found',
      undefined,
    );
  }

  // A browser only sees that the connection failed.
  await assert.rejects(api.connect(uniqueSlug(), clientId));
  await assert.rejects(api.connect(slug, 'not-a-uuid'));

  // Without an upgrade, the endpoint is like any unknown route.
  assertError(
    await api.request('GET', `${changes}?clientId=${clientId}`),
    404,
    'not_found',
  );
});

test('a socket that sends a message is closed with 1003', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const socket = await connect(t, slug);

  socket.socket.send('{}');

  assert.equal(await socket.closed, 1003);
  await waitFor(() => !api.hub.rooms.has(whiteboardId));
});

test('deleting the whiteboard closes its sockets with 4404', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const sockets = [await connect(t, slug), await connect(t, slug)];
  const other = await api.createWhiteboard();
  const otherSocket = await connect(t, other.slug);

  assert.equal(
    (await api.request('DELETE', `/api/whiteboards/${slug}`)).status,
    204,
  );

  for (const socket of sockets) {
    assert.equal(await socket.closed, 4404);
  }

  await waitFor(() => !api.hub.rooms.has(whiteboardId));
  assert.equal(api.hub.rooms.get(other.id)?.size, 1);
  assert.equal(otherSocket.socket.readyState, WebSocket.OPEN);
});

test('a board is removed after its last socket closes', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const a = await connect(t, slug);
  const b = await connect(t, slug);

  assert.equal(api.hub.rooms.get(whiteboardId)?.size, 2);

  await a.close();
  await waitFor(() => api.hub.rooms.get(whiteboardId)?.size === 1);

  await b.close();
  await waitFor(() => !api.hub.rooms.has(whiteboardId));

  // Nothing is sent to a board with no sockets.
  await api.createPath(whiteboardId);
  assert.equal(api.hub.rooms.has(whiteboardId), false);
});

/**
 * A stand-in for a server-side socket, which records what's done to it.
 */
class FakeSocket extends EventEmitter {
  /**
   * Always open.
   */
  readonly readyState = WebSocket.OPEN;

  /**
   * The bytes that haven't been sent yet.
   */
  readonly bufferedAmount: number;

  /**
   * Records the messages sent.
   */
  readonly send = mock.fn<(data: string) => void>();

  /**
   * Records the pings.
   */
  readonly ping = mock.fn();

  /**
   * Records the closes.
   */
  readonly close = mock.fn();

  /**
   * Records the drops.
   */
  readonly terminate = mock.fn();

  /**
   * Creates a socket.
   *
   * @param bufferedAmount the bytes that haven't been sent yet
   */
  constructor(bufferedAmount = 0) {
    super();
    this.bufferedAmount = bufferedAmount;
  }

  /**
   * Adds the socket to a board, as an accepted upgrade does.
   *
   * @param hub the hub
   * @param whiteboardId the ID of the board
   * @param clientId the ID that the client's writes carry
   * @returns the socket
   */
  joins(hub: ChangeHub, whiteboardId: string, clientId = randomUUID()): this {
    hub.add(whiteboardId, this as unknown as WebSocket, clientId);

    return this;
  }
}

test('publish sends one serialized message to all but the origin', (t) => {
  const hub = new ChangeHub();
  t.after(() => hub.close());

  const whiteboardId = randomUUID();
  const origin = randomUUID();
  const own = new FakeSocket().joins(hub, whiteboardId, origin);
  const others = [
    new FakeSocket().joins(hub, whiteboardId),
    new FakeSocket().joins(hub, whiteboardId),
  ];
  const elsewhere = new FakeSocket().joins(hub, randomUUID());
  const id = randomUUID();

  hub.publish(whiteboardId, { id, deleted: true }, origin);
  hub.publish(randomUUID(), { id });

  assert.equal(own.send.mock.callCount(), 0);
  assert.equal(elsewhere.send.mock.callCount(), 0);

  for (const socket of others) {
    assert.deepEqual(
      socket.send.mock.calls.map(({ arguments: args }) => args),
      [[JSON.stringify({ id, deleted: true })]],
    );
  }
});

test('publish drops a socket that has fallen too far behind', (t) => {
  const hub = new ChangeHub();
  t.after(() => hub.close());

  const whiteboardId = randomUUID();
  const behind = new FakeSocket(MAX_BUFFERED_BYTES + 1).joins(
    hub,
    whiteboardId,
  );
  const atLimit = new FakeSocket(MAX_BUFFERED_BYTES).joins(hub, whiteboardId);

  hub.publish(whiteboardId, { id: randomUUID() });

  assert.equal(behind.terminate.mock.callCount(), 1);
  assert.equal(behind.send.mock.callCount(), 0);
  assert.equal(atLimit.terminate.mock.callCount(), 0);
  assert.equal(atLimit.send.mock.callCount(), 1);
});

test('the heartbeat drops sockets that miss a ping', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });

  const hub = new ChangeHub();
  t.after(() => hub.close());

  const whiteboardId = randomUUID();
  const answers = new FakeSocket().joins(hub, whiteboardId);
  const silent = new FakeSocket().joins(hub, whiteboardId);

  t.mock.timers.tick(HEARTBEAT_INTERVAL);

  for (const socket of [answers, silent]) {
    assert.equal(socket.ping.mock.callCount(), 1);
    assert.equal(socket.terminate.mock.callCount(), 0);
  }

  answers.emit('pong');
  t.mock.timers.tick(HEARTBEAT_INTERVAL);

  assert.equal(answers.ping.mock.callCount(), 2);
  assert.equal(answers.terminate.mock.callCount(), 0);
  assert.equal(silent.ping.mock.callCount(), 1);
  assert.equal(silent.terminate.mock.callCount(), 1);

  // The socket leaves its board once it has closed.
  silent.emit('close');
  assert.equal(hub.rooms.get(whiteboardId)?.size, 1);
  answers.emit('close');
  assert.equal(hub.rooms.has(whiteboardId), false);
});

test('close drops every socket', () => {
  const hub = new ChangeHub();
  const sockets = [
    new FakeSocket().joins(hub, randomUUID()),
    new FakeSocket().joins(hub, randomUUID()),
  ];

  hub.close();

  for (const socket of sockets) {
    assert.equal(socket.terminate.mock.callCount(), 1);
  }

  assert.equal(hub.rooms.size, 0);
  assert.equal(
    new FakeSocket().joins(hub, randomUUID()).terminate.mock.callCount(),
    1,
  );
  assert.equal(hub.rooms.size, 0);
});
