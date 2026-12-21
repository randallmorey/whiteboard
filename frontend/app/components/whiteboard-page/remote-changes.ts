import { buildWaiter } from '@ember/test-waiters';
import { statusOf } from 'whiteboard-frontend/services/api';
import type ApiService from 'whiteboard-frontend/services/api';
import type { StoredPath } from 'whiteboard-frontend/services/api';
import type PathQueueService from 'whiteboard-frontend/services/path-queue';

/**
 * The most paths re-read at once.
 */
export const MAX_READS = 4;

/**
 * Tests settle only once every re-read is applied, or held.
 */
const waiter = buildWaiter('whiteboard-frontend:remote-changes');

/**
 * What `RemoteChanges` works with.
 */
export interface RemoteChangesOptions {
  /**
   * Where changed paths are re-read.
   */
  api: Pick<ApiService, 'findPath'>;
  /**
   * Whose waiting writes hold their paths' changes back.
   */
  pathQueue: Pick<PathQueueService, 'hasWrites'>;
  /**
   * Whether to hold every change back for now, as during a drag; `drain` must
   * be called once that's over.
   */
  isHeld: () => boolean;
  /**
   * Draws a path as it's stored:  in place, or on top if it isn't drawn.
   */
  put: (path: StoredPath) => void;
  /**
   * Takes a path off the drawing, if it's there.
   */
  remove: (id: string) => void;
  /**
   * A re-read failed, other than with a 404, so every path must be read again.
   * What was pending is dropped.
   */
  onFailed: () => void;
}

/**
 * A pending path's re-read:  its version as it started, and once it's done,
 * how it went.
 */
interface Read {
  version: number | undefined;
  result?: PromiseSettledResult<StoredPath>;
}

/**
 * Applies the changes other tabs make (see `docs/api.md` §6):  each changed
 * path is re-read and drawn, each deleted one removed without a request.
 *
 * - **Coalescing.**  Changes to a path not yet re-read make one re-read.
 *   They're applied in the order they first arrived, so new paths stack as
 *   they were stored:  a read that's done waits for those before it.  At most
 *   `MAX_READS` are in flight at once.
 * - **Own edits win until they're saved.**  A path's change is held while it
 *   has writes waiting (see `PathQueueService.hasWrites`) or everything is
 *   held (`isHeld`), checked before the re-read and again before it's drawn.
 *   It's re-read once they're done (see `drain`), so the read has both sides'
 *   edits merged.  A path edited here meanwhile (see `touch`), or changed
 *   again, is read again, as the read may predate it.
 * - **Failures.**  A 404 means the path was deleted since.  Anything else
 *   drops every pending change for `onFailed`.
 */
export default class RemoteChanges {
  /**
   * See the constructor.
   */
  private options: RemoteChangesOptions;

  /**
   * Paths changed elsewhere, and whether deleted, in the order they first
   * changed:  setting a key already there keeps its place.  A path stays
   * until it's applied, even while it's being re-read.
   */
  private pending = new Map<string, boolean>();

  /**
   * Bumped by each change to a pending path, from here or elsewhere,
   * so a re-read that started before it is known to be stale.
   */
  private versions = new Map<string, number>();

  /**
   * Pending paths' re-reads, in flight or waiting to be applied, by ID.
   */
  private reads = new Map<string, Read>();

  /**
   * How many re-reads are in flight, including any whose path is no
   * longer pending.
   */
  private inFlight = 0;

  /**
   * Whether nothing more is to be applied.
   */
  private isStopped = false;

  /**
   * @param options - what it works with
   */
  constructor(options: RemoteChangesOptions) {
    this.options = options;
  }

  /**
   * Another tab changed a path; applies it as soon as it can.
   *
   * @param id - the path's
   * @param deleted - whether it was deleted
   */
  receive(id: string, deleted: boolean): void {
    if (this.isStopped) return;
    this.pending.set(id, deleted);
    this.bump(id);
    this.drain();
  }

  /**
   * This tab changed a path, so a re-read in progress may predate it.
   *
   * @param id - the path's
   */
  touch(id: string): void {
    if (this.pending.has(id)) this.bump(id);
  }

  /**
   * Applies the re-reads that are done, and starts those that can be.
   * Called on every change and every re-read's end, and whenever what held
   * changes back may be over:  a drag ending, or the queue emptying.
   */
  drain(): void {
    if (this.isStopped) return;
    this.applyReads();
    this.startReads();
  }

  /**
   * Drops everything, for good.
   */
  stop(): void {
    this.isStopped = true;
    this.pending.clear();
    this.versions.clear();
    this.reads.clear();
  }

  /**
   * Draws what was read, in order, up to the first read still in flight.
   * A read that's held now is dropped, to be done again once it isn't;
   * a stale one too, and those after it wait for it.
   */
  private applyReads(): void {
    const isHeld = this.options.isHeld();
    for (const [id] of this.pending) {
      const read = this.reads.get(id);
      // Not being read:  held, or yet to start.
      if (!read) continue;
      const { result, version } = read;
      if (!result) {
        if (isHeld) continue;
        break;
      }
      this.reads.delete(id);
      if (isHeld || this.options.pathQueue.hasWrites(id)) continue;
      if (result.status === 'rejected' && statusOf(result.reason) !== 404) {
        this.fail();
        return;
      }
      if (this.versions.get(id) !== version) break;
      this.settle(id);
      if (result.status === 'fulfilled') this.options.put(result.value);
      else this.options.remove(id);
    }
  }

  /**
   * Starts re-reading pending paths that aren't held, in order, while there
   * are fewer than `MAX_READS` in flight.  Applies deletes that aren't held
   * at once, as they need no request.
   */
  private startReads(): void {
    if (this.options.isHeld()) return;
    for (const [id, deleted] of this.pending) {
      if (this.reads.has(id) || this.options.pathQueue.hasWrites(id)) continue;
      if (deleted) {
        this.settle(id);
        this.options.remove(id);
      } else if (this.inFlight < MAX_READS) {
        this.read(id);
      }
    }
  }

  /**
   * @param id - a pending path's
   */
  private read(id: string): void {
    const read: Read = { version: this.versions.get(id) };
    this.reads.set(id, read);
    this.inFlight++;
    const token = waiter.beginAsync();
    void this.options.api
      .findPath(id)
      .then(
        (value) => {
          read.result = { status: 'fulfilled', value };
        },
        (reason: unknown) => {
          read.result = { status: 'rejected', reason };
        },
      )
      .finally(() => {
        this.inFlight--;
        try {
          this.drain();
        } finally {
          waiter.endAsync(token);
        }
      });
  }

  /**
   * Drops every pending change, and asks for every path instead.
   */
  private fail(): void {
    this.pending.clear();
    this.versions.clear();
    // Those still in flight end unseen.
    this.reads.clear();
    this.options.onFailed();
  }

  /**
   * @param id - a pending path's
   */
  private bump(id: string): void {
    this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
  }

  /**
   * @param id - a path no longer pending
   */
  private settle(id: string): void {
    this.pending.delete(id);
    this.versions.delete(id);
  }
}
