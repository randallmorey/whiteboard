import Route from '@ember/routing/route';
import { service } from '@ember/service';
import { statusOf } from 'whiteboard-frontend/services/api';
import type ApiService from 'whiteboard-frontend/services/api';
import type { StoredPath, Whiteboard } from 'whiteboard-frontend/services/api';
import type PathQueueService from 'whiteboard-frontend/services/path-queue';

/**
 * A whiteboard and its paths, bottom to top.  `isStale` if the paths may
 * predate changes still being saved as they were read.
 */
export interface LoadedWhiteboard {
  whiteboard: Whiteboard;
  paths: readonly StoredPath[];
  isStale: boolean;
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
   * May still be saving edits from an earlier visit.
   */
  @service declare pathQueue: PathQueueService;

  /**
   * @param params - from the URL
   * @param params.slug - the whiteboard's
   * @returns the whiteboard, or why there's none to show
   */
  async model({ slug }: { slug: string }): Promise<Model> {
    const isStale = !this.pathQueue.isEmpty;
    try {
      const [whiteboard, paths] = await Promise.all([
        this.api.findWhiteboard(slug),
        this.api.listPaths(slug),
      ]);
      return { whiteboard, paths, isStale };
    } catch (error) {
      return statusOf(error) === 404 ? 'missing' : 'failed';
    }
  }
}
