import { assert } from '@ember/debug';
import {
  boundsOfPoints,
  distanceToSegment,
} from 'whiteboard-frontend/utils/geometry';
import type { PathCommand, Point } from 'whiteboard-frontend/utils/path-data';

/**
 * 60°, in radians:  the turn a point needs across both corner windows.
 * A curve turns less across a smaller window but a corner doesn't,
 * and a drawn right angle clears this by 30°, enough for a hand's wobble.
 */
export const CORNER_ANGLE = Math.PI / 3;

/**
 * Screen px of stroke each side of a point for the short corner test,
 * which rejects curves:  at `CORNER_ANGLE`, a steady curve stays smooth down
 * to about this radius.  Measured on screen, like the hand's wobble,
 * so corners don't depend on zoom.
 *
 * The cost:  a corner whose tip is rounded to about this radius
 * comes out smooth.
 */
export const CORNER_WINDOW_SHORT = 4;

/**
 * Screen px for the long corner test, which rejects jitter that looks sharp
 * across the short window.  A sharp turn within this of a stroke's end is
 * never a corner:  there's too little stroke to tell it from a flick.
 */
export const CORNER_WINDOW_LONG = 12;

/**
 * Pointers can report a position twice, and a zero-length step has
 * no direction.
 *
 * @param points - in drawing order
 * @returns them without consecutive duplicates
 */
export function withoutRepeats(points: Point[]): Point[] {
  const unique: Point[] = [];
  for (const point of points) {
    const previous = unique.at(-1);
    if (!previous || previous.x !== point.x || previous.y !== point.y) {
      unique.push(point);
    }
  }
  return unique;
}

/**
 * Left and right turns are alike, as either can be a corner.
 *
 * @param prev - the point before
 * @param point - the point turned at
 * @param next - the point after
 * @returns radians from 0 (straight on) to π (doubling back); 0 if
 *          a neighbour is on the point
 */
export function turningAngle(prev: Point, point: Point, next: Point): number {
  const inX = point.x - prev.x;
  const inY = point.y - prev.y;
  const outX = next.x - point.x;
  const outY = next.y - point.y;
  const cross = inX * outY - inY * outX;
  // A zero-length neighbour can make the dot product -0, which `atan2` reads
  // as π.  `+ 0` makes it 0.
  const dot = inX * outX + inY * outY + 0;
  return Math.abs(Math.atan2(cross, dot));
}

/**
 * A stroke's point, and its distance along the stroke.
 */
interface Station {
  point: Point;
  along: number;
}

/**
 * Measured along the stroke, not straight across, so a stroke that loops back
 * near itself is walked its full length.
 *
 * @param stations - the stroke's points
 * @param from - the index to walk from
 * @param along - that point's distance along the stroke
 * @param step - -1 toward the start, 1 toward the end
 * @param window - how far to walk
 * @returns the first point at least `window` along, or `undefined` if
 *          the stroke ends first
 */
function reach(
  stations: Station[],
  from: number,
  along: number,
  step: -1 | 1,
  window: number,
): Point | undefined {
  for (
    let index = from + step, station = stations[index];
    station;
    index += step, station = stations[index]
  ) {
    if (Math.abs(station.along - along) >= window) return station.point;
  }
  return undefined;
}

/**
 * @param stations - the stroke's points
 * @param index - the point to measure at
 * @param station - that point
 * @param window - how far each side, in drawing units
 * @returns the points a window back and on, if both exist and the turn
 *          between them is at least `CORNER_ANGLE`
 */
function sharpTurn(
  stations: Station[],
  index: number,
  station: Station,
  window: number,
): { before: Point; after: Point } | undefined {
  const { point, along } = station;
  const before = reach(stations, index, along, -1, window);
  const after = reach(stations, index, along, 1, window);
  return before && after && turningAngle(before, point, after) >= CORNER_ANGLE
    ? { before, after }
    : undefined;
}

/**
 * A run of points around one corner that turn sharply across the long window:
 * its first and last indexes, the points a long window outside them,
 * and whether any also turns sharply across the short window.
 */
interface Stretch {
  from: number;
  to: number;
  before: Point;
  after: Point;
  sharp: boolean;
}

/**
 * The point farthest from the chord across the stretch,
 * where a corner's sides meet.
 *
 * @param points - the stroke's points
 * @param stretch - the stretch
 * @returns its index, the first of any ties
 */
function apex(points: Point[], stretch: Stretch): number {
  const { from, to, before, after } = stretch;
  let corner = from;
  let farthest = -Infinity;
  points.slice(from, to + 1).forEach((point, offset) => {
    const distance = distanceToSegment(point, before, after);
    if (distance > farthest) {
      farthest = distance;
      corner = from + offset;
    }
  });
  return corner;
}

/**
 * Turns are measured between points a window back and on, not immediate
 * neighbours, to average out wobble.  A point is sharp only if it turns by
 * `CORNER_ANGLE` across both windows:  small curves turn too little across
 * the short one, and jitter too little across the long one.
 *
 * Each unbroken stretch sharp across the long window is one corner, if any of
 * it is also sharp across the short window, which alone would leave gaps and
 * split a corner in two.  The corner is the stretch's apex, not its sharpest
 * point, as the measured turn peaks so flatly that wobble can shift the peak.
 *
 * @param points - in drawing order, without repeats
 * @param pixel - a screen pixel's size, in drawing units
 * @returns the corners' indexes, in order
 */
export function findCorners(points: Point[], pixel: number): number[] {
  let along = 0;
  const stations = points.map((point, index) => {
    const previous = points[index - 1];
    if (previous) {
      along += Math.hypot(point.x - previous.x, point.y - previous.y);
    }
    return { point, along };
  });

  const corners: number[] = [];
  let stretch: Stretch | undefined;
  stations.forEach((station, index) => {
    const long = sharpTurn(
      stations,
      index,
      station,
      CORNER_WINDOW_LONG * pixel,
    );
    if (long) {
      stretch ??= { from: index, to: index, ...long, sharp: false };
      stretch.to = index;
      stretch.after = long.after;
      stretch.sharp ||= !!sharpTurn(
        stations,
        index,
        station,
        CORNER_WINDOW_SHORT * pixel,
      );
    } else if (stretch) {
      if (stretch.sharp) corners.push(apex(points, stretch));
      stretch = undefined;
    }
  });
  // The last point never turns, so every stretch has ended before it.
  return corners;
}

/**
 * Screen px along the stroke to measure end and split tangents across,
 * as the very next point can lie anywhere within the hand's jitter.  Six sees
 * past the jitter but is short beside all but the smallest curves.
 */
export const TANGENT_REACH = 6;

/**
 * Of the fit tolerance (about 4px in the editor):  the farthest a run may
 * stray from its chord and still become a line, as a hand can't draw
 * quite straight.  Under 1, as a run bowing the whole tolerance was likely
 * meant to curve.
 */
export const STRAIGHTNESS = 2 / 3;

/**
 * Caps the fit tolerance at this share of the run's bounding-box diagonal,
 * so small strokes such as a letter's loop (under about 40px in the editor)
 * keep their shape.
 */
export const RELATIVE_TOLERANCE = 0.15;

/**
 * `reparameterize` passes before splitting.  Each helps less; four is where
 * Schneider's algorithm, and paper.js, stop.
 */
const REFITS = 4;

/**
 * Start, two control points, end.
 */
type Cubic = [Point, Point, Point, Point];

/**
 * A stroke's point, and the `t` it's matched to on a fitted curve.
 */
interface Sample {
  point: Point;
  t: number;
}

/**
 * Part of a run still to fit.  `out` and `into` are unit tangents at its
 * start and end, `into` pointing back along the curve.  Pieces split apart
 * share the tangent at the split, so they join without a kink.
 */
interface Piece {
  points: Point[];
  out: Point;
  into: Point;
}

/**
 * @param a - one vector
 * @param b - another
 * @returns their sum
 */
function plus(a: Point, b: Point): Point {
  return { x: a.x + b.x, y: a.y + b.y };
}

/**
 * @param a - one vector
 * @param b - another
 * @returns `a − b`
 */
function minus(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

/**
 * @param a - the vector
 * @param k - the factor
 * @returns `a` scaled by `k`
 */
function times(a: Point, k: number): Point {
  return { x: a.x * k, y: a.y * k };
}

/**
 * @param a - one vector
 * @param b - another
 * @returns their dot product
 */
function dot(a: Point, b: Point): number {
  return a.x * b.x + a.y * b.y;
}

/**
 * @param a - the vector
 * @returns the unit vector along it, or `undefined` for a zero vector
 */
function unit(a: Point): Point | undefined {
  const length = Math.hypot(a.x, a.y);
  return length ? times(a, 1 / length) : undefined;
}

/**
 * Asserts the points differ.
 *
 * @param from - the point to look from
 * @param to - the point to look toward
 * @returns the unit vector from `from` toward `to`
 */
function direction(from: Point, to: Point): Point {
  const tangent = unit(minus(to, from));
  assert('A direction needs two different points', tangent);
  return tangent;
}

/**
 * @param t - 0 at the start, 1 at the end
 * @returns the four cubic Bernstein weights at `t`
 */
function bernstein(t: number): [number, number, number, number] {
  const s = 1 - t;
  return [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
}

/**
 * @param cubic - the curve
 * @param t - 0 at the start, 1 at the end
 * @returns the point at `t`
 */
function pointAt(cubic: Cubic, t: number): Point {
  const [b0, b1, b2, b3] = bernstein(t);
  const [p0, p1, p2, p3] = cubic;
  return {
    x: p0.x * b0 + p1.x * b1 + p2.x * b2 + p3.x * b3,
    y: p0.y * b0 + p1.y * b1 + p2.y * b2 + p3.y * b3,
  };
}

/**
 * Finds a point to measure a direction toward:  the very next point can lie
 * anywhere within the hand's jitter, but one farther on can't.
 * Measured along the stroke, so a tight loop isn't measured across its middle.
 *
 * @param points - without repeats
 * @param from - the index to walk from
 * @param step - -1 back, 1 on
 * @param reach - how far to walk
 * @returns the first point that far along, or else the one farthest from
 *          the start, which is never `from` itself
 */
function toward(
  points: Point[],
  from: number,
  step: -1 | 1,
  reach: number,
): Point {
  const origin = points[from];
  assert('A walk starts at a point', origin);
  let farthest = origin;
  let longest = 0;
  let along = 0;
  let previous = origin;
  for (
    let index = from + step, point = points[index];
    point;
    index += step, point = points[index]
  ) {
    along += Math.hypot(point.x - previous.x, point.y - previous.y);
    if (along >= reach) return point;
    const distance = Math.hypot(point.x - origin.x, point.y - origin.y);
    if (distance > longest) {
      longest = distance;
      farthest = point;
    }
    previous = point;
  }
  return farthest;
}

/**
 * Places points by distance along the piece:  the usual first guess,
 * which `reparameterize` refines.
 *
 * @param points - at least two, without repeats
 * @returns them with `t` from 0 at the first to 1 at the last
 */
function chordSamples(points: Point[]): Sample[] {
  let along = 0;
  const distances = points.map((point, index) => {
    const previous = points[index - 1];
    if (previous) {
      along += Math.hypot(point.x - previous.x, point.y - previous.y);
    }
    return { point, t: along };
  });
  return distances.map(({ point, t }) => ({ point, t: t / along }));
}

/**
 * Least squares, with the ends and handle directions fixed, so only
 * the handle lengths are solved for.  When that fails (too few points,
 * a backward handle, or handles crossing into a loop), each handle is a third
 * of the chord:  the Wu–Barsky heuristic Schneider falls back on.
 *
 * @param samples - the points, with their `t`
 * @param piece - for its ends and tangents
 * @returns the curve
 */
function fitCubic(samples: Sample[], piece: Piece): Cubic {
  const { out, into } = piece;
  const [start] = piece.points;
  const end = piece.points.at(-1);
  assert('A piece has ends', start && end);
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;
  for (const { point, t } of samples) {
    const [b0, b1, b2, b3] = bernstein(t);
    const a0 = times(out, b1);
    const a1 = times(into, b2);
    c00 += dot(a0, a0);
    c01 += dot(a0, a1);
    c11 += dot(a1, a1);
    const rest = minus(point, plus(times(start, b0 + b1), times(end, b2 + b3)));
    x0 += dot(a0, rest);
    x1 += dot(a1, rest);
  }
  const determinant = c00 * c11 - c01 * c01;
  const solved = Math.abs(determinant) > 1e-12 * c00 * c11;
  const chord = minus(end, start);
  const length = Math.hypot(chord.x, chord.y);
  let first = solved ? (x0 * c11 - x1 * c01) / determinant : 0;
  let second = solved ? (c00 * x1 - c01 * x0) / determinant : 0;
  // A handle shorter than this leaves the curve no direction at that end.
  const shortest = 1e-6 * length;
  if (
    !(first > shortest && second > shortest) ||
    first * dot(out, chord) - second * dot(into, chord) > length * length
  ) {
    first = second = length / 3;
  }
  return [
    start,
    plus(start, times(out, first)),
    plus(end, times(into, second)),
    end,
  ];
}

/**
 * A point's distance to its place on the curve is at least its distance to
 * the curve, so a fit within tolerance by this measure really is.
 *
 * @param samples - the points, with their `t`
 * @param cubic - the curve
 * @returns the worst point's index and squared distance; 0 and 0 if every
 *          point is on its place, as a piece's ends always are
 */
function worstFit(
  samples: Sample[],
  cubic: Cubic,
): { index: number; error: number } {
  let worst = { index: 0, error: 0 };
  samples.forEach(({ point, t }, index) => {
    const on = pointAt(cubic, t);
    const error = (on.x - point.x) ** 2 + (on.y - point.y) ** 2;
    if (error > worst.error) worst = { index, error };
  });
  return worst;
}

/**
 * One Newton–Raphson step toward each point's nearest place on the curve.
 * Chord-length guesses run ahead of or behind the curve, so refitting to
 * the moved places fits better.
 *
 * @param samples - the points, with their `t`
 * @param cubic - the curve
 * @returns the samples with new `t`, clamped to 0–1; unchanged on
 *          a zero-length curve
 */
function reparameterize(samples: Sample[], cubic: Cubic): Sample[] {
  const [p0, p1, p2, p3] = cubic;
  const d0 = times(minus(p1, p0), 3);
  const d1 = times(minus(p2, p1), 3);
  const d2 = times(minus(p3, p2), 3);
  const e0 = times(minus(d1, d0), 2);
  const e1 = times(minus(d2, d1), 2);
  return samples.map(({ point, t }) => {
    const s = 1 - t;
    const off = minus(pointAt(cubic, t), point);
    const velocity = plus(
      plus(times(d0, s * s), times(d1, 2 * s * t)),
      times(d2, t * t),
    );
    const acceleration = plus(times(e0, s), times(e1, t));
    const slope = dot(velocity, velocity) + dot(off, acceleration);
    // On a zero-length curve this is 0/0, so no step.
    const step = dot(off, velocity) / slope || 0;
    return { point, t: Math.min(1, Math.max(0, t - step)) };
  });
}

/**
 * A close first fit is refined up to `REFITS` times; a far one isn't worth it,
 * as only splitting helps.
 *
 * @param piece - the piece
 * @param error - the tolerance, squared
 * @returns the curve, if it fits; else the index of the worst
 *          point, to split at
 */
function fitPiece(piece: Piece, error: number): Cubic | number {
  let samples = chordSamples(piece.points);
  let cubic = fitCubic(samples, piece);
  let worst = worstFit(samples, cubic);
  for (
    let refit = 0;
    refit < REFITS && worst.error > error && worst.error < 4 * error;
    refit++
  ) {
    samples = reparameterize(samples, cubic);
    cubic = fitCubic(samples, piece);
    worst = worstFit(samples, cubic);
  }
  return worst.error > error ? worst.index : cubic;
}

/**
 * Philip J.  Schneider's algorithm ("An Algorithm for Automatically Fitting
 * Digitized Curves", Graphics Gems, 1990), as in paper.js:  one cubic if it
 * fits, else split at the worst point and fit each side.  Both sides of
 * a split share the stroke's direction across it, so they meet smoothly,
 * unless the stroke doubles back exactly there, which leaves a cusp.
 * The run's ends take the stroke's own directions, so its corners stay sharp.
 *
 * An explicit stack, left side on top, keeps the order without recursing
 * once per split.
 *
 * @param run - at least two points, without repeats
 * @param tolerance - in drawing units
 * @param reach - for tangents, in drawing units (see `TANGENT_REACH`)
 * @returns the curves, in order
 */
function fitRun(run: Point[], tolerance: number, reach: number): Cubic[] {
  const last = run.length - 1;
  const [start] = run;
  const end = run[last];
  assert('A run has ends', start && end);
  const cubics: Cubic[] = [];
  const stack: Piece[] = [
    {
      points: run,
      out: direction(start, toward(run, 0, 1, reach)),
      into: direction(end, toward(run, last, -1, reach)),
    },
  ];
  for (let piece = stack.pop(); piece; piece = stack.pop()) {
    const fit = fitPiece(piece, tolerance * tolerance);
    if (typeof fit !== 'number') {
      cubics.push(fit);
      continue;
    }
    const { points } = piece;
    const at = points[fit];
    assert('A piece splits at one of its points', at);
    const before = toward(points, fit, -1, reach);
    const after = toward(points, fit, 1, reach);
    const across = unit(minus(after, before));
    stack.push(
      {
        points: points.slice(fit),
        out: across ?? direction(at, after),
        into: piece.into,
      },
      {
        points: points.slice(0, fit + 1),
        out: piece.out,
        into: across ? times(across, -1) : direction(at, before),
      },
    );
  }
  return cubics;
}

/**
 * Splits a freehand stroke at its corners, keeping them exactly where drawn,
 * then makes each run a line if it's nearly straight, or else as few cubics
 * as fit within the tolerance.  The cubics pass near the points, not through
 * them, so jitter is smoothed rather than traced:  a drawn wave comes out
 * smooth, and a drawn L square.
 *
 * @param points - in drawing order
 * @param tolerance - in drawing units
 * @param pixel - a screen pixel's size in drawing units,
 *                for the screen-px constants
 * @returns the path's commands; a stroke that never moved is a zero-length
 *          line, which a round cap draws as a dot
 */
export function smoothPath(
  points: Point[],
  tolerance: number,
  pixel: number,
): PathCommand[] {
  const unique = withoutRepeats(points);
  const [start] = unique;
  if (!start) return [];
  const commands: PathCommand[] = [{ type: 'M', values: [start.x, start.y] }];
  if (unique.length === 1) {
    return [...commands, { type: 'L', values: [start.x, start.y] }];
  }
  const runs: Point[][] = [];
  let from = 0;
  for (const corner of findCorners(unique, pixel)) {
    runs.push(unique.slice(from, corner + 1));
    from = corner;
  }
  runs.push(unique.slice(from));
  for (const run of runs) {
    const [a] = run;
    const b = run.at(-1);
    assert('A run has ends', a && b);
    const { width, height } = boundsOfPoints(run);
    const fit = Math.min(
      tolerance,
      RELATIVE_TOLERANCE * Math.hypot(width, height),
    );
    const straight = run.every(
      (point) => distanceToSegment(point, a, b) <= STRAIGHTNESS * fit,
    );
    if (straight) {
      commands.push({ type: 'L', values: [b.x, b.y] });
      continue;
    }
    for (const [, c1, c2, end] of fitRun(run, fit, TANGENT_REACH * pixel)) {
      commands.push({
        type: 'C',
        values: [c1.x, c1.y, c2.x, c2.y, end.x, end.y],
      });
    }
  }
  return commands;
}
