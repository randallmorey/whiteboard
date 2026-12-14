import { getContext, type TestContext } from '@ember/test-helpers';
import ChangesService, {
  type ChangeSocket,
} from 'whiteboard-frontend/services/changes';
import type { Identity } from 'whiteboard-frontend/utils/identity';
import type { ClientMessage } from 'whiteboard-frontend/utils/presence';

/**
 * Every test tab's identity.
 */
export const TEST_IDENTITY: Identity = { name: 'Test Tab', color: '#0369a1' };

/**
 * Someone else on a board, by the ID the server made up for their connection.
 */
export const ALICE = {
  id: 'conn-alice',
  name: 'Brave Otter',
  color: '#b91c1c',
};

/**
 * Someone else again (see `ALICE`).
 */
export const BOB = { id: 'conn-bob', name: 'Calm Heron', color: '#15803d' };

/**
 * A stand-in for a changes socket, driven by hand.
 */
export class FakeSocket extends EventTarget implements ChangeSocket {
  /**
   * Where it connects.
   */
  readonly url: string;

  /**
   * Whether the app closed it.
   */
  isClosed = false;

  /**
   * What the app sent, oldest first.
   */
  sent: string[] = [];

  /**
   * @param url - where it connects
   */
  constructor(url: string) {
    super();
    this.url = url;
  }

  /**
   * As the server accepts it.
   */
  open(): void {
    this.dispatchEvent(new Event('open'));
  }

  /**
   * As the server sends a message.
   *
   * @param message - sent as JSON
   * @param message.id - the path's
   * @param message.deleted - whether it was deleted
   */
  push(message: { id: string; deleted?: true }): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(message) }),
    );
  }

  /**
   * As the server relays a message about the others on the board.
   *
   * @param message - sent as JSON, with a `type`
   */
  peer(message: { type: string } & Record<string, unknown>): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(message) }),
    );
  }

  /**
   * As the server tells it who's there, and each of them says hello.
   *
   * @param peers - who's there
   */
  welcome(...peers: { id: string; name: string; color: string }[]): void {
    this.peer({
      type: 'welcome',
      peers: peers.map(({ id: from, name, color }) => ({ from, name, color })),
    });
  }

  /**
   * @returns what the app sent, parsed, without the version
   */
  get said(): ClientMessage[] {
    return this.sent.map((data) => {
      const { v, ...message } = JSON.parse(data) as {
        v: number;
      } & ClientMessage;
      if (v !== 1) throw new Error(`Expected version 1, not ${v}`);
      return message;
    });
  }

  /**
   * As the app sends a message.
   *
   * @param data - what it sends
   */
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (typeof data !== 'string') throw new Error('Expected text');
    this.sent.push(data);
  }

  /**
   * As the server, or the network, closes it.
   *
   * @param code - its close code
   */
  drop(code = 1006): void {
    this.dispatchEvent(new CloseEvent('close', { code }));
  }

  /**
   * As a connection the server refuses, or can't be reached for, ends.
   */
  fail(): void {
    this.dispatchEvent(new Event('error'));
    this.drop(1006);
  }

  /**
   * As the app closes it.
   */
  close(): void {
    this.isClosed = true;
  }
}

/**
 * A timer that only fires when told to.
 */
interface FakeTimer {
  callback: () => void;
  delay: number;
}

/**
 * Hands out fake sockets, which open at once unless `autoOpen` is off,
 * and timers that only fire when told to, so no test needs a server or waits.
 */
export class TestChangesService extends ChangesService {
  /**
   * Every socket, oldest first.
   */
  sockets: FakeSocket[] = [];

  /**
   * Whether each socket opens by itself, just after it's made.
   */
  autoOpen = true;

  /**
   * Those not yet fired or stopped, by ID.
   */
  private timers = new Map<number, FakeTimer>();

  /**
   * The last timer's ID.
   */
  private lastTimer = 0;

  /**
   * @returns the newest socket
   */
  get socket(): FakeSocket {
    const socket = this.sockets.at(-1);
    if (!socket) throw new Error('Expected a changes socket');
    return socket;
  }

  /**
   * @returns how long each pending timer waits, oldest first
   */
  get delays(): number[] {
    return [...this.timers.values()].map(({ delay }) => delay);
  }

  /**
   * Fires the pending timers, but not those they start.
   *
   * @param delay - only those that wait this long, if given
   */
  fire(delay?: number): void {
    for (const [id, timer] of [...this.timers]) {
      if (delay !== undefined && timer.delay !== delay) continue;
      // Stopped by one fired before it.
      if (!this.timers.delete(id)) continue;
      timer.callback();
    }
  }

  /**
   * @returns the same for every test, so nothing touches storage
   */
  protected loadIdentity(): Identity {
    return TEST_IDENTITY;
  }

  /**
   * @param url - where it connects
   * @returns a fake socket
   */
  protected createSocket(url: string): FakeSocket {
    const socket = new FakeSocket(url);
    this.sockets.push(socket);
    // After it's returned, as a real one opens, so its listeners are there.
    if (this.autoOpen) void Promise.resolve().then(() => socket.open());
    return socket;
  }

  /**
   * @param callback - what to do
   * @param delay - after how long
   * @returns the timer's ID
   */
  protected startTimer(callback: () => void, delay: number): number {
    this.timers.set(++this.lastTimer, { callback, delay });
    return this.lastTimer;
  }

  /**
   * @param id - a timer's ID, if there is one
   */
  protected stopTimer(id: number | undefined): void {
    if (id !== undefined) this.timers.delete(id);
  }
}

/**
 * Uses fake sockets for each test (see `TestChangesService`).  Call it after
 * the test's setup, so there's an owner to register them with.
 *
 * @param hooks - the module's
 * @returns gets the current test's service
 */
export function setupChanges(hooks: NestedHooks): () => TestChangesService {
  let service: TestChangesService;

  hooks.beforeEach(function () {
    this.owner.register('service:changes', TestChangesService);
    service = this.owner.lookup('service:changes') as TestChangesService;
  });

  return () => service;
}

/**
 * For application tests, which use fake sockets throughout
 * (see `setupApplicationTest`).
 *
 * @returns the current test's changes service
 */
export function testChanges(): TestChangesService {
  const { owner } = getContext() as TestContext;
  return owner.lookup('service:changes') as TestChangesService;
}
