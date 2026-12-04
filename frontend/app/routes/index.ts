import Route from '@ember/routing/route';
import { service } from '@ember/service';
import type RouterService from '@ember/routing/router-service';
import type ApiService from 'whiteboard-frontend/services/api';
import type { Whiteboard } from 'whiteboard-frontend/services/api';

/**
 * `/`:  creates a whiteboard, then opens it.
 */
export default class IndexRoute extends Route<Whiteboard | undefined> {
  /**
   * Where the whiteboard is created.
   */
  @service declare api: ApiService;

  /**
   * For going to the whiteboard.
   */
  @service declare router: RouterService;

  /**
   * @returns the new whiteboard, or `undefined` if it couldn't be created
   */
  async model(): Promise<Whiteboard | undefined> {
    try {
      return await this.api.createWhiteboard();
    } catch {
      return undefined;
    }
  }

  /**
   * Replaces `/` in the history, so Back doesn't create another whiteboard.
   *
   * @param whiteboard - the resolved model
   */
  redirect(whiteboard: Whiteboard | undefined): void {
    if (whiteboard) this.router.replaceWith('whiteboard', whiteboard.slug);
  }
}
