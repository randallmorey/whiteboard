import { assert } from '@ember/debug';
import {
  SVG_NS,
  isStrokeColor,
  isStrokeWidth,
  type Path,
} from 'whiteboard-frontend/utils/drawing';
import { formatNumber, isPathData } from 'whiteboard-frontend/utils/path-data';
import { exportBounds } from 'whiteboard-frontend/components/whiteboard-editor/utils/export';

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
 * A path as copied:  what it draws, without its ID, as a paste
 * draws new paths.
 */
export type CopiedPath = Omit<Path, 'id'>;

/**
 * A standalone SVG document of the paths, as ember-notes copies a drawing,
 * so it pastes into other SVG editors and text fields too.  Each path is
 * drawn as the editor draws it, but without its ID, and the document is
 * framed by the paths (see `exportBounds`).  The colors stay classes,
 * so a paste here restyles nothing; elsewhere they draw in the text's color.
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
  for (const { d, strokeColor, strokeWidth } of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', strokeColor);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', String(strokeWidth));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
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
 * a width from `SIZES` and data the API takes (see `isPathData`).
 * Anything else, and nothing is taken.  Other attributes are ignored,
 * as a paste draws the paths afresh.
 *
 * @param source - a clipboard's text or HTML
 * @returns the paths, bottom to top, or `undefined` if it isn't
 *          this app's copy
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
  for (const element of svg.children) {
    if (
      element.namespaceURI !== SVG_NS ||
      element.localName !== 'path' ||
      element.children.length > 0
    ) {
      return undefined;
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
      return undefined;
    }
    paths.push({ strokeColor, strokeWidth, d });
  }
  return paths.length > 0 ? paths : undefined;
}
