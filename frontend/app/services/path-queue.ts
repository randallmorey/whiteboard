import Service, { service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { buildWaiter } from '@ember/test-waiters';
import {
  statusOf,
  type default as ApiService,
  type StoredPath,
} from 'whiteboard-frontend/services/api';
import type { PathChanges } from 'whiteboard-frontend/utils/drawing';

/**
 * Milliseconds before the last of `RETRY_DELAYS`, which repeats.
 */
const LAST_RETRY_DELAY = 10_000;

/**
 * Milliseconds before each retry of the same request; the last repeats.
 */
export const RETRY_DELAYS: readonly number[] = [
  1000,
  2000,
  4000,
  8000,
  LAST_RETRY_DELAY,
];

/**
 * @param failures - how many tries have failed in a row
 * @returns milliseconds to wait before the next (see `RETRY_DELAYS`)
 */
export function retryDelay(failures: number): number {
  return RETRY_DELAYS[failures] ?? LAST_RETRY_DELAY;
}

/**
 * Tests settle only once the queue is empty, or waiting to retry.
 */
const waiter = buildWaiter('whiteboard-frontend:path-queue');

/**
 * A change to a path, waiting to be saved or being saved.
 */
interface Write {
  pathId: string;
  send: () => Promise<void>;
}

/**
 * Called each time the queue empties, with whether the API rejected anything
 * since it last did.
 */
type DrainCallback = (rejected: boolean) => void;

/**
 * Saves every path change, in order and one at a time, so a path's create
 * always lands before its edits, and paths stack in the order they were drawn.
 * It's a service, so leaving a whiteboard loses no edits.
 *
 * A change that can't reach the API, or that the API fails on (5xx),
 * is retried until it succeeds, holding back the rest.  One the API rejects
 * (4xx) never is:  it's dropped with the same path's later changes,
 * and whatever shows the paths must then reload them (see `onDrain`).
 */
export default class PathQueueService extends Service {
  /**
   * Where changes are saved.
   */
  @service declare api: ApiService;

  /**
   * Whether the last attempt failed and will be retried.
   */
  @tracked isRetrying = false;

  /**
   * Whether the API rejected a change, until dismissed.
   */
  @tracked hasRejected = false;

  /**
   * Counts every change ever queued, so a reader can tell whether any were
   * while it read.
   */
  revision = 0;

  /**
   * In order; the first is the one being sent or retried.
   */
  private writes: Write[] = [];

  /**
   * How often the first write has failed in a row.
   */
  private failures = 0;

  /**
   * Set while waiting to retry.
   */
  private retryTimer?: number;

  /**
   * Whether the API rejected anything since the queue was last empty.
   */
  private rejected = false;

  /**
   * See `onDrain`.
   */
  private drainCallbacks = new Set<DrainCallback>();

  /**
   * @returns whether every change is saved, or was rejected
   */
  get isEmpty(): boolean {
    return this.writes.length === 0;
  }

  /**
   * A change from elsewhere waits for these, so it can't undo them before
   * they're saved (see `RemoteChanges`).
   *
   * @param pathId - a path's ID
   * @returns whether any change to it is waiting to be saved, or being saved
   */
  hasWrites(pathId: string): boolean {
    return this.writes.some((write) => write.pathId === pathId);
  }

  /**
   * @param path - the new path
   */
  create(path: StoredPath): void {
    this.add(path.id, () => this.api.createPath(path));
  }

  /**
   * @param id - the path's
   * @param changes - the fields to change
   */
  update(id: string, changes: PathChanges): void {
    this.add(id, () => this.api.updatePath(id, changes));
  }

  /**
   * @param id - the path's
   */
  delete(id: string): void {
    this.add(id, () => this.api.deletePath(id));
  }

  /**
   * @param callback - called each time the queue empties
   * @returns stops calling it
   */
  onDrain(callback: DrainCallback): () => void {
    this.drainCallbacks.add(callback);
    return () => this.drainCallbacks.delete(callback);
  }

  /**
   * Stops saving, as the app is going away.
   */
  willDestroy(): void {
    super.willDestroy();
    this.stopWaiting();
    window.removeEventListener('beforeunload', this.confirmLeave);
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
   * @param pathId - the path it changes
   * @param send - saves it
   */
  private add(pathId: string, send: Write['send']): void {
    this.revision++;
    this.writes.push({ pathId, send });
    if (this.writes.length > 1) return; // Already sending, or retrying.
    window.addEventListener('beforeunload', this.confirmLeave);
    void this.sendAll();
  }

  /**
   * Sends writes until there are none left, or one must be retried.
   */
  private async sendAll(): Promise<void> {
    const token = waiter.beginAsync();
    try {
      for (let write = this.writes[0]; write; write = this.writes[0]) {
        const { pathId, send } = write;
        try {
          await send();
          this.writes.shift();
        } catch (error) {
          if (this.isDestroying) return;
          const status = statusOf(error);
          if (status < 400 || status >= 500) {
            this.retryLater();
            return;
          }
          this.writes = this.writes.filter((other) => other.pathId !== pathId);
          this.rejected = true;
          this.hasRejected = true;
        }
        if (this.isDestroying) return;
        this.failures = 0;
        this.isRetrying = false;
      }
      this.drained();
    } finally {
      waiter.endAsync(token);
    }
  }

  /**
   * Nothing is left to save, or to lose by leaving.
   */
  private drained(): void {
    window.removeEventListener('beforeunload', this.confirmLeave);
    const { rejected } = this;
    this.rejected = false;
    for (const callback of this.drainCallbacks) callback(rejected);
  }

  /**
   * Waits longer after each failure, but no longer than it takes to come
   * back online.
   */
  private retryLater(): void {
    const delay = retryDelay(this.failures);
    this.failures++;
    this.isRetrying = true;
    this.retryTimer = this.startTimer(this.retry, delay);
    window.addEventListener('online', this.retry);
  }

  /**
   * Sends the first write again.
   */
  private retry = (): void => {
    this.stopWaiting();
    void this.sendAll();
  };

  /**
   * Ends the wait to retry, if there is one.
   */
  private stopWaiting(): void {
    window.clearTimeout(this.retryTimer);
    window.removeEventListener('online', this.retry);
  }

  /**
   * Asks before leaving with changes that aren't saved.
   *
   * @param event - the `beforeunload`
   */
  private confirmLeave = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
  };
}
