import Component from '@glimmer/component';
import { action } from '@ember/object';
import { service } from '@ember/service';
import LoadError from 'whiteboard-frontend/components/load-error';
import NotFound from 'whiteboard-frontend/components/not-found';
import WhiteboardPage from 'whiteboard-frontend/components/whiteboard-page';
import type RouterService from '@ember/routing/router-service';
import type WhiteboardRoute from 'whiteboard-frontend/routes/whiteboard';
import type { LoadedWhiteboard } from 'whiteboard-frontend/routes/whiteboard';

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * What loading came to.
     */
    model: Awaited<ReturnType<WhiteboardRoute['model']>>;
  };
}

/**
 * The whiteboard, or why there's none to show.
 */
export default class WhiteboardTemplate extends Component<Signature> {
  /**
   * For trying again.
   */
  @service declare router: RouterService;

  /**
   * A list, as the route keeps its template from one whiteboard to another,
   * and each needs a page of its own.
   *
   * @returns the loaded whiteboard, if it loaded
   */
  get loaded(): LoadedWhiteboard[] {
    const { model } = this.args;
    return typeof model === 'string' ? [] : [model];
  }

  /**
   * @returns whether there's no such whiteboard
   */
  get isMissing(): boolean {
    return this.args.model === 'missing';
  }

  /**
   * @returns whether loading failed
   */
  get isFailed(): boolean {
    return this.args.model === 'failed';
  }

  /**
   * Tries again to load the whiteboard.
   */
  @action
  retry(): void {
    void this.router.refresh('whiteboard');
  }

  <template>
    {{#each this.loaded key="@identity" as |loaded|}}
      <WhiteboardPage @loaded={{loaded}} />
    {{/each}}
    {{#if this.isMissing}}
      <NotFound />
    {{else if this.isFailed}}
      <LoadError
        @message="The whiteboard couldn’t be loaded."
        @onRetry={{this.retry}}
      />
    {{/if}}
  </template>
}
