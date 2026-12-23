import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { IncomingMessage, Server } from 'node:http';
import { Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { after, mock, test, type TestContext } from 'node:test';

import { WebSocket } from 'ws';

import {
  ChangeHub,
  EPHEMERAL_BUFFERED_BYTES,
  HEARTBEAT_INTERVAL,
  MAX_BUFFERED_BYTES,
  RATE_BURST,
  RATE_LIMIT,
} from './changes.js';
import { IN_MEMORY, openDatabase } from './db.js';
import {
  assertError,
  newPath,
  serve,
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

test('grouping and ungrouping a path are changes like any other', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const socket = await connect(t, slug);
  const path = await api.createPath(whiteboardId);
  const url = `/api/paths/${path.id}`;

  assert.deepEqual(await socket.next(), { id: path.id });

  for (const groupIds of [[randomUUID()], []]) {
    assert.equal((await api.request('PATCH', url, { groupIds })).status, 200);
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

test('an upgrade is refused with a 500 when the database fails', async (t) => {
  // Every query fails, because the database has no tables.
  const offline = await serve(openDatabase(IN_MEMORY));
  t.after(() => offline.close());
  const log = t.mock.method(console, 'error', () => undefined);

  assertError(
    await offline.upgrade(
      `/api/whiteboards/a/changes?clientId=${randomUUID()}`,
    ),
    500,
    'internal_error',
  );
  assert.equal(log.mock.callCount(), 1);
});

/**
 * Upgrades a connection whose client never reads, so that nothing written to
 * it is ever finished.
 *
 * @param t the test
 * @param url the URL of the request, if it has one
 * @param prepare changes the connection before the upgrade
 * @returns the hub, the connection and what was written to it
 */
function upgradeStalled(
  t: TestContext,
  url: string | undefined,
  prepare: (connection: Duplex) => void = () => undefined,
): { hub: ChangeHub; connection: Duplex; written: string[] } {
  const hub = new ChangeHub();
  const server = new Server();
  const written: string[] = [];
  const connection = new Duplex({
    /**
     * Has nothing to read.
     */
    read(): void {},
    /**
     * Records a write, and never finishes it.
     *
     * @param chunk what's written
     */
    write(chunk: Buffer): void {
      written.push(String(chunk));
    },
  });
  const req = new IncomingMessage(new Socket());

  t.after(() => {
    hub.close();
    connection.destroy();
  });
  req.url = url;
  prepare(connection);
  hub.attach(server, api.db);
  server.emit('upgrade', req, connection, Buffer.alloc(0));

  return { hub, connection, written };
}

test('a connection that fails while it is refused is closed', (t) => {
  // Without a URL, there's no endpoint.
  const { connection, written } = upgradeStalled(t, undefined);

  assert.match(written.join(''), /^HTTP\/1\.1 404 Not Found\r\n/);
  assert.equal(connection.destroyed, false);

  // Without a listener, this would throw.
  connection.emit('error', new Error('read ECONNRESET'));
  assert.equal(connection.destroyed, true);
});

test('a connection that closed before its upgrade joins no board', async (t) => {
  const { slug } = await api.createWhiteboard();
  const { hub, written } = upgradeStalled(
    t,
    `/api/whiteboards/${slug}/changes?clientId=${randomUUID()}`,
    (connection) => connection.destroy(),
  );

  assert.deepEqual(written, []);
  assert.equal(hub.rooms.size, 0);
});

test('a socket that sends an invalid message is closed with 1008', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const socket = await connect(t, slug);

  socket.socket.send('{}');

  assert.equal(await socket.closed, 1008);
  await waitFor(() => !api.hub.rooms.has(whiteboardId));
});

/**
 * Opens a socket on a whiteboard and says hello on it, then reads its welcome.
 *
 * @param t the test
 * @param slug the slug of the whiteboard
 * @param name the display name
 * @returns the socket, and the peers that it was welcomed with
 */
async function join(
  t: TestContext,
  slug: string,
  name: string,
): Promise<{ socket: TestSocket; peers: unknown }> {
  const socket = await connect(t, slug);

  socket.say({ type: 'hello', name, color: '#0e7490' });

  const welcome = (await socket.next()) as { type: string; peers: unknown };

  assert.equal(welcome.type, 'welcome');

  return { socket, peers: welcome.peers };
}

/**
 * Reads a hello, and the connection ID that it was stamped with.
 *
 * @param socket the socket that it was relayed to
 * @param name the name it should have
 * @returns the connection ID
 */
async function helloFrom(socket: TestSocket, name: string): Promise<string> {
  const hello = (await socket.next()) as Record<string, unknown>;
  const { from } = hello;

  assert.deepEqual(hello, { type: 'hello', from, name, color: '#0e7490' });
  assert.ok(typeof from === 'string' && from.length > 0);

  return from;
}

test('a hello is welcomed with the peers already there, and announced to them', async (t) => {
  const { slug } = await api.createWhiteboard();
  const a = await join(t, slug, 'Brave Otter');

  assert.deepEqual(a.peers, []);

  const b = await join(t, slug, 'Calm Heron');
  const bFrom = await helloFrom(a.socket, 'Calm Heron');
  const c = await join(t, slug, 'Quick Fox');
  const cFrom = await helloFrom(a.socket, 'Quick Fox');

  assert.equal(await helloFrom(b.socket, 'Quick Fox'), cFrom);
  assert.equal((b.peers as unknown[]).length, 1);

  const [aPeer] = b.peers as { from: string }[];

  assert.deepEqual(c.peers, [
    { from: aPeer?.from, name: 'Brave Otter', color: '#0e7490' },
    { from: bFrom, name: 'Calm Heron', color: '#0e7490' },
  ]);
  assert.notEqual(aPeer?.from, bFrom);

  for (const { socket } of [a, b, c]) {
    await socket.expectNone();
  }
});

test('cursors and strokes reach the other peers, stamped with their sender, and never the sender', async (t) => {
  const { slug } = await api.createWhiteboard();
  const a = await join(t, slug, 'Brave Otter');
  const b = await join(t, slug, 'Calm Heron');
  const aFrom = (b.peers as { from: string }[])[0]?.from;

  await helloFrom(a.socket, 'Calm Heron');

  const pathId = randomUUID();
  const messages = [
    { type: 'cursor', x: 10, y: 20.5 },
    { type: 'cursorGone' },
    {
      type: 'stroke',
      pathId,
      strokeColor: 'text-primary-500',
      strokeWidth: 4,
      points: [1, 2, 3, 4],
    },
    { type: 'strokeEnd', pathId, cancelled: true },
    { type: 'edit', ids: [pathId], copies: [randomUUID()] },
    { type: 'reshape', id: randomUUID(), anchors: [2, 3], handle: null },
    { type: 'follow', ids: [randomUUID()], ends: ['both'] },
    { type: 'transform', matrix: [1, 0, 0, 1, 5, -5] },
    { type: 'editEnd', cancelled: false },
    { type: 'erase', scale: 0.5, points: [1, 2, 3, 4] },
    { type: 'editEnd', cancelled: true },
  ];

  for (const message of messages) {
    a.socket.say(message);
    assert.deepEqual(await b.socket.next(), { ...message, from: aFrom });
  }

  await a.socket.expectNone();
});

test('a socket that never said hello is told nothing about peers, but still gets changes', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const quiet = await connect(t, slug);
  const a = await join(t, slug, 'Brave Otter');

  a.socket.say({ type: 'cursor', x: 1, y: 2 });
  await quiet.expectNone();

  const path = await api.createPath(whiteboardId);

  assert.deepEqual(await quiet.next(), { id: path.id });
  assert.deepEqual(await a.socket.next(), { id: path.id });

  // Nor is anyone told when it leaves.
  await quiet.close();
  await a.socket.expectNone();
});

test('a peer that leaves is announced, however it goes', async (t) => {
  const { id: whiteboardId, slug } = await api.createWhiteboard();
  const a = await join(t, slug, 'Brave Otter');
  const b = await join(t, slug, 'Calm Heron');
  const bFrom = await helloFrom(a.socket, 'Calm Heron');

  await b.socket.close();
  assert.deepEqual(await a.socket.next(), { type: 'bye', from: bFrom });

  await join(t, slug, 'Quick Fox');
  const cFrom = await helloFrom(a.socket, 'Quick Fox');

  // Dropped, as by the heartbeat.
  for (const client of api.hub.rooms.get(whiteboardId) ?? []) {
    if (client.connectionId === cFrom) {
      client.socket.terminate();
    }
  }

  assert.deepEqual(await a.socket.next(), { type: 'bye', from: cFrom });
});

test('a socket is closed for anything but a valid message after one hello', async (t) => {
  const { slug } = await api.createWhiteboard();
  const cases: [string, (socket: TestSocket) => void, number][] = [
    ['binary', (socket) => socket.socket.send(Buffer.from('{}')), 1003],
    ['not JSON', (socket) => socket.socket.send('hello'), 1008],
    [
      'a spoofed sender',
      (socket) => socket.say({ type: 'cursorGone', from: randomUUID() }),
      1008,
    ],
    ['too large', (socket) => socket.socket.send('x'.repeat(4097)), 1009],
    [
      'an edit with too many paths',
      (socket) =>
        socket.say({
          type: 'edit',
          ids: Array.from({ length: 41 }, randomUUID),
          copies: [],
        }),
      1008,
    ],
    [
      'before hello',
      (socket) => socket.say({ type: 'cursor', x: 1, y: 2 }),
      1008,
    ],
  ];

  for (const [name, send, code] of cases) {
    const socket = await connect(t, slug);

    send(socket);
    assert.equal(await socket.closed, code, name);
  }

  const { socket } = await join(t, slug, 'Brave Otter');

  socket.say({ type: 'hello', name: 'Calm Heron', color: '#0e7490' });
  assert.equal(await socket.closed, 1008, 'a second hello');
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
   * Receives a message, as the client sends it.
   *
   * @param message the message, without `v`
   * @returns the socket
   */
  says(message: Record<string, unknown>): this {
    this.emit(
      'message',
      Buffer.from(JSON.stringify({ v: 1, ...message })),
      false,
    );

    return this;
  }

  /**
   * @returns the messages sent to it, parsed
   */
  get received(): unknown[] {
    return this.send.mock.calls.map(
      ({ arguments: [data] }) => JSON.parse(data) as unknown,
    );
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

const HELLO = { type: 'hello', name: 'Brave Otter', color: '#0e7490' };

test('a message is read in each form that ws may give it', (t) => {
  const hub = new ChangeHub();
  t.after(() => hub.close());
  const data = Buffer.from(JSON.stringify({ v: 1, ...HELLO }));

  for (const form of [
    data,
    [data.subarray(0, 10), data.subarray(10)],
    new Uint8Array(data).buffer,
  ]) {
    const socket = new FakeSocket().joins(hub, randomUUID());

    socket.emit('message', form, false);
    assert.deepEqual(socket.received, [{ type: 'welcome', peers: [] }]);
  }
});

test('a client over the rate limit has its messages dropped, not its socket', (t) => {
  let now = 0;
  const hub = new ChangeHub({
    /**
     * Reads the fake time.
     *
     * @returns the time, in milliseconds
     */
    now: () => now,
  });
  t.after(() => hub.close());

  const whiteboardId = randomUUID();
  const sender = new FakeSocket().joins(hub, whiteboardId).says(HELLO);
  const other = new FakeSocket().joins(hub, whiteboardId).says(HELLO);
  const cursor = { type: 'cursor', x: 1, y: 2 };

  other.send.mock.resetCalls();

  // The hello took one token.
  for (let i = 0; i < RATE_BURST; i++) {
    sender.says(cursor);
  }

  assert.equal(other.send.mock.callCount(), RATE_BURST - 1);

  // Tokens come back at `RATE_LIMIT` a second.
  now += 1000 / RATE_LIMIT;
  sender.says(cursor).says(cursor);
  assert.equal(other.send.mock.callCount(), RATE_BURST);

  now += 1000;
  for (let i = 0; i < RATE_BURST + 5; i++) {
    sender.says(cursor);
  }

  assert.equal(other.send.mock.callCount(), RATE_BURST * 2);
  assert.equal(sender.close.mock.callCount(), 0);
  assert.equal(sender.terminate.mock.callCount(), 0);
});

test('cursors and strokes skip a socket that has fallen behind, which is never dropped for them', (t) => {
  const hub = new ChangeHub();
  t.after(() => hub.close());

  const whiteboardId = randomUUID();
  const sender = new FakeSocket().joins(hub, whiteboardId);
  const behind = new FakeSocket(EPHEMERAL_BUFFERED_BYTES + 1)
    .joins(hub, whiteboardId)
    .says(HELLO);
  const atLimit = new FakeSocket(EPHEMERAL_BUFFERED_BYTES)
    .joins(hub, whiteboardId)
    .says(HELLO);

  behind.send.mock.resetCalls();
  atLimit.send.mock.resetCalls();
  sender.says(HELLO).says({ type: 'cursor', x: 1, y: 2 });
  sender.says({ type: 'transform', matrix: [1, 0, 0, 1, 1, 1] });
  sender.says({ type: 'editEnd', cancelled: false });

  // The hello still goes, as there's one per connection.
  assert.deepEqual(
    behind.received.map((message) => (message as { type: string }).type),
    ['hello'],
  );
  assert.deepEqual(
    atLimit.received.map((message) => (message as { type: string }).type),
    ['hello', 'cursor', 'transform', 'editEnd'],
  );
  assert.equal(behind.terminate.mock.callCount(), 0);

  // So does the bye.
  sender.emit('close');
  assert.deepEqual(
    behind.received.map((message) => (message as { type: string }).type),
    ['hello', 'bye'],
  );
});

test('each connection gets its own ID, even with the same client ID', (t) => {
  const hub = new ChangeHub();
  t.after(() => hub.close());

  const whiteboardId = randomUUID();
  const clientId = randomUUID();
  const first = new FakeSocket().joins(hub, whiteboardId, clientId).says(HELLO);
  const second = new FakeSocket()
    .joins(hub, whiteboardId, clientId)
    .says(HELLO);
  const [welcome] = second.received as { peers: { from: string }[] }[];
  const [hello] = first.received.slice(1) as { from: string }[];

  assert.equal(welcome?.peers.length, 1);
  assert.ok(hello?.from);
  assert.notEqual(welcome?.peers[0]?.from, hello?.from);
  assert.notEqual(hello?.from, clientId);
});
