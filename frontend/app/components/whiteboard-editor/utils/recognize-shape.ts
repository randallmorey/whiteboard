import { assert } from '@ember/debug';
import {
  boundsOfPoints,
  centroid,
  distanceToPolyline,
} from 'whiteboard-frontend/utils/geometry';
import {
  segments,
  type Node,
  type Point,
  type Segment,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';
import {
  pathBounds,
  pointOnSegment,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import {
  findCorners,
  withoutRepeats,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/smooth-path';

/**
 * Screen px between the points a stroke is resampled to, so slow and fast
 * stretches count alike, and fine enough for `findCorners`' windows.
 */
export const RESAMPLE_PX = 2;

/**
 * Screen px:  the smallest bounding diagonal a shape is recognized at.
 * A smaller closed stroke is more likely a letter's loop, such as an `o`,
 * than a shape.
 */
export const MIN_SHAPE_PX = 40;

/**
 * Screen px of a shape's shorter bounding side per screen px of `findCorners`'
 * windows, once that's more than one:  a hand rounds a big shape's corners
 * more widely, which the windows would otherwise miss.  Measured on
 * the shorter side, so a thin shape's corners aren't spanned whole.
 */
export const CORNER_SCALE_PX = 40;

/**
 * Of the stroke's bounding diagonal:  how near its end must come back to its
 * start for it to be closed.  Loose enough for a hand that stops short,
 * tight enough that a `C` or a `U` stays open.
 */
export const CLOSE_GAP = 0.2;

/**
 * Screen px a stroke's end may always miss its start by, however small
 * the stroke, as a hand can't close a small loop any more exactly.
 */
export const CLOSE_GAP_PX = 12;

/**
 * Of the stroke, at its end:  where its nearest return to its start is looked
 * for, so a hand that overshoots the start has the overshoot dropped.
 */
export const OVERSHOOT = 0.25;

/**
 * Of the shape's bounding diagonal:  the root mean square distance of
 * the stroke from the shape's outline that still snaps.  A steady hand's
 * shape is well within it, and a scribble well beyond.
 */
export const FIT_RMS = 0.025;

/**
 * Of the shape's bounding diagonal:  the farthest any of the stroke may stray
 * from the outline, so one bulge or dent the average hides still counts.
 */
export const FIT_MAX = 0.07;

/**
 * 20°, in radians:  adjacent sides nearer in direction than this are one side,
 * split by a wobble that only looked like a corner.  It also keeps
 * a triangle's angles from being too thin to tell from a wobble.
 */
export const MERGE_ANGLE = Math.PI / 9;

/**
 * 15°, in radians:  how far a rectangle's corners may be from square.  A hand
 * is rarely off by more, and a rhombus is.
 */
export const RIGHT_ANGLE_TOLERANCE = Math.PI / 12;

/**
 * 10°, in radians:  a shape this near level is straightened, as it was likely
 * meant to be.
 */
export const STRAIGHTEN_ANGLE = Math.PI / 18;

/**
 * Of the longer of two lengths:  an ellipse with axes, or a rectangle with
 * sides, this near alike is made a circle or a square.
 */
export const ROUND = 0.1;

/**
 * Of a side's points, at each end, left out of the line fitted to it,
 * as a hand rounds its corners.
 */
const SIDE_TRIM = 0.15;

/**
 * Pieces each curve of the outline is sampled in, to measure the stroke's
 * distance from it.
 */
const OUTLINE_SAMPLES = 16;

/**
 * How long a quarter ellipse's handles are, as a share of its radii:
 * `4/3·(√2 − 1)`, which puts each arc's middle on the true ellipse.
 */
export const KAPPA = (4 / 3) * (Math.SQRT2 - 1);

/**
 * A shape a closed stroke was recognized as, in the stroke's coordinates.
 * An ellipse and a rectangle turn by `angle` (radians, from -45° to 45°)
 * about their `center`; a circle is an ellipse with equal radii, a square
 * a rectangle with equal sides.
 */
export type RecognizedShape =
  | { kind: 'ellipse'; center: Point; rx: number; ry: number; angle: number }
  | {
      kind: 'rectangle';
      center: Point;
      width: number;
      height: number;
      angle: number;
    }
  | { kind: 'triangle'; corners: [Point, Point, Point] };

/**
 * A line through a point, along a unit direction.
 */
interface Line {
  point: Point;
  direction: Point;
}

/**
 * @param a - one point
 * @param b - another
 * @returns the distance between them
 */
export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Evenly spaced points weigh each stretch of the stroke by its length, not by
 * how slowly it was drawn.
 *
 * @param points - in drawing order, at least one
 * @param spacing - the distance between points
 * @returns points every `spacing` along the stroke, from its start,
 *          then its end
 */
export function resample(points: Point[], spacing: number): Point[] {
  const [first] = points;
  assert('A stroke has a point', first);
  const spaced = [first];
  let from = first;
  // Along the stroke since the last point kept.
  let carried = 0;
  for (const point of points.slice(1)) {
    let left = distance(from, point);
    while (carried + left >= spacing) {
      const t = (spacing - carried) / left;
      from = {
        x: from.x + (point.x - from.x) * t,
        y: from.y + (point.y - from.y) * t,
      };
      spaced.push(from);
      left = distance(from, point);
      carried = 0;
    }
    carried += left;
    from = point;
  }
  return withoutRepeats([...spaced, from]);
}

/**
 * @param points - at least one
 * @returns the length of their bounds' diagonal
 */
function diagonal(points: Point[]): number {
  const { width, height } = boundsOfPoints(points);
  return Math.hypot(width, height);
}

/**
 * A stroke is closed if its end comes back near its start (see `CLOSE_GAP`).
 * Where it comes nearest, it's cut, so an overshoot past the start is dropped.
 * The point there is dropped too, so a stroke ending right on its start
 * doesn't repeat it.
 *
 * @param points - on screen, at least one
 * @param smallest - the smallest bounding diagonal, in screen px
 * @returns the loop, evenly spaced (see `resample`), or `undefined` if
 *          the stroke is too small or open
 */
export function closedLoop(
  points: Point[],
  smallest = MIN_SHAPE_PX,
): Point[] | undefined {
  const spaced = resample(points, RESAMPLE_PX);
  const size = diagonal(spaced);
  if (size < smallest) return undefined;
  const [start] = spaced;
  assert('A stroke has a start', start);
  let end = spaced.length - 1;
  let nearest = Infinity;
  const tail = Math.floor((1 - OVERSHOOT) * end);
  spaced.slice(tail).forEach((point, offset) => {
    const gap = distance(point, start);
    if (gap < nearest) {
      nearest = gap;
      end = tail + offset;
    }
  });
  return nearest <= Math.max(CLOSE_GAP * size, CLOSE_GAP_PX)
    ? spaced.slice(0, end)
    : undefined;
}

/**
 * `findCorners` never finds one near a stroke's ends, so the loop is walked
 * twice round, and only the corners found on the middle lap are kept:
 * one that's where the stroke started is found there too.  The jump from
 * the loop's end back to its start closes it.  Its windows grow with
 * the shape (see `CORNER_SCALE_PX`).
 *
 * @param loop - on screen, evenly spaced
 * @returns the corners' indexes in the loop, in order
 */
export function loopCorners(loop: Point[]): number[] {
  const { width, height } = boundsOfPoints(loop);
  const scale = Math.max(1, Math.min(width, height) / CORNER_SCALE_PX);
  const count = loop.length;
  const from = Math.floor(count / 2);
  return findCorners([...loop, ...loop], scale)
    .filter((index) => index >= from && index < from + count)
    .map((index) => index % count)
    .sort((a, b) => a - b);
}

/**
 * @param points - at least one
 * @returns their mean, and their second moments about it
 */
function moments(points: Point[]): {
  center: Point;
  xx: number;
  xy: number;
  yy: number;
} {
  const center = centroid(points);
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (const { x, y } of points) {
    const dx = x - center.x;
    const dy = y - center.y;
    xx += dx * dx;
    xy += dx * dy;
    yy += dy * dy;
  }
  return { center, xx, xy, yy };
}

/**
 * @param points - at least one
 * @returns the angle of their principal axis, the direction they spread most
 *          along, from -90° to 90°
 */
function principalAngle(points: Point[]): number {
  const { xx, xy, yy } = moments(points);
  return Math.atan2(2 * xy, xx - yy) / 2;
}

/**
 * A rectangle or an ellipse looks the same a quarter turn round, so its angle
 * is taken nearest level.
 *
 * @param angle - in radians
 * @returns it, plus or minus quarter turns, from -45° to 45°
 */
function quarterTurn(angle: number): number {
  return angle - (Math.PI / 2) * Math.round(angle / (Math.PI / 2));
}

/**
 * Level is tried first when it's near (see `STRAIGHTEN_ANGLE`), but only kept
 * if it still fits, so a large shape drawn a little off level isn't lost.
 *
 * @param angle - as drawn, from -45° to 45°, in radians
 * @returns the angles to try, in order
 */
function anglesToTry(angle: number): number[] {
  return Math.abs(angle) <= STRAIGHTEN_ANGLE ? [0, angle] : [angle];
}

/**
 * @param a - one length
 * @param b - another
 * @returns whether they're within `ROUND` of each other
 */
function alike(a: number, b: number): boolean {
  return Math.abs(a - b) <= ROUND * Math.max(a, b);
}

/**
 * @param point - the point
 * @param center - what it turns about
 * @param angle - how far it turns, in radians
 * @returns it, turned
 */
function turn(point: Point, center: Point, angle: number): Point {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  };
}

/**
 * Least squares, solving `A·u² + B·v² = 1` for every point in the ellipse's
 * own axes, which is linear in `A` and `B`.  A loop no ellipse fits can solve
 * to a negative one, which leaves its radius far too long (see `fitEllipse`).
 *
 * @param loop - on screen
 * @param center - the ellipse's center
 * @param angle - how its axes turn, in radians
 * @returns its radii along those axes
 */
function radii(loop: Point[], center: Point, angle: number): [number, number] {
  // Sums of u⁴, u²v², v⁴, u² and v², for the normal equations.
  let u4 = 0;
  let u2v2 = 0;
  let v4 = 0;
  let u2 = 0;
  let v2 = 0;
  for (const point of loop) {
    const { x, y } = turn(point, center, -angle);
    const uu = (x - center.x) ** 2;
    const vv = (y - center.y) ** 2;
    u4 += uu * uu;
    u2v2 += uu * vv;
    v4 += vv * vv;
    u2 += uu;
    v2 += vv;
  }
  const determinant = u4 * v4 - u2v2 * u2v2;
  const a = (u2 * v4 - v2 * u2v2) / determinant;
  const b = (v2 * u4 - u2 * u2v2) / determinant;
  return [
    1 / Math.sqrt(Math.max(a, Number.MIN_VALUE)),
    1 / Math.sqrt(Math.max(b, Number.MIN_VALUE)),
  ];
}

/**
 * The center is the loop's mean, as it's evenly spaced, and the axes turn by
 * its principal angle (see `radii`).  An ellipse with a radius longer than
 * the loop is across fits no loop, and its data would be out of the API's
 * range, so it's never tried.
 *
 * @param loop - on screen, evenly spaced
 * @returns ellipses to try, in order:  a circle first if the radii are alike,
 *          at each angle to try (see `anglesToTry`)
 */
function fitEllipse(loop: Point[]): RecognizedShape[] {
  const { center } = moments(loop);
  const size = diagonal(loop);
  return anglesToTry(quarterTurn(principalAngle(loop))).flatMap((angle) => {
    const [rx, ry] = radii(loop, center, angle);
    if (!(Math.max(rx, ry) <= size)) return [];
    const ellipse: RecognizedShape = { kind: 'ellipse', center, rx, ry, angle };
    if (!alike(rx, ry)) return [ellipse];
    const r = (rx + ry) / 2;
    return [{ ...ellipse, rx: r, ry: r, angle: 0 }, ellipse];
  });
}

/**
 * Total least squares:  through the points' mean, along their principal axis.
 *
 * @param points - at least two
 * @returns the line
 */
function fitLine(points: Point[]): Line {
  const angle = principalAngle(points);
  return {
    point: centroid(points),
    direction: { x: Math.cos(angle), y: Math.sin(angle) },
  };
}

/**
 * @param a - one line
 * @param b - another
 * @returns the angle between them, from 0 (parallel) to 90°, in radians
 */
function angleBetween(a: Line, b: Line): number {
  const dot = a.direction.x * b.direction.x + a.direction.y * b.direction.y;
  return Math.acos(Math.min(1, Math.abs(dot)));
}

/**
 * Only for lines at least `MERGE_ANGLE` apart, so never parallel.
 *
 * @param a - one line
 * @param b - another
 * @returns where they cross
 */
function intersect(a: Line, b: Line): Point {
  const cross = a.direction.x * b.direction.y - a.direction.y * b.direction.x;
  const t =
    ((b.point.x - a.point.x) * b.direction.y -
      (b.point.y - a.point.y) * b.direction.x) /
    cross;
  return {
    x: a.point.x + a.direction.x * t,
    y: a.point.y + a.direction.y * t,
  };
}

/**
 * @param side - a side's points, corner to corner
 * @returns the line fitted to it, leaving out its rounded ends
 *          (see `SIDE_TRIM`)
 */
function sideLine(side: Point[]): Line {
  const trim = Math.floor(side.length * SIDE_TRIM);
  return fitLine(side.slice(trim, side.length - trim));
}

/**
 * Splits the loop at its corners into sides, merging neighbours that run
 * nearly the same way (see `MERGE_ANGLE`), and fits each a line.
 *
 * @param loop - on screen, evenly spaced
 * @param corners - at least one of its indexes, in order
 * @returns the sides' lines, in order round the loop
 */
function sideLines(loop: Point[], corners: number[]): Line[] {
  const sides = corners.map((corner, index) => {
    const next = corners[(index + 1) % corners.length];
    assert('Each corner has a next', next !== undefined);
    // The last side, or a lone corner's, runs on round the start.
    return next > corner
      ? loop.slice(corner, next + 1)
      : [...loop.slice(corner), ...loop.slice(0, next + 1)];
  });
  let lines = sides.map(sideLine);
  for (let index = 0; index < sides.length && sides.length > 1;) {
    const after = (index + 1) % sides.length;
    const [line, next] = [lines[index], lines[after]];
    assert('Each side has a line', line && next);
    if (angleBetween(line, next) >= MERGE_ANGLE) {
      index++;
      continue;
    }
    const [side, following] = [sides[index], sides[after]];
    assert('Each side has points', side && following);
    // A side's last point is the next one's first.
    sides.splice(index, 1, [...side, ...following.slice(1)]);
    sides.splice(after, 1);
    lines = sides.map(sideLine);
    index = 0;
  }
  return lines;
}

/**
 * @param lines - a polygon's sides, in order round it
 * @returns where each meets the one before
 */
function cornersOf(lines: Line[]): Point[] {
  return lines.map((line, index) => {
    const before = lines.at(index - 1);
    assert('A corner joins two sides', before);
    return intersect(before, line);
  });
}

/**
 * Averages a rectangle's sloppy corners into straight sides:  its two lowest
 * values are one side, its two highest the other.
 *
 * @param values - four corners' coordinates along one axis
 * @returns the middle between the sides, and the distance across
 */
function span(values: number[]): { mid: number; length: number } {
  const sorted = values.sort((a, b) => a - b);
  const low = sorted.slice(0, 2).reduce((sum, value) => sum + value);
  const high = sorted.slice(2).reduce((sum, value) => sum + value);
  return { mid: (low + high) / 4, length: (high - low) / 2 };
}

/**
 * Its sides' lines must meet near square (see `RIGHT_ANGLE_TOLERANCE`).
 * It turns by the sides' mean direction, taken a quarter turn round (`4θ`),
 * so all four count alike, and spans the mean of each pair of the corners'
 * extremes along it.
 *
 * @param lines - four, in order round the loop
 * @returns rectangles to try, in order:  a square first if the sides are
 *          alike, at each angle to try (see `anglesToTry`); none if a corner
 *          isn't square
 */
function fitRectangle(lines: Line[]): RecognizedShape[] {
  const square = lines.every((line, index) => {
    const before = lines.at(index - 1);
    assert('A corner joins two sides', before);
    return angleBetween(before, line) >= Math.PI / 2 - RIGHT_ANGLE_TOLERANCE;
  });
  if (!square) return [];
  let x = 0;
  let y = 0;
  for (const { direction } of lines) {
    const angle = 4 * Math.atan2(direction.y, direction.x);
    x += Math.cos(angle);
    y += Math.sin(angle);
  }
  const corners = cornersOf(lines);
  const middle = centroid(corners);
  return anglesToTry(Math.atan2(y, x) / 4).flatMap((angle) => {
    const level = corners.map((corner) => turn(corner, middle, -angle));
    const across = span(level.map((corner) => corner.x));
    const down = span(level.map((corner) => corner.y));
    const rectangle: RecognizedShape = {
      kind: 'rectangle',
      center: turn({ x: across.mid, y: down.mid }, middle, angle),
      width: across.length,
      height: down.length,
      angle,
    };
    if (!alike(across.length, down.length)) return [rectangle];
    const side = (across.length + down.length) / 2;
    return [{ ...rectangle, width: side, height: side }, rectangle];
  });
}

/**
 * The editor's API takes only `M`, `L`, `C` and `Z`, so an ellipse is drawn
 * with cubics, not an arc.
 *
 * @param shape - the recognized shape
 * @returns its outline as one closed subpath:  four quarter-ellipse cubics,
 *          or a polygon's lines
 */
export function outlineOf(shape: RecognizedShape): Shape {
  let nodes: Node[];
  if (shape.kind === 'ellipse') {
    const { center, rx, ry, angle } = shape;
    /**
     * @param u - along the ellipse's first axis, from its center
     * @param v - along its second
     * @returns that point, turned with the ellipse
     */
    const at = (u: number, v: number) =>
      turn({ x: center.x + u, y: center.y + v }, center, angle);
    const quarters: [number, number][] = [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ];
    nodes = quarters.map(([cos, sin]) => ({
      point: at(rx * cos, ry * sin),
      in: at(rx * (cos + KAPPA * sin), ry * (sin - KAPPA * cos)),
      out: at(rx * (cos - KAPPA * sin), ry * (sin + KAPPA * cos)),
    }));
  } else if (shape.kind === 'rectangle') {
    const { center, width, height, angle } = shape;
    const signs: [number, number][] = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    nodes = signs.map(([u, v]) => ({
      point: turn(
        { x: center.x + (u * width) / 2, y: center.y + (v * height) / 2 },
        center,
        angle,
      ),
    }));
  } else {
    nodes = shape.corners.map((point) => ({ point }));
  }
  return [{ nodes, closed: true }];
}

/**
 * @param segment - a segment of an outline
 * @returns its points, start to end:  `OUTLINE_SAMPLES` pieces of a curve,
 *          or just the ends of a line
 */
function sampleSegment(segment: Segment): Point[] {
  if (!segment.controls) return [segment.start, segment.end];
  return Array.from({ length: OUTLINE_SAMPLES + 1 }, (_, index) =>
    pointOnSegment(segment, index / OUTLINE_SAMPLES),
  );
}

/**
 * Judged against the outline drawn, so what passes is what's shown,
 * and relative to its size, so it's the same at any size.
 *
 * @param loop - on screen, evenly spaced
 * @param shape - the shape fitted to it
 * @returns whether the loop is near enough the shape's outline throughout
 *          (see `FIT_RMS` and `FIT_MAX`)
 */
function fits(loop: Point[], shape: RecognizedShape): boolean {
  const outline = outlineOf(shape);
  const samples = segments(outline).flatMap(sampleSegment);
  const { width, height } = pathBounds(outline);
  const size = Math.hypot(width, height);
  const distances = loop.map((point) => distanceToPolyline(point, samples));
  const rms = Math.sqrt(
    distances.reduce((sum, d) => sum + d * d, 0) / distances.length,
  );
  return rms <= FIT_RMS * size && Math.max(...distances) <= FIT_MAX * size;
}

/**
 * Recognizes a closed stroke as an ellipse, a rectangle or a triangle,
 * if it's clearly one:  better a shape missed than one the hand didn't mean.
 * A loop with no corners may be an ellipse; one with three or four corners,
 * once wobbles are merged away (see `MERGE_ANGLE`), a triangle or a rectangle.
 * The first that fits closely (see `fits`) is kept, trying a straightened,
 * round or square one first.  Measured on screen, so it works alike
 * at any zoom.
 *
 * @param points - the stroke, on screen, in drawing order; at least one
 * @returns the shape, in screen coordinates, or `undefined` if the stroke is
 *          open, small, or not clearly one
 */
export function recognizeShape(points: Point[]): RecognizedShape | undefined {
  const loop = closedLoop(points);
  if (!loop) return undefined;
  const corners = loopCorners(loop);
  let shapes: RecognizedShape[] = [];
  if (corners.length === 0) {
    shapes = fitEllipse(loop);
  } else {
    const lines = sideLines(loop, corners);
    if (lines.length === 4) {
      shapes = fitRectangle(lines);
    } else if (lines.length === 3) {
      const [a, b, c] = cornersOf(lines);
      assert('A triangle has three corners', a && b && c);
      shapes = [{ kind: 'triangle', corners: [a, b, c] }];
    }
  }
  return shapes.find((shape) => fits(loop, shape));
}
