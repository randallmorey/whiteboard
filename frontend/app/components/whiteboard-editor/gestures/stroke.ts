import { assert } from '@ember/debug';
import { liveStroke } from 'whiteboard-frontend/components/whiteboard-editor/reports';
import {
  attachHead,
  recognizeArrow,
  reversed,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-arrow';
import {
  outlineOf,
  recognizeShape,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-shape';
import { smoothPath } from 'whiteboard-frontend/components/whiteboard-editor/utils/smooth-path';
import { applyMatrix } from 'whiteboard-frontend/utils/geometry';
import {
  formatPath,
  formatShape,
  mapNodes,
  parseShape,
  type Point,
} from 'whiteboard-frontend/utils/path-data';
import { randomUuid } from 'whiteboard-frontend/utils/uuid';
import type {
  Gesture,
  GestureParts,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import type { Path } from 'whiteboard-frontend/utils/drawing';

/**
 * Screen px a smoothed stroke may stray from the drawn one, so smoothing
 * doesn't depend on zoom.  Jitter passes 2px and slow wobble as far again,
 * so 6px fits a few long curves across both while shapes stay recognizable.
 * Corners use their own scale (see `CORNER_WINDOW_SHORT`), so loosening this
 * doesn't lose them.
 */
const SIMPLIFY_TOLERANCE_PX = 6;

/**
 * A marker stroke.  It shows as a dot until it moves, and is only
 * smoothed as it ends.
 */
export default class StrokeGesture implements Gesture {
  /**
   * See the constructor.
   */
  private readonly parts: GestureParts;

  /**
   * The stroke's points so far, in drawing coordinates.
   */
  private readonly points: Point[];

  /**
   * The stroke, as drawn so far.
   */
  private readonly drawn: Path;

  /**
   * Its element.
   */
  private readonly path: SVGPathElement;

  /**
   * @param parts - what it works with
   * @param event - the `pointerdown`
   */
  constructor(parts: GestureParts, event: PointerEvent) {
    const { drawing, style } = parts;
    const point = drawing.pointAt(event);
    this.parts = parts;
    this.points = [point];
    this.drawn = {
      id: randomUuid(),
      strokeColor: style.color,
      strokeWidth: style.size,
      d: formatPath([
        { type: 'M', values: [point.x, point.y] },
        { type: 'L', values: [point.x, point.y] },
      ]),
    };
    this.path = drawing.add(this.drawn);
  }

  /**
   * Shows the others its first point.
   */
  start(): void {
    const [point] = this.points;
    assert('A stroke starts at a point', point);
    this.parts.report.onLiveStroke?.(liveStroke(this.drawn), point);
  }

  /**
   * @param event - the `pointermove`
   */
  move(event: PointerEvent): void {
    const { drawn, parts, path, points } = this;
    const point = parts.drawing.pointAt(event);
    points.push(point);
    drawn.d += formatPath([{ type: 'L', values: [point.x, point.y] }]);
    path.setAttribute('d', drawn.d);
    parts.report.onLiveStroke?.(liveStroke(drawn), point);
  }

  /**
   * Smooths the stroke, and reports it.  A closed stroke that's clearly
   * an ellipse, a rectangle or a triangle (see `recognizeShape`) is replaced
   * with that shape, and an arrow drawn in one stroke (see `recognizeArrow`)
   * with its smoothed tail and a clean head; either is what's shown and saved.
   * It's still two steps of the history, the smoothed stroke and then
   * the shape or arrow, so one undo turns it back into the smoothed stroke,
   * with the same ID, color and width, and a second takes it away.  A head
   * drawn on its own at either end of the stroke just before joins it instead
   * (see `joinHead`).  Undo and redo report each step as any other
   * (see `EditHistory`).  It's recognized on screen, as it's smoothed, so it
   * works alike at any zoom, and the result is mapped back into the drawing.
   */
  end(): void {
    const { drawn, path, points } = this;
    const { drawing, history, report } = this.parts;
    const screen = drawing.screen();
    const scale = screen.a;
    const smoothed: Path = {
      ...drawn,
      d: formatPath(
        smoothPath(points, SIMPLIFY_TOLERANCE_PX / scale, 1 / scale),
      ),
    };
    const onScreen = points.map((point) => applyMatrix(screen, point));
    const shape = recognizeShape(onScreen);
    const arrow = shape
      ? undefined
      : recognizeArrow(onScreen, SIMPLIFY_TOLERANCE_PX);
    // A closed head bigger than a letter's loop is a triangle too, so one at
    // the stroke before's end is taken as a head first.
    if (
      !arrow &&
      shape?.kind !== 'ellipse' &&
      shape?.kind !== 'rectangle' &&
      this.joinHead(smoothed, onScreen, screen)
    ) {
      return;
    }
    const outline = shape ? outlineOf(shape) : arrow;
    const created = outline
      ? { ...drawn, d: formatShape(mapNodes(outline, screen.inverse())) }
      : smoothed;
    path.setAttribute('d', created.d);
    drawing.recount();
    report.onLiveStrokeEnd?.(created.id, false);
    report.onCreate(created);
    const { id } = created;
    history.record([{ id, before: null, after: smoothed }]);
    if (created !== smoothed) {
      history.record([{ id, before: smoothed, after: created }]);
    } else {
      history.markStroke(smoothed);
    }
  }

  /**
   * Joins a separate arrowhead to the stroke just before
   * (see `EditHistory.lastStroke`), if it's in the same color and width and
   * fits either end of it (see `attachHead`):  that stroke keeps its data,
   * reversed if the head's at its start, and gains a clean head,
   * and the head's own stroke is dropped, its live stroke ended cancelled,
   * so others drop it too.  It's two steps of the history, as a shape is:
   * the head's smoothed stroke, then the join, which changes the tail and
   * takes the head away at once.  So one undo puts the tail back and
   * the head's stroke with it, and a second takes that away.
   *
   * @param smoothed - the head's stroke, smoothed
   * @param onScreen - its points, on screen
   * @param screen - the drawing's screen matrix
   * @returns whether it joined
   */
  private joinHead(
    smoothed: Path,
    onScreen: Point[],
    screen: DOMMatrix,
  ): boolean {
    const { drawing, history, report, selection } = this.parts;
    const { drawn } = this;
    const tail = history.lastStroke();
    if (
      !tail ||
      tail.strokeColor !== drawn.strokeColor ||
      tail.strokeWidth !== drawn.strokeWidth
    ) {
      return false;
    }
    const [line, ...more] = parseShape(tail.d);
    assert('A smoothed stroke is one line', line && more.length === 0);
    const [onScreenLine] = mapNodes([line], screen);
    const joined = onScreenLine && attachHead(onScreenLine, onScreen);
    if (!joined) return false;
    const after: Path = {
      ...tail,
      d: formatShape([
        joined.atStart ? reversed(line) : line,
        ...mapNodes([joined.head], screen.inverse()),
      ]),
    };
    this.path.remove();
    drawing.recount();
    report.onLiveStrokeEnd?.(drawn.id, true);
    drawing.byId().get(tail.id)?.setAttribute('d', after.d);
    report.onUpdate(tail.id, { d: after.d });
    selection.refresh();
    history.record([{ id: drawn.id, before: null, after: smoothed }]);
    history.record([
      { id: tail.id, before: tail, after },
      { id: drawn.id, before: smoothed, after: null },
    ]);
    return true;
  }

  /**
   * Takes the stroke off.
   */
  cancel(): void {
    this.path.remove();
    this.abandon();
  }

  /**
   * The others drop it.
   */
  abandon(): void {
    this.parts.report.onLiveStrokeEnd?.(this.drawn.id, true);
  }
}
