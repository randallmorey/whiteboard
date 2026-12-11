import {
  boundsOfPoints,
  distanceToSegment,
  rectsIntersect,
  segmentIntersectsRect,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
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

/**
 * Halvings a curve may take before it's taken as its chord.  A guard, as each
 * halving brings the handles about four times nearer the chord, so no curve
 * short of a hundred trillion tolerances across needs this many.
 */
const MAX_HALVINGS = 24;

/**
 * @param a - one point
 * @param b - another
 * @returns the point halfway between
 */
function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * De Casteljau's construction at `t = ½`, which is exact.
 *
 * @param start - the curve's start
 * @param controls - its handles
 * @param end - its end
 * @returns each half's start, handles and end
 */
function halveCubic(
  start: Point,
  controls: [Point, Point],
  end: Point,
): [Point, [Point, Point], Point][] {
  const [c1, c2] = controls;
  const a = midpoint(start, c1);
  const b = midpoint(c1, c2);
  const c = midpoint(c2, end);
  const ab = midpoint(a, b);
  const bc = midpoint(b, c);
  const middle = midpoint(ab, bc);
  return [
    [start, [a, ab], middle],
    [middle, [bc, c], end],
  ];
}

/**
 * A cubic lies within its start, handles and end, so it's rejected by their
 * bounds, and halved only where those meet the rectangle:  away from its
 * edges this takes a test or two, however long the curve.  A half whose
 * handles are within `tolerance` of its chord is tested as that chord,
 * as the curve then lies within `tolerance` of it.  Edges count as inside.
 *
 * @param start - the curve's start
 * @param controls - its handles
 * @param end - its end
 * @param rect - the rectangle
 * @param tolerance - how far off the curve the answer may be, above zero
 * @param halvings - how many times it's been halved already
 * @returns whether they share any point, to within `tolerance`
 */
export function cubicIntersectsRect(
  start: Point,
  controls: [Point, Point],
  end: Point,
  rect: Rect,
  tolerance: number,
  halvings = 0,
): boolean {
  if (!rectsIntersect(boundsOfPoints([start, ...controls, end]), rect)) {
    return false;
  }
  const flat = controls.every(
    (control) => distanceToSegment(control, start, end) <= tolerance,
  );
  if (flat || halvings >= MAX_HALVINGS) {
    return segmentIntersectsRect(start, end, rect);
  }
  return halveCubic(start, controls, end).some((half) =>
    cubicIntersectsRect(...half, rect, tolerance, halvings + 1),
  );
}

/**
 * Tests the shape itself, not its bounds, so a curve's inside doesn't count.
 * Lines are exact; curves are to within `tolerance`
 * (see `cubicIntersectsRect`).  A lone move counts, as it may be a dot.
 * Stroke width is left out, as with `pathBounds`.  Edges count as inside.
 *
 * @param shape - in the rectangle's coordinates
 * @param rect - the rectangle
 * @param tolerance - how far off a curve the answer may be, above zero
 * @returns whether they share any point
 */
export function shapeIntersectsRect(
  shape: Shape,
  rect: Rect,
  tolerance: number,
): boolean {
  // An anchor is a zero-length segment, which counts only inside.
  const anchorInside = allNodes(shape).some(({ point }) =>
    segmentIntersectsRect(point, point, rect),
  );
  return (
    anchorInside ||
    segments(shape).some(({ start, controls, end }) =>
      controls
        ? cubicIntersectsRect(start, controls, end, rect, tolerance)
        : segmentIntersectsRect(start, end, rect),
    )
  );
}
