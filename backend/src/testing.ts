// Helpers for tests.  The build leaves this file out.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { createApp } from './app.js';
import { ChangeHub } from './changes.js';
import { type Database, IN_MEMORY, openDatabase } from './db.js';
import { migrate } from './migrate.js';
import type { Path } from './paths.js';
import type { NewPathInput } from './validation.js';
import type { Whiteboard } from './whiteboards.js';

/**
 * A response with its body parsed.
 */
export interface TestResponse {
  /**
   * The status.
   */
  status: number;

  /**
   * The parsed JSON body, or `undefined` if the body is empty.
   */
  body: unknown;
}

/**
 * What to send, if it's not simply a JSON body.
 */
export interface RawRequest {
  /**
   * The exact body.
   */
  raw?: string;

  /**
   * The headers.
   */
  headers?: Record<string, string>;
}

/**
 * Reads a response's body as JSON.
 *
 * @param res the response
 * @returns the parsed body, or `undefined` if the body is empty
 */
async function readBody(res: IncomingMessage): Promise<unknown> {
  let text = '';

  for await (const chunk of res) {
    text += String(chunk);
  }

  return text === '' ? undefined : (JSON.parse(text) as unknown);
}

/**
 * Waits until a condition holds.
 *
 * @param condition checks the condition
 * @param timeout how long to wait, in milliseconds, before failing
 */
export async function waitFor(
  condition: () => boolean,
  timeout = 2000,
): Promise<void> {
  const deadline = Date.now() + timeout;

  while (!condition()) {
    assert.ok(Date.now() < deadline, 'The condition never held.');
    await sleep(10);
  }
}

/**
 * A client's socket on a whiteboard's changes.  It keeps the messages that it
 * receives until they're read.
 */
export class TestSocket {
  /**
   * The socket.
   */
  readonly socket: WebSocket;

  /**
   * Resolves with the close code when the socket closes.
   */
  readonly closed: Promise<number>;

  /**
   * The parsed messages that haven't been read yet.
   */
  readonly #messages: unknown[] = [];

  /**
   * Starts collecting a socket's messages.
   *
   * @param socket the socket, which may still be connecting
   */
  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', ({ data }) => {
      this.#messages.push(JSON.parse(String(data)));
    });
    this.closed = new Promise((resolve) => {
      socket.addEventListener('close', ({ code }) => resolve(code));
    });
  }

  /**
   * Opens a socket.
   *
   * @param url the URL
   * @returns the open socket
   * @throws {Error} if the connection fails
   */
  static async open(url: string): Promise<TestSocket> {
    const testSocket = new TestSocket(new WebSocket(url));

    await new Promise((resolve, reject) => {
      testSocket.socket.addEventListener('open', resolve);
      testSocket.socket.addEventListener('error', () =>
        reject(new Error(`Couldn't connect to ${url}.`)),
      );
    });

    return testSocket;
  }

  /**
   * Reads the next message, waiting for it if needed.
   *
   * @param timeout how long to wait, in milliseconds, before failing
   * @returns the parsed message
   */
  async next(timeout = 2000): Promise<unknown> {
    if (this.#messages.length === 0) {
      await once(this.socket, 'message', {
        signal: AbortSignal.timeout(timeout),
      });
    }

    return this.#messages.shift();
  }

  /**
   * Asserts that no message arrives for a while.
   *
   * @param window how long to wait, in milliseconds
   */
  async expectNone(window = 100): Promise<void> {
    await sleep(window);
    assert.deepEqual(this.#messages, []);
  }

  /**
   * Sends a message as a client does, with the current version.
   *
   * @param message the message, without `v`
   */
  say(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify({ v: 1, ...message }));
  }

  /**
   * Closes the socket.
   *
   * @returns the close code
   */
  async close(): Promise<number> {
    this.socket.close();

    return this.closed;
  }
}

/**
 * A server for tests to make requests to.
 */
export class TestApi {
  /**
   * The database that the server uses.
   */
  readonly db: Database;

  /**
   * The address of the server.
   */
  readonly origin: string;

  /**
   * Tells the server's open whiteboards about path changes.
   */
  readonly hub: ChangeHub;

  /**
   * Stops the server and closes the database.
   */
  readonly close: () => Promise<void>;

  /**
   * Creates an instance for a running server.
   *
   * @param db the database that the server uses
   * @param origin the address of the server
   * @param hub tells the server's open whiteboards about path changes
   * @param close stops the server and closes the database
   */
  constructor(
    db: Database,
    origin: string,
    hub: ChangeHub,
    close: () => Promise<void>,
  ) {
    this.db = db;
    this.origin = origin;
    this.hub = hub;
    this.close = close;
  }

  /**
   * Makes a request with exactly the given headers and body.
   *
   * @param method the method
   * @param path the path of the URL
   * @param request what to send
   * @returns the response
   */
  async send(
    method: string,
    path: string,
    request: RawRequest = {},
  ): Promise<TestResponse> {
    const response = await fetch(`${this.origin}${path}`, {
      method,
      headers: request.headers,
      body: request.raw,
    });
    const text = await response.text();

    return {
      status: response.status,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
    };
  }

  /**
   * Makes a request, with a JSON body if there's a body.
   *
   * @param method the method
   * @param path the path of the URL
   * @param body the body
   * @param headers more headers
   * @returns the response
   */
  async request(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<TestResponse> {
    return body === undefined
      ? this.send(method, path, { headers })
      : this.send(method, path, {
          raw: JSON.stringify(body),
          headers: { 'Content-Type': 'application/json', ...headers },
        });
  }

  /**
   * Opens a socket on a whiteboard's changes.
   *
   * @param slug the slug of the whiteboard
   * @param clientId the ID that the client's writes carry
   * @returns the open socket
   */
  async connect(slug: string, clientId: string): Promise<TestSocket> {
    return TestSocket.open(
      `${this.origin.replace(/^http/, 'ws')}/api/whiteboards/${slug}/changes?clientId=${clientId}`,
    );
  }

  /**
   * Requests a WebSocket upgrade, to see whether it's refused.
   *
   * @param path the path of the URL, with its query
   * @returns the response, whose status is 101 if the upgrade succeeded
   */
  async upgrade(path: string): Promise<TestResponse> {
    const req = httpRequest(`${this.origin}${path}`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
      },
    });

    return new Promise((resolve, reject) => {
      req.on('error', reject);
      req.on('upgrade', (res, socket) => {
        socket.destroy();
        resolve({ status: res.statusCode ?? 0, body: undefined });
      });
      req.on('response', (res) => {
        readBody(res).then(
          (body) => resolve({ status: res.statusCode ?? 0, body }),
          reject,
        );
      });
      req.end();
    });
  }

  /**
   * Creates a whiteboard with a generated slug.
   *
   * @returns the whiteboard
   */
  async createWhiteboard(): Promise<Whiteboard> {
    const { status, body } = await this.request('POST', '/api/whiteboards', {});

    assert.equal(status, 201);

    return body as Whiteboard;
  }

  /**
   * Creates a path.
   *
   * @param whiteboardId the ID of its whiteboard
   * @param fields the fields that differ from the usual ones
   * @returns the path
   */
  async createPath(
    whiteboardId: string,
    fields: Partial<NewPathInput> = {},
  ): Promise<Path> {
    const { status, body } = await this.request('POST', '/api/paths', {
      ...newPath(whiteboardId),
      ...fields,
    });

    assert.equal(status, 201);

    return body as Path;
  }

  /**
   * Lists the paths of a whiteboard.
   *
   * @param slug the slug of the whiteboard
   * @returns the paths
   */
  async listPaths(slug: string): Promise<Path[]> {
    const { status, body } = await this.request(
      'GET',
      `/api/whiteboards/${slug}/paths`,
    );

    assert.equal(status, 200);

    return body as Path[];
  }
}

/**
 * Starts a server.
 *
 * @param db the database that it uses
 * @param siteDir the folder of the site to serve outside `/api`, if any
 * @returns the server
 */
export async function serve(db: Database, siteDir?: string): Promise<TestApi> {
  const hub = new ChangeHub();
  const server = createApp({ db, hub, siteDir }).listen(0, '127.0.0.1');
  hub.attach(server, db);
  await once(server, 'listening');

  const { port } = server.address() as AddressInfo;

  return new TestApi(db, `http://127.0.0.1:${port}`, hub, () => {
    hub.close();
    server.close();
    server.closeAllConnections();
    db.close();

    return Promise.resolve();
  });
}

/**
 * Starts a server with a new, migrated, in-memory database of its own.
 * Tests never use `DATABASE_PATH`.
 *
 * @param siteDir the folder of the site to serve outside `/api`, if any
 * @returns the server
 */
export async function startTestApi(siteDir?: string): Promise<TestApi> {
  const db = openDatabase(IN_MEMORY);
  await migrate(db);

  return serve(db, siteDir);
}

/**
 * Creates valid fields for a new path, in no group.  Its groups are given,
 * though they're optional, so that it's what the API returns.
 *
 * @param whiteboardId the ID of its whiteboard
 * @returns the fields
 */
export function newPath(
  whiteboardId: string,
): NewPathInput & { id: string; groupIds: string[] } {
  return {
    id: randomUUID(),
    whiteboardId,
    strokeColor: 'text-foreground',
    strokeWidth: 4,
    d: 'M100 100L300 100L300 300',
    groupIds: [],
  };
}

/**
 * Creates a slug that no other test uses.
 *
 * @returns the slug
 */
export function uniqueSlug(): string {
  return `Test_${randomUUID()}`;
}

/**
 * Asserts that a response is an error, in exactly the format of the contract.
 *
 * @param response the response
 * @param status the expected status
 * @param code the expected code
 * @param fields the expected names of the invalid fields
 */
export function assertError(
  response: TestResponse,
  status: number,
  code: string,
  fields?: string[],
): void {
  assert.equal(response.status, status);

  const { error, ...rest } = response.body as {
    error: { code: string; message: string; fields?: Record<string, string> };
  };

  assert.deepEqual(rest, {});
  assert.equal(error.code, code);
  assert.equal(typeof error.message, 'string');
  assert.notEqual(error.message, '');
  assert.deepEqual(
    Object.keys(error).sort(),
    fields ? ['code', 'fields', 'message'] : ['code', 'message'],
  );

  if (fields) {
    assert.deepEqual(Object.keys(error.fields ?? {}).sort(), fields.sort());
  }
}
