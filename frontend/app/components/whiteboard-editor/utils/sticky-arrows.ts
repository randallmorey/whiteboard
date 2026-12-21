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
import { nearestOnShape } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import {
  arrowHead,
  eitherSide,
  endDirection,
  endingAt,
  startingAt,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-arrow';

/**
 * Screen px an arrow's end may be from another path's ink, as it's drawn,
 * and still be placed on that path's line (see `snapArrow`):
 * about a fingertip, so an arrow drawn up to a box meets it, without one
 * drawn near a box on purpose being pulled onto it.
 */
export const SNAP_PX = 12;

/**
 * Drawing units of gap an arrow's end's ink may leave to another path's and
 * still be attached to it (see `attachedEnds`):  as much as `SNAP_PX` at
 * full size, so an arrow drawn close to a box follows it, whether or not
 * it was placed on it.  In drawing units, not screen px, so whether
 * an arrow follows doesn't depend on the zoom.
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
 * farther from the path's line than half of each's stroke width, and
 * `ATTACH_GAP`.
 * Only the line counts, so an end inside a closed shape, away from its
 * outline, isn't attached.  Paths whose bounds are out of reach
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
 * Where an arrow goes as what its ends are attached to is moved by `matrix`:
 * each attached end is mapped by it, and an end that isn't stays put.
 * The tail is mapped by the one turn, uniform scale and shift that takes its
 * start and tip there (see `similarityBetween`), so it keeps its hand-drawn
 * curve exactly; with both ends attached to a move, turn or uniform scale,
 * that's `matrix` itself.  The head is only turned as the tail is, and moved
 * to the new tip, so it keeps its size, as a stroke keeps its width.
 * If neither end moves, the arrow is as it was.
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
  const { tail, head, start, tip } = arrow;
  const from = ends === 'end' ? start : applyMatrix(matrix, start);
  const to = ends === 'start' ? tip : applyMatrix(matrix, tip);
  const turn = similarityBetween(start, tip, from, to);
  if (!turn) {
    const whole = [...tail, head];
    if (ends === 'both') return mapNodes(whole, matrix);
    // Only one end moved, so the other's part of this is nothing.
    return mapNodes(
      whole,
      translation(
        from.x - start.x + to.x - tip.x,
        from.y - start.y + to.y - tip.y,
      ),
    );
  }
  const lines = mapNodes(tail, turn);
  const line = lines.pop();
  assert('An arrow has a tail', line);
  // Exactly at the tip, as the head's middle is, so it's still an arrow.
  lines.push(endingAt(line, to));
  const spin = rotationAbout({ x: 0, y: 0 }, angleOf(turn));
  const barbs = head.nodes.map(({ point }) => {
    const turned = applyMatrix(spin, minus(point, tip));
    return { point: { x: to.x + turned.x, y: to.y + turned.y } };
  });
  return [...lines, { nodes: barbs, closed: false }];
}

/**
 * Places an arrow's ends on what they were drawn up to:  each end within
 * `within` of another path's ink (see `attachedEnds`) is moved onto
 * the nearest such path's line, so it's attached.  The tail's start and end
 * move with their handles (see `startingAt` and `endingAt`), so it keeps its
 * curve, and a moved tip gets its head back, in line with the tail's new end,
 * as long and as wide as it was (see `arrowHead`).  A tip that would leave
 * its tail's last segment with no length stays put.
 *
 * @param shape - the arrow, as stored, just recognized
 * @param width - its stroke's width
 * @param targets - the paths it may be placed on
 * @param within - how far its ends may be off their inks, in drawing units
 * @returns its new shape, or `shape` itself if it isn't an arrow
 */
export function snapArrow(
  shape: Shape,
  width: number,
  targets: readonly Target[],
  within: number,
): Shape {
  const parts = arrowParts(shape);
  if (!parts) return shape;
  /**
   * @param point - an end
   * @returns the nearest point it may be placed on, if any
   */
  const placeFor = (point: Point): Point | undefined => {
    let best: { point: Point; distance: number } | undefined;
    for (const target of targets) {
      const reach = within + (width + target.width) / 2;
      if (!rectsIntersect(inflateRect(target.bounds, reach), rectAt(point))) {
        continue;
      }
      const found = nearestOnShape(point, target.shape, TOLERANCE);
      if (found.distance > reach) continue;
      if (!best || found.distance < best.distance) best = found;
    }
    return best?.point;
  };
  const { tail, head, start, tip } = parts;
  const lines = [...tail];
  const from = placeFor(start);
  const to = placeFor(tip);
  const first = lines[0];
  assert('An arrow has a tail', first);
  if (from) lines[0] = startingAt(first, from);
  if (!to) return [...lines, head];
  const line = lines.pop();
  assert('An arrow has a tail', line);
  const ended = endingAt(line, to);
  const direction = endDirection(ended);
  if (!direction) return [...lines, line, head];
  const [barb, , other] = head.nodes;
  assert('A head has three anchors', barb && other);
  const a = minus(barb.point, tip);
  const b = minus(other.point, tip);
  const length = Math.hypot(a.x, a.y);
  const cos = dot(a, b) / (length * Math.hypot(b.x, b.y));
  const halfAngle = Math.acos(Math.min(1, Math.max(-1, cos))) / 2;
  return [...lines, ended, arrowHead(to, direction, length, halfAngle)];
}
