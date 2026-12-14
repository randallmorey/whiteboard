import Service from '@ember/service';
import { RETRY_DELAYS } from 'whiteboard-frontend/services/path-queue';
import { CLIENT_ID } from 'whiteboard-frontend/utils/client-id';
import {
  loadIdentity,
  type Identity,
} from 'whiteboard-frontend/utils/identity';
import {
  parsePeerMessage,
  Presence,
  PRESENCE_VERSION,
  type ClientMessage,
} from 'whiteboard-frontend/utils/presence';

/**
 * Milliseconds to wait for the socket before listing a board's paths anyway,
 * so a socket that can't connect never holds up loading.
 */
export const OPEN_TIMEOUT = 2000;

/**
 * The close code for a whiteboard deleted elsewhere.
 */
export const GONE = 4404;

/**
 * What a board's changes are reported to.
 */
export interface ChangeHandlers {
  /**
   * Another tab created, edited or deleted a path.
   */
  onChange(id: string, deleted: boolean): void;
  /**
   * The socket opened.  A reconnect, or a first open after the paths were
   * listed without waiting for it (see `OPEN_TIMEOUT`), may have missed
   * changes, so the paths must be listed again.
   */
  onOpen(isReconnect: boolean): void;
  /**
   * The whiteboard was deleted.  Nothing more is reported.
   */
  onGone(): void;
  /**
   * Whether a path is drawn, so a live stroke that comes after its saved path
   * is ignored (see `Presence`).  Until attached, none is.
   */
  isDrawn?(id: string): boolean;
}

/**
 * What of a `WebSocket` is used, so tests can stand in for one.
 */
export type ChangeSocket = Pick<
  WebSocket,
  'addEventListener' | 'removeEventListener' | 'close' | 'send'
>;

/**
 * One board's live changes:  started by the route, so the paths are listed
 * only once it's open, then taken over by whatever shows them.
 */
export interface Changes {
  /**
   * Resolves once the socket first opens, or after `OPEN_TIMEOUT`;
   * never rejects.
   */
  readonly opened: Promise<void>;
  /**
   * Who else is on the board, and what they're doing, while the socket is
   * open; and the same of this tab, sent to them.
   */
  readonly presence: Presence;
  /**
   * Starts reporting to the handlers, first with whatever happened before
   * they were attached, in order.
   */
  attach(handlers: ChangeHandlers): void;
  /**
   * Closes the socket for good.  Safe to repeat.
   */
  close(): void;
}

/**
 * What a connection needs from its service, which tests override.
 */
interface Platform {
  identity: Identity;
  createSocket(url: string): ChangeSocket;
  startTimer(callback: () => void, delay: number): number;
  stopTimer(id: number | undefined): void;
}

/**
 * A message, as `docs/api.md` §6 gives it.
 */
interface Change {
  id: string;
  deleted: boolean;
}

/**
 * @param slug - the whiteboard's
 * @param location - where the app is served from
 * @returns its changes' socket URL, on the app's own origin
 */
export function changesUrl(
  slug: string,
  location: Pick<Location, 'protocol' | 'host'> = window.location,
): string {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const path = `/api/whiteboards/${encodeURIComponent(slug)}/changes`;
  return `${scheme}//${location.host}${path}?clientId=${CLIENT_ID}`;
}

/**
 * @param data - a message's data
 * @returns it parsed, if it's a JSON object
 */
function parseObject(data: unknown): Record<string, unknown> | undefined {
  if (typeof data !== 'string') return undefined;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (typeof message !== 'object' || message === null) return undefined;
  if (Array.isArray(message)) return undefined;
  return message as Record<string, unknown>;
}

/**
 * A change has no `type`; anything with one is about the others on the board
 * (see `parsePeerMessage`).  Anything else is ignored.
 *
 * @param data - a message's data
 * @returns the change it reports, if it's one
 */
export function parseChange(data: unknown): Change | undefined {
  const message = parseObject(data);
  if (!message || 'type' in message) return undefined;
  const { id, deleted } = message;
  if (typeof id !== 'string') return undefined;
  return { id, deleted: deleted === true };
}

/**
 * One board's socket, reopened until closed or the board is gone.
 */
class Connection implements Changes {
  /**
   * See `Changes`.
   */
  readonly opened: Promise<void>;

  /**
   * See `Changes`.
   */
  readonly presence: Presence;

  /**
   * Its URL, the same on every reconnect.
   */
  private url: string;

  /**
   * Where sockets and timers come from.
   */
  private platform: Platform;

  /**
   * Settles `opened`.
   */
  private resolveOpened!: () => void;

  /**
   * Whether `opened` has settled, so any later open is a reconnect.
   */
  private isOpenedSettled = false;

  /**
   * The current socket, if any.  Events from any other are stale.
   */
  private socket?: ChangeSocket;

  /**
   * Whether the current socket is open, so messages can be sent.
   */
  private isOpen = false;

  /**
   * How often it has closed in a row without opening.
   */
  private failures = 0;

  /**
   * Set while waiting for the socket to first open.
   */
  private openTimer?: number;

  /**
   * Set while waiting to reconnect.
   */
  private retryTimer?: number;

  /**
   * Whether it's closed for good.
   */
  private isClosed = false;

  /**
   * Once attached.
   */
  private handlers?: ChangeHandlers;

  /**
   * What happened before the handlers were attached, in order.
   */
  private buffered: ((handlers: ChangeHandlers) => void)[] = [];

  /**
   * Connects at once.
   *
   * @param url - the socket's URL (see `changesUrl`)
   * @param platform - where sockets and timers come from
   */
  constructor(url: string, platform: Platform) {
    this.url = url;
    this.platform = platform;
    this.opened = new Promise((resolve) => {
      this.resolveOpened = resolve;
    });
    this.presence = new Presence({
      identity: platform.identity,
      platform,
      send: this.send,
      /**
       * @param id - a path's
       * @returns whether it's drawn
       */
      isDrawn: (id) => this.handlers?.isDrawn?.(id) ?? false,
    });
    this.openTimer = platform.startTimer(this.settleOpened, OPEN_TIMEOUT);
    this.connect();
  }

  /**
   * See `Changes`.
   *
   * @param handlers - what changes are reported to
   */
  attach(handlers: ChangeHandlers): void {
    this.handlers = handlers;
    const { buffered } = this;
    this.buffered = [];
    for (const report of buffered) report(handlers);
  }

  /**
   * See `Changes`.
   */
  close(): void {
    this.isClosed = true;
    this.platform.stopTimer(this.openTimer);
    this.stopWaiting();
    this.detach()?.close();
    this.presence.close();
  }

  /**
   * Sends a message, with the version, if the socket is open:  otherwise it's
   * dropped, never queued, as none is stored.
   *
   * @param message - what to send
   * @returns whether it was sent
   */
  private send = (message: ClientMessage): boolean => {
    if (!this.isOpen || !this.socket) return false;
    this.socket.send(JSON.stringify({ v: PRESENCE_VERSION, ...message }));
    return true;
  };

  /**
   * Opens a socket, unless closed meanwhile.
   */
  private connect = (): void => {
    this.stopWaiting();
    if (this.isClosed) return;
    const socket = this.platform.createSocket(this.url);
    this.socket = socket;
    socket.addEventListener('open', this.onSocketOpen);
    socket.addEventListener('message', this.onSocketMessage);
    socket.addEventListener('close', this.onSocketClose);
  };

  /**
   * Stops listening to the current socket, whose events are then stale.
   *
   * @returns it, if there was one
   */
  private detach(): ChangeSocket | undefined {
    const { socket } = this;
    this.socket = undefined;
    this.isOpen = false;
    socket?.removeEventListener('open', this.onSocketOpen);
    socket?.removeEventListener('message', this.onSocketMessage);
    socket?.removeEventListener('close', this.onSocketClose);
    return socket;
  }

  /**
   * Settles `opened`, if it hasn't already.
   */
  private settleOpened = (): void => {
    this.platform.stopTimer(this.openTimer);
    this.isOpenedSettled = true;
    this.resolveOpened();
  };

  /**
   * The server added the socket to the board before this, so a list read from
   * now on has every change it won't report.  Says hello to the others,
   * on every open, so they know who's there.
   */
  private onSocketOpen = (): void => {
    this.failures = 0;
    this.isOpen = true;
    const { name, color } = this.platform.identity;
    this.send({ type: 'hello', name, color });
    const isReconnect = this.isOpenedSettled;
    this.settleOpened();
    this.report((handlers) => handlers.onOpen(isReconnect));
  };

  /**
   * @param event - the socket's `message`
   */
  private onSocketMessage = (event: MessageEvent): void => {
    const message = parseObject(event.data);
    if (message && 'type' in message) {
      const peerMessage = parsePeerMessage(message);
      if (peerMessage) this.presence.receive(peerMessage);
      return;
    }
    const change = parseChange(event.data);
    if (!change) return;
    const { id, deleted } = change;
    this.report((handlers) => handlers.onChange(id, deleted));
  };

  /**
   * Reconnects, unless the board is gone.  A failed connection closes too
   * (with 1006), so it's retried the same way.
   *
   * @param event - the socket's `close`
   */
  private onSocketClose = (event: CloseEvent): void => {
    this.detach();
    this.presence.reset();
    if (event.code === GONE) {
      this.close();
      // Nothing will open now, so loading needn't wait.
      this.settleOpened();
      this.report((handlers) => handlers.onGone());
      return;
    }
    this.reconnectLater();
  };

  /**
   * Waits longer after each failure, as `PathQueueService` does, but no
   * longer than it takes to come back online.
   */
  private reconnectLater(): void {
    const delay =
      RETRY_DELAYS[Math.min(this.failures, RETRY_DELAYS.length - 1)];
    this.failures++;
    this.retryTimer = this.platform.startTimer(this.connect, delay ?? 0);
    window.addEventListener('online', this.connect);
  }

  /**
   * Ends the wait to reconnect, if there is one.
   */
  private stopWaiting(): void {
    this.platform.stopTimer(this.retryTimer);
    this.retryTimer = undefined;
    window.removeEventListener('online', this.connect);
  }

  /**
   * @param report - tells the handlers, now or once they're attached
   */
  private report(report: (handlers: ChangeHandlers) => void): void {
    if (this.handlers) report(this.handlers);
    else this.buffered.push(report);
  }
}

/**
 * Each open board's live changes (see `docs/api.md` §6):  a WebSocket that
 * reports the IDs of paths other tabs change, never this one's own
 * (see `CLIENT_ID`), and carries who's on the board (see `Presence`).
 * It reconnects after 1, 2, 4, 8, then every 10 seconds (`RETRY_DELAYS`),
 * and at once on coming back online, until it's closed or
 * the board is deleted.
 */
export default class ChangesService extends Service {
  /**
   * Starts listening to a board's changes.  Whoever ends up with them
   * must close them.
   *
   * @param slug - the whiteboard's
   * @returns its changes
   */
  connect(slug: string): Changes {
    return new Connection(changesUrl(slug), {
      // Read afresh for each board, as another tab may have kept one since.
      identity: this.loadIdentity(),
      /**
       * @param url - the socket's
       * @returns a socket, connecting
       */
      createSocket: (url) => this.createSocket(url),
      /**
       * @param callback - what to do
       * @param delay - after how many milliseconds
       * @returns the timer's ID
       */
      startTimer: (callback, delay) => this.startTimer(callback, delay),
      /**
       * @param id - a timer's ID, if there is one
       */
      stopTimer: (id) => {
        this.stopTimer(id);
      },
    });
  }

  /**
   * This browser's, as the others on a board see it.  Overridable, so tests
   * don't touch storage.
   *
   * @returns its identity (see `loadIdentity`)
   */
  protected loadIdentity(): Identity {
    return loadIdentity();
  }

  /**
   * Overridable, so tests need no server.
   *
   * @param url - the socket's
   * @returns a socket, connecting
   */
  protected createSocket(url: string): ChangeSocket {
    return new WebSocket(url);
  }

  /**
   * Overridable, so tests needn't wait.
   *
   * @param callback - what to do
   * @param delay - after how many milliseconds
   * @returns the timer's ID
   */
  protected startTimer(callback: () => void, delay: number): number {
    return window.setTimeout(callback, delay);
  }

  /**
   * See `startTimer`.
   *
   * @param id - a timer's ID, if there is one
   */
  protected stopTimer(id: number | undefined): void {
    window.clearTimeout(id);
  }
}
