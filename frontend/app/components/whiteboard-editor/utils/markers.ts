import {
  allNodes,
  formatPath,
  parseShape,
  type HandleSide,
  type Node as PathNode,
  type Point,
} from 'whiteboard-frontend/utils/path-data';
import {
  boxCorners,
  type OrientedBox,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/bounding-box';
import type { Rect } from 'whiteboard-frontend/utils/geometry';
import type { Selection } from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';

/**
 * A zero-length segment:  with square caps and a non-scaling stroke it draws
 * as a fixed-size square on screen at any zoom, without measuring anything.
 *
 * @param point - the point
 * @returns the marker's path data
 */
function marker(point: Point): string {
  return `${formatPath([{ type: 'M', values: [point.x, point.y] }])}h0`;
}

/**
 * @param points - the points
 * @returns each one's marker path data (see `marker`)
 */
export function squares(points: Point[]): string[] {
  return points.map(marker);
}

/**
 * Every anchor of a selected path is shown, so it's clear which others direct
 * selection could select.
 *
 * @param selection - the selected path
 * @param selection.d - its data
 * @param selection.points - its selected anchors; all, if left out
 * @returns each anchor's marker path data, and whether it's selected
 */
export function anchorMarkers({
  d,
  points,
}: Selection): { d: string; selected: boolean }[] {
  const selected = points && new Set(points);
  return allNodes(parseShape(d)).map(({ point }, index) => ({
    d: marker(point),
    selected: !selected || selected.has(index),
  }));
}

/**
 * A handle as the overlay draws it:  a dot, and the line from its anchor.
 */
export interface HandleMarker {
  side: HandleSide;
  point: Point;
  line: string;
  dot: string;
}

/**
 * A handle on its anchor can't be seen or grabbed apart from it,
 * so it's left out.
 *
 * @param node - an anchor
 * @returns its handles, `in` first
 */
export function handleMarkers(node: PathNode): HandleMarker[] {
  const { x, y } = node.point;
  return (['in', 'out'] as const).flatMap((side) => {
    const point = node[side];
    if (!point || (point.x === x && point.y === y)) return [];
    const line = formatPath([
      { type: 'M', values: [x, y] },
      { type: 'L', values: [point.x, point.y] },
    ]);
    return [{ side, point, line, dot: marker(point) }];
  });
}

/**
 * @param rect - the marquee
 * @returns each corner's marker path data
 */
export function corners(rect: Rect): string[] {
  const { x, y, width, height } = rect;
  return squares([
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ]);
}

/**
 * A path, not a `rect`, as the box may be turned, or have no width or height
 * (around a straight line), where a `rect` draws nothing.  Handles are square
 * on screen, like anchors.
 *
 * @param box - the bounding box
 * @returns the outline and each handle's path data
 */
export function boxMarkers(box: OrientedBox): {
  outline: string;
  handles: string[];
} {
  const corners = boxCorners(box);
  return {
    outline: `${formatPath(
      corners.map((corner, index) => ({
        type: index === 0 ? 'M' : 'L',
        values: [corner.x, corner.y],
      })),
    )}Z`,
    handles: squares(corners),
  };
}
