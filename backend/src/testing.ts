// Helpers for tests.  The build leaves this file out.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import type { Pool } from 'pg';

import { createApp } from './app.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';
import type { Path } from './paths.js';
import type { NewPathInput } from './validation.js';
import type { Whiteboard } from './whiteboards.js';

/**
 * The test database.  Tests must never use `DATABASE_URL`.
 */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ||
  'postgres://whiteboard:whiteboard@localhost:5433/whiteboard';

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
 * A server for tests to make requests to.
 */
export class TestApi {
  /**
   * The database that the server uses.
   */
  readonly pool: Pool;

  /**
   * The address of the server.
   */
  readonly origin: string;

  /**
   * Stops the server and disconnects from the database.
   */
  readonly close: () => Promise<void>;

  /**
   * Creates an instance for a running server.
   *
   * @param pool the database that the server uses
   * @param origin the address of the server
   * @param close stops the server and disconnects from the database
   */
  constructor(pool: Pool, origin: string, close: () => Promise<void>) {
    this.pool = pool;
    this.origin = origin;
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
   * @returns the response
   */
  async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<TestResponse> {
    return body === undefined
      ? this.send(method, path)
      : this.send(method, path, {
          raw: JSON.stringify(body),
          headers: { 'Content-Type': 'application/json' },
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
 * @param pool the database that it uses
 * @returns the server
 */
export async function serve(pool: Pool): Promise<TestApi> {
  const server = createApp({ pool }).listen(0, '127.0.0.1');
  await once(server, 'listening');

  const { port } = server.address() as AddressInfo;

  return new TestApi(pool, `http://127.0.0.1:${port}`, async () => {
    server.close();
    server.closeAllConnections();
    await pool.end();
  });
}

/**
 * Starts a server that uses the migrated test database.
 *
 * @returns the server
 */
export async function startTestApi(): Promise<TestApi> {
  const pool = createPool(TEST_DATABASE_URL);
  await migrate(pool);

  return serve(pool);
}

/**
 * Creates valid fields for a new path.
 *
 * @param whiteboardId the ID of its whiteboard
 * @returns the fields
 */
export function newPath(whiteboardId: string): NewPathInput & { id: string } {
  return {
    id: randomUUID(),
    whiteboardId,
    strokeColor: 'text-foreground',
    strokeWidth: 4,
    d: 'M100 100L300 100L300 300',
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
