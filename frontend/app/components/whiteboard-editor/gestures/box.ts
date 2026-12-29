import TransformGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/transform';
import {
  MIN_SCALE_PX,
  ROTATE_CENTER_PX,
  cursorAngle,
  normalizeAngle,
  rotationBetween,
  scaleFactors,
  scaleMatrix,
  snapAngle,
  type Corner,
  type OrientedBox,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/bounding-box';
import {
  toDrawing,
  type ScreenPoint,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import { transformItems } from 'whiteboard-frontend/components/whiteboard-editor/utils/transform';
import { rotationAbout } from 'whiteboard-frontend/utils/geometry';
import type { GestureParts } from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import type { CornerCursor } from 'whiteboard-frontend/components/whiteboard-editor/utils/cursors';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * How a scale or rotate starts.
 */
export interface BoxPress {
  /**
   * The bounding box as it started.
   */
  box: OrientedBox;
  /**
   * The corner pressed.
   */
  corner: Corner;
  /**
   * Turns the cursor as the corner does.
   */
  onTurn: (cursor: CornerCursor) => void;
}

/**
 * A scale or rotate by the bounding box, which changes nothing until
 * the press becomes a drag, so a click there does nothing.  Shift is read
 * on each move.
 */
abstract class BoxGesture extends TransformGesture {
  /**
   * See the constructor.
   */
  protected readonly pressed: BoxPress;

  /**
   * The press, in drawing coordinates.
   */
  protected readonly from: Point;

  /**
   * The pointer's last screen position, so pressing or releasing Shift
   * applies at once, without a move.
   */
  private last: ScreenPoint;

  /**
   * @param parts - what it works with
   * @param event - the `pointerdown`
   * @param pressed - how it starts
   */
  constructor(parts: GestureParts, event: PointerEvent, pressed: BoxPress) {
    super(parts, event, transformItems(parts.selection.current));
    this.pressed = pressed;
    this.from = parts.drawing.pointAt(event);
    this.last = { clientX: event.clientX, clientY: event.clientY };
  }

  /**
   * @returns the box's angle as it started
   */
  protected override get startAngle(): number {
    return this.pressed.box.angle;
  }

  /**
   * @param event - the `pointermove`
   */
  move(event: PointerEvent): void {
    this.last = { clientX: event.clientX, clientY: event.clientY };
    this.dragTo(this.last, event.shiftKey);
  }

  /**
   * So pressing or releasing Shift mid-drag shows at once,
   * without a pointer move.
   *
   * @param shift - whether it's held
   */
  reapplyShift(shift: boolean): void {
    this.dragTo(this.last, shift);
  }

  /**
   * As any transform's, and the box goes back to its angle.
   */
  override cancel(): void {
    super.cancel();
    this.parts.selection.boxAngle = this.startAngle;
  }

  /**
   * @param at - the pointer
   * @param shift - whether Shift is held
   */
  protected abstract dragTo(at: ScreenPoint, shift: boolean): void;
}

/**
 * A scale from the opposite corner, freely with Shift, mirroring past it.
 */
export class ScaleGesture extends BoxGesture {
  /**
   * The cursor follows the corner's diagonal, which a free scale changes and
   * a mirror flips.
   *
   * @param at - the pointer
   * @param free - whether the sides scale independently (Shift)
   */
  protected dragTo(at: ScreenPoint, free: boolean): void {
    const { from } = this;
    const { box, corner, onTurn } = this.pressed;
    const screen = this.parts.drawing.screen();
    const point = toDrawing(at, screen.inverse());
    const { kx, ky } = scaleFactors(
      box,
      corner,
      { x: point.x - from.x, y: point.y - from.y },
      free,
      MIN_SCALE_PX / screen.a,
    );
    this.apply(scaleMatrix(box, corner, kx, ky));
    onTurn({ kind: 'scale', angle: cursorAngle(box, corner, kx, ky) });
  }
}

/**
 * A rotate about the box's center, the box turning too (see `boxAngle`).
 */
export class RotateGesture extends BoxGesture {
  /**
   * The unsnapped turn so far, kept for when the pointer is right on
   * the center, where it has no direction.
   */
  private theta = 0;

  /**
   * On the center the pointer has no direction, so the turn holds.
   *
   * @param at - the pointer
   * @param snap - whether to round the turn to 45° steps from the start
   *               (Shift; see `snapAngle`)
   */
  protected dragTo(at: ScreenPoint, snap: boolean): void {
    const { box, corner, onTurn } = this.pressed;
    const { drawing, selection } = this.parts;
    const screen = drawing.screen();
    const point = toDrawing(at, screen.inverse());
    this.theta =
      rotationBetween(
        box.center,
        this.from,
        point,
        ROTATE_CENTER_PX / screen.a,
      ) ?? this.theta;
    const theta = snap ? snapAngle(this.theta) : this.theta;
    this.apply(rotationAbout(box.center, theta));
    selection.boxAngle = normalizeAngle(box.angle + theta);
    onTurn({
      kind: 'rotate',
      angle: cursorAngle({ ...box, angle: box.angle + theta }, corner),
    });
  }

  /**
   * A turn back to the start undoes the pointer's drift, too.
   *
   * @param moved - whether its paths ended up elsewhere
   */
  protected override settle(moved: boolean): void {
    if (!moved) this.parts.selection.boxAngle = this.startAngle;
  }
}
