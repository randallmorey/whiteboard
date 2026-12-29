import {
  byDrawingOrder,
  dataOf,
  idOf,
  pathOf,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import { liveEditPaths } from 'whiteboard-frontend/components/whiteboard-editor/reports';
import {
  findFollowers,
  follow,
  movedItems,
  reselectItems,
  transform,
  type FollowItem,
  type TransformItem,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/transform';
import {
  pressAt,
  type Gesture,
  type GestureParts,
  type Press,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import type { AffineMatrix } from 'whiteboard-frontend/utils/geometry';
import type { LiveEditPaths } from 'whiteboard-frontend/utils/presence';

/**
 * A move, scale or rotate of the selection, and the arrows that follow it.
 * Each differs only in the transform each pointer move makes, always from its
 * paths as they were at the start (see `apply`).
 */
export default abstract class TransformGesture implements Gesture {
  /**
   * See the constructor.
   */
  protected readonly parts: GestureParts;

  /**
   * Until it's a drag, nothing moves.
   */
  readonly press: Press;

  /**
   * The paths it moves.
   */
  protected items: TransformItem[];

  /**
   * The arrows that follow its paths, found once it's a drag
   * (see `findFollowers`).
   */
  private followers?: FollowItem[];

  /**
   * Its paths, once reported live (see `report`).
   */
  private live?: LiveEditPaths;

  /**
   * @param parts - what it works with
   * @param event - the `pointerdown`
   * @param items - what it moves
   */
  constructor(
    parts: GestureParts,
    event: PointerEvent,
    items: TransformItem[],
  ) {
    this.parts = parts;
    this.press = pressAt(event);
    this.items = items;
  }

  /**
   * Calls `apply` with where the pointer has taken it.
   *
   * @param event - the `pointermove`
   */
  abstract move(event: PointerEvent): void;

  /**
   * @returns the paths it's changing
   */
  get ownPaths(): SVGPathElement[] {
    return [...this.items, ...(this.followers ?? [])].map(({ path }) => path);
  }

  /**
   * @returns the bounding box's angle as it started; a move keeps it
   */
  protected get startAngle(): number {
    return this.parts.selection.boxAngle;
  }

  /**
   * Moves the paths, and the arrows that follow them, and reports it live.
   *
   * @param matrix - from its paths' data as it started
   */
  protected apply(matrix: AffineMatrix): void {
    this.followers ??= this.findFollowers();
    this.parts.selection.current = transform(this.items, matrix);
    follow(this.followers, matrix);
    this.report(matrix, this.followers);
  }

  /**
   * @returns the arrows that follow its paths
   */
  protected findFollowers(): FollowItem[] {
    return findFollowers(this.parts.drawing.paths, this.items);
  }

  /**
   * Reports where it has taken its paths, naming them, and the arrows that
   * follow them, once for the whole gesture.
   *
   * @param matrix - from its paths' data as it started
   * @param followers - the arrows that follow its paths
   */
  private report(matrix: AffineMatrix, followers: readonly FollowItem[]): void {
    const report = this.parts.report.onLiveTransform;
    if (!report) return;
    this.live ??= this.livePaths(followers);
    report(this.live, matrix);
  }

  /**
   * @param followers - the arrows that follow its paths
   * @returns its paths, to report live
   */
  protected livePaths(followers: readonly FollowItem[]): LiveEditPaths {
    return liveEditPaths(this.items, followers);
  }

  /**
   * Reports what moved, with the arrows that followed it, as one step of
   * the history, if anything did.
   */
  end(): void {
    const { history, report, selection } = this.parts;
    const moved = movedItems(this.items);
    // One taken off meanwhile, as by a change made elsewhere, isn't written.
    const followed = movedItems(this.followers ?? []).filter(
      ({ path }) => path.isConnected,
    );
    const changed = [...moved, ...followed];
    report.onLiveEditEnd?.(changed.length === 0);
    this.settle?.(moved.length > 0);
    for (const { path } of changed) {
      report.onUpdate(idOf(path), { d: dataOf(path) });
    }
    history.record(
      changed
        .map(({ path, original }) => {
          const after = pathOf(path);
          return {
            path,
            change: {
              id: after.id,
              before: { ...after, d: original },
              after,
            },
          };
        })
        .sort((a, b) => byDrawingOrder(a.path, b.path))
        .map(({ change }) => change),
      { before: this.startAngle, after: selection.boxAngle },
      followed.map(({ path }) => idOf(path)),
    );
    // A closed path's last point, left on its first, is one with it now.
    if (selection.isDirect) selection.current = reselectItems(this.items);
  }

  /**
   * Called as it ends, before its edits are reported and recorded.
   *
   * @param moved - whether its paths ended up elsewhere
   */
  protected settle?(moved: boolean): void;

  /**
   * Its paths, and the arrows that followed them, go back to their data,
   * byte for byte.
   */
  cancel(): void {
    this.abandon();
    for (const { path, original } of [
      ...this.items,
      ...(this.followers ?? []),
    ]) {
      path.setAttribute('d', original);
    }
    this.parts.selection.current = reselectItems(this.items);
  }

  /**
   * The others stop showing it.
   */
  abandon(): void {
    this.parts.report.onLiveEditEnd?.(true);
  }
}
