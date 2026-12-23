import { assert } from '@ember/debug';
import {
  applyMatrix,
  boundsOfPoints,
  distanceToSegment,
  nearestAlongSegment,
  nearestOnSegment,
  rectsIntersect,
  segmentIntersectsRect,
  type AffineMatrix,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
import {
  allNodes,
  eraseSpans,
  segments,
  type Point,
  type Segment,
  type Shape,
  type Span,
  type Subpath,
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

/**
 * A point on a shape, and how far it is from where it was looked for from.
 */
export interface Nearest {
  point: Point;
  distance: number;
}

/**
 * @param point - where it's looked for from
 * @param candidate - a point
 * @returns the candidate, and how far it is
 */
function measured(point: Point, candidate: Point): Nearest {
  return {
    point: candidate,
    distance: Math.hypot(point.x - candidate.x, point.y - candidate.y),
  };
}

/**
 * Halves a cubic as `cubicIntersectsRect` does, but toward a point:  a half
 * whose start, handles and end are all farther than the nearest yet can't
 * hold anything nearer, so it's dropped, and the nearer half is looked at
 * first, so the other is mostly dropped.  A half within `tolerance` of its
 * chord is measured as that chord.
 *
 * @param point - where it's looked for from
 * @param start - the curve's start
 * @param controls - its handles
 * @param end - its end
 * @param best - the nearest yet
 * @param tolerance - how far off the curve the answer may be, above zero
 * @param halvings - how many times it's been halved already
 * @returns the nearer of `best` and the curve's nearest point
 */
function nearestOnCubic(
  point: Point,
  start: Point,
  controls: [Point, Point],
  end: Point,
  best: Nearest,
  tolerance: number,
  halvings = 0,
): Nearest {
  const hull = boundsOfPoints([start, ...controls, end]);
  const dx = Math.max(hull.x - point.x, 0, point.x - hull.x - hull.width);
  const dy = Math.max(hull.y - point.y, 0, point.y - hull.y - hull.height);
  if (Math.hypot(dx, dy) >= best.distance) return best;
  const flat = controls.every(
    (control) => distanceToSegment(control, start, end) <= tolerance,
  );
  if (flat || halvings >= MAX_HALVINGS) {
    const found = measured(point, nearestOnSegment(point, start, end));
    return found.distance < best.distance ? found : best;
  }
  const halves = halveCubic(start, controls, end);
  /**
   * @param half - one half, as `halveCubic` gives it
   * @returns how far its middle is, to look at the nearer half first
   */
  const away = (half: (typeof halves)[number]) =>
    measured(point, midpoint(half[0], half[2])).distance;
  halves.sort((a, b) => away(a) - away(b));
  return halves.reduce(
    (nearest, half) =>
      nearestOnCubic(point, ...half, nearest, tolerance, halvings + 1),
    best,
  );
}

/**
 * A place on a shape, which stays on it as the shape's points move:  one of
 * its anchors, by index (see `Shape`), or somewhere along one of its segments
 * (see `segments`), at `t`, from `0` to `1`.
 */
export type Spot = { anchor: number } | { segment: number; t: number };

/**
 * An anchor wins a tie, so it's found exactly.
 *
 * @param point - where it's looked for from, in the shape's coordinates
 * @param shape - with at least one anchor
 * @param tolerance - how far off a curve the answer may be, above zero
 * @returns the nearest point, and the anchor or the segment it's on, by index
 */
function findNearest(
  point: Point,
  shape: Shape,
  tolerance: number,
): { nearest: Nearest; on: { anchor: number } | { segment: number } } {
  const anchors = allNodes(shape).map((node) => measured(point, node.point));
  const [first] = anchors;
  assert('A shape has an anchor', first);
  let nearest = first;
  let on: { anchor: number } | { segment: number } = { anchor: 0 };
  anchors.forEach((found, anchor) => {
    if (found.distance >= nearest.distance) return;
    nearest = found;
    on = { anchor };
  });
  segments(shape).forEach(({ start, controls, end }, segment) => {
    const found = controls
      ? nearestOnCubic(point, start, controls, end, nearest, tolerance)
      : measured(point, nearestOnSegment(point, start, end));
    if (found.distance >= nearest.distance) return;
    nearest = found;
    on = { segment };
  });
  return { nearest, on };
}

/**
 * The shape's point nearest a point, on its line, not its ink, so stroke
 * width is left out, as with `pathBounds`, and its inside doesn't count.
 * Lines are exact; curves are to within `tolerance` (see `nearestOnCubic`).
 * Every anchor counts, so a lone move, which may be a dot, does too.
 *
 * @param point - where it's looked for from, in the shape's coordinates
 * @param shape - with at least one anchor
 * @param tolerance - how far off a curve the answer may be, above zero
 * @returns the nearest point, and how far it is
 */
export function nearestOnShape(
  point: Point,
  shape: Shape,
  tolerance: number,
): Nearest {
  return findNearest(point, shape, tolerance).nearest;
}

/**
 * See `nearestOnShape`.
 *
 * @param point - where it's measured from, in the shape's coordinates
 * @param shape - with at least one anchor
 * @param tolerance - how far off a curve the answer may be, above zero
 * @returns how far the shape's line is from it
 */
export function distanceToShape(
  point: Point,
  shape: Shape,
  tolerance: number,
): number {
  return nearestOnShape(point, shape, tolerance).distance;
}

/**
 * Screen px between the samples the eraser tests a segment at.  Its region is
 * far wider, so it can only miss a stroke grazing its edge.
 */
export const ERASE_SAMPLE_PX = 2;

/**
 * Halvings that place each cut between two samples:  16 take a 2px gap to
 * well under a hundredth of a pixel, so cuts are smooth, not stair-stepped.
 */
const ERASE_REFINE_STEPS = 16;

/**
 * Pieces shorter on screen than this, in px, are dropped when erasing,
 * as they'd be specks no one meant to keep.
 */
export const ERASE_REMNANT_PX = 1;

/**
 * Points a curve is measured by (see `screenLength`).  Only for telling
 * a speck from a stroke, so coarse is enough.
 */
const LENGTH_SAMPLES = 16;

/**
 * Along a line, `t` is linear, as `splitSegment` takes it.
 *
 * @param segment - the segment
 * @param t - from `0` to `1`
 * @returns the point at `t`
 */
export function pointOnSegment(segment: Segment, t: number): Point {
  const { start, end, controls } = segment;
  if (!controls) {
    return {
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t,
    };
  }
  const [c1, c2] = controls;
  return {
    x: bernstein(t, start.x, c1.x, c2.x, end.x),
    y: bernstein(t, start.y, c1.y, c2.y, end.y),
  };
}

/**
 * Points a curve is first looked along at, for one's place on it
 * (see `alongSegment`):  enough to tell a curve's bends apart.
 */
const SPOT_SAMPLES = 64;

/**
 * Halvings of the step between those points, which place it far finer than
 * path data is kept.
 */
const SPOT_REFINE_STEPS = 16;

/**
 * @param segment - the segment
 * @param point - a point on it, or as good as
 * @returns where along it that is, in `t` (see `pointOnSegment`)
 */
function alongSegment(segment: Segment, point: Point): number {
  const { start, end, controls } = segment;
  if (!controls) return nearestAlongSegment(point, start, end);
  /**
   * @param t - along the segment
   * @returns how far the point there is
   */
  const away = (t: number) =>
    measured(point, pointOnSegment(segment, t)).distance;
  let step = 1 / SPOT_SAMPLES;
  let best = 0;
  /**
   * @param t - along the segment, if it's nearer
   */
  const consider = (t: number) => {
    if (away(t) < away(best)) best = t;
  };
  for (let index = 1; index <= SPOT_SAMPLES; index++) consider(index * step);
  for (let halving = 0; halving < SPOT_REFINE_STEPS; halving++) {
    step /= 2;
    const at = best;
    consider(Math.max(0, at - step));
    consider(Math.min(1, at + step));
  }
  return best;
}

/**
 * Finds the same point as `nearestOnShape`, as a place on the shape, so where
 * it goes as the shape's points move can be told (see `pointAt`).
 *
 * @param point - where it's looked for from, in the shape's coordinates
 * @param shape - with at least one anchor
 * @param tolerance - how far off a curve the answer may be, above zero
 * @returns the nearest place, and how far it is
 */
export function spotOnShape(
  point: Point,
  shape: Shape,
  tolerance: number,
): { spot: Spot; distance: number } {
  const { nearest, on } = findNearest(point, shape, tolerance);
  const { distance } = nearest;
  if ('anchor' in on) return { spot: on, distance };
  const segment = segments(shape)[on.segment];
  assert('The nearest segment is one of the shape’s', segment);
  return { spot: { ...on, t: alongSegment(segment, nearest.point) }, distance };
}

/**
 * @param shape - a shape
 * @param spot - a place on it, or on it before its points moved
 * @returns the point there
 */
export function pointAt(shape: Shape, spot: Spot): Point {
  if ('anchor' in spot) {
    const node = allNodes(shape)[spot.anchor];
    assert('The spot’s anchor is one of the shape’s', node);
    return node.point;
  }
  const segment = segments(shape)[spot.segment];
  assert('The spot’s segment is one of the shape’s', segment);
  return pointOnSegment(segment, spot.t);
}

/**
 * @param points - in order
 * @returns the polyline's length
 */
function polylineLength(points: readonly Point[]): number {
  return points.reduce((length, point, index) => {
    const previous = points[index - 1] ?? point;
    return length + Math.hypot(point.x - previous.x, point.y - previous.y);
  }, 0);
}

/**
 * Bisects between two samples on either side of the region's edge.
 *
 * @param inside - whether the point at `t` is erased
 * @param from - the sample before, at `t`
 * @param to - the sample after, at `t`, on the other side
 * @param was - whether the sample before is erased
 * @returns where the edge is, in `t`
 */
function edgeBetween(
  inside: (t: number) => boolean,
  from: number,
  to: number,
  was: boolean,
): number {
  let low = from;
  let high = to;
  for (let step = 0; step < ERASE_REFINE_STEPS; step++) {
    const middle = (low + high) / 2;
    if (inside(middle) === was) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/**
 * Samples each segment every `ERASE_SAMPLE_PX` on screen, by its control
 * polygon, which is never shorter than the curve, then refines each edge
 * between samples (see `edgeBetween`).
 *
 * A segment whose control polygon's box on screen misses `region` isn't
 * sampled at all, as a curve never leaves its control points' convex hull,
 * so none of it could be hit.  So a sweep costs as much as the ink near it,
 * not all of the path's.
 *
 * @param shape - the path's shape
 * @param matrix - from the path's coordinates to the screen's
 * @param hit - whether a point, on screen, is in the erased region
 * @param region - on screen, holding every point `hit` takes, if known
 * @returns for each segment (see `segments`), its spans in
 *          the region, in order
 */
export function erasedSpans(
  shape: Shape,
  matrix: AffineMatrix,
  hit: (point: Point) => boolean,
  region?: Rect,
): Span[][] {
  // Copied, as a `DOMMatrix` is read through the DOM on every sample.
  const { a, b, c, d, e, f } = matrix;
  const plain = { a, b, c, d, e, f };
  return segments(shape).map((segment) => {
    const { start, end, controls = [] } = segment;
    const polygon = [start, ...controls, end].map((point) =>
      applyMatrix(plain, point),
    );
    if (region && !rectsIntersect(boundsOfPoints(polygon), region)) return [];
    /**
     * @param t - along the segment
     * @returns whether the point there is erased
     */
    const inside = (t: number) =>
      hit(applyMatrix(plain, pointOnSegment(segment, t)));
    const length = polylineLength(polygon);
    const count = Math.max(1, Math.ceil(length / ERASE_SAMPLE_PX));
    const spans: Span[] = [];
    let was = inside(0);
    let from = 0;
    for (let index = 1; index <= count; index++) {
      const t = index / count;
      const is = inside(t);
      if (is !== was) {
        const edge = edgeBetween(inside, (index - 1) / count, t, was);
        if (is) from = edge;
        else spans.push([from, edge]);
      }
      was = is;
    }
    if (was) spans.push([from, 1]);
    return spans;
  });
}

/**
 * @param subpath - an open subpath
 * @param matrix - from its coordinates to the screen's
 * @returns its length on screen, sampled (see `LENGTH_SAMPLES`)
 */
function screenLength(subpath: Subpath, matrix: AffineMatrix): number {
  return segments([subpath]).reduce((length, segment) => {
    const steps = segment.controls ? LENGTH_SAMPLES : 1;
    const points = Array.from({ length: steps + 1 }, (_, index) =>
      applyMatrix(matrix, pointOnSegment(segment, index / steps)),
    );
    return length + polylineLength(points);
  }, 0);
}

/**
 * Erases what's in the region (see `erasedSpans` and `eraseSpans`),
 * dropping pieces left too short to see (see `ERASE_REMNANT_PX`).
 *
 * @param shape - the path's shape
 * @param matrix - from the path's coordinates to the screen's
 * @param hit - whether a point, on screen, is in the erased region
 * @param region - on screen, holding every point `hit` takes, if known
 *                 (see `erasedSpans`)
 * @returns what's left, or `shape` itself if nothing was erased
 */
export function eraseShape(
  shape: Shape,
  matrix: AffineMatrix,
  hit: (point: Point) => boolean,
  region?: Rect,
): Shape {
  return eraseSpans(
    shape,
    erasedSpans(shape, matrix, hit, region),
    (piece) => screenLength(piece, matrix) >= ERASE_REMNANT_PX,
  );
}
