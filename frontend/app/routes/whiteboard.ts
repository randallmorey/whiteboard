import Route from '@ember/routing/route';
import { service } from '@ember/service';
import { statusOf } from 'whiteboard-frontend/services/api';
import type Transition from '@ember/routing/transition';
import type ApiService from 'whiteboard-frontend/services/api';
import type { StoredPath, Whiteboard } from 'whiteboard-frontend/services/api';
import type ChangesService from 'whiteboard-frontend/services/changes';
import type { Changes } from 'whiteboard-frontend/services/changes';
import type PathQueueService from 'whiteboard-frontend/services/path-queue';

/**
 * A whiteboard and its paths, bottom to top.  `isStale` if the paths may
 * predate changes still being saved as they were read.  `changes` are its
 * live changes since the paths were read, for whatever shows them to take
 * over and close.
 */
export interface LoadedWhiteboard {
  whiteboard: Whiteboard;
  paths: readonly StoredPath[];
  isStale: boolean;
  changes: Changes;
}

/**
 * What loading came to.
 */
type Model = LoadedWhiteboard | 'missing' | 'failed';

/**
 * `/:slug`:  shows a whiteboard, never creating one.
 */
export default class WhiteboardRoute extends Route<Model> {
  /**
   * Where the whiteboard is loaded from.
   */
  @service declare api: ApiService;

  /**
   * Reports what other tabs change.
   */
  @service declare changes: ChangesService;

  /**
   * May still be saving edits from an earlier visit.
   */
  @service declare pathQueue: PathQueueService;

  /**
   * Connects to the board's changes first, and lists its paths once connected
   * (or after `OPEN_TIMEOUT`), so no change falls between the list and
   * the socket.  The board itself is read meanwhile.
   *
   * @param params - from the URL
   * @param params.slug - the whiteboard's
   * @param transition - what's loading it
   * @returns the whiteboard, or why there's none to show
   */
  async model(
    { slug }: { slug: string },
    transition: Transition,
  ): Promise<Model> {
    const isStale = !this.pathQueue.isEmpty;
    const changes = this.changes.connect(slug);
    try {
      const [whiteboard, paths] = await Promise.all([
        this.api.findWhiteboard(slug),
        changes.opened.then(() => this.api.listPaths(slug)),
      ]);
      // Nothing will show it, so nothing else would close it.
      if (transition.isAborted) changes.close();
      return { whiteboard, paths, isStale, changes };
    } catch (error) {
      changes.close();
      return statusOf(error) === 404 ? 'missing' : 'failed';
    }
  }
}
