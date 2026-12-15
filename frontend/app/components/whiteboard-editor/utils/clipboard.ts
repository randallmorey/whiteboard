import { assert } from '@ember/debug';
import {
  SVG_NS,
  isStrokeColor,
  isStrokeWidth,
  type Path,
} from 'whiteboard-frontend/utils/drawing';
import { formatNumber, isPathData } from 'whiteboard-frontend/utils/path-data';
import { exportBounds } from 'whiteboard-frontend/components/whiteboard-editor/utils/export';
import {
  MAX_GROUP_DEPTH,
  withGroups,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import { randomUuid } from 'whiteboard-frontend/utils/uuid';

/**
 * Marks an SVG as this app's copy, so a paste takes nothing else.  Its value
 * is the format's version, so a later format can tell an older one apart.
 */
export const CLIPBOARD_ATTRIBUTE = 'data-whiteboard-paths';

/**
 * See `CLIPBOARD_ATTRIBUTE`.
 */
const CLIPBOARD_VERSION = '1';

/**
 * A path as copied:  what it draws, and the groups it's in, without its ID,
 * as a paste draws new paths.  A paste gives the groups new IDs too
 * (see `copyGroups`).
 */
export type CopiedPath = Omit<Path, 'id'>;

/**
 * A standalone SVG document of the paths, as ember-notes copies a drawing,
 * so it pastes into other SVG editors and text fields too.  Each path is
 * drawn as the editor draws it, but without its ID, and the document is
 * framed by the paths (see `exportBounds`).  The colors stay classes,
 * so a paste here restyles nothing; elsewhere they draw in the text's color.
 *
 * Groups are plain `<g>` elements, nested as the groups are, as ember-notes
 * copies them, so they paste as groups there too.  Each is written where its
 * first path is, holding all of its paths, so one whose paths aren't stacked
 * together on the board pastes with them together, under whatever was
 * between them.
 *
 * @param paths - with at least one, bottom to top
 * @returns the markup, with its `xmlns`
 */
export function clipboardMarkup(paths: readonly CopiedPath[]): string {
  assert('Only paths can be copied', paths.length > 0);
  const { x, y, width, height } = exportBounds(paths);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute(CLIPBOARD_ATTRIBUTE, CLIPBOARD_VERSION);
  svg.setAttribute(
    'viewBox',
    [x, y, width, height].map(formatNumber).join(' '),
  );
  // Each group's element, by its groups from the outermost in, so a group
  // is one element, inside its own outer group's.
  const groups = new Map<string, Element>();
  for (const { d, strokeColor, strokeWidth, groupIds = [] } of paths) {
    let parent: Element = svg;
    groupIds.forEach((_, depth) => {
      const key = groupIds.slice(0, depth + 1).join(' ');
      let group = groups.get(key);
      if (!group) {
        group = document.createElementNS(SVG_NS, 'g');
        parent.append(group);
        groups.set(key, group);
      }
      parent = group;
    });
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', strokeColor);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', String(strokeWidth));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    parent.append(path);
  }
  // Escapes whatever needs it, and declares the SVG namespace.
  return new XMLSerializer().serializeToString(svg);
}

/**
 * Reads what `clipboardMarkup` wrote, as text or as HTML, which a browser may
 * wrap in a document of its own.  Parsed inertly, as HTML, so nothing in it
 * runs or loads.  Strict, as the API is (docs/api.md §2), so nothing is
 * pasted that couldn't be saved:  the document must hold this app's SVG and
 * nothing else, and the SVG only paths, each with a color from `COLORS`,
 * a width from `SIZES` and data the API takes (see `isPathData`), and groups
 * of them:  `<g>` elements, each with at least one element, nested no deeper
 * than `MAX_GROUP_DEPTH`.  Anything else, and nothing is taken.
 * Other attributes are ignored, as a paste draws the paths afresh.
 *
 * @param source - a clipboard's text or HTML
 * @returns the paths, bottom to top, each group with a new ID, or `undefined`
 *          if it isn't this app's copy
 */
export function parseClipboard(source: string): CopiedPath[] | undefined {
  if (!source.includes(CLIPBOARD_ATTRIBUTE)) return undefined;
  const { body } = new DOMParser().parseFromString(source, 'text/html');
  const [svg, ...others] = body.children;
  if (
    !svg ||
    others.length > 0 ||
    svg.namespaceURI !== SVG_NS ||
    svg.localName !== 'svg' ||
    svg.getAttribute(CLIPBOARD_ATTRIBUTE) !== CLIPBOARD_VERSION
  ) {
    return undefined;
  }
  const paths: CopiedPath[] = [];
  return readPaths(svg, [], paths) && paths.length > 0 ? paths : undefined;
}

/**
 * Reads the paths in an element of the clipboard's SVG, and in its groups,
 * as `parseClipboard` describes.
 *
 * @param parent - the SVG, or a group in it
 * @param groupIds - the groups it's in, outermost first, as made up here
 * @param paths - where the paths go, in order
 * @returns whether it was all valid
 */
function readPaths(
  parent: Element,
  groupIds: readonly string[],
  paths: CopiedPath[],
): boolean {
  for (const element of parent.children) {
    if (element.namespaceURI !== SVG_NS) return false;
    if (element.localName === 'g') {
      if (element.children.length === 0) return false;
      if (groupIds.length >= MAX_GROUP_DEPTH) return false;
      if (!readPaths(element, [...groupIds, randomUuid()], paths)) {
        return false;
      }
      continue;
    }
    if (element.localName !== 'path' || element.children.length > 0) {
      return false;
    }
    const strokeColor = element.getAttribute('class');
    const width = element.getAttribute('stroke-width');
    // As written, so ` 4` or `4.0` isn't taken for 4.
    const strokeWidth = Number(width);
    const d = element.getAttribute('d');
    if (
      !isStrokeColor(strokeColor) ||
      String(strokeWidth) !== width ||
      !isStrokeWidth(strokeWidth) ||
      !isPathData(d)
    ) {
      return false;
    }
    paths.push(
      withGroups<CopiedPath>({ strokeColor, strokeWidth, d }, groupIds),
    );
  }
  return true;
}
