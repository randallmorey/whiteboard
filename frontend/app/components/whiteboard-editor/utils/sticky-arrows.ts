import { assert } from '@ember/debug';
import {
  angleOf,
  applyMatrix,
  inflateRect,
  rectsIntersect,
  rotationAbout,
  similarityBetween,
  translation,
  type AffineMatrix,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
import {
  mapNodes,
  type Point,
  type Shape,
  type Subpath,
} from 'whiteboard-frontend/utils/path-data';
import {
  nearestOnShape,
  pointAt,
  spotOnShape,
  type Spot,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import {
  eitherSide,
  endDirection,
  endingAt,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-arrow';

/**
 * Drawing units of gap an arrow's end's ink may leave to another path's and
 * still be attached to it (see `attachedEnds`):  about a fingertip at full
 * size, so an arrow drawn close to a box follows it, as drawn, without having
 * to touch it.  In drawing units, not screen px, so whether an arrow follows
 * doesn't depend on the zoom.
 */
export const ATTACH_GAP = 12;

/**
 * Drawing units a curve may be off as it's measured (see `nearestOnShape`):
 * a hundredth, as path data keeps no finer.
 */
const TOLERANCE = 0.01;

/**
 * Which of an arrow's ends are attached:  its tail's start, its tip, or both.
 */
export type Ends = 'start' | 'end' | 'both';

/**
 * A stored arrow, as `arrowParts` reads it:  its tail, every subpath before
 * the head, so an arrow erased in two still counts; its head, an open `V`;
 * where its tail starts; and where it points.
 */
export interface ArrowParts {
  tail: Shape;
  head: Subpath;
  start: Point;
  tip: Point;
}

/**
 * A path an arrow may be attached to:  its shape, its stroke's width and its
 * shape's bounds (see `pathBounds`), in drawing units.
 */
export interface Target {
  shape: Shape;
  width: number;
  bounds: Rect;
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
 * @param a - one vector
 * @param b - another
 * @returns their dot product, positive where they point the same way
 */
function dot(a: Point, b: Point): number {
  return a.x * b.x + a.y * b.y;
}

/**
 * @param point - a point
 * @returns it, as a rectangle with no area
 */
function rectAt(point: Point): Rect {
  return { x: point.x, y: point.y, width: 0, height: 0 };
}

/**
 * Reads an arrow from its shape alone, as nothing else marks one:  at least
 * two subpaths, the last an open `V` of three anchors and no handles,
 * its middle exactly where the subpath before it ends, and both its barbs
 * pointing back along that subpath's end (see `endDirection`), on either side
 * of it (see `eitherSide`).  The barbs needn't be alike, so a head skewed by
 * an uneven scale still counts.  As the editor writes an arrow, its head
 * always comes last, even one joined at its tail's start (see `joinHead`).
 * A shape whose head has been erased or edited is no longer an arrow.
 *
 * @param shape - a path's shape
 * @returns its parts, if it's an arrow
 */
export function arrowParts(shape: Shape): ArrowParts | undefined {
  const head = shape.at(-1);
  // Cheapest first:  most paths' last subpath isn't three anchors.
  if (head?.nodes.length !== 3 || head.closed || shape.length < 2) {
    return undefined;
  }
  const [first, middle, last] = head.nodes;
  const tail = shape.slice(0, -1);
  const line = tail.at(-1);
  const start = tail[0]?.nodes[0]?.point;
  assert('A head has three anchors', first && middle && last);
  assert('A tail has an anchor', line && start);
  if (head.nodes.some((node) => node.in || node.out)) return undefined;
  const end = line.nodes.at(-1)?.point;
  const tip = middle.point;
  if (line.closed || end?.x !== tip.x || end.y !== tip.y) return undefined;
  const direction = endDirection(line);
  if (!direction) return undefined;
  const backward = { x: -direction.x, y: -direction.y };
  const a = minus(first.point, tip);
  const b = minus(last.point, tip);
  if (dot(a, backward) <= 0 || dot(b, backward) <= 0) return undefined;
  if (!eitherSide(backward, a, b)) return undefined;
  return { tail, head, start, tip };
}

/**
 * An end is attached to a path where their inks are close:  where it's no
 * farther from the path's line than half of each's stroke width,
 * and `ATTACH_GAP`.  Only the line counts, so an end inside a closed shape,
 * away from its outline, isn't attached.  Paths whose bounds are out of reach
 * aren't measured.
 *
 * @param arrow - the arrow's parts (see `arrowParts`)
 * @param width - its stroke's width
 * @param targets - the paths it may be attached to
 * @returns which of its ends are attached to any of them, if any are
 */
export function attachedEnds(
  arrow: ArrowParts,
  width: number,
  targets: readonly Target[],
): Ends | undefined {
  /**
   * @param point - an end
   * @returns whether it's close to any target
   */
  const near = (point: Point) =>
    targets.some((target) => {
      const reach = (width + target.width) / 2 + ATTACH_GAP;
      return (
        rectsIntersect(inflateRect(target.bounds, reach), rectAt(point)) &&
        nearestOnShape(point, target.shape, TOLERANCE).distance <= reach
      );
    });
  const start = near(arrow.start);
  const end = near(arrow.tip);
  if (start && end) return 'both';
  if (start) return 'start';
  return end ? 'end' : undefined;
}

/**
 * Takes an arrow's start and tip elsewhere.  The tail is mapped by the one
 * turn, uniform scale and shift that takes its start and tip there
 * (see `similarityBetween`), so it keeps its hand-drawn curve exactly.
 * The head is only turned as the tail is, and moved to the new tip, so it
 * keeps its size, as a stroke keeps its width.
 *
 * @param arrow - the arrow's parts (see `arrowParts`)
 * @param from - where its tail starts now
 * @param to - where it points now
 * @param whole - what maps an arrow too short to have a direction
 *                (see `MIN_CHORD`)
 * @returns the arrow's new shape, unrounded
 */
function placeArrow(
  arrow: ArrowParts,
  from: Point,
  to: Point,
  whole: AffineMatrix,
): Shape {
  const { tail, head, start, tip } = arrow;
  const turn = similarityBetween(start, tip, from, to);
  if (!turn) return mapNodes([...tail, head], whole);
  const lines = mapNodes(tail, turn);
  const line = lines.pop();
  assert('An arrow has a tail', line);
  // Exactly at the tip, as the head's middle is, so it's still an arrow.
  lines.push(endingAt(line, to));
  return [...lines, headAt(arrow, to, angleOf(turn))];
}

/**
 * @param arrow - the arrow's parts (see `arrowParts`)
 * @param to - where it points now
 * @param angle - how far its head turns, in radians
 * @returns its head, turned about its tip, and moved there
 */
function headAt(arrow: ArrowParts, to: Point, angle: number): Subpath {
  const { head, tip } = arrow;
  const spin = rotationAbout({ x: 0, y: 0 }, angle);
  const nodes = head.nodes.map(({ point }) => {
    const turned = applyMatrix(spin, minus(point, tip));
    return { point: { x: to.x + turned.x, y: to.y + turned.y } };
  });
  return { nodes, closed: false };
}

/**
 * Where an arrow goes as what its ends are attached to is moved by `matrix`:
 * each attached end is mapped by it, and an end that isn't stays put,
 * and the rest of it goes with them (see `placeArrow`).  With both ends
 * attached to a move, turn or uniform scale, the tail is mapped by
 * `matrix` itself.  If neither end moves, the arrow is as it was.
 *
 * An arrow too short to have a direction (see `MIN_CHORD`) is mapped by
 * `matrix` whole, with both ends attached, or else moved as its
 * attached end moves.
 *
 * Peers draw others' arrows this way (see `docs/api.md` §6), so it must
 * stay as it is.
 *
 * @param arrow - the arrow's parts (see `arrowParts`)
 * @param ends - which are attached
 * @param matrix - what they're attached to is mapped by,
 *                 in drawing coordinates
 * @returns the arrow's new shape, unrounded
 */
export function followArrow(
  arrow: ArrowParts,
  ends: Ends,
  matrix: AffineMatrix,
): Shape {
  const { start, tip } = arrow;
  const from = ends === 'end' ? start : applyMatrix(matrix, start);
  const to = ends === 'start' ? tip : applyMatrix(matrix, tip);
  return placeArrow(
    arrow,
    from,
    to,
    ends === 'both'
      ? matrix
      : // Only one end moved, so the other's part of this is nothing.
        translation(
          from.x - start.x + to.x - tip.x,
          from.y - start.y + to.y - tip.y,
        ),
  );
}

/**
 * What an arrow's end is attached to:  a path being reshaped, the place on it
 * nearest the end (see `Spot`), and where that was before.
 */
export interface Attachment<T> {
  target: T;
  spot: Spot;
  from: Point;
}

/**
 * What each of an arrow's ends is attached to; at least one is.
 */
export interface Attachments<T> {
  start?: Attachment<T>;
  end?: Attachment<T>;
}

/**
 * Finds where on them an arrow is attached to paths about to have some of
 * their points moved, which no one matrix describes (see `followReshape`).
 *
 * @param arrow - the arrow's parts (see `arrowParts`)
 * @param ends - which are attached (see `attachedEnds`)
 * @param targets - the paths, at least one, as they are before
 * @returns the nearest place to each attached end, on any of them
 */
export function findAttachments<T extends { shape: Shape }>(
  arrow: ArrowParts,
  ends: Ends,
  targets: readonly T[],
): Attachments<T> {
  /**
   * @param point - an attached end
   * @returns what it's attached to
   */
  const nearest = (point: Point): Attachment<T> => {
    const [first, ...rest] = targets.map((target) => ({
      target,
      ...spotOnShape(point, target.shape, TOLERANCE),
    }));
    assert('An arrow is attached to a path', first);
    const { target, spot } = rest.reduce(
      (best, found) => (found.distance < best.distance ? found : best),
      first,
    );
    return { target, spot, from: pointAt(target.shape, spot) };
  };
  const attachments: Attachments<T> = {};
  if (ends !== 'end') attachments.start = nearest(arrow.start);
  if (ends !== 'start') attachments.end = nearest(arrow.tip);
  return attachments;
}

/**
 * Where an arrow goes as some of the points of what it's attached to move:
 * each attached end shifts as far as the place it's attached at does, so it
 * keeps its gap, and an end that isn't stays put, and the rest of it goes
 * with them (see `placeArrow`).  Moved whole, a path shifts it as
 * `followArrow` does.
 *
 * Peers draw others' arrows this way too (see `docs/api.md` §6).
 *
 * @param arrow - the arrow's parts (see `arrowParts`)
 * @param attachments - what its ends are attached to
 * @param shapeOf - gives a path's shape as it is now, with as many
 *                  points as it had
 * @returns the arrow's new shape, unrounded
 */
export function followReshape<T>(
  arrow: ArrowParts,
  attachments: Attachments<T>,
  shapeOf: (target: T) => Shape,
): Shape {
  const { start, end } = attachments;
  /**
   * @param attachment - what an end is attached to, if anything
   * @returns how far that has moved
   */
  const shift = (attachment: Attachment<T> | undefined): Point => {
    if (!attachment) return { x: 0, y: 0 };
    const { target, spot, from } = attachment;
    return minus(pointAt(shapeOf(target), spot), from);
  };
  const a = shift(start);
  const b = shift(end);
  // Its ends are as good as one point, if it's mapped whole.
  const whole = end ? b : a;
  return placeArrow(
    arrow,
    { x: arrow.start.x + a.x, y: arrow.start.y + a.y },
    { x: arrow.tip.x + b.x, y: arrow.tip.y + b.y },
    translation(whole.x, whole.y),
  );
}

/**
 * Puts an arrow's head back on its tail once the tail's own points have moved,
 * turned as far as the tail's end has (see `endDirection`).
 *
 * @param arrow - the arrow's parts, before (see `arrowParts`)
 * @param tail - its tail now
 * @returns the arrow's new shape
 */
export function reheaded(arrow: ArrowParts, tail: Shape): Shape {
  const before = arrow.tail.at(-1);
  const line = tail.at(-1);
  const end = line?.nodes.at(-1);
  assert('An arrow has a tail', before && line && end);
  const was = endDirection(before);
  // It has none if its last points now meet, so then the head keeps its own.
  const is = endDirection(line) ?? was;
  assert('An arrow’s tail ends in a direction', was && is);
  const angle = Math.atan2(is.y, is.x) - Math.atan2(was.y, was.x);
  return [...tail, headAt(arrow, end.point, angle)];
}
