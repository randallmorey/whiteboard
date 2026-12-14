import { randomUUID } from 'node:crypto';
import { type IncomingMessage, type Server, STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';

import { type RawData, WebSocket, WebSocketServer } from 'ws';

import { type Database, queryOne } from './db.js';
import { ApiError, notFound } from './errors.js';
import {
  type ClientMessage,
  type Identity,
  MAX_MESSAGE_BYTES,
  parseClientMessage,
} from './presence.js';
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
 * A peer on a whiteboard, as others are told about it.
 */
export interface Peer extends Identity {
  /**
   * The ID of its connection (see `Client.connectionId`).
   */
  from: string;
}

/**
 * A message that the server sends about the peers on a whiteboard, as opposed
 * to a `ChangeMessage`.  Relayed client messages are stamped with the ID of
 * the connection that sent them, as `from`.
 */
export type PeerMessage =
  | { type: 'welcome'; peers: Peer[] }
  | { type: 'bye'; from: string }
  | (ClientMessage & { from: string });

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
   * The ID that the server made up for the connection, which stamps what it
   * relays from it.  It isn't the client ID, which others could put on their
   * writes to hide them from this client.
   */
  readonly connectionId: string;

  /**
   * Whether it answered the last ping.
   */
  alive: boolean;

  /**
   * Its name and color, once it has said hello.  Until then, it's sent
   * nothing about peers, as it may be a client that doesn't show them.
   */
  identity?: Identity;

  /**
   * The messages that it may still send now (see `RATE_LIMIT`).
   */
  tokens: number;

  /**
   * When `tokens` was last topped up, in milliseconds.
   */
  refilledAt: number;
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
 * How far a socket may fall behind, in bytes, and still be sent cursors,
 * strokes and edits.  Well under `MAX_BUFFERED_BYTES`, so that a socket
 * that's slow only misses them, and only changes can get it dropped.
 */
export const EPHEMERAL_BUFFERED_BYTES = 64 * 1024;

/**
 * How many messages a client may send per second, on average.  Cursors and
 * strokes are each sent about 20 times a second at most.
 */
export const RATE_LIMIT = 60;

/**
 * How many messages a client may send at once, after sending none for a while.
 */
export const RATE_BURST = 60;

/**
 * The close code for a whiteboard that was deleted.
 */
export const CLOSE_WHITEBOARD_DELETED = 4404;

/**
 * The close code for a client that sent a binary message.
 */
export const CLOSE_UNSUPPORTED_DATA = 1003;

/**
 * The close code for a client that sent an invalid message, a second hello,
 * or anything before its hello.
 */
export const CLOSE_POLICY_VIOLATION = 1008;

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
 * Decodes a text message.
 *
 * @param data the message, as `ws` gives it
 * @returns its text
 */
function textOf(data: RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString();
  }

  return Buffer.isBuffer(data)
    ? data.toString()
    : Buffer.from(new Uint8Array(data)).toString();
}

/**
 * Streams path changes to the sockets that are open on each whiteboard
 * (`GET /api/whiteboards/:slug/changes`), and relays what the clients on
 * a whiteboard say about themselves:  who they are, where their pointers are
 * and the strokes that they're drawing.  Those are never stored or sent back
 * to their sender.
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
   * The time, in milliseconds, for rate limits.
   */
  readonly #now: () => number;

  /**
   * Creates a hub and starts its heartbeat.
   *
   * @param options the options
   * @param options.now reads the time, in milliseconds; tests replace it
   */
  constructor({ now = () => performance.now() }: { now?: () => number } = {}) {
    this.#now = now;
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
   * @param db the database, to find the whiteboard
   */
  attach(server: Server, db: Database): void {
    const wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: MAX_MESSAGE_BYTES,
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
      this.#upgrade(wss, db, req, socket, head);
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

    const client: Client = {
      socket,
      clientId,
      connectionId: randomUUID(),
      alive: true,
      tokens: RATE_BURST,
      refilledAt: this.#now(),
    };
    let room = this.#rooms.get(whiteboardId);

    if (!room) {
      room = new Set();
      this.#rooms.set(whiteboardId, room);
    }

    room.add(client);

    socket.on('pong', () => {
      client.alive = true;
    });
    socket.on('message', (data: RawData, isBinary: boolean) => {
      this.#receive(room, client, data, isBinary);
    });
    // The socket closes itself after an error, such as a frame over
    // `maxPayload`.  Without a listener, the error would end the process.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      room.delete(client);

      if (client.identity) {
        this.#relay(room, client, { type: 'bye', from: client.connectionId });
      }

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
   * Handles a message from a client.  A binary or invalid message closes
   * the socket, as no working client sends one.  So does a second hello,
   * or anything before the first.  A valid message over the rate limit is
   * dropped, as a working client may burst.
   *
   * @param room the client's whiteboard
   * @param client the client
   * @param data the message
   * @param isBinary whether it's binary
   */
  #receive(
    room: ReadonlySet<Client>,
    client: Client,
    data: RawData,
    isBinary: boolean,
  ): void {
    const { socket } = client;

    if (isBinary) {
      socket.close(CLOSE_UNSUPPORTED_DATA, 'Messages must be text.');
      return;
    }

    const message = parseClientMessage(textOf(data));

    if (!message) {
      socket.close(CLOSE_POLICY_VIOLATION, 'The message is invalid.');
      return;
    }

    if ((message.type === 'hello') === (client.identity !== undefined)) {
      socket.close(
        CLOSE_POLICY_VIOLATION,
        client.identity ? 'Hello was already said.' : 'Say hello first.',
      );
      return;
    }

    if (!this.#take(client)) {
      return;
    }

    const from = client.connectionId;

    if (message.type === 'hello') {
      const { name, color } = message;
      const peers = [...room]
        .filter((other) => other !== client && other.identity)
        .map((other): Peer => ({
          from: other.connectionId,
          ...(other.identity as Identity),
        }));

      client.identity = { name, color };
      this.#send(client, { type: 'welcome', peers });
      this.#relay(room, client, { type: 'hello', from, name, color });
    } else {
      this.#relay(room, client, { ...message, from }, true);
    }
  }

  /**
   * Takes one of a client's tokens, topping them up for the time since it
   * last sent:  a token bucket, so it needs no timer.
   *
   * @param client the client
   * @returns whether it had a token, so that its message may go on
   */
  #take(client: Client): boolean {
    const now = this.#now();

    client.tokens = Math.min(
      RATE_BURST,
      client.tokens + ((now - client.refilledAt) * RATE_LIMIT) / 1000,
    );
    client.refilledAt = now;

    if (client.tokens < 1) {
      return false;
    }

    client.tokens -= 1;

    return true;
  }

  /**
   * Sends a message about peers to one client.
   *
   * @param client the client
   * @param message the message
   */
  #send(client: Client, message: PeerMessage): void {
    if (client.socket.readyState === WebSocket.OPEN) {
      client.socket.send(JSON.stringify(message));
    }
  }

  /**
   * Sends a message about a peer to the other clients on its whiteboard that
   * have said hello.  Cursors and strokes skip a socket that has fallen
   * behind (see `EPHEMERAL_BUFFERED_BYTES`), so they never get it dropped.
   * Hellos and byes always go, as there's one of each per connection.
   *
   * @param room the whiteboard's clients
   * @param sender the peer
   * @param message the message
   * @param skipSlow whether to skip a socket that has fallen behind
   */
  #relay(
    room: ReadonlySet<Client>,
    sender: Client,
    message: PeerMessage,
    skipSlow = false,
  ): void {
    let data: string | undefined;

    for (const client of room) {
      const { socket } = client;

      if (
        client === sender ||
        !client.identity ||
        socket.readyState !== WebSocket.OPEN ||
        (skipSlow && socket.bufferedAmount > EPHEMERAL_BUFFERED_BYTES)
      ) {
        continue;
      }

      data ??= JSON.stringify(message);
      socket.send(data);
    }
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
   * @param db the database
   * @param req the request
   * @param socket the connection
   * @param head the first bytes after the request's headers
   */
  #upgrade(
    wss: WebSocketServer,
    db: Database,
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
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

      const whiteboardId = queryOne<{ id: string }>(
        db,
        'SELECT id FROM whiteboards WHERE slug = ?1',
        slug,
      )?.id;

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
