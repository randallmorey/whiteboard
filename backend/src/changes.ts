import { type IncomingMessage, type Server, STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';

import type { Pool } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';

import { ApiError, notFound } from './errors.js';
import { isSlug, isUuid } from './validation.js';

/**
 * A message that tells a client which path changed.  It never holds
 * the path's data:  the client reads that with `GET /api/paths/:id`.
 */
export interface ChangeMessage {
  /**
   * The ID of the path.
   */
  id: string;

  /**
   * Set if the path was deleted, so that the client doesn't read it.
   */
  deleted?: true;
}

/**
 * A socket that's open on a whiteboard.
 */
export interface Client {
  /**
   * The socket.
   */
  readonly socket: WebSocket;

  /**
   * The ID that the browser tab made up.  Its own writes carry the same ID,
   * so that it isn't told about them.
   */
  readonly clientId: string;

  /**
   * Whether it answered the last ping.
   */
  alive: boolean;
}

/**
 * How often every socket is pinged.  A socket that doesn't answer by the next
 * ping is dropped.
 */
export const HEARTBEAT_INTERVAL = 30_000;

/**
 * How far a socket may fall behind, in bytes, before it's dropped.
 * The client reconnects and reads the whole board again.
 */
export const MAX_BUFFERED_BYTES = 256 * 1024;

/**
 * The close code for a whiteboard that was deleted.
 */
export const CLOSE_WHITEBOARD_DELETED = 4404;

/**
 * The close code for a client that sent a message.  Clients send none.
 */
export const CLOSE_UNSUPPORTED_DATA = 1003;

/**
 * The URL path of the endpoint.  The slug is the first group.
 */
const CHANGES_PATH = /^\/api\/whiteboards\/([^/]+)\/changes$/;

/**
 * Reads the client ID that a write carries in its `X-Client-Id` header.
 *
 * @param req the request
 * @returns the client ID, or `undefined` if the header is missing or isn't
 *          a lowercase UUID
 */
export function originOf(req: IncomingMessage): string | undefined {
  const value = req.headers['x-client-id'];

  return isUuid(value) ? value : undefined;
}

/**
 * Refuses an upgrade with an HTTP error in the format of the API contract,
 * then closes the connection.
 *
 * @param socket the connection
 * @param error the error
 */
function refuse(socket: Duplex, error: ApiError): void {
  const { status, code, message } = error;
  const body = JSON.stringify({ error: { code, message } });

  socket.once('finish', () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: application/json; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      `\r\n${body}`,
  );
}

/**
 * Decodes the slug in a URL path, if the path is the endpoint's.
 *
 * @param pathname the path of the URL, without the query
 * @returns the slug, or `undefined` if the path isn't the endpoint's
 */
function slugOf(pathname: string): string | undefined {
  const encoded = CHANGES_PATH.exec(pathname)?.[1];

  if (encoded === undefined) {
    return undefined;
  }

  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

/**
 * Streams path changes to the sockets that are open on each
 * whiteboard (`GET /api/whiteboards/:slug/changes`).
 *
 * Everything is in memory, which is enough for a single process.
 * A whiteboard with no open sockets costs nothing.
 */
export class ChangeHub {
  /**
   * The open sockets by whiteboard ID.  A whiteboard has an entry only while
   * it has sockets.
   */
  readonly #rooms = new Map<string, Set<Client>>();

  /**
   * Pings every socket.  One timer serves all of them.
   */
  readonly #heartbeat: NodeJS.Timeout;

  /**
   * Undoes `attach` for each server.
   */
  readonly #detachers: (() => void)[] = [];

  /**
   * Whether `close` was called.
   */
  #closed = false;

  /**
   * Creates a hub and starts its heartbeat.
   */
  constructor() {
    this.#heartbeat = setInterval(() => this.#ping(), HEARTBEAT_INTERVAL);
    // The heartbeat alone shouldn't keep the process running.
    this.#heartbeat.unref();
  }

  /**
   * The open sockets by whiteboard ID, for tests.
   *
   * @returns a read-only view of the sockets
   */
  get rooms(): ReadonlyMap<string, ReadonlySet<Client>> {
    return this.#rooms;
  }

  /**
   * Accepts WebSocket upgrades to `/api/whiteboards/:slug/changes` on
   * a server, and refuses every other upgrade with a 404.
   *
   * @param server the HTTP server
   * @param pool the database, to find the whiteboard
   */
  attach(server: Server, pool: Pool): void {
    const wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: 1024,
      clientTracking: false,
    });

    /**
     * Handles an upgrade request.
     *
     * @param req the request
     * @param socket the connection
     * @param head the first bytes after the request's headers
     */
    const onUpgrade = (
      req: IncomingMessage,
      socket: Duplex,
      head: Buffer,
    ): void => {
      void this.#upgrade(wss, pool, req, socket, head);
    };

    server.on('upgrade', onUpgrade);
    this.#detachers.push(() => server.off('upgrade', onUpgrade));
  }

  /**
   * Adds a socket to a whiteboard.  `attach` does this for every accepted
   * upgrade, before the client sees the socket open.
   *
   * @param whiteboardId the ID of the whiteboard
   * @param socket the open socket
   * @param clientId the ID that the client's writes carry
   */
  add(whiteboardId: string, socket: WebSocket, clientId: string): void {
    if (this.#closed) {
      socket.terminate();
      return;
    }

    const client: Client = { socket, clientId, alive: true };
    let room = this.#rooms.get(whiteboardId);

    if (!room) {
      room = new Set();
      this.#rooms.set(whiteboardId, room);
    }

    room.add(client);

    socket.on('pong', () => {
      client.alive = true;
    });
    socket.on('message', () => {
      socket.close(CLOSE_UNSUPPORTED_DATA, 'Clients send no messages.');
    });
    // The socket closes itself after an error, such as a frame over
    // `maxPayload`.  Without a listener, the error would end the process.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      room.delete(client);

      if (room.size === 0 && this.#rooms.get(whiteboardId) === room) {
        this.#rooms.delete(whiteboardId);
      }
    });
  }

  /**
   * Tells every socket on a whiteboard about a change, except those of
   * the client that made it.  A socket that has fallen too far behind is
   * dropped instead.
   *
   * @param whiteboardId the ID of the whiteboard
   * @param message the change
   * @param originClientId the ID of the client that made the change, if known
   */
  publish(
    whiteboardId: string,
    message: ChangeMessage,
    originClientId?: string,
  ): void {
    const room = this.#rooms.get(whiteboardId);

    if (!room) {
      return;
    }

    let data: string | undefined;

    for (const { socket, clientId } of room) {
      if (clientId === originClientId || socket.readyState !== WebSocket.OPEN) {
        continue;
      }

      if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
        socket.terminate();
        continue;
      }

      data ??= JSON.stringify(message);
      socket.send(data);
    }
  }

  /**
   * Closes every socket on a whiteboard that was deleted.
   *
   * @param whiteboardId the ID of the whiteboard
   */
  closeRoom(whiteboardId: string): void {
    for (const { socket } of this.#rooms.get(whiteboardId) ?? []) {
      socket.close(CLOSE_WHITEBOARD_DELETED, 'The whiteboard was deleted.');
    }
  }

  /**
   * Stops the heartbeat, drops every socket and stops accepting upgrades.
   */
  close(): void {
    this.#closed = true;
    clearInterval(this.#heartbeat);

    for (const detach of this.#detachers.splice(0)) {
      detach();
    }

    for (const room of this.#rooms.values()) {
      for (const { socket } of room) {
        socket.terminate();
      }
    }

    this.#rooms.clear();
  }

  /**
   * Drops every socket that didn't answer the last ping, and pings the rest.
   */
  #ping(): void {
    for (const room of this.#rooms.values()) {
      for (const client of room) {
        if (client.alive) {
          client.alive = false;
          client.socket.ping();
        } else {
          client.socket.terminate();
        }
      }
    }
  }

  /**
   * Accepts or refuses an upgrade request.
   *
   * @param wss the server that completes upgrades
   * @param pool the database
   * @param req the request
   * @param socket the connection
   * @param head the first bytes after the request's headers
   */
  async #upgrade(
    wss: WebSocketServer,
    pool: Pool,
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    /**
     * Closes the connection after an error.  Node removes its own listener on
     * upgrade, and without one, a connection reset would end the process.
     */
    const onError = (): void => {
      socket.destroy();
    };

    socket.on('error', onError);

    try {
      const url = req.url ?? '';
      const queryStart = url.indexOf('?');
      const pathname = queryStart === -1 ? url : url.slice(0, queryStart);
      const query = queryStart === -1 ? '' : url.slice(queryStart + 1);
      const slug = slugOf(pathname);

      if (slug === undefined) {
        refuse(socket, notFound('endpoint'));
        return;
      }

      const clientId = new URLSearchParams(query).get('clientId');

      if (!isUuid(clientId)) {
        refuse(
          socket,
          new ApiError(
            400,
            'bad_request',
            'The clientId must be a lowercase UUID.',
          ),
        );
        return;
      }

      if (!isSlug(slug)) {
        refuse(socket, notFound('whiteboard'));
        return;
      }

      const { rows } = await pool.query<{ id: string }>(
        'SELECT id FROM whiteboards WHERE slug = $1',
        [slug],
      );
      const whiteboardId = rows[0]?.id;

      if (whiteboardId === undefined) {
        refuse(socket, notFound('whiteboard'));
        return;
      }

      if (this.#closed || socket.destroyed) {
        socket.destroy();
        return;
      }

      // `ws` adds its own listener, and refuses invalid handshakes itself.
      socket.off('error', onError);
      wss.handleUpgrade(req, socket, head, (ws) => {
        // Synchronously, so that the socket is in the room before the client
        // sees it open.
        this.add(whiteboardId, ws, clientId);
      });
    } catch (error) {
      console.error(error);
      refuse(
        socket,
        new ApiError(500, 'internal_error', 'Something went wrong.'),
      );
    }
  }
}
