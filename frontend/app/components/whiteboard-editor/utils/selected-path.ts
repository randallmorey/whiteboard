import { dataOf } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import { allNodes, parseShape } from 'whiteboard-frontend/utils/path-data';
import type { StrokeColor } from 'whiteboard-frontend/utils/drawing';

/**
 * A selected path as the overlay draws it.  `color` is its color class,
 * so the overlay can stand out from it (see `overlayStroke`).  `points` are
 * the anchors that direct selection has selected, by index (see `Shape`);
 * the select tool, which takes paths whole, leaves them out.
 */
export interface Selection {
  path: SVGPathElement;
  d: string;
  color: string | null;
  points?: readonly number[] | undefined;
}

/**
 * @param path - a drawn path
 * @returns it, selected
 */
export function selectPath(path: SVGPathElement): Selection {
  return { path, d: dataOf(path), color: path.getAttribute('class') };
}

/**
 * @param selection - the selected path
 * @param selection.color - its color class
 * @returns whether it's in the primary color, as the overlay is
 */
function isBlue({ color }: Selection): boolean {
  const blue: StrokeColor = 'text-primary-500';
  return color === blue;
}

/**
 * The overlay draws in the primary color, which a blue path shares, so over
 * one it draws in white instead.
 *
 * @param selection - the selected path
 * @returns the stroke class for its overlay
 */
export function overlayStroke(selection: Selection): string {
  return isBlue(selection) ? 'stroke-white' : 'stroke-primary-500';
}

/**
 * Direct selection's points are drawn in the primary color even over a blue
 * path, as its handles are, which may be off it, where white wouldn't show.
 * They stand out from it by an edge in the background's color instead.
 *
 * @param selection - the selected path
 * @returns whether its points need that edge
 */
export function edgesPoints(selection: Selection): boolean {
  return selection.points !== undefined && isBlue(selection);
}

/**
 * Points are only told apart by their index, so once a path's data has
 * changed, they only stay selected if it has as many as before.
 *
 * @param selection - a path as it was selected
 * @returns it, selected, as it is now, or nothing if its points are lost
 */
export function reselect(
  selection: Pick<Selection, 'path' | 'd' | 'points'>,
): Selection[] {
  const { path, d, points } = selection;
  const current = selectPath(path);
  if (!points) return [current];
  const count = allNodes(parseShape(current.d)).length;
  if (count !== allNodes(parseShape(d)).length) return [];
  return [{ ...current, points }];
}
