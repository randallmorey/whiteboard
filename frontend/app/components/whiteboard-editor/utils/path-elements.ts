import { assert } from '@ember/debug';
import {
  itemOf,
  withGroups,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import {
  SVG_NS,
  type Path,
  type PathChanges,
  type StrokeColor,
  type StrokeWidth,
} from 'whiteboard-frontend/utils/drawing';

/**
 * @param path - the path to draw
 * @returns its element, not yet in the drawing
 */
export function createPath(path: Path): SVGPathElement {
  const element = document.createElementNS(SVG_NS, 'path');
  element.dataset['id'] = path.id;
  setGroups(element, path.groupIds);
  element.setAttribute('d', path.d);
  element.setAttribute('class', path.strokeColor);
  element.setAttribute('stroke', 'currentColor');
  element.setAttribute('stroke-width', String(path.strokeWidth));
  element.setAttribute('fill', 'none');
  element.setAttribute('stroke-linecap', 'round');
  element.setAttribute('stroke-linejoin', 'round');
  return element;
}

/**
 * Asserts it's there, as every path drawn has one.
 *
 * @param path - a drawn path
 * @returns its ID
 */
export function idOf(path: SVGPathElement): string {
  const { id } = path.dataset;
  assert('A drawn path has an ID', id);
  return id;
}

/**
 * Asserts it's there, as every path drawn has some.
 *
 * @param path - a drawn path
 * @returns its data
 */
export function dataOf(path: SVGPathElement): string {
  const d = path.getAttribute('d');
  assert('A drawn path has data', d);
  return d;
}

/**
 * @param path - a drawn path
 * @returns its stroke's width, in drawing units
 */
export function widthOf(path: SVGPathElement): number {
  return Number(path.getAttribute('stroke-width'));
}

/**
 * Where a drawn path's groups are, outermost first, space-separated, as IDs
 * have no spaces.  Left off a path in none.
 */
const GROUPS_ATTRIBUTE = 'data-groups';

/**
 * @param path - a drawn path
 * @returns the groups it's in, outermost first (see `itemOf`)
 */
export function groupsOf(path: SVGPathElement): string[] {
  return path.getAttribute(GROUPS_ATTRIBUTE)?.split(' ') ?? [];
}

/**
 * @param path - a drawn path, or one being made
 * @param groupIds - the groups it's in now, outermost first
 */
export function setGroups(
  path: SVGPathElement,
  groupIds: readonly string[] = [],
): void {
  if (groupIds.length > 0) {
    path.setAttribute(GROUPS_ATTRIBUTE, groupIds.join(' '));
  } else {
    path.removeAttribute(GROUPS_ATTRIBUTE);
  }
}

/**
 * @param path - a drawn path
 * @returns its item, which the select tool takes whole (see `itemOf`)
 */
export function itemOfPath(path: SVGPathElement): string {
  return itemOf({ id: idOf(path), groupIds: groupsOf(path) });
}

/**
 * @param path - a drawn path
 * @returns what it draws now
 */
export function pathOf(path: SVGPathElement): Path {
  return pathWith(path, dataOf(path));
}

/**
 * @param path - a drawn path
 * @param d - other data, such as what it drew before an erase
 *            (see `EraseGesture`)
 * @returns it, with its color, width and groups, but that data
 */
export function pathWith(path: SVGPathElement, d: string): Path {
  return withGroups<Path>(
    {
      id: idOf(path),
      // The editor only ever sets these to a stroke color and width.
      strokeColor: path.getAttribute('class') as StrokeColor,
      strokeWidth: Number(path.getAttribute('stroke-width')) as StrokeWidth,
      d,
    },
    groupsOf(path),
  );
}

/**
 * @param a - a drawn path
 * @param b - another
 * @returns which is drawn first:  negative for `a`, positive for `b`
 */
export function byDrawingOrder(a: SVGPathElement, b: SVGPathElement): number {
  return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
    ? -1
    : 1;
}

/**
 * @param path - a drawn path
 * @returns whether it's hidden for someone else's edit (see `RemoteEdits`)
 */
export function isPreviewed(path: SVGPathElement): boolean {
  return path.hasAttribute('data-previewed');
}

/**
 * @param path - a drawn path
 * @param target - what it should draw
 * @returns what had to change
 */
export function restyle(path: SVGPathElement, target: Path): PathChanges {
  const changes: PathChanges = {};
  if (path.getAttribute('class') !== target.strokeColor) {
    path.setAttribute('class', target.strokeColor);
    changes.strokeColor = target.strokeColor;
  }
  if (path.getAttribute('stroke-width') !== String(target.strokeWidth)) {
    path.setAttribute('stroke-width', String(target.strokeWidth));
    changes.strokeWidth = target.strokeWidth;
  }
  if (dataOf(path) !== target.d) {
    path.setAttribute('d', target.d);
    changes.d = target.d;
  }
  const groupIds = target.groupIds ?? [];
  if (groupsOf(path).join(' ') !== groupIds.join(' ')) {
    setGroups(path, groupIds);
    changes.groupIds = groupIds;
  }
  return changes;
}
