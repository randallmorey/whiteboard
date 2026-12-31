import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { on } from '@ember/modifier';
import { service } from '@ember/service';
import { registerDestructor } from '@ember/destroyable';
import { pageTitle } from 'ember-page-title';
import NotFound from 'whiteboard-frontend/components/not-found';
import PresenceRoster from 'whiteboard-frontend/components/presence-roster';
import WhiteboardEditor from 'whiteboard-frontend/components/whiteboard-editor';
import RemoteChanges from 'whiteboard-frontend/components/whiteboard-page/remote-changes';
import { statusOf } from 'whiteboard-frontend/services/api';
import type Owner from '@ember/owner';
import type { RemotePaths } from 'whiteboard-frontend/components/whiteboard-editor/remote-paths';
import type ApiService from 'whiteboard-frontend/services/api';
import type { StoredPath } from 'whiteboard-frontend/services/api';
import type PathQueueService from 'whiteboard-frontend/services/path-queue';
import type { LoadedWhiteboard } from 'whiteboard-frontend/routes/whiteboard';
import type { Path, PathChanges } from 'whiteboard-frontend/utils/drawing';
import type { Presence } from 'whiteboard-frontend/utils/presence';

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
 * and whether that's working; and what other tabs change, drawn as it comes
 * (see `RemoteChanges`).  It owns the board's live changes,
 * closing them as it goes.
 *
 * Once the API rejects a change, what's drawn isn't what's stored,
 * so the paths are reloaded and redrawn, though not over edits
 * (see `reconcile`).  Once the live changes reconnect, some may have been
 * missed, so the paths are reloaded too, but drawn in place,
 * keeping the selection and undo history.
 *
 * Who else is on the board shows in the toolbar, and their pointers,
 * strokes and edits, as they're made, over the canvas (see `Presence`).
 * A stroke's or edit's preview gives way to what's saved, path by path,
 * as each is drawn or removed (see `landed`).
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
   * Whether changes made elsewhere may have been missed, so the paths must be
   * read again, and drawn in place.
   */
  private needsResync = false;

  /**
   * Applies changes made elsewhere.
   */
  private remoteChanges: RemoteChanges;

  /**
   * Who else is on the board, and what they're doing.
   */
  readonly presence: Presence;

  /**
   * Draws changes made elsewhere, once the editor has mounted.
   */
  private remote?: RemotePaths;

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
    const { changes, isStale, paths } = args.loaded;
    this.paths = paths;
    this.isStale = isStale;
    this.presence = changes.presence;
    this.remoteChanges = new RemoteChanges({
      api: this.api,
      pathQueue: this.pathQueue,
      /**
       * A reload's paths may predate the change, so it's read after.
       *
       * @returns whether to hold every change back
       */
      isHeld: () =>
        this.isDragging || this.isReloading || this.isMissing || !this.remote,
      /**
       * @param path - as stored
       */
      put: (path) => {
        // First, so it's drawn as stored with no preview over it.
        this.presence.landed(path.id);
        this.remote?.put(path);
      },
      /**
       * @param id - the path's
       */
      remove: (id) => {
        this.presence.landed(id);
        this.remote?.remove(id);
      },
      onFailed: this.resync,
    });
    registerDestructor(this, this.pathQueue.onDrain(this.onDrain));
    registerDestructor(this, () => {
      changes.close();
      this.remoteChanges.stop();
    });
    // With whatever happened as the whiteboard loaded.
    changes.attach({
      /**
       * @param id - the path's
       * @param deleted - whether it was deleted
       */
      onChange: (id, deleted) => {
        this.remoteChanges.receive(id, deleted);
      },
      /**
       * @param isReconnect - whether changes may have been missed
       */
      onOpen: (isReconnect) => {
        if (isReconnect) this.resync();
      },
      /**
       * The whiteboard was deleted elsewhere.
       */
      onGone: () => {
        this.isMissing = true;
      },
      /**
       * @param id - a path's
       * @returns whether it's drawn
       */
      isDrawn: (id) => this.remote?.has(id) === true,
    });
    // The queue may have emptied as the whiteboard loaded.
    void this.reconcile();
  }

  /**
   * @param remote - draws changes made elsewhere
   */
  @action
  onReady(remote: RemotePaths): void {
    this.remote = remote;
    this.remoteChanges.drain();
  }

  /**
   * @param path - the path drawn
   */
  @action
  onCreate(path: Path): void {
    const { id: whiteboardId } = this.args.loaded.whiteboard;
    this.remoteChanges.touch(path.id);
    this.pathQueue.create({ ...path, whiteboardId });
  }

  /**
   * @param id - the path edited
   * @param changes - what changed
   */
  @action
  onUpdate(id: string, changes: PathChanges): void {
    this.remoteChanges.touch(id);
    this.pathQueue.update(id, changes);
  }

  /**
   * @param id - the path deleted
   */
  @action
  onDelete(id: string): void {
    this.remoteChanges.touch(id);
    this.pathQueue.delete(id);
  }

  /**
   * A reload, or changes made elsewhere, put off by a drag can go ahead
   * when it ends.
   *
   * @param isDragging - whether a drag is in progress
   */
  @action
  onDragChange(isDragging: boolean): void {
    this.isDragging = isDragging;
    if (isDragging) return;
    void this.reconcile();
    this.remoteChanges.drain();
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
    this.remoteChanges.drain();
  };

  /**
   * Some changes made elsewhere may have been missed.
   */
  private resync = (): void => {
    this.needsResync = true;
    void this.reconcile();
  };

  /**
   * Reloads the paths if they're stale, or need resyncing, once the queue is
   * empty and no drag is in progress (each calls this as it ends).  An edit
   * made meanwhile may not be in what was read, so then they're read again.
   *
   * Stale paths are redrawn afresh, as the editor's history may refer to
   * changes the API rejected; a resync is drawn in place, keeping it.
   * Changes made elsewhere wait for it (see `RemoteChanges`), as what's read
   * may predate them.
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
      while ((this.isStale || this.needsResync) && !isBusy()) {
        const { revision } = pathQueue;
        const paths = await api.listPaths(this.args.loaded.whiteboard.slug);
        if (this.isDestroying) return;
        if (isBusy() || pathQueue.revision !== revision) continue;
        const { isStale, remote } = this;
        this.isStale = false;
        this.needsResync = false;
        if (isStale || !remote) this.paths = paths;
        else remote.sync(paths);
        for (const { id } of paths) this.presence.landed(id);
      }
    } catch (error) {
      if (this.isDestroying) return;
      if (statusOf(error) === 404) this.isMissing = true;
      else this.reloadFailed = true;
    } finally {
      this.isReloading = false;
      if (!this.isDestroying) this.remoteChanges.drain();
    }
  }

  <template>
    {{#if this.isMissing}}
      <NotFound />
    {{else}}
      {{pageTitle @loaded.whiteboard.slug}}
      <WhiteboardEditor
        class="h-full"
        @boardSlug={{@loaded.whiteboard.slug}}
        @paths={{this.paths}}
        @onCreate={{this.onCreate}}
        @onUpdate={{this.onUpdate}}
        @onDelete={{this.onDelete}}
        @onDragChange={{this.onDragChange}}
        @onReady={{this.onReady}}
        @onCursor={{this.presence.moveCursor}}
        @onLiveStroke={{this.presence.drawStroke}}
        @onLiveStrokeEnd={{this.presence.endStroke}}
        @onLiveTransform={{this.presence.transformEdit}}
        @onLiveErase={{this.presence.eraseEdit}}
        @onLiveEditEnd={{this.presence.endEdit}}
        @cursors={{this.presence.cursors}}
        @previews={{this.presence.previews}}
        @edits={{this.presence.edits}}
      >
        <:toolbar>
          <PresenceRoster
            @identity={{this.presence.identity}}
            @peers={{this.presence.peers}}
          />
        </:toolbar>
      </WhiteboardEditor>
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
