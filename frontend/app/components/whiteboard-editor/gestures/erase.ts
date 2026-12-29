import {
  eraseItem,
  sweepEraser,
  type EraseItem,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/eraser';
import {
  isPreviewed,
  pathOf,
  pathWith,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import {
  toDrawing,
  type ScreenPoint,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import type { PathChange } from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import type {
  Gesture,
  GestureParts,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * What an erase works with.
 */
type EraseParts = Pick<GestureParts, 'drawing' | 'history' | 'report'>;

/**
 * An erase, which rubs out whatever ink it sweeps over.
 *
 * Unlike a marquee's paths (see `MarqueeCandidate`), an erase's are found at
 * once, as the press itself tests them all, but from their data,
 * measuring nothing in the DOM.  Unlike the select tool, it leaves focus be,
 * as the marker does:  Escape works wherever focus is (see `toolKeys`),
 * and it has no selection for the canvas's keys.
 */
export default class EraseGesture implements Gesture {
  /**
   * See the constructor.
   */
  private readonly parts: EraseParts;

  /**
   * The pointer's previous position, in drawing coordinates, so the next move
   * sweeps from there.
   */
  private last: Point;

  /**
   * Every drawn path, bottom to top.
   */
  private readonly items: EraseItem[];

  /**
   * @param parts - what it works with
   * @param event - the `pointerdown`
   */
  constructor(parts: EraseParts, event: PointerEvent) {
    this.parts = parts;
    this.last = parts.drawing.pointAt(event);
    // Not those hidden for others' edits, which it can't be seen to touch.
    this.items = parts.drawing.paths
      .filter((path) => !isPreviewed(path))
      .map(eraseItem);
  }

  /**
   * @returns the paths it may reach
   */
  get ownPaths(): SVGPathElement[] {
    return this.items.map(({ path }) => path);
  }

  /**
   * Erases under the press, so a click rubs out a spot.
   *
   * @param event - the `pointerdown`
   */
  start(event: PointerEvent): void {
    this.eraseTo(event);
  }

  /**
   * @param event - the `pointermove`
   */
  move(event: PointerEvent): void {
    this.eraseTo(event);
  }

  /**
   * Sweeps the eraser from the pointer's last position to this one:
   * a capsule of radius `ERASER_RADIUS_PX` on screen, reaching each path's
   * ink, not just its centerline, by half its stroke (see `eraseShape`).
   * Each path it changes is redrawn at once, as a move redraws what it moves;
   * one erased whole is left without data, drawing nothing, until the drag
   * ends (see `end`).
   *
   * A move costs as much as the ink near it:  a path whose bounds, with its
   * ink, miss the sweep's is skipped, and so is each segment out of reach of
   * a path that isn't (see `erasedSpans`).  Both are a pixel wider than they
   * need be, so rounding can't skip a hit.  A path is left as it was where
   * erasing would leave it out of the API's range (see `isPathData`), as data
   * too long to store, so what's shown is what's saved.
   *
   * @param at - the pointer
   */
  private eraseTo(at: ScreenPoint): void {
    const { drawing, report } = this.parts;
    const screen = drawing.screen();
    // Plain, as a `DOMMatrix` is read through the DOM.
    const { a, b, c, d, e, f } = screen;
    const toScreen = { a, b, c, d, e, f };
    const point = toDrawing(at, screen.inverse());
    const changed = sweepEraser(this.items, this.last, point, toScreen, {
      x: at.clientX,
      y: at.clientY,
    });
    this.last = point;
    for (const { item, data } of changed) item.path.setAttribute('d', data);
    // The sweep itself, so the others can replay it (see `RemoteEdits`).
    report.onLiveErase?.(point, screen.a);
  }

  /**
   * One edit, if anything was erased:  each path erased in part reported with
   * its new data, and each erased whole deleted, so undo puts it back on top,
   * as it does a deleted path.
   */
  end(): void {
    const { drawing, history, report } = this.parts;
    report.onLiveEditEnd?.(!this.items.some(({ erased }) => erased));
    const changes = this.items
      .filter(({ erased }) => erased)
      .map(({ path, original, shape }): PathChange => {
        const before = pathWith(path, original);
        if (shape.length === 0) {
          path.remove();
          report.onDelete(before.id);
          return { id: before.id, before, after: null };
        }
        const after = pathOf(path);
        report.onUpdate(after.id, { d: after.d });
        return { id: after.id, before, after };
      });
    drawing.recount();
    history.record(changes);
  }

  /**
   * Erased paths, even those erased whole, go back to their data,
   * byte for byte.
   */
  cancel(): void {
    for (const { path, original, erased } of this.items) {
      if (erased) path.setAttribute('d', original);
    }
    this.abandon();
  }

  /**
   * The others stop showing it.
   */
  abandon(): void {
    this.parts.report.onLiveEditEnd?.(true);
  }
}
