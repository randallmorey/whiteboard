import {
  applyMatrix,
  rotationAbout,
  scalingAbout,
  type AffineMatrix,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * Screen px.  Matches `ANCHOR_HIT_PX`, as both markers are 7px squares,
 * and is measured as a square (the larger offset along the box's sides) so
 * the whole marker grabs.
 */
export const BOX_HANDLE_HIT_PX = 6;

/**
 * Screen px past a handle's hit area that still rotate:  easy to find,
 * without crowding what's near the box.
 */
export const ROTATE_ZONE_PX = 16;

/**
 * Screen px.  Below this, a box's longer side is so short that its handles
 * would cover a short stroke whole, so the paths win instead, to stay movable.
 */
export const SMALL_BOX_PX = 24;

/**
 * Screen px.  A side scaled to nothing could never be scaled back.
 * One already shorter isn't scaled, as how much it's meant to grow is unknown.
 */
export const MIN_SCALE_PX = 1;

/**
 * Screen px.  Nearer the center, a pixel of jitter would swing the box
 * right round.
 */
export const ROTATE_CENTER_PX = 1;

/**
 * A bounding box turned with its paths.  `angle` is in radians,
 * clockwise (SVG's y points down); the rest is in drawing units, with sides
 * along the box's own axes.
 */
export interface OrientedBox {
  center: Point;
  width: number;
  height: number;
  angle: number;
}

/**
 * In the box's own frame:  top left, top right, bottom right, bottom left,
 * so the opposite is two on.
 */
export type Corner = 0 | 1 | 2 | 3;

/**
 * In `Corner` order.
 */
export const CORNERS: readonly Corner[] = [0, 1, 2, 3];

/**
 * Each corner's direction from the center along the box's axes:  `-1` toward
 * top or left, `1` toward bottom or right.
 */
export const CORNER_SIGNS: Readonly<Record<Corner, Point>> = {
  0: { x: -1, y: -1 },
  1: { x: 1, y: -1 },
  2: { x: 1, y: 1 },
  3: { x: -1, y: 1 },
};

/**
 * Scale from a corner's handle, or rotate from just outside it.
 */
export interface BoxHit {
  kind: 'scale' | 'rotate';
  corner: Corner;
}

/**
 * The one a scale from `corner` holds still.
 *
 * @param corner - the corner
 * @returns its opposite
 */
export function oppositeCorner(corner: Corner): Corner {
  return ((corner + 2) % 4) as Corner;
}

/**
 * @param rect - in the frame turned by `angle`
 * @param angle - the frame's turn, in radians
 * @returns the box, in drawing coordinates
 */
export function orientedBounds(rect: Rect, angle: number): OrientedBox {
  const center = applyMatrix(rotationAbout({ x: 0, y: 0 }, angle), {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  });
  return { center, width: rect.width, height: rect.height, angle };
}

/**
 * @param box - the box
 * @returns its corners in drawing coordinates, in `Corner` order
 */
export function boxCorners(box: OrientedBox): [Point, Point, Point, Point] {
  const { center, width, height, angle } = box;
  const turn = rotationAbout(center, angle);
  /**
   * @param corner - the corner
   * @returns where it is on the drawing
   */
  const at = (corner: Corner): Point => {
    const { x, y } = CORNER_SIGNS[corner];
    return applyMatrix(turn, {
      x: center.x + (x * width) / 2,
      y: center.y + (y * height) / 2,
    });
  };
  return [at(0), at(1), at(2), at(3)];
}

/**
 * Radians.  Wide enough to absorb rounding (e.g. of a Shift-snapped turn),
 * and far narrower than a visible turn.
 */
export const STRAIGHT_TOLERANCE = 1e-6;

/**
 * @param angle - in radians
 * @returns whether it's a whole number of quarter turns,
 *          within `STRAIGHT_TOLERANCE`
 */
export function isStraight(angle: number): boolean {
  const quarter = Math.PI / 2;
  const turns = angle / quarter;
  return Math.abs(turns - Math.round(turns)) * quarter <= STRAIGHT_TOLERANCE;
}

/**
 * Along the corner's diagonal, except on a straight box, where it's 45° into
 * the corner's screen quadrant, the only way system resize cursors point.
 * A mirroring scale flips the corner to the other side,
 * and the cursor follows.
 *
 * @param box - the box, before any scale
 * @param corner - the corner
 * @param kx - the width's current scale factor, if scaling
 * @param ky - the height's current scale factor, if scaling
 * @returns the angle, in radians, clockwise from +x
 */
export function cursorAngle(
  box: OrientedBox,
  corner: Corner,
  kx = 1,
  ky = 1,
): number {
  const signs = CORNER_SIGNS[corner];
  const x = kx < 0 ? -signs.x : signs.x;
  const y = ky < 0 ? -signs.y : signs.y;
  if (isStraight(box.angle)) {
    const quarter = Math.PI / 2;
    return Math.round(box.angle / quarter) * quarter + Math.atan2(y, x);
  }
  return (
    box.angle +
    Math.atan2(y * box.height * Math.abs(ky), x * box.width * Math.abs(kx))
  );
}

/**
 * @param box - the box
 * @param point - in drawing coordinates
 * @returns whether it's within the box's outline, turned as the box is
 */
export function boxContains(box: OrientedBox, point: Point): boolean {
  const { center, width, height, angle } = box;
  const local = applyMatrix(rotationAbout(center, -angle), point);
  return (
    Math.abs(local.x - center.x) <= width / 2 &&
    Math.abs(local.y - center.y) <= height / 2
  );
}

/**
 * Measured in screen px along the box's own axes, so it's the same at any
 * zoom or turn.  The rotate band is outside the box only.  A handle beats
 * a band, so a small box's handles stay grabbable; otherwise the nearest
 * corner wins.
 *
 * @param box - the box
 * @param point - in drawing coordinates
 * @param pxPerUnit - screen px per drawing unit
 * @returns the hit, or `undefined` for a miss
 */
export function hitBox(
  box: OrientedBox,
  point: Point,
  pxPerUnit: number,
): BoxHit | undefined {
  const { center, width, height, angle } = box;
  const local = applyMatrix(rotationAbout(center, -angle), point);
  const u = (local.x - center.x) * pxPerUnit;
  const v = (local.y - center.y) * pxPerUnit;
  const halfWidth = (width / 2) * pxPerUnit;
  const halfHeight = (height / 2) * pxPerUnit;
  let best: (BoxHit & { distance: number }) | undefined;
  for (const corner of CORNERS) {
    const signs = CORNER_SIGNS[corner];
    // How far past the corner the point is, outward along each side.
    const a = signs.x * u - halfWidth;
    const b = signs.y * v - halfHeight;
    const reach = Math.max(Math.abs(a), Math.abs(b));
    let kind: BoxHit['kind'] | undefined;
    if (reach <= BOX_HANDLE_HIT_PX) kind = 'scale';
    else if (reach <= BOX_HANDLE_HIT_PX + ROTATE_ZONE_PX && (a > 0 || b > 0)) {
      kind = 'rotate';
    }
    if (!kind) continue;
    const distance = Math.hypot(a, b);
    const better =
      !best ||
      (kind === 'scale' && best.kind === 'rotate') ||
      (kind === best.kind && distance < best.distance);
    if (better) best = { kind, corner, distance };
  }
  return best && { kind: best.kind, corner: best.corner };
}

/**
 * @param box - the box
 * @param pxPerUnit - screen px per drawing unit
 * @returns whether its longer side is under `SMALL_BOX_PX` on screen
 */
export function isSmallBox(box: OrientedBox, pxPerUnit: number): boolean {
  return Math.max(box.width, box.height) * pxPerUnit < SMALL_BOX_PX;
}

/**
 * Keeps a side from shrinking under `minExtent`, mirroring through instead of
 * collapsing (0 counts as growing).  A side already shorter isn't scaled.
 *
 * @param factor - what the pointer asks for
 * @param extent - the side's length
 * @param minExtent - the shortest it may become
 * @returns the factor to use
 */
function clampFactor(
  factor: number,
  extent: number,
  minExtent: number,
): number {
  if (extent < minExtent) return 1;
  const sign = factor < 0 ? -1 : 1;
  return sign * Math.max(Math.abs(factor), minExtent / extent);
}

/**
 * The corner follows the drag's offset, not the pointer, so the box doesn't
 * jump by however far from the corner it was grabbed.  Proportional scaling
 * projects onto the diagonal; `free` (Shift) scales each side alone.
 * Past the opposite corner, the box mirrors.
 *
 * @param box - the box at drag start
 * @param corner - the corner dragged
 * @param delta - the pointer's movement since, in drawing units
 * @param free - whether the sides scale independently
 * @param minExtent - the shortest side allowed (see `MIN_SCALE_PX`),
 *                    in drawing units
 * @returns the factors along the box's width and height
 */
export function scaleFactors(
  box: OrientedBox,
  corner: Corner,
  delta: Point,
  free: boolean,
  minExtent: number,
): { kx: number; ky: number } {
  const { width, height, angle } = box;
  const signs = CORNER_SIGNS[corner];
  const offset = applyMatrix(rotationAbout({ x: 0, y: 0 }, -angle), delta);
  // The corner, relative to its opposite, before and after.
  const hx = signs.x * width;
  const hy = signs.y * height;
  const qx = hx + offset.x;
  const qy = hy + offset.y;
  if (free) {
    // A side too short to scale, even one of no length, gets 1 before its ratio
    // is used.
    return {
      kx: clampFactor(qx / hx, width, minExtent),
      ky: clampFactor(qy / hy, height, minExtent),
    };
  }
  const k = clampFactor(
    (qx * hx + qy * hy) / (hx * hx + hy * hy),
    Math.max(width, height),
    minExtent,
  );
  return { kx: k, ky: k };
}

/**
 * Scales from the corner opposite `corner`, along the box's own sides.
 *
 * @param box - the box
 * @param corner - the corner dragged
 * @param kx - the factor along its width
 * @param ky - the factor along its height
 * @returns the matrix, in drawing coordinates
 */
export function scaleMatrix(
  box: OrientedBox,
  corner: Corner,
  kx: number,
  ky: number,
): AffineMatrix {
  const origin = boxCorners(box)[oppositeCorner(corner)];
  return scalingAbout(origin, box.angle, kx, ky);
}

/**
 * Into `(-π, π]`, so a box turned round and round keeps a small angle.
 *
 * @param radians - the angle
 * @returns the same direction, wrapped
 */
export function normalizeAngle(radians: number): number {
  const turn = 2 * Math.PI;
  return radians - turn * Math.ceil((radians - Math.PI) / turn);
}

/**
 * @param center - the pivot
 * @param from - where the drag started
 * @param to - where the pointer is
 * @param within - how near the center counts as on it (see `ROTATE_CENTER_PX`)
 * @returns the turn, in radians, clockwise; `undefined` on the center,
 *          which has no direction
 */
export function rotationBetween(
  center: Point,
  from: Point,
  to: Point,
  within = 0,
): number | undefined {
  const dx = to.x - center.x;
  const dy = to.y - center.y;
  if (Math.hypot(dx, dy) <= within) return undefined;
  return Math.atan2(dy, dx) - Math.atan2(from.y - center.y, from.x - center.x);
}

/**
 * 45°, so Shift can stand a box straight, on its corner, or exactly back.
 */
export const SNAP_ANGLE = Math.PI / 4;

/**
 * @param radians - the turn
 * @returns it rounded to a multiple of `SNAP_ANGLE`
 */
export function snapAngle(radians: number): number {
  return Math.round(radians / SNAP_ANGLE) * SNAP_ANGLE;
}
