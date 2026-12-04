import { boundsOfPoints, type Rect } from 'whiteboard-frontend/utils/geometry';
import {
  allNodes,
  segments,
  type Point,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';

/**
 * One coordinate of a cubic.
 *
 * @param t - from `0` to `1`
 * @param p0 - the start's coordinate
 * @param p1 - the first handle's
 * @param p2 - the second handle's
 * @param p3 - the end's
 * @returns the coordinate at `t`
 */
function bernstein(
  t: number,
  p0: number,
  p1: number,
  p2: number,
  p3: number,
): number {
  const u = 1 - t;
  return (
    u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3
  );
}

/**
 * Start, handles and end, along one axis.
 */
type CubicCoordinates = [number, number, number, number];

/**
 * The roots of the derivative, `a·t² + b·t + c`.
 *
 * @param p0 - the start's coordinate
 * @param p1 - the first handle's
 * @param p2 - the second handle's
 * @param p3 - the end's
 * @returns each root `t`, unclamped
 */
function turnsAt(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = 3 * (-p0 + 3 * p1 - 3 * p2 + p3);
  const b = 6 * (p0 - 2 * p1 + p2);
  const c = 3 * (p1 - p0);
  if (Math.abs(a) < 1e-9) {
    // Linear, or constant and so turning nowhere.
    return b === 0 ? [] : [-c / b];
  }
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return [];
  const root = Math.sqrt(discriminant);
  return [(-b + root) / (2 * a), (-b - root) / (2 * a)];
}

/**
 * With the ends, these are all a cubic's bounds need, however far its
 * handles reach.
 *
 * @param start - the curve's start
 * @param controls - its handles
 * @param end - its end
 * @returns where x or y turns back, strictly between the ends
 */
function cubicExtrema(
  start: Point,
  controls: [Point, Point],
  end: Point,
): Point[] {
  const [c1, c2] = controls;
  const xs: CubicCoordinates = [start.x, c1.x, c2.x, end.x];
  const ys: CubicCoordinates = [start.y, c1.y, c2.y, end.y];
  return [...turnsAt(...xs), ...turnsAt(...ys)]
    .filter((t) => t > 0 && t < 1)
    .map((t) => ({ x: bernstein(t, ...xs), y: bernstein(t, ...ys) }));
}

/**
 * Exact, not sampled.  A lone move counts, as it may be a dot.  Stroke width
 * is left out, as a selection's box frames the paths' shape.
 *
 * @param shape - with at least one anchor
 * @returns the bounds, in the path's coordinates
 */
export function pathBounds(shape: Shape): Rect {
  const points = allNodes(shape).map(({ point }) => point);
  for (const { start, controls, end } of segments(shape)) {
    if (controls) points.push(...cubicExtrema(start, controls, end));
  }
  return boundsOfPoints(points);
}
