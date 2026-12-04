import Component from '@glimmer/component';
import { action } from '@ember/object';
import { service } from '@ember/service';
import LoadError from 'whiteboard-frontend/components/load-error';
import type RouterService from '@ember/routing/router-service';

/**
 * Only shown if the whiteboard couldn't be created; otherwise the route
 * redirects to it.
 */
export default class IndexTemplate extends Component {
  /**
   * For trying again.
   */
  @service declare router: RouterService;

  /**
   * Tries again to create a whiteboard.  A redirect only replaces `/` in
   * the history if the transition it interrupts would, too.
   */
  @action
  retry(): void {
    void this.router.refresh('index').method('replace');
  }

  <template>
    <LoadError
      @message="A new whiteboard couldn’t be created."
      @onRetry={{this.retry}}
    />
  </template>
}
