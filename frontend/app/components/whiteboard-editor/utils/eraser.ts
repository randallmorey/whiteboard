import {
  dataOf,
  widthOf,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import {
  eraseShape,
  pathBounds,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import {
  applyMatrix,
  distanceToSegment,
  inflateRect,
  rectFromPoints,
  rectsIntersect,
  type AffineMatrix,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
import {
  formatShape,
  isPathData,
  parseShape,
  type Point,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';

/**
 * Screen px the eraser reaches from the pointer's path, so it feels the same
 * at any zoom.  Wider than a fine stroke's ink, so it's easy to hit,
 * but narrow enough to rub out part of a small sketch.
 */
export const ERASER_RADIUS_PX = 8;

/**
 * A path the eraser may reach:  its data as it was, byte for byte, for undo
 * and Escape, and its shape as erased so far, unrounded so each move's
 * rounding doesn't add up.  `width` is its stroke's, and `bounds` its shape's
 * (see `pathBounds`), both in drawing units, so a move can tell it's out of
 * reach without sampling it (see `eraseTo`).  The bounds follow the shape,
 * and are gone once it's erased whole.
 */
export interface EraseItem {
  path: SVGPathElement;
  original: string;
  shape: Shape;
  width: number;
  bounds: Rect | undefined;
  /**
   * Whether the drag has erased any of it.
   */
  erased: boolean;
}

/**
 * @param path - a drawn path
 * @returns it, for the eraser, nothing erased yet
 */
export function eraseItem(path: SVGPathElement): EraseItem {
  const original = dataOf(path);
  const shape = parseShape(original);
  return {
    path,
    original,
    shape,
    width: widthOf(path),
    bounds: pathBounds(shape),
    erased: false,
  };
}

/**
 * Sweeps the eraser over the paths from one point to the next, as `eraseTo`
 * describes, changing only the items, not the paths they're of.
 *
 * @param items - the paths it may reach
 * @param last - where it swept from, in drawing coordinates
 * @param point - where it sweeps to, in drawing coordinates
 * @param toScreen - from drawing coordinates to the screen's, whose scale
 *                   sets the eraser's reach
 * @param to - `point` on screen, if known exactly
 * @returns each item it changed, with its new data
 */
export function sweepEraser(
  items: readonly EraseItem[],
  last: Point,
  point: Point,
  toScreen: AffineMatrix,
  to: Point = applyMatrix(toScreen, point),
): { item: EraseItem; data: string }[] {
  const scale = toScreen.a;
  const from = applyMatrix(toScreen, last);
  // In drawing units, for the paths' bounds.
  const sweep = inflateRect(
    rectFromPoints(last, point),
    (ERASER_RADIUS_PX + 1) / scale,
  );
  const swept = rectFromPoints(from, to);
  const changed = [];
  for (const item of items) {
    const { bounds, width } = item;
    if (!bounds || !rectsIntersect(inflateRect(bounds, width / 2), sweep)) {
      continue;
    }
    const reach = ERASER_RADIUS_PX + (width * scale) / 2;
    const shape = eraseShape(
      item.shape,
      toScreen,
      (spot) => distanceToSegment(spot, from, to) <= reach,
      inflateRect(swept, reach + 1),
    );
    if (shape === item.shape) continue;
    const data = formatShape(shape);
    if (shape.length > 0 && !isPathData(data)) continue;
    item.shape = shape;
    item.bounds = shape.length > 0 ? pathBounds(shape) : undefined;
    item.erased = true;
    changed.push({ item, data });
  }
  return changed;
}

/**
 * Where the eraser's outline shows, and its radius, in drawing units.
 */
export interface EraserOutline {
  x: number;
  y: number;
  r: number;
}
