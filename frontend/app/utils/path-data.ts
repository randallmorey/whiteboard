import { assert } from '@ember/debug';
import {
  applyMatrix,
  type AffineMatrix,
} from 'whiteboard-frontend/utils/geometry';

/**
 * In a path's own coordinates.
 */
export interface Point {
  x: number;
  y: number;
}

/**
 * All that a path's data uses, always absolute.
 */
export type CommandType = 'M' | 'L' | 'C' | 'Z';

/**
 * Values are absolute, so a command can be written without knowing where
 * the pen was.
 */
export interface PathCommand {
  type: CommandType;
  values: number[];
}

/**
 * An anchor and its handles:  `in` shapes the curve arriving,
 * `out` the one leaving.  A segment is a cubic if either end has a handle
 * facing it, else a line, so each anchor owns its values and moving one moves
 * nothing else.
 */
export interface Node {
  point: Point;
  in?: Point;
  out?: Point;
}

/**
 * A closed subpath also joins its last anchor to its first, which is
 * stored once.
 */
export interface Subpath {
  nodes: Node[];
  closed: boolean;
}

/**
 * The form every edit works on.  An anchor's index counts across every
 * subpath, in order, as `allNodes` lists them.
 */
export type Shape = Subpath[];

/**
 * Decimal places kept when formatting.  Hundredths of a unit are finer than
 * a pointer resolves, so more would only bloat the SVG.
 */
export const PRECISION = 2;

/**
 * @param a - one point
 * @param b - another
 * @returns whether they're exactly equal
 */
function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

/**
 * Asserts, as a subpath always has one.
 *
 * @param subpath - the subpath
 * @returns its last anchor
 */
function lastNode(subpath: Subpath): Node {
  const node = subpath.nodes.at(-1);
  assert('A subpath has an anchor', node);
  return node;
}

/**
 * A command letter, then its values.
 */
const COMMAND = /[MLCZ][^MLCZ]*/g;

/**
 * A cubic's values, the most a command has:  two handles, then its end.
 */
type CubicValues = [number, number, number, number, number, number];

/**
 * The most characters the API stores in a path's data (docs/api.md §2).
 */
export const MAX_PATH_DATA_LENGTH = 100_000;

/**
 * A number as the API takes it (docs/api.md §2).
 */
const NUMBER = String.raw`-?\d{1,7}(?:\.\d{1,2})?`;

/**
 * Two numbers, a point's x and y.
 */
const PAIR = `${NUMBER} ${NUMBER}`;

/**
 * Path data as the API takes it, copied from docs/api.md §2.
 */
const PATH_DATA = new RegExp(
  `^(?:M${PAIR}(?:(?:L${PAIR}|C${PAIR} ${PAIR} ${PAIR})+Z?|Z))+$`,
);

/**
 * For data from outside the app, such as a clipboard, before `parseShape`,
 * which assumes it, and for data made from it, which may have left the API's
 * range:  whether the API would store it.
 *
 * @param value - anything
 * @returns whether it's path data the API takes
 */
export function isPathData(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PATH_DATA_LENGTH &&
    PATH_DATA.test(value)
  );
}

/**
 * A segment back to the start just before `Z` is folded into the closing
 * segment, so the start isn't two anchors on one point.
 *
 * @param d - a `d` attribute, as the API stores it:  absolute `M`, `L`,
 *            `C` and `Z` only, numbers separated by single spaces
 * @returns the shape
 */
export function parseShape(d: string): Shape {
  const shape: Shape = [];
  for (const { 0: command } of d.matchAll(COMMAND)) {
    const type = command.charAt(0);
    // As many as its type takes, in data the API stores; `Z` takes none.
    const [x1, y1, x2, y2, x, y] = command
      .slice(1)
      .split(' ')
      .map(Number) as CubicValues;
    if (type === 'M') {
      shape.push({ nodes: [{ point: { x: x1, y: y1 } }], closed: false });
      continue;
    }
    const subpath = shape.at(-1);
    assert('A path starts with a move', subpath);
    if (type === 'L') {
      subpath.nodes.push({ point: { x: x1, y: y1 } });
    } else if (type === 'C') {
      lastNode(subpath).out = { x: x1, y: y1 };
      subpath.nodes.push({ point: { x, y }, in: { x: x2, y: y2 } });
    } else {
      close(subpath);
    }
  }
  return shape;
}

/**
 * Folds an explicit segment back to the start into the closing one.
 *
 * @param subpath - changed in place
 */
function close(subpath: Subpath): void {
  const { nodes } = subpath;
  const [first] = nodes;
  const last = lastNode(subpath);
  assert('A subpath has an anchor', first);
  if (nodes.length > 1 && samePoint(last.point, first.point)) {
    nodes.pop();
    if (last.in) first.in = last.in;
  }
  subpath.closed = true;
}

/**
 * A segment is a cubic if either anchor has a handle facing it; a missing
 * handle sits on its anchor.
 *
 * @param from - the anchor it leaves
 * @param to - the anchor it enters
 * @returns its two handles, or `undefined` for a line
 */
function controlsOf(from: Node, to: Node): [Point, Point] | undefined {
  if (!from.out && !to.in) return undefined;
  return [from.out ?? from.point, to.in ?? to.point];
}

/**
 * `String` writes `-0` as `0`, so rounding a tiny negative adds no sign.
 *
 * @param value - the number
 * @returns it rounded to `PRECISION` places, in its shortest form
 */
export function formatNumber(value: number): string {
  const scale = 10 ** PRECISION;
  return String(Math.round(value * scale) / scale);
}

/**
 * @param commands - absolute commands
 * @returns compact data, e.g. `M10 20C1.5 2 3 4 5 6L7 8`
 */
export function formatPath(commands: PathCommand[]): string {
  return commands
    .map(({ type, values }) => type + values.map(formatNumber).join(' '))
    .join('');
}

/**
 * @param from - the anchor it leaves
 * @param to - the anchor it enters
 * @returns a `C` for a curve, else an `L`
 */
function segmentCommand(from: Node, to: Node): PathCommand {
  const { x, y } = to.point;
  const controls = controlsOf(from, to);
  if (!controls) return { type: 'L', values: [x, y] };
  const [c1, c2] = controls;
  return { type: 'C', values: [c1.x, c1.y, c2.x, c2.y, x, y] };
}

/**
 * Uses only absolute `M`, `L`, `C` and `Z`.  A closing line is left to
 * the `Z`; a closing curve is drawn before it.  Data written this way
 * survives a `parseShape` round trip exactly.
 *
 * @param shape - the shape
 * @returns compact path data
 */
export function formatShape(shape: Shape): string {
  return formatPath(
    shape.flatMap(({ nodes, closed }) => {
      const [first, ...rest] = nodes;
      assert('A subpath has an anchor', first);
      const commands: PathCommand[] = [
        { type: 'M', values: [first.point.x, first.point.y] },
      ];
      let from = first;
      for (const node of rest) {
        commands.push(segmentCommand(from, node));
        from = node;
      }
      if (closed) {
        const closing = segmentCommand(from, first);
        if (closing.type === 'C') commands.push(closing);
        commands.push({ type: 'Z', values: [] });
      }
      return commands;
    }),
  );
}

/**
 * @param shape - the shape
 * @returns its anchors, in order
 */
export function allNodes(shape: Shape): Node[] {
  return shape.flatMap((subpath) => subpath.nodes);
}

/**
 * What's drawn between two anchors.  `controls` is unset for a line.
 */
export interface Segment {
  start: Point;
  end: Point;
  controls: [Point, Point] | undefined;
}

/**
 * A closed subpath's closing segment comes last.
 *
 * @param shape - the shape
 * @returns the segments, in drawing order
 */
export function segments(shape: Shape): Segment[] {
  const found: Segment[] = [];
  for (const { nodes, closed } of shape) {
    const count = closed ? nodes.length : nodes.length - 1;
    for (let index = 1; index <= count; index++) {
      const a = nodes[index - 1];
      const b = nodes[index % nodes.length];
      assert('A segment joins two anchors', a && b);
      found.push({
        start: a.point,
        end: b.point,
        controls: controlsOf(a, b),
      });
    }
  }
  return found;
}

/**
 * @param shape - the shape
 * @returns for each segment (see `segments`), the anchors it leaves and
 *          enters, by index (see `Shape`):  the same one twice,
 *          where a closed subpath has only one
 */
export function segmentEnds(shape: Shape): [from: number, to: number][] {
  const ends: [number, number][] = [];
  let offset = 0;
  for (const { nodes, closed } of shape) {
    const count = closed ? nodes.length : nodes.length - 1;
    for (let index = 0; index < count; index++) {
      ends.push([offset + index, offset + ((index + 1) % nodes.length)]);
    }
    offset += nodes.length;
  }
  return ends;
}

/**
 * @param shape - the shape
 * @param edit - gives an anchor's replacement, by index (see `Shape`)
 * @returns a new shape
 */
function editNodes(
  shape: Shape,
  edit: (node: Node, index: number) => Node,
): Shape {
  let index = 0;
  return shape.map(({ nodes, closed }) => ({
    nodes: nodes.map((node) => edit(node, index++)),
    closed,
  }));
}

/**
 * Every positional edit (move, scale, rotate, dragged anchors) goes through
 * here, rewriting the data rather than adding a `transform`, so saved paths
 * stay plain path data and strokes aren't scaled.
 *
 * @param shape - the shape
 * @param matrix - the matrix
 * @param selected - the anchors to map, each with its handles, by index
 *                   (see `Shape`); all by default
 * @returns a new shape
 */
export function mapNodes(
  shape: Shape,
  matrix: AffineMatrix,
  selected?: Iterable<number>,
): Shape {
  const mapping = selected && new Set(selected);
  return editNodes(shape, (node, index) => {
    if (mapping && !mapping.has(index)) return node;
    const mapped: Node = { point: applyMatrix(matrix, node.point) };
    if (node.in) mapped.in = applyMatrix(matrix, node.in);
    if (node.out) mapped.out = applyMatrix(matrix, node.out);
    return mapped;
  });
}

/**
 * Which of an anchor's handles (see `Node`).
 */
export type HandleSide = 'in' | 'out';

/**
 * At a smooth anchor (see `isSmooth`) the other handle turns to stay opposite,
 * keeping its length, so that side bulges as before.  A handle dropped on its
 * anchor points nowhere, so then the other is left alone.
 *
 * @param shape - the shape
 * @param anchor - the handle's anchor, by index (see `Shape`)
 * @param side - which of its handles
 * @param to - where it goes
 * @param smooth - whether the other handle turns too
 * @returns a new shape
 */
export function moveHandle(
  shape: Shape,
  anchor: number,
  side: HandleSide,
  to: Point,
  smooth: boolean,
): Shape {
  const other = side === 'in' ? 'out' : 'in';
  return editNodes(shape, (node, index) => {
    if (index !== anchor) return node;
    const { point, [other]: mirror } = node;
    const moved: Node = { ...node, [side]: to };
    const dx = to.x - point.x;
    const dy = to.y - point.y;
    const distance = Math.hypot(dx, dy);
    if (smooth && mirror && distance > 0) {
      const scale =
        Math.hypot(mirror.x - point.x, mirror.y - point.y) / distance;
      moved[other] = { x: point.x - dx * scale, y: point.y - dy * scale };
    }
    return moved;
  });
}

/**
 * About 1°, in radians.  Rounding to `PRECISION` bends a smoothed stroke's
 * short handles by a fraction of a degree, while an intended corner
 * turns far more.
 */
export const SMOOTH_ANGLE = Math.PI / 180;

/**
 * Smooth means the handles point straight away from each other, so the curve
 * has no kink, and dragging one turns the other.  With a handle missing,
 * or on its anchor, it can't be smooth.
 *
 * @param node - the anchor
 * @returns whether its handles are opposite, to within `SMOOTH_ANGLE`
 */
export function isSmooth(node: Node): boolean {
  const { point, in: a, out: b } = node;
  if (!a || !b || samePoint(a, point) || samePoint(b, point)) return false;
  const ux = a.x - point.x;
  const uy = a.y - point.y;
  const vx = point.x - b.x;
  const vy = point.y - b.y;
  return (
    Math.atan2(Math.abs(ux * vy - uy * vx), ux * vx + uy * vy) <= SMOOTH_ANGLE
  );
}

/**
 * Heals each gap, as drawing apps do, rather than splitting the path:
 * the anchors either side join directly, keeping their handles into the gap,
 * so the bridging curve keeps its tangents.  An open subpath's new ends lose
 * the handles nothing uses.  A subpath left with one anchor draws
 * nothing, so it goes.
 *
 * @param shape - the shape
 * @param indices - the anchors (see `Shape`)
 * @returns a new shape
 */
export function deleteAnchors(shape: Shape, indices: Iterable<number>): Shape {
  const deleted = new Set(indices);
  let index = 0;
  return shape.flatMap((subpath) => {
    const { nodes, closed } = subpath;
    const kept = nodes.filter(() => !deleted.has(index++));
    if (kept.length === nodes.length) return [subpath];
    if (kept.length < 2) return [];
    if (closed) return [{ nodes: kept, closed }];
    return [
      {
        nodes: kept.map((node, at) => {
          const trimmed = { ...node };
          if (at === 0) delete trimmed.in;
          if (at === kept.length - 1) delete trimmed.out;
          return trimmed;
        }),
        closed,
      },
    ];
  });
}

/**
 * Written `p·(1 − t) + q·t`, which is exact at both ends, so splitting at `0`
 * or `1` leaves the segment exactly as it was.
 *
 * @param p - where `t` is `0`
 * @param q - where `t` is `1`
 * @param t - how far from `p` to `q`
 * @returns the point between them
 */
function lerp(p: Point, q: Point, t: number): Point {
  return { x: p.x * (1 - t) + q.x * t, y: p.y * (1 - t) + q.y * t };
}

/**
 * De Casteljau's algorithm, so the two parts draw exactly what the segment
 * did:  a line splits into lines, a cubic into cubics.
 *
 * @param segment - the segment
 * @param t - where to split it, from `0` to `1`
 * @returns the part before `t`, and the part after
 */
export function splitSegment(segment: Segment, t: number): [Segment, Segment] {
  const { start, end, controls } = segment;
  if (!controls) {
    const at = lerp(start, end, t);
    return [
      { start, end: at, controls: undefined },
      { start: at, end, controls: undefined },
    ];
  }
  const [c1, c2] = controls;
  const a = lerp(start, c1, t);
  const b = lerp(c1, c2, t);
  const c = lerp(c2, end, t);
  const d = lerp(a, b, t);
  const e = lerp(b, c, t);
  const at = lerp(d, e, t);
  return [
    { start, end: at, controls: [a, d] },
    { start: at, end, controls: [e, c] },
  ];
}

/**
 * @param segment - the segment
 * @param from - where the part starts, from `0`
 * @param to - where it ends, after `from`, up to `1`
 * @returns the part, exactly the segment from `0` to `1`
 */
function segmentPart(segment: Segment, from: number, to: number): Segment {
  const [before] = splitSegment(segment, to);
  return splitSegment(before, from / to)[1];
}

/**
 * Part of a segment, as `[from, to]` along it in `t`, with `from < to`.
 */
export type Span = readonly [number, number];

/**
 * One open subpath, along the segments from `from` to `to`, each counted as
 * a segment's index plus `t` along it.  Past the last segment it carries on
 * from the first, for a closed subpath's part across its start.
 *
 * @param curves - a subpath's segments, in order
 * @param from - where it starts
 * @param to - where it ends, after `from`
 * @returns the part
 */
function subpathPart(
  curves: readonly Segment[],
  from: number,
  to: number,
): Subpath {
  const nodes: Node[] = [];
  for (let index = Math.floor(from); index < to; index++) {
    const curve = curves[index % curves.length];
    assert('A part runs along segments', curve);
    const part = segmentPart(
      curve,
      Math.max(from - index, 0),
      Math.min(to - index, 1),
    );
    const last = nodes.at(-1) ?? { point: part.start };
    if (!nodes.length) nodes.push(last);
    if (part.controls) {
      last.out = part.controls[0];
      nodes.push({ point: part.end, in: part.controls[1] });
    } else {
      nodes.push({ point: part.end });
    }
  }
  return { nodes, closed: false };
}

/**
 * What erasing leaves:  each subpath without the spans, its pieces as open
 * subpaths in its place, so they stay in the same path, with its ID,
 * color and width.  A closed subpath opens at its cuts, the piece across its
 * start joined into one.  A subpath erased whole goes.  Untouched subpaths
 * are kept as they were.
 *
 * @param shape - the shape
 * @param spans - for each segment (see `segments`), the spans to remove,
 *                in order, not overlapping
 * @param keep - whether a piece is worth keeping, so the caller can drop
 *               slivers too small to see; every piece by default
 * @returns a new shape, or `shape` itself if there are no spans
 */
export function eraseSpans(
  shape: Shape,
  spans: readonly (readonly Span[])[],
  keep: (piece: Subpath) => boolean = () => true,
): Shape {
  if (spans.every((list) => list.length === 0)) return shape;
  let offset = 0;
  return shape.flatMap((subpath) => {
    const curves = segments([subpath]);
    const own = spans.slice(offset, offset + curves.length);
    offset += curves.length;
    if (own.every((list) => list.length === 0)) return [subpath];
    // What's left, along the subpath (see `subpathPart`).
    const kept: [number, number][] = [];
    let at = 0;
    for (const [index, list] of own.entries()) {
      for (const [from, to] of list) {
        if (index + from > at) kept.push([at, index + from]);
        at = index + to;
      }
    }
    if (at < curves.length) kept.push([at, curves.length]);
    const first = kept[0];
    const last = kept.at(-1);
    if (
      subpath.closed &&
      first &&
      last &&
      first !== last &&
      first[0] === 0 &&
      last[1] === curves.length
    ) {
      kept.shift();
      last[1] = first[1] + curves.length;
    }
    return kept.map(([from, to]) => subpathPart(curves, from, to)).filter(keep);
  });
}
