import { assert } from '@ember/debug';
import MarqueeGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/marquee';
import MoveGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/move';
import { withGlued } from 'whiteboard-frontend/components/whiteboard-editor/utils/edit-points';
import { MARQUEE_TOLERANCE_PX } from 'whiteboard-frontend/components/whiteboard-editor/utils/marquee';
import { spotOnShape } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import { toDrawing } from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import {
  selectPath,
  type Selection,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import {
  addPoints,
  isSelected,
  removePoints,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selection';
import { transformItems } from 'whiteboard-frontend/components/whiteboard-editor/utils/transform';
import { nearestPoint } from 'whiteboard-frontend/utils/geometry';
import {
  allNodes,
  segmentEnds,
  type Point,
} from 'whiteboard-frontend/utils/path-data';
import type {
  Gesture,
  GestureParts,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';

/**
 * Screen px a press may be from a point or a handle and still grab it with
 * direct selection:  a little past how they're drawn, so they're easy to hit,
 * but no farther, so the line between them can be pressed too.
 */
export const POINT_REACH_PX = 6;

/**
 * Direct selection's press, in order:  a handle that shows (see `handles`);
 * a point of any path, a selected one's first, both within `POINT_REACH_PX`;
 * the line between two points, which takes both, or where it's nearest one,
 * as past an end, that one; then empty canvas, which starts a marquee
 * over points.
 *
 * @param parts - what gestures work with
 * @param event - the `pointerdown`
 * @returns the gesture it starts, if any
 */
export function pressDirect(
  parts: GestureParts,
  event: PointerEvent,
): Gesture | undefined {
  const { drawing, selection } = parts;
  const screen = drawing.screen();
  const at = toDrawing(event, screen.inverse());
  const reach = POINT_REACH_PX / screen.a;
  const { handles } = selection;
  const dots = handles.map(({ point }) => point);
  const handle = handles[nearestPoint(dots, at, reach) ?? -1];
  if (handle) {
    const items = transformItems(selection.current, handle.side);
    return new MoveGesture(parts, event, items, false);
  }
  const near = pointNear(parts, at, reach);
  if (near) return grabPoints(parts, event, near.path, [near.anchor], true);
  const path = selection.pathAt(event);
  if (!path) return new MarqueeGesture(parts, event);
  const shape = drawing.shapeOf(path);
  const { spot } = spotOnShape(at, shape, MARQUEE_TOLERANCE_PX / screen.a);
  const ends =
    'anchor' in spot ? [spot.anchor] : segmentEnds(shape)[spot.segment];
  assert('A spot is on one of the segments', ends);
  return grabPoints(parts, event, path, ends, false);
}

/**
 * @param parts - what gestures work with
 * @param parts.drawing - where to look
 * @param parts.selection - whose points come first
 * @param at - where to look, in drawing coordinates
 * @param reach - how far, in drawing units
 * @returns the nearest point there of a selected path, or else of any other
 *          a click can hit (see `canHit`), and the topmost of any
 *          equally near
 */
function pointNear(
  { drawing, selection }: Pick<GestureParts, 'drawing' | 'selection'>,
  at: Point,
  reach: number,
): { path: SVGPathElement; anchor: number } | undefined {
  const selected = new Set(selection.current.map(({ path }) => path));
  const others = drawing.paths.filter(
    (path) => !selected.has(path) && selection.canHit(path),
  );
  for (const paths of [[...selected], others]) {
    const points = paths.flatMap((path) =>
      allNodes(drawing.shapeOf(path)).map(({ point }, anchor) => ({
        ...point,
        path,
        anchor,
      })),
    );
    const found = points[nearestPoint(points, at, reach) ?? -1];
    if (found) return found;
  }
  return undefined;
}

/**
 * As the select tool grabs a path, for direct selection:  grabbing selected
 * points drags the whole selection, and others are selected alone first,
 * or added with Shift.  Groups don't matter, only points that go together
 * (see `withGlued`).  Alt doesn't copy, as only paths are copied.
 *
 * @param parts - what gestures work with
 * @param event - the `pointerdown`
 * @param path - the path grabbed
 * @param anchors - which of its points
 * @param toggles - whether Shift takes them out if they're selected, as it
 *                  does a point, but not a line, which isn't one thing
 * @returns the move it starts, if any
 */
function grabPoints(
  parts: GestureParts,
  event: PointerEvent,
  path: SVGPathElement,
  anchors: readonly number[],
  toggles: boolean,
): Gesture | undefined {
  const { drawing, selection, style } = parts;
  const shift = event.shiftKey;
  const points = withGlued(drawing.shapeOf(path), anchors);
  const selected = isSelected(selection.current, path, points);
  if (shift && selected && toggles) {
    selection.current = removePoints(selection.current, path, points);
    style.showStyleOf(selection.current);
    return undefined;
  }
  const grabbed: Selection[] = [{ ...selectPath(path), points }];
  if (!selected) {
    selection.current = shift ? addPoints(selection.current, grabbed) : grabbed;
  }
  style.showStyleOf(shift ? selection.current : grabbed);
  const items = transformItems(selection.current);
  return new MoveGesture(parts, event, items, false);
}
