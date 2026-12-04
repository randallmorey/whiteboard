import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { on } from '@ember/modifier';
import { service } from '@ember/service';
import { registerDestructor } from '@ember/destroyable';
import { pageTitle } from 'ember-page-title';
import NotFound from 'whiteboard-frontend/components/not-found';
import WhiteboardEditor from 'whiteboard-frontend/components/whiteboard-editor';
import { statusOf } from 'whiteboard-frontend/services/api';
import type Owner from '@ember/owner';
import type ApiService from 'whiteboard-frontend/services/api';
import type { StoredPath } from 'whiteboard-frontend/services/api';
import type PathQueueService from 'whiteboard-frontend/services/path-queue';
import type { LoadedWhiteboard } from 'whiteboard-frontend/routes/whiteboard';
import type { Path, PathChanges } from 'whiteboard-frontend/utils/drawing';

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * The whiteboard to edit.  Another one needs another page.
     */
    loaded: LoadedWhiteboard;
  };
}

/**
 * A loaded whiteboard:  the editor, saving what it reports through the queue,
 * and whether that's working.
 *
 * Once the API rejects a change, what's drawn isn't what's stored,
 * so the paths are reloaded, though not over edits (see `reconcile`).
 */
export default class WhiteboardPage extends Component<Signature> {
  /**
   * Where the paths are reloaded from.
   */
  @service declare api: ApiService;

  /**
   * Saves the edits.
   */
  @service declare pathQueue: PathQueueService;

  /**
   * As last loaded; the editor keeps its own edits.
   */
  @tracked paths: readonly StoredPath[];

  /**
   * Whether the whiteboard turned out to be gone.
   */
  @tracked isMissing = false;

  /**
   * Whether reloading failed, which waits for another try.
   */
  @tracked reloadFailed = false;

  /**
   * Whether what's drawn may not be what's stored.
   */
  private isStale: boolean;

  /**
   * Whether a drag is in progress, which a reload would drop.
   */
  private isDragging = false;

  /**
   * Whether a reload is in progress.
   */
  private isReloading = false;

  /**
   * @param owner - passed to `Component`
   * @param args - passed to `Component`
   */
  constructor(owner: Owner, args: Signature['Args']) {
    super(owner, args);
    this.paths = args.loaded.paths;
    this.isStale = args.loaded.isStale;
    registerDestructor(this, this.pathQueue.onDrain(this.onDrain));
    // The queue may have emptied as the whiteboard loaded.
    void this.reconcile();
  }

  /**
   * @param path - the path drawn
   */
  @action
  onCreate(path: Path): void {
    const { id: whiteboardId } = this.args.loaded.whiteboard;
    this.pathQueue.create({ ...path, whiteboardId });
  }

  /**
   * @param id - the path edited
   * @param changes - what changed
   */
  @action
  onUpdate(id: string, changes: PathChanges): void {
    this.pathQueue.update(id, changes);
  }

  /**
   * @param id - the path deleted
   */
  @action
  onDelete(id: string): void {
    this.pathQueue.delete(id);
  }

  /**
   * A reload put off by a drag can go ahead when it ends.
   *
   * @param isDragging - whether a drag is in progress
   */
  @action
  onDragChange(isDragging: boolean): void {
    this.isDragging = isDragging;
    if (!isDragging) void this.reconcile();
  }

  /**
   * Tries again to reload.
   */
  @action
  retryReload(): void {
    this.reloadFailed = false;
    void this.reconcile();
  }

  /**
   * Hides the notice.
   */
  @action
  dismissRejected(): void {
    this.pathQueue.hasRejected = false;
  }

  /**
   * @param rejected - whether the API rejected any change
   */
  private onDrain = (rejected: boolean): void => {
    this.isStale ||= rejected;
    void this.reconcile();
  };

  /**
   * Reloads the paths if they're stale, once the queue is empty and no drag
   * is in progress (each calls this as it ends).  An edit made meanwhile may
   * not be in what was read, so then they're read again.
   */
  private async reconcile(): Promise<void> {
    const { api, pathQueue } = this;
    /**
     * @returns whether there's an edit to wait for
     */
    const isBusy = () => this.isDragging || !pathQueue.isEmpty;
    if (this.isReloading || this.reloadFailed) return;
    this.isReloading = true;
    try {
      while (this.isStale && !isBusy()) {
        const { revision } = pathQueue;
        const paths = await api.listPaths(this.args.loaded.whiteboard.slug);
        if (this.isDestroying) return;
        if (isBusy() || pathQueue.revision !== revision) continue;
        this.isStale = false;
        this.paths = paths;
      }
    } catch (error) {
      if (this.isDestroying) return;
      if (statusOf(error) === 404) this.isMissing = true;
      else this.reloadFailed = true;
    } finally {
      this.isReloading = false;
    }
  }

  <template>
    {{#if this.isMissing}}
      <NotFound />
    {{else}}
      {{pageTitle @loaded.whiteboard.slug}}
      <WhiteboardEditor
        class="h-full"
        @paths={{this.paths}}
        @onCreate={{this.onCreate}}
        @onUpdate={{this.onUpdate}}
        @onDelete={{this.onDelete}}
        @onDragChange={{this.onDragChange}}
      />
      {{! Over the canvas, as resizing it mid-stroke would move the pointer on
          it.  Always there, so changes are announced. }}
      <div
        role="status"
        class="pointer-events-none fixed inset-x-0 bottom-4 flex flex-col items-center gap-2 px-4"
      >
        {{#if this.pathQueue.isRetrying}}
          <p class="rounded-md bg-warning-100 px-4 py-2 text-warning-900">
            Changes aren’t saved yet. Retrying…
          </p>
        {{/if}}
        {{#if this.pathQueue.hasRejected}}
          <p
            class="flex items-center gap-4 rounded-md bg-danger-100 px-4 py-2 text-danger-900"
          >
            Some changes couldn’t be saved.
            <button
              type="button"
              class="pointer-events-auto cursor-pointer underline"
              {{on "click" this.dismissRejected}}
            >
              Dismiss
            </button>
          </p>
        {{/if}}
        {{#if this.reloadFailed}}
          <p
            class="flex items-center gap-4 rounded-md bg-danger-100 px-4 py-2 text-danger-900"
          >
            The whiteboard couldn’t be reloaded.
            <button
              type="button"
              class="pointer-events-auto cursor-pointer underline"
              {{on "click" this.retryReload}}
            >
              Try again
            </button>
          </p>
        {{/if}}
      </div>
    {{/if}}
  </template>
}
