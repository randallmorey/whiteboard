import { assert } from '@ember/debug';
import { distanceToSegment } from 'whiteboard-frontend/utils/geometry';
import {
  segments,
  type Node,
  type PathCommand,
  type Point,
  type Shape,
  type Subpath,
} from 'whiteboard-frontend/utils/path-data';
import { pointOnSegment } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import {
  findCorners,
  smoothPath,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/smooth-path';
import {
  closedLoop,
  distance,
  loopCorners,
  resample,
  RESAMPLE_PX,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-shape';

/**
 * Screen px:  the shortest tail an arrow is recognized with, along the stroke.
 * A shorter one is more likely a letter's stroke, such as a `k`'s,
 * than an arrow.
 */
export const MIN_ARROW_PX = 40;

/**
 * Screen px:  the shortest barb.  A retraced head's second barb needs
 * `CORNER_WINDOW_LONG` too, for the turn back at the tip to be found.
 */
export const MIN_BARB_PX = 8;

/**
 * How many times its longer barb the tail must be at least, so a zigzag whose
 * strokes are all alike isn't taken for an arrow.
 */
export const TAIL_TO_BARB = 1.5;

/**
 * 10°, in radians:  the least a barb may turn from the tail's backward
 * direction, as one along the tail is a retrace, not a barb.
 */
export const MIN_BARB_ANGLE = Math.PI / 18;

/**
 * 75°, in radians:  the most a barb may turn from the tail's
 * backward direction.  One nearer square, or pointing forward, makes a `T`,
 * a `Y` or a zigzag, not a head.
 */
export const MAX_BARB_ANGLE = (5 * Math.PI) / 12;

/**
 * The most the longer barb may be over the shorter, as a hand draws a head's
 * barbs about alike.
 */
export const BARB_RATIO = 2.5;

/**
 * Of a barb:  how near the stroke must come back to the tip, where a retraced
 * head turns back for its second barb, or where a closed one ends.
 */
export const RETURN_GAP = 0.35;

/**
 * Of a stretch's chord:  the farthest any of it may stray from the chord and
 * still be straight, as a barb or a closed head's side is.
 */
export const BARB_STRAIGHTNESS = 0.2;

/**
 * Screen px any stretch may stray from its chord however short,
 * for the hand's jitter.
 */
export const BARB_STRAIGHTNESS_PX = 2;

/**
 * 20°, in radians:  the narrowest a clean head's barbs turn from its tail.
 */
export const HEAD_MIN_ANGLE = Math.PI / 9;

/**
 * 45°, in radians:  the widest a clean head's barbs turn from its tail.
 */
export const HEAD_MAX_ANGLE = Math.PI / 4;

/**
 * Of the tail:  the longest a clean head's barbs are, so a head never
 * outgrows its tail.
 */
export const HEAD_SHARE = 0.5;

/**
 * Screen px a separate head's tip may always miss the tail's end by,
 * as a hand can't land a small head any more exactly.
 */
export const APEX_GAP_PX = 16;

/**
 * Of a separate head's mean arm:  how far its tip may miss the tail's end.
 */
export const APEX_GAP = 0.5;

/**
 * Screen px of the tail, just before the tip, left out as it's smoothed:
 * a hand rounds into the head, and the tip found may be a little past it,
 * either of which would bend the tail's end toward a barb.  The tail is then
 * carried on to the tip (see `endingAt`).
 */
export const TIP_TRIM_PX = 6;

/**
 * Pieces each curve of a tail is sampled in, to measure its length.
 */
const LENGTH_SAMPLES = 16;

/**
 * A head as drawn:  where it points, and its barbs' or arms' ends.
 */
export interface Head {
  tip: Point;
  ends: [Point, Point];
}

/**
 * A drawn head that fits a tail:  how long its barbs are, on average,
 * the longer of them, and how far they turn from the tail, on average.
 */
interface Fit {
  length: number;
  longest: number;
  halfAngle: number;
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
 * @returns its length
 */
function norm(a: Point): number {
  return Math.hypot(a.x, a.y);
}

/**
 * @param a - one vector
 * @param b - another
 * @returns the cross product's z, positive where `b` turns clockwise from
 *          `a` on screen
 */
function cross(a: Point, b: Point): number {
  return a.x * b.y - a.y * b.x;
}

/**
 * @param a - one vector, not zero
 * @param b - another, not zero
 * @returns the angle between them, from 0 to 180°, in radians
 */
function angleBetween(a: Point, b: Point): number {
  const cos = (a.x * b.x + a.y * b.y) / (norm(a) * norm(b));
  return Math.acos(Math.min(1, Math.max(-1, cos)));
}

/**
 * @param value - the number
 * @param low - the least it may be
 * @param high - the most
 * @returns it, kept between them
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * @param stretch - part of a stroke, on screen
 * @param from - its chord's start
 * @param to - its chord's end
 * @returns whether it stays near the chord throughout
 *          (see `BARB_STRAIGHTNESS`)
 */
function straight(stretch: Point[], from: Point, to: Point): boolean {
  const most = Math.max(
    BARB_STRAIGHTNESS * distance(from, to),
    BARB_STRAIGHTNESS_PX,
  );
  return stretch.every((point) => distanceToSegment(point, from, to) <= most);
}

/**
 * @param commands - absolute, starting with an `M`, as `smoothPath` gives
 * @returns them as one subpath, unrounded
 */
export function subpathOf(commands: PathCommand[]): Subpath {
  const nodes: Node[] = [];
  for (const { type, values } of commands) {
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x = 0, y = 0] = values;
    if (type === 'C') {
      const last = nodes.at(-1);
      if (last) last.out = { x: x1, y: y1 };
      nodes.push({ point: { x, y }, in: { x: x2, y: y2 } });
    } else {
      nodes.push({ point: { x: x1, y: y1 } });
    }
  }
  return { nodes, closed: false };
}

/**
 * Draws the same, the other way, so its start becomes its end.
 *
 * @param subpath - an open subpath
 * @returns it reversed, each anchor's handles swapped
 */
export function reversed(subpath: Subpath): Subpath {
  return {
    nodes: [...subpath.nodes].reverse().map((node) => {
      const turned: Node = { point: node.point };
      if (node.out) turned.in = node.out;
      if (node.in) turned.out = node.in;
      return turned;
    }),
    closed: subpath.closed,
  };
}

/**
 * Taken from the last segment as it's drawn:  a cubic's last handle, or its
 * first if that's on the end, or else its start, so a head lines up with
 * a curve where it ends.
 *
 * @param subpath - an open subpath
 * @returns the unit direction it ends in, or `undefined` if its last segment
 *          has no length
 */
export function endDirection(subpath: Subpath): Point | undefined {
  const end = subpath.nodes.at(-1);
  const previous = subpath.nodes.at(-2);
  if (!end || !previous) return undefined;
  for (const from of [end.in, previous.out, previous.point]) {
    if (!from) continue;
    const along = minus(end.point, from);
    const length = norm(along);
    if (length > 0) return { x: along.x / length, y: along.y / length };
  }
  return undefined;
}

/**
 * Its last anchor is moved, with its handle, so a curve still ends heading
 * the same way.
 *
 * @param subpath - an open subpath
 * @param point - where it should end
 * @returns it, ending there
 */
export function endingAt(subpath: Subpath, point: Point): Subpath {
  const nodes = [...subpath.nodes];
  const last = nodes.pop();
  assert('A subpath has an anchor', last);
  const moved: Node = { point };
  // An open subpath's last anchor has no handle out.
  if (last.in) {
    moved.in = {
      x: last.in.x + point.x - last.point.x,
      y: last.in.y + point.y - last.point.y,
    };
  }
  return { nodes: [...nodes, moved], closed: subpath.closed };
}

/**
 * Its first anchor is moved, with its handle, as `endingAt` moves the last.
 *
 * @param subpath - an open subpath
 * @param point - where it should start
 * @returns it, starting there
 */
export function startingAt(subpath: Subpath, point: Point): Subpath {
  return reversed(endingAt(reversed(subpath), point));
}

/**
 * @param subpath - an open subpath
 * @returns its length, its curves measured as `LENGTH_SAMPLES` lines
 */
export function lengthOf(subpath: Subpath): number {
  let total = 0;
  for (const segment of segments([subpath])) {
    if (!segment.controls) {
      total += distance(segment.start, segment.end);
      continue;
    }
    let from = segment.start;
    for (let index = 1; index <= LENGTH_SAMPLES; index++) {
      const to = pointOnSegment(segment, index / LENGTH_SAMPLES);
      total += distance(from, to);
      from = to;
    }
  }
  return total;
}

/**
 * @param backward - the unit direction back along a tail from its end
 * @param a - one barb, from the tip
 * @param b - the other
 * @returns whether the barbs are on either side of the tail's line,
 *          neither on it
 */
export function eitherSide(backward: Point, a: Point, b: Point): boolean {
  return cross(backward, a) * cross(backward, b) < 0;
}

/**
 * A head fits a tail if its barbs are long enough and about alike
 * (see `MIN_BARB_PX` and `BARB_RATIO`), each points back along the tail
 * (see `MIN_BARB_ANGLE` and `MAX_BARB_ANGLE`), and they're on
 * either side of it.
 *
 * @param head - as drawn
 * @param backward - the unit direction back along the tail from its end
 * @returns how it fits, or `undefined` if it doesn't
 */
function fit(head: Head, backward: Point): Fit | undefined {
  const a = minus(head.ends[0], head.tip);
  const b = minus(head.ends[1], head.tip);
  const [la, lb] = [norm(a), norm(b)];
  const shorter = Math.min(la, lb);
  const longest = Math.max(la, lb);
  if (shorter < MIN_BARB_PX || longest > BARB_RATIO * shorter) return undefined;
  const [first, second] = [
    angleBetween(a, backward),
    angleBetween(b, backward),
  ];
  /**
   * @param angle - a barb's, from the tail's backward direction
   * @returns whether it points back (see `MIN_BARB_ANGLE`)
   */
  const turns = (angle: number) =>
    angle >= MIN_BARB_ANGLE && angle <= MAX_BARB_ANGLE;
  if (!turns(first) || !turns(second)) return undefined;
  if (!eitherSide(backward, a, b)) return undefined;
  return { length: (la + lb) / 2, longest, halfAngle: (first + second) / 2 };
}

/**
 * @param fitted - how the drawn head fits its tail
 * @param tail - the tail's length
 * @returns whether the tail is long enough for it (see `MIN_ARROW_PX`
 *          and `TAIL_TO_BARB`)
 */
function longEnough(fitted: Fit, tail: number): boolean {
  return tail >= MIN_ARROW_PX && tail >= TAIL_TO_BARB * fitted.longest;
}

/**
 * Symmetrical about the tail, whatever was drawn.
 *
 * @param tip - where it points
 * @param direction - the unit direction it points in, the tail's at its end
 * @param length - each barb's length
 * @param halfAngle - how far each barb turns from the tail, in radians
 * @returns an open `V`:  one barb's end, the tip, then the other's end
 */
export function arrowHead(
  tip: Point,
  direction: Point,
  length: number,
  halfAngle: number,
): Subpath {
  const cos = Math.cos(halfAngle);
  const sin = Math.sin(halfAngle);
  /**
   * @param side - 1 for one barb, -1 for the other
   * @returns that barb's end
   */
  const barb = (side: number) => ({
    x: tip.x - length * (direction.x * cos - side * direction.y * sin),
    y: tip.y - length * (direction.y * cos + side * direction.x * sin),
  });
  return {
    nodes: [{ point: barb(1) }, { point: tip }, { point: barb(-1) }],
    closed: false,
  };
}

/**
 * @param tip - where it points
 * @param direction - the unit direction it points in
 * @param fitted - how the drawn head fit its tail
 * @param tail - the tail's length
 * @returns the clean head:  as long as the drawn barbs on average, but no
 *          more than `HEAD_SHARE` of the tail, and turned as they were on
 *          average, from `HEAD_MIN_ANGLE` to `HEAD_MAX_ANGLE`
 */
function cleanHead(
  tip: Point,
  direction: Point,
  fitted: Fit,
  tail: number,
): Subpath {
  return arrowHead(
    tip,
    direction,
    Math.min(fitted.length, HEAD_SHARE * tail),
    clamp(fitted.halfAngle, HEAD_MIN_ANGLE, HEAD_MAX_ANGLE),
  );
}

/**
 * @param points - in drawing order
 * @param along - how far along them to stop, no farther than they go
 * @returns them up to that far along, ending exactly there
 */
function upTo(points: Point[], along: number): Point[] {
  const kept: Point[] = [];
  let walked = 0;
  for (const point of points) {
    const from = kept.at(-1);
    const step = from ? distance(from, point) : 0;
    // Short of `along` until now, so a step that gets there has length.
    if (from && walked + step >= along) {
      const t = (along - walked) / step;
      kept.push({
        x: from.x + (point.x - from.x) * t,
        y: from.y + (point.y - from.y) * t,
      });
      break;
    }
    walked += step;
    kept.push(point);
  }
  return kept;
}

/**
 * Recognizes a stroke drawn as an arrow without lifting:  a tail, of any
 * shape, then a head at its end, either retraced (tip, one barb, back to
 * the tip, the other barb) or closed (tip, one barb, the other, back to
 * the tip).  Only the last three corners are looked at, so the tail may curve
 * or bend as it likes.  Better an arrow missed than one the hand didn't mean,
 * so the head must be straight-barbed and point back along a long enough tail
 * (see `fit`).  Measured on screen, so it works alike at any zoom.
 *
 * The tail is kept as drawn, only smoothed (see `smoothPath`), up to the tip
 * (see `TIP_TRIM_PX`), and the head is replaced with a clean one in line with
 * the tail's last segment, as drawn (see `endDirection` and `cleanHead`).
 *
 * @param points - the stroke, on screen, in drawing order; at least one
 * @param tolerance - the smoothing tolerance, in screen px
 * @returns the arrow, in screen coordinates:  the tail, then the head, as two
 *          open subpaths; `undefined` if it's not clearly one
 */
export function recognizeArrow(
  points: Point[],
  tolerance: number,
): Shape | undefined {
  const spaced = resample(points, RESAMPLE_PX);
  const corners = findCorners(spaced, 1);
  if (corners.length < 3) return undefined;
  const [c1, c2, c3] = corners.slice(-3) as [number, number, number];
  const tip = spaced[c1];
  const first = spaced[c2];
  const turn = spaced[c3];
  const end = spaced.at(-1);
  assert('Each corner is a point', tip && first && turn && end);
  const barb = distance(tip, first);
  let ends: [Point, Point];
  if (distance(turn, tip) <= RETURN_GAP * barb) {
    // Retraced:  back to the tip, then out along the second barb.
    ends = [first, end];
  } else if (
    distance(end, tip) <=
    RETURN_GAP * Math.max(barb, distance(tip, turn))
  ) {
    // Closed:  across to the second barb's end, then back to the tip.
    ends = [first, turn];
  } else {
    return undefined;
  }
  // Each stretch of the head is straight:  out, across or back, then the last.
  const stretches: [Point[], Point, Point][] = [
    [spaced.slice(c1, c2 + 1), tip, first],
    [spaced.slice(c2, c3 + 1), first, turn],
    [spaced.slice(c3), turn, end],
  ];
  if (!stretches.every(([stretch, from, to]) => straight(stretch, from, to))) {
    return undefined;
  }
  const length = c1 * RESAMPLE_PX;
  const trimmed = upTo(points, Math.max(length - TIP_TRIM_PX, length / 2));
  const tail = endingAt(subpathOf(smoothPath(trimmed, tolerance, 1)), tip);
  const direction = endDirection(tail);
  /* istanbul ignore if -- a smoothed tail, ended at the tip, always ends
     with some length, but better no arrow than a crash if it didn't */
  if (!direction) return undefined;
  const fitted = fit({ tip, ends }, { x: -direction.x, y: -direction.y });
  if (!fitted || !longEnough(fitted, length)) return undefined;
  return [tail, cleanHead(tip, direction, fitted, length)];
}

/**
 * A separate head:  a `V` with one corner, its tip, between two straight arms,
 * or a small closed triangle, any of whose corners may be its tip, as only
 * the tail it's drawn at says which.
 *
 * @param points - the stroke, on screen, in drawing order; at least one
 * @returns the heads it could be, in order:  none if it's neither
 */
export function recognizeArrowHead(points: Point[]): Head[] {
  const spaced = resample(points, RESAMPLE_PX);
  const corners = findCorners(spaced, 1);
  const [start] = spaced;
  const end = spaced.at(-1);
  const [corner, ...more] = corners;
  if (corner !== undefined && more.length === 0) {
    const tip = spaced[corner];
    assert('A corner is a point', start && end && tip);
    if (
      straight(spaced.slice(0, corner + 1), start, tip) &&
      straight(spaced.slice(corner), tip, end)
    ) {
      return [{ tip, ends: [start, end] }];
    }
    return [];
  }
  const loop = closedLoop(points, 0);
  if (!loop || loop.length < 3) return [];
  const vertices = loopCorners(loop);
  if (vertices.length !== 3) return [];
  const [v1, v2, v3] = vertices as [number, number, number];
  const sides = (
    [
      [v1, v2],
      [v2, v3],
      [v3, v1],
    ] as const
  ).map(([from, to]) =>
    to > from
      ? loop.slice(from, to + 1)
      : [...loop.slice(from), ...loop.slice(0, to + 1)],
  );
  const [a, b, c] = [loop[v1], loop[v2], loop[v3]];
  assert('Each corner is a point', a && b && c);
  const straightSides = sides.every((side) => {
    const [from] = side;
    const to = side.at(-1);
    return !!from && !!to && straight(side, from, to);
  });
  if (!straightSides) return [];
  return [
    { tip: a, ends: [b, c] },
    { tip: b, ends: [c, a] },
    { tip: c, ends: [a, b] },
  ];
}

/**
 * Fits a separate head to the end of a tail, or else to its start:  its tip
 * must be near there (see `APEX_GAP_PX` and `APEX_GAP`), and it must fit
 * the tail as a one-stroke arrow's head does (see `fit`).  The head is
 * replaced with a clean one, at the tail's very end and in line with it
 * (see `cleanHead`), and the tail is left as it is.
 *
 * @param tail - the stroke before, on screen
 * @param points - the head's stroke, on screen, in drawing order
 * @returns the clean head, on screen, and whether it's at the tail's start,
 *          which the tail must be reversed for; `undefined` if it doesn't fit
 */
export function attachHead(
  tail: Subpath,
  points: Point[],
): { head: Subpath; atStart: boolean } | undefined {
  if (tail.closed || tail.nodes.length < 2) return undefined;
  const heads = recognizeArrowHead(points);
  if (heads.length === 0) return undefined;
  const length = lengthOf(tail);
  for (const atStart of [false, true]) {
    const line = atStart ? reversed(tail) : tail;
    const tip = line.nodes.at(-1)?.point;
    const direction = endDirection(line);
    if (!tip || !direction) continue;
    const backward = { x: -direction.x, y: -direction.y };
    for (const head of heads) {
      const fitted = fit(head, backward);
      if (!fitted || !longEnough(fitted, length)) continue;
      const gap = Math.max(APEX_GAP_PX, APEX_GAP * fitted.length);
      if (distance(head.tip, tip) > gap) continue;
      return { head: cleanHead(tip, direction, fitted, length), atStart };
    }
  }
  return undefined;
}
