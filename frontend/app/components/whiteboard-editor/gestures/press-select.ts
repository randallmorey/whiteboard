import { assert } from '@ember/debug';
import {
  RotateGesture,
  ScaleGesture,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/box';
import MarqueeGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/marquee';
import MoveGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/move';
import {
  cursorAngle,
  type BoxHit,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/bounding-box';
import { selectPath } from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import { transformItems } from 'whiteboard-frontend/components/whiteboard-editor/utils/transform';
import type CanvasCursor from 'whiteboard-frontend/components/whiteboard-editor/canvas-cursor';
import type {
  Gesture,
  GestureParts,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import type { CornerCursor } from 'whiteboard-frontend/components/whiteboard-editor/utils/cursors';

/**
 * The select tool's press.  In order:  the box's handles and rotate zones
 * (see `boxHitAt`), even over a path, as they're only there to be pressed;
 * then a selected path; then the inside of the box, where a drag moves
 * the selection (see `grabInside`); then another path; then empty canvas,
 * which starts a marquee.  With Shift, which builds on the selection,
 * the inside of the box is like anywhere else.
 *
 * @param parts - what gestures work with
 * @param event - the `pointerdown`
 * @param cursor - shows the cursor of a move, scale or rotate,
 *                 from the press on
 * @returns the gesture it starts, if any
 */
export function pressSelect(
  parts: GestureParts,
  event: PointerEvent,
  cursor: Pick<CanvasCursor, 'grab' | 'turn'>,
): Gesture | undefined {
  const { selection } = parts;
  const hit = selection.boxHitAt(event);
  if (hit) return grabBox(parts, event, hit, cursor.turn);
  const path = selection.pathAt(event);
  const selected = selection.current.some((other) => other.path === path);
  if (!event.shiftKey && !selected && selection.isInBox(event)) {
    cursor.grab();
    return grabInside(parts, event, path);
  }
  if (!path) return new MarqueeGesture(parts, event);
  const move = grabPath(parts, event, path);
  if (move) cursor.grab();
  return move;
}

/**
 * @param parts - what gestures work with
 * @param event - the `pointerdown`
 * @param hit - what the press does, at which corner
 * @param onTurn - turns the cursor
 * @returns the scale or rotate it starts
 */
function grabBox(
  parts: GestureParts,
  event: PointerEvent,
  hit: BoxHit,
  onTurn: (cursor: CornerCursor) => void,
): Gesture {
  const { box } = parts.selection;
  assert('A transform starts from the bounding box', box);
  const { corner, kind } = hit;
  const pressed = { box, corner, onTurn };
  onTurn({ kind, angle: cursorAngle(box, corner) });
  return kind === 'scale'
    ? new ScaleGesture(parts, event, pressed)
    : new RotateGesture(parts, event, pressed);
}

/**
 * Pressing inside the box, but not on a selected path, drags the whole
 * selection, leaving the style shown.  Only a click acts on what's under it,
 * once it's lifted, as a drag may yet start:  another path is selected alone,
 * with the rest of its item (see `wholeItems`), and empty canvas deselects.
 *
 * @param parts - what gestures work with
 * @param event - the `pointerdown`
 * @param path - the unselected path under it, if any
 * @returns the move it starts
 */
function grabInside(
  parts: GestureParts,
  event: PointerEvent,
  path: SVGPathElement | undefined,
): Gesture {
  const { selection, style } = parts;
  const items = transformItems(selection.current);
  return new MoveGesture(parts, event, items, event.altKey, () => {
    selection.current = path
      ? selection.wholeItems([path]).map(selectPath)
      : [];
    style.showStyleOf(selection.current);
  });
}

/**
 * Grabbing a selected path drags the whole selection; another is selected
 * alone first, with the rest of its item (see `wholeItems`).  Shift adds it
 * instead, so a Shift-drag adds and moves in one go.  If it's selected,
 * Shift removes it, with its item, and the drag does nothing, as moving
 * what's left would surprise.  After a Shift, the selects show the whole
 * selection's style, as that's what they'd restyle.
 *
 * @param parts - what gestures work with
 * @param event - the `pointerdown`
 * @param path - the path grabbed
 * @returns the move it starts, if any
 */
function grabPath(
  parts: GestureParts,
  event: PointerEvent,
  path: SVGPathElement,
): Gesture | undefined {
  const { selection, style } = parts;
  const shift = event.shiftKey;
  const selected = selection.current.some((other) => other.path === path);
  const item = new Set(selection.wholeItems([path]));
  const others = selection.current.filter((other) => !item.has(other.path));
  if (shift && selected) {
    selection.current = others;
    style.showStyleOf(selection.current);
    return undefined;
  }
  const grabbed = [...item].map(selectPath);
  if (!selected) {
    selection.current = shift ? [...others, ...grabbed] : grabbed;
  }
  style.showStyleOf(shift ? selection.current : grabbed);
  const items = transformItems(selection.current);
  return new MoveGesture(parts, event, items, event.altKey);
}
