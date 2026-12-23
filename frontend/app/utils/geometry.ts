import { assert } from '@ember/debug';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * Axis-aligned; width and height are never negative.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Normalized, so a drag in any direction gives the same rectangle.
 *
 * @param a - a corner
 * @param b - the opposite corner
 * @returns the rectangle
 */
export function rectFromPoints(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/**
 * Liang–Barsky clipping, which needs no special case for a zero-length
 * segment or one along an edge.  Edges count as inside.
 *
 * @param a - the segment's start
 * @param b - the segment's end
 * @param rect - the rectangle
 * @returns whether they share any point
 */
export function segmentIntersectsRect(a: Point, b: Point, rect: Rect): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  // Each edge as `p·t ≤ q`, which holds where `a + t(b − a)` is inside it.
  const edges: [p: number, q: number][] = [
    [-dx, a.x - rect.x],
    [dx, rect.x + rect.width - a.x],
    [-dy, a.y - rect.y],
    [dy, rect.y + rect.height - a.y],
  ];
  // The span of `t` inside every edge so far.
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of edges) {
    if (p === 0) {
      // Parallel: wholly inside this edge or wholly outside.
      if (q < 0) return false;
    } else if (p < 0) {
      // Entering: clip the start.
      t0 = Math.max(t0, q / p);
    } else {
      // Leaving: clip the end.
      t1 = Math.min(t1, q / p);
    }
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Edges count as inside, so rectangles that only touch, or one with no area,
 * still intersect.
 *
 * @param a - a rectangle
 * @param b - another
 * @returns whether they share any point
 */
export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    b.x <= a.x + a.width &&
    a.y <= b.y + b.height &&
    b.y <= a.y + a.height
  );
}

/**
 * Edges count as inside, so a marquee that just touches a point holds it.
 *
 * @param rect - the rectangle
 * @param point - the point
 * @returns whether the point is inside it, or on an edge
 */
export function rectContains(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

/**
 * For what's within a distance of a rectangle, as a box around it.
 *
 * @param rect - the rectangle
 * @param by - how far to grow it on every side
 * @returns the grown rectangle
 */
export function inflateRect(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + 2 * by,
    height: rect.height + 2 * by,
  };
}

/**
 * On the segment, not its line, so a point past an end is nearest that end,
 * and a zero-length segment (a closed stroke's chord) still works.
 *
 * @param point - the point
 * @param a - the segment's start
 * @param b - the segment's end
 * @returns how far along the segment its point nearest it is, from `0` to `1`
 */
export function nearestAlongSegment(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return 0;
  const t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared;
  return Math.min(1, Math.max(0, t));
}

/**
 * See `nearestAlongSegment`.
 *
 * @param point - the point
 * @param a - the segment's start
 * @param b - the segment's end
 * @returns the segment's point nearest it
 */
export function nearestOnSegment(point: Point, a: Point, b: Point): Point {
  const t = nearestAlongSegment(point, a, b);
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/**
 * Measures to the segment, not its line (see `nearestOnSegment`).
 *
 * @param point - the point
 * @param a - the segment's start
 * @param b - the segment's end
 * @returns the distance
 */
export function distanceToSegment(point: Point, a: Point, b: Point): number {
  const nearest = nearestOnSegment(point, a, b);
  return Math.hypot(point.x - nearest.x, point.y - nearest.y);
}

/**
 * The distance from a point to a polyline.  A lone point counts, as it
 * renders as a dot.
 *
 * @param point - the point
 * @param points - in order
 * @returns the distance, or `Infinity` for no points
 */
export function distanceToPolyline(
  point: Point,
  points: readonly Point[],
): number {
  // The first point pairs with itself, so a lone point counts.
  return points.reduce(
    (nearest, end, index) =>
      Math.min(
        nearest,
        distanceToSegment(point, points[index - 1] ?? end, end),
      ),
    Infinity,
  );
}

/**
 * Ties go to the last point, as it's drawn on top.
 *
 * @param points - the candidates
 * @param target - where to look
 * @param within - the farthest one may be, inclusive
 * @returns the nearest one's index, or `undefined` if none is within reach
 */
export function nearestPoint(
  points: readonly Point[],
  target: Point,
  within: number,
): number | undefined {
  let nearest: number | undefined;
  let reach = within;
  points.forEach((point, index) => {
    const distance = Math.hypot(point.x - target.x, point.y - target.y);
    if (distance <= reach) {
      reach = distance;
      nearest = index;
    }
  });
  return nearest;
}

/**
 * Unlike the middle of the bounds, it leans toward where most points are.
 *
 * @param points - at least one
 * @returns their mean
 */
export function centroid(points: readonly Point[]): Point {
  assert('A centroid needs at least one point', points.length > 0);
  const sum = points.reduce(
    (total, { x, y }) => ({ x: total.x + x, y: total.y + y }),
    { x: 0, y: 0 },
  );
  return { x: sum.x / points.length, y: sum.y / points.length };
}

/**
 * A 2D affine matrix (`x' = a·x + c·y + e`, `y' = b·x + d·y + f`), named as
 * in `DOMMatrix` so one can be passed in without this module needing the DOM.
 */
export interface AffineMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/**
 * @param matrix - the matrix
 * @param point - the point
 * @returns the mapped point
 */
export function applyMatrix(matrix: AffineMatrix, point: Point): Point {
  const { a, b, c, d, e, f } = matrix;
  return { x: a * point.x + c * point.y + e, y: b * point.x + d * point.y + f };
}

/**
 * Maps by `n` first, then `m`, like `DOMMatrix.multiply`.
 *
 * @param m - applied second
 * @param n - applied first
 * @returns `m·n`
 */
export function multiplyMatrices(
  m: AffineMatrix,
  n: AffineMatrix,
): AffineMatrix {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

/**
 * @param dx - the offset along x
 * @param dy - the offset along y
 * @returns the matrix
 */
export function translation(dx: number, dy: number): AffineMatrix {
  return { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy };
}

/**
 * Positive angles turn clockwise, as SVG's y axis points down.
 *
 * @param center - the fixed point
 * @param radians - the turn
 * @returns the matrix
 */
export function rotationAbout(center: Point, radians: number): AffineMatrix {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    a: cos,
    b: sin,
    c: -sin,
    d: cos,
    e: center.x - cos * center.x + sin * center.y,
    f: center.y - sin * center.x - cos * center.y,
  };
}

/**
 * Scales along axes turned by `angle`, so a rotated bounding box scales along
 * its own sides.  A negative factor mirrors.
 *
 * @param origin - the fixed point
 * @param angle - the axes' turn, in radians
 * @param kx - the factor along the turned x axis
 * @param ky - the factor along the turned y axis
 * @returns the matrix
 */
export function scalingAbout(
  origin: Point,
  angle: number,
  kx: number,
  ky: number,
): AffineMatrix {
  const zero = { x: 0, y: 0 };
  const { a, b, c, d } = multiplyMatrices(
    rotationAbout(zero, angle),
    multiplyMatrices(
      { a: kx, b: 0, c: 0, d: ky, e: 0, f: 0 },
      rotationAbout(zero, -angle),
    ),
  );
  // Offset so `origin` stays put.
  return {
    a,
    b,
    c,
    d,
    e: origin.x - (a * origin.x + c * origin.y),
    f: origin.y - (b * origin.x + d * origin.y),
  };
}

/**
 * Drawing units a chord must span for `similarityBetween`:  a hundredth,
 * as path data keeps no finer, so a shorter one says nothing of its direction.
 */
export const MIN_CHORD = 0.01;

/**
 * The turn, uniform scale and shift that take one chord to another, found as
 * the ratio of the two as complex numbers.  It never mirrors.
 * Where the first chord is mapped by a matrix that only moves, turns and
 * scales uniformly, this is that matrix.
 *
 * @param a0 - the first chord's start
 * @param a1 - its end
 * @param b0 - where its start goes
 * @param b1 - where its end goes
 * @returns the matrix, or `undefined` if the first chord is shorter than
 *          `MIN_CHORD`, so it has no direction to turn
 */
export function similarityBetween(
  a0: Point,
  a1: Point,
  b0: Point,
  b1: Point,
): AffineMatrix | undefined {
  const ax = a1.x - a0.x;
  const ay = a1.y - a0.y;
  const lengthSquared = ax * ax + ay * ay;
  if (Math.sqrt(lengthSquared) < MIN_CHORD) return undefined;
  const bx = b1.x - b0.x;
  const by = b1.y - b0.y;
  // (bx + i·by) / (ax + i·ay), as p + i·q.
  const p = (bx * ax + by * ay) / lengthSquared;
  const q = (by * ax - bx * ay) / lengthSquared;
  return {
    a: p,
    b: q,
    c: -q,
    d: p,
    e: b0.x - (p * a0.x - q * a0.y),
    f: b0.y - (q * a0.x + p * a0.y),
  };
}

/**
 * For a similarity, its turn; for any other matrix, how far it
 * turns the x axis.
 *
 * @param matrix - the matrix
 * @returns the angle, in radians, clockwise on screen (see `rotationAbout`)
 */
export function angleOf(matrix: AffineMatrix): number {
  return Math.atan2(matrix.b, matrix.a);
}

/**
 * @param points - at least one
 * @returns their axis-aligned bounds
 */
export function boundsOfPoints(points: readonly Point[]): Rect {
  assert('Bounds need at least one point', points.length > 0);
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/**
 * @param rects - at least one
 * @returns the smallest rectangle holding them all
 */
export function unionRects(rects: readonly Rect[]): Rect {
  assert('A union needs at least one rectangle', rects.length > 0);
  return boundsOfPoints(
    rects.flatMap(({ x, y, width, height }) => [
      { x, y },
      { x: x + width, y: y + height },
    ]),
  );
}

/**
 * @param flat - points as `[x1, y1, x2, y2, …]`, as presence sends them
 * @returns them as points; a last lone number is no point
 */
export function pointsOf(flat: readonly number[]): Point[] {
  const points: Point[] = [];
  let x: number | undefined;
  for (const value of flat) {
    if (x === undefined) {
      x = value;
    } else {
      points.push({ x, y: value });
      x = undefined;
    }
  }
  return points;
}
