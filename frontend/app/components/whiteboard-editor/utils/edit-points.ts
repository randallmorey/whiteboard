import { assert } from '@ember/debug';
import {
  allNodes,
  deleteAnchors,
  isSmooth,
  mapNodes,
  moveHandle,
  type HandleSide,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';
import {
  applyMatrix,
  type AffineMatrix,
} from 'whiteboard-frontend/utils/geometry';
import { sortPoints } from 'whiteboard-frontend/components/whiteboard-editor/utils/selection';
import {
  arrowParts,
  reheaded,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/sticky-arrows';

/**
 * What direct selection moves of a path:  anchors, by index (see `Shape`),
 * each with its handles; or one handle of a lone anchor.
 */
export interface PointsEdit {
  anchors: readonly number[];
  handle: HandleSide | null;
}

/**
 * Some of a path's points look like one, and only make sense together:
 * an arrow's tip, which is both where its tail ends and its head's middle
 * (see `arrowParts`), so it stays an arrow; and a dot's anchors, which all
 * are in one place, so it stays a dot.
 *
 * @param shape - a path's shape
 * @param points - some of its anchors, by index
 * @returns them, with any others that go with them, sorted
 */
export function withGlued(shape: Shape, points: Iterable<number>): number[] {
  const glued = new Set(points);
  const sets: number[][] = [];
  let offset = 0;
  for (const { nodes } of shape) {
    const [first] = nodes;
    assert('A subpath has an anchor', first);
    const { x, y } = first.point;
    if (nodes.every(({ point }) => point.x === x && point.y === y)) {
      const start = offset;
      sets.push(nodes.map((_, index) => start + index));
    }
    offset += nodes.length;
  }
  // The head's three anchors come last, just after the tail's end.
  if (arrowParts(shape)) sets.push([offset - 4, offset - 2]);
  for (const set of sets) {
    if (set.some((point) => glued.has(point))) {
      for (const point of set) glued.add(point);
    }
  }
  return sortPoints(glued);
}

/**
 * Which of an arrow's head's anchors, its last three, are among some.
 *
 * @param count - how many anchors the arrow has
 * @param points - some of them, by index
 * @returns whether each barb is, and whether the tip between them is
 */
function headPoints(
  count: number,
  points: ReadonlySet<number>,
): { barbs: number; tip: boolean } {
  return {
    barbs: [count - 3, count - 1].filter((point) => points.has(point)).length,
    tip: points.has(count - 2),
  };
}

/**
 * Moves some of a path's points.  A handle turns the one opposite it, if they
 * were smooth before (see `moveHandle`).  An arrow's head stays on the end of
 * its tail, turning as that does (see `reheaded`), unless its barbs are moved
 * without its tip:  then they go where they're taken.
 *
 * Peers draw others' edits this way (see `docs/api.md` §6).
 *
 * @param shape - the path's shape, as it was before the edit
 * @param edit - which points move; others than it has are ignored
 * @param matrix - what maps them, in drawing coordinates
 * @returns its new shape, with as many points, unrounded
 */
export function reshape(
  shape: Shape,
  edit: PointsEdit,
  matrix: AffineMatrix,
): Shape {
  const { anchors, handle } = edit;
  const nodes = allNodes(shape);
  const arrow = arrowParts(shape);
  let moved: Shape;
  if (handle) {
    const [anchor = -1] = anchors;
    const node = nodes[anchor];
    const point = node?.[handle];
    if (!node || !point) return shape;
    const to = applyMatrix(matrix, point);
    moved = moveHandle(shape, anchor, handle, to, isSmooth(node));
  } else {
    moved = mapNodes(shape, matrix, anchors);
    const { barbs, tip } = headPoints(nodes.length, new Set(anchors));
    if (barbs > 0 && !tip) return moved;
  }
  return arrow ? reheaded(arrow, moved.slice(0, -1)) : moved;
}

/**
 * Takes out some of a path's points, healing it (see `deleteAnchors`).
 * An arrow's head stays on the end of what's left of its tail
 * (see `reheaded`), unless the whole head goes, or only its barbs do.
 *
 * @param shape - the path's shape
 * @param points - the anchors, by index (see `Shape`)
 * @returns what's left, or nothing
 */
export function deletePoints(shape: Shape, points: readonly number[]): Shape {
  const left = deleteAnchors(shape, points);
  const arrow = arrowParts(shape);
  if (!arrow) return left;
  const { barbs, tip } = headPoints(allNodes(shape).length, new Set(points));
  if (tip ? barbs === 2 : barbs > 0) return left;
  const tail = deleteAnchors(arrow.tail, points);
  return tail.length > 0 ? reheaded(arrow, tail) : [];
}
