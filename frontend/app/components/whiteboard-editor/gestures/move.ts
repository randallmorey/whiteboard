import { assert } from '@ember/debug';
import TransformGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/transform';
import { copyGroups } from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import {
  byDrawingOrder,
  idOf,
  pathOf,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import { toDrawing } from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import { selectPath } from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import {
  movedItems,
  type FollowItem,
  type TransformItem,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/transform';
import { translation } from 'whiteboard-frontend/utils/geometry';
import { randomUuid } from 'whiteboard-frontend/utils/uuid';
import type { GestureParts } from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import type { Point } from 'whiteboard-frontend/utils/path-data';
import type { LiveEditPaths } from 'whiteboard-frontend/utils/presence';

/**
 * A move of the selection:  its paths, or with direct selection, its points,
 * or a handle of one.  It keeps the point grabbed under the pointer.
 * Alt held as the select tool presses drags copies instead,
 * leaving the selected paths where they are, as in Illustrator.
 */
export default class MoveGesture extends TransformGesture {
  /**
   * The inverse of the drawing's screen matrix as it started.
   */
  private readonly inverse: DOMMatrix;

  /**
   * The point grabbed, in drawing coordinates.
   */
  private readonly origin: Point;

  /**
   * Whether Alt was held as it was pressed.  The copies are made once
   * the press becomes a drag (see `startCopies`), so an Alt-click
   * copies nothing.
   */
  private readonly copy: boolean;

  /**
   * See the constructor.
   */
  private readonly onClick?: () => void;

  /**
   * Once the copies are made, the paths they copy, which stay put.
   */
  private originals?: SVGPathElement[];

  /**
   * @param parts - what it works with
   * @param event - the `pointerdown`
   * @param items - what it moves
   * @param copy - whether it moves copies instead
   * @param onClick - what the press does if it ends without becoming
   *                  a drag, if anything
   */
  constructor(
    parts: GestureParts,
    event: PointerEvent,
    items: TransformItem[],
    copy: boolean,
    onClick?: () => void,
  ) {
    super(parts, event, items);
    this.inverse = parts.drawing.screen().inverse();
    this.origin = toDrawing(event, this.inverse);
    this.copy = copy;
    this.onClick = onClick;
  }

  /**
   * @param event - the `pointermove`
   */
  move(event: PointerEvent): void {
    if (this.copy && !this.originals) this.startCopies();
    const { inverse, origin } = this;
    const point = toDrawing(event, inverse);
    this.apply(translation(point.x - origin.x, point.y - origin.y));
  }

  /**
   * @returns the arrows that follow its paths:  none for copies,
   *          which nothing is attached to
   */
  protected override findFollowers(): FollowItem[] {
    return this.copy ? [] : super.findFollowers();
  }

  /**
   * @param followers - the arrows that follow its paths
   * @returns its paths, to report live; for copies, as what they copy
   */
  protected override livePaths(
    followers: readonly FollowItem[],
  ): LiveEditPaths {
    const paths = super.livePaths(followers);
    if (!this.originals) return paths;
    return { ...paths, ids: this.originals.map(idOf), copies: paths.ids };
  }

  /**
   * Draws a copy of each path it moves, with a new ID, in new groups
   * (see `copyGroups`), on top, bottom to top, and moves those instead,
   * so the selection follows them.  No edit is reported until the drag ends
   * (see `endCopies`), as a stroke is only once it's drawn.
   */
  private startCopies(): void {
    const { drawing } = this.parts;
    const items = [...this.items].sort((a, b) =>
      byDrawingOrder(a.path, b.path),
    );
    this.originals = items.map(({ path }) => path);
    const copies = copyGroups(
      items.map(({ path }) => ({ ...pathOf(path), id: randomUuid() })),
    );
    this.items = items.map((item, index) => {
      const copied = copies[index];
      assert('Each path has a copy', copied);
      return { ...item, path: drawing.add(copied) };
    });
    drawing.recount();
    this.selectInBox(this.items.map(({ path }) => path));
  }

  /**
   * The copies are other paths than the originals, but the box frames either
   * alike, so it keeps its angle.
   *
   * @param paths - the copies, or the originals
   */
  private selectInBox(paths: readonly SVGPathElement[]): void {
    const { selection } = this.parts;
    const angle = selection.boxAngle;
    selection.current = paths.map(selectPath);
    selection.boxAngle = angle;
  }

  /**
   * As any transform's, but for copies (see `endCopies`), or a click with
   * something to do.
   */
  override end(): void {
    if (this.onClick && !this.press.dragging) this.onClick();
    else if (this.originals) this.endCopies(this.originals);
    else super.end();
  }

  /**
   * One edit:  the copies, reported as created, where they ended up,
   * as a paste's are.  If none moved, they'd only hide what they copy,
   * so they're taken off again, and the originals selected, as the drag began.
   *
   * @param originals - the paths they copy
   */
  private endCopies(originals: SVGPathElement[]): void {
    const { history, report, selection } = this.parts;
    const moved = movedItems(this.items).length > 0;
    report.onLiveEditEnd?.(!moved);
    if (!moved) {
      this.removeCopies();
      selection.current = originals.map(selectPath);
      return;
    }
    const created = this.items.map(({ path }) => pathOf(path));
    for (const path of created) report.onCreate(path);
    history.record(
      created.map((path) => ({ id: path.id, before: null, after: path })),
    );
  }

  /**
   * As any transform's, but copies are taken off, reselecting the originals.
   */
  override cancel(): void {
    if (!this.originals) {
      super.cancel();
      return;
    }
    this.abandon();
    this.removeCopies();
    this.selectInBox(this.originals);
  }

  /**
   * Takes the copies off.
   */
  private removeCopies(): void {
    for (const { path } of this.items) path.remove();
    this.parts.drawing.recount();
  }
}
