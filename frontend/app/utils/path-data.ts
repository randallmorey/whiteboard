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
 * The form every edit works on.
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
const COMMAND = /([MLCZ])([^MLCZ]*)/g;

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
  for (const [, type, values = ''] of d.matchAll(COMMAND)) {
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x = 0, y = 0] = values
      .split(' ')
      .map(Number);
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
 * Every positional edit (move, scale, rotate) goes through here,
 * rewriting the data rather than adding a `transform`, so saved paths stay
 * plain path data and strokes aren't scaled.
 *
 * @param shape - the shape
 * @param matrix - the matrix
 * @returns a new shape
 */
export function mapNodes(shape: Shape, matrix: AffineMatrix): Shape {
  return shape.map(({ nodes, closed }) => ({
    nodes: nodes.map((node) => {
      const mapped: Node = { point: applyMatrix(matrix, node.point) };
      if (node.in) mapped.in = applyMatrix(matrix, node.in);
      if (node.out) mapped.out = applyMatrix(matrix, node.out);
      return mapped;
    }),
    closed,
  }));
}
