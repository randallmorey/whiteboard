import { withGlued } from 'whiteboard-frontend/components/whiteboard-editor/utils/edit-points';
import {
  MARQUEE_TOLERANCE_PX,
  touchesMarquee,
  type MarqueeCandidate,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/marquee';
import {
  isPreviewed,
  itemOfPath,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import { toDrawing } from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import {
  selectPath,
  type Selection,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import { addPoints } from 'whiteboard-frontend/components/whiteboard-editor/utils/selection';
import {
  rectContains,
  rectFromPoints,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
import { allNodes, type Point } from 'whiteboard-frontend/utils/path-data';
import {
  pressAt,
  type Gesture,
  type GestureParts,
  type Press,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';

/**
 * What a marquee works with.
 */
type MarqueeParts = Pick<GestureParts, 'drawing' | 'selection' | 'style'>;

/**
 * A marquee, which selects live, on top of its `base`, so it's clear what
 * letting go leaves selected.  Selecting isn't an edit, so nothing
 * is reported.
 *
 * Without Shift it clears the selection first, so a click on empty
 * canvas deselects.  With Shift the selection becomes the base it only adds
 * to, so a Shift-click there leaves it be:  marquees reach paths too many or
 * too small to Shift-click, and mustn't undo the clicks they add to.
 */
export default class MarqueeGesture implements Gesture {
  /**
   * See the constructor.
   */
  private readonly parts: MarqueeParts;

  /**
   * Until it's a drag, there's no marquee.
   */
  readonly press: Press;

  /**
   * The corner it's from, in drawing coordinates.
   */
  private readonly origin: Point;

  /**
   * The paths it may select.
   */
  private readonly candidates: MarqueeCandidate[];

  /**
   * What was selected before (empty unless Shift was held), kept apart so
   * the selection follows the marquee live without losing earlier paths.
   */
  private readonly base: readonly Selection[];

  /**
   * The select tool's skips base paths, which stay selected anyway;
   * direct selection's doesn't, as they may have points left to add.
   *
   * @param parts - what it works with
   * @param event - the `pointerdown`
   */
  constructor(parts: MarqueeParts, event: PointerEvent) {
    const { drawing, selection } = parts;
    const base = event.shiftKey ? selection.current : [];
    selection.current = base;
    const skipped = new Set(
      selection.isDirect ? [] : base.map(({ path }) => path),
    );
    this.parts = parts;
    this.base = base;
    this.press = pressAt(event);
    this.origin = drawing.pointAt(event);
    // Nothing is measured yet (see `MarqueeCandidate`).
    this.candidates = drawing.paths
      .filter((path) => !skipped.has(path))
      .map((path) => ({ selection: selectPath(path), item: itemOfPath(path) }));
  }

  /**
   * @param event - the `pointermove`
   */
  move(event: PointerEvent): void {
    const { base, candidates, origin } = this;
    const { drawing, selection } = this.parts;
    const matrix = drawing.screen();
    const point = toDrawing(event, matrix.inverse());
    const marquee = rectFromPoints(origin, point);
    const tolerance = MARQUEE_TOLERANCE_PX / matrix.a;
    selection.marquee = marquee;
    // Checked as it moves, as others' edits come and go meanwhile.
    const reachable = candidates.filter(
      (candidate) => !isPreviewed(candidate.selection.path),
    );
    if (selection.isDirect) {
      selection.current = addPoints(
        base,
        reachable.flatMap((candidate) =>
          this.pointsWithin(candidate.selection, marquee),
        ),
      );
      return;
    }
    // Whole items, as a click takes (see `wholeItems`).
    const touched = new Set(
      reachable
        .filter((candidate) => touchesMarquee(candidate, marquee, tolerance))
        .map(({ item }) => item),
    );
    selection.current = [
      ...base,
      ...reachable
        .filter(({ item }) => touched.has(item))
        .map((candidate) => candidate.selection),
    ];
  }

  /**
   * @param selection - a path
   * @param marquee - in drawing coordinates
   * @returns it, with its points in the marquee selected, if there are any
   */
  private pointsWithin(selection: Selection, marquee: Rect): Selection[] {
    const shape = this.parts.drawing.shapeOf(selection.path);
    const inside = allNodes(shape).flatMap(({ point }, index) =>
      rectContains(marquee, point) ? [index] : [],
    );
    if (inside.length === 0) return [];
    return [{ ...selection, points: withGlued(shape, inside) }];
  }

  /**
   * Keeps what it selected.
   */
  end(): void {
    const { selection, style } = this.parts;
    selection.marquee = null;
    style.showStyleOf(selection.current);
  }

  /**
   * Goes back to what was selected before.
   */
  cancel(): void {
    const { selection, style } = this.parts;
    selection.marquee = null;
    selection.current = this.base;
    style.showStyleOf(selection.current);
  }
}
