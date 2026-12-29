import {
  reshape,
  type PointsEdit,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/edit-points';
import {
  dataOf,
  isPreviewed,
  widthOf,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import { pathBounds } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import {
  reselect,
  type Selection,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import {
  arrowParts,
  attachedEnds,
  findAttachments,
  followArrow,
  followReshape,
  type ArrowParts,
  type Attachments,
  type Ends,
  type Target,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/sticky-arrows';
import {
  allNodes,
  formatShape,
  isPathData,
  mapNodes,
  parseShape,
  type HandleSide,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';
import type { AffineMatrix } from 'whiteboard-frontend/utils/geometry';

/**
 * A selected path being moved, scaled or rotated.  `shape` is as it was at
 * the start, and `start` its data as this app writes it, which stored data
 * needn't match, so a drag back to the start is no edit.  `original` is its
 * data as it was, byte for byte, for undo.  `points` are its selected anchors
 * (see `Selection`), and `edit` which of its points move, if not all.
 */
export interface TransformItem {
  path: SVGPathElement;
  shape: Shape;
  start: string;
  original: string;
  points?: readonly number[] | undefined;
  edit?: PointsEdit | undefined;
}

/**
 * An arrow attached to what a move, scale or rotate moves (see `followArrow`),
 * which follows it, though it isn't selected.  `parts` and `start` are as it
 * was at the start, as for a `TransformItem`, and so is `original`, for undo.
 * `attachments` are where on it it's attached, if only some of the points of
 * what moves do (see `followReshape`).
 */
export interface FollowItem {
  path: SVGPathElement;
  parts: ArrowParts;
  ends: Ends;
  attachments?: Attachments<TransformItem> | undefined;
  start: string;
  original: string;
}

/**
 * @param selections - the selected paths
 * @param handle - for a drag of a handle of the only point selected, which
 * @returns them, to drag from where they are
 */
export function transformItems(
  selections: readonly Selection[],
  handle: HandleSide | null = null,
): TransformItem[] {
  return selections.map(({ path, d, points }) => {
    const shape = parseShape(d);
    // With every point selected, it moves whole.
    const partly = points && (handle || points.length < allNodes(shape).length);
    return {
      path,
      shape,
      start: formatShape(shape),
      original: d,
      points,
      // A handle is of one point, though others may go with that one.
      edit: partly
        ? { anchors: handle ? points.slice(0, 1) : points, handle }
        : undefined,
    };
  });
}

/**
 * @param item - a dragged path
 * @param item.shape - its shape at the start
 * @param item.edit - which of its points move, if not all
 * @param matrix - in drawing coordinates
 * @returns its shape, moved
 */
export function movedShape(
  { shape, edit }: Pick<TransformItem, 'shape' | 'edit'>,
  matrix: AffineMatrix,
): Shape {
  return edit ? reshape(shape, edit, matrix) : mapNodes(shape, matrix);
}

/**
 * @param item - a dragged path
 * @param matrix - in drawing coordinates
 * @returns its data, moved, or if only some of its points move, and that
 *          would take them out of the API's range
 *          (see `isPathData`), as it was
 */
export function movedData(
  item: Pick<TransformItem, 'shape' | 'edit' | 'original'>,
  matrix: AffineMatrix,
): string {
  const d = formatShape(movedShape(item, matrix));
  return item.edit && !isPathData(d) ? item.original : d;
}

/**
 * Maps each path from its shape at the start (see `movedData`),
 * and redraws it.
 *
 * @param items - the dragged paths
 * @param matrix - in drawing coordinates
 * @returns the mapped selection
 */
export function transform(
  items: TransformItem[],
  matrix: AffineMatrix,
): Selection[] {
  return items.map((item) => {
    const { path, points } = item;
    const d = movedData(item, matrix);
    path.setAttribute('d', d);
    return { path, d, color: path.getAttribute('class'), points };
  });
}

/**
 * @param items - paths dragged or nudged
 * @returns them, selected, as they are now (see `reselect`)
 */
export function reselectItems(items: readonly TransformItem[]): Selection[] {
  return items.flatMap(({ path, original, points }) =>
    reselect({ path, d: original, points }),
  );
}

/**
 * @param items - the dragged paths, or the arrows following them
 * @returns those that aren't where they started
 */
export function movedItems<T extends { path: SVGPathElement; start: string }>(
  items: readonly T[],
): T[] {
  return items.filter(
    ({ path, start }) => formatShape(parseShape(dataOf(path))) !== start,
  );
}

/**
 * Data that may be an arrow's (see `arrowParts`):  its last subpath is a move
 * and two lines.  Tested before a path is parsed, so most paths never are.
 */
const ARROW_DATA = /M[^A-Z]+L[^A-Z]+L[^A-Z]+$/;

/**
 * Finds the arrows that follow a move, scale or rotate, or a nudge:
 * every drawn arrow (see `arrowParts`) with an end attached to any of
 * the paths it moves (see `attachedEnds`), but those it moves itself,
 * which move whole, as an arrow selected with a box does.  Paths hidden for
 * others' edits (see `RemoteEdits`) are neither arrows that follow nor what
 * they follow, as they're not seen here, and an arrow that follows has
 * nothing following it in turn.  Only data that may be an arrow's is parsed
 * (see `ARROW_DATA`), so this costs little more than reading every
 * path's data.
 *
 * @param paths - every drawn path, bottom to top
 * @param items - the paths it moves, as they were at the start
 * @returns the arrows, as they were at the start, bottom to top
 */
export function findFollowers(
  paths: Iterable<SVGPathElement>,
  items: readonly TransformItem[],
): FollowItem[] {
  const moving = new Set(items.map(({ path }) => path));
  const seen = items.filter(({ path }) => !isPreviewed(path));
  const targets: Target[] = seen.map(({ path, shape }) => ({
    shape,
    width: widthOf(path),
    bounds: pathBounds(shape),
  }));
  const partly = items.some(({ edit }) => edit);
  const followers: FollowItem[] = [];
  for (const path of paths) {
    const original = dataOf(path);
    if (moving.has(path) || isPreviewed(path)) continue;
    if (!ARROW_DATA.test(original)) continue;
    const shape = parseShape(original);
    const parts = arrowParts(shape);
    const ends = parts && attachedEnds(parts, widthOf(path), targets);
    if (!parts || !ends) continue;
    followers.push({
      path,
      parts,
      ends,
      attachments: partly ? findAttachments(parts, ends, seen) : undefined,
      start: formatShape(shape),
      original,
    });
  }
  return followers;
}

/**
 * Where each arrow goes as what it's attached to is mapped
 * (see `followArrow`), or as some of its points are (see `followReshape`).
 *
 * @param followers - the arrows following the dragged paths
 * @param matrix - in drawing coordinates
 * @returns each arrow's data, in the same order
 */
export function followedData(
  followers: readonly FollowItem[],
  matrix: AffineMatrix,
): string[] {
  const shapes = new Map<TransformItem, Shape>();
  /**
   * @param item - a dragged path
   * @returns its shape, moved, found once for every arrow attached to it
   */
  const shapeOf = (item: TransformItem) => {
    const shape = shapes.get(item) ?? movedShape(item, matrix);
    shapes.set(item, shape);
    return shape;
  };
  return followers.map(({ parts, ends, attachments }) =>
    formatShape(
      attachments
        ? followReshape(parts, attachments, shapeOf)
        : followArrow(parts, ends, matrix),
    ),
  );
}

/**
 * Maps each arrow as what it's attached to is mapped (see `followedData`),
 * and redraws it.  One that would leave the API's range (see `isPathData`)
 * stays as it was.
 *
 * @param followers - the arrows following the dragged paths
 * @param matrix - in drawing coordinates
 */
export function follow(
  followers: readonly FollowItem[],
  matrix: AffineMatrix,
): void {
  const data = followedData(followers, matrix);
  followers.forEach(({ path, original }, index) => {
    const d = data[index];
    path.setAttribute('d', isPathData(d) ? d : original);
  });
}
