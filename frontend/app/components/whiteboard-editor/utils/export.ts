import { assert } from '@ember/debug';
import {
  COLORS,
  SVG_NS,
  type Path,
  type StrokeColor,
} from 'whiteboard-frontend/utils/drawing';
import { unionRects, type Rect } from 'whiteboard-frontend/utils/geometry';
import { formatNumber, parseShape } from 'whiteboard-frontend/utils/path-data';
import { pathBounds } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';

/**
 * Drawing units of empty space around an export's paths, on every side:
 * enough that strokes don't touch the image's edge, little enough that
 * a small sketch isn't lost in it.
 */
export const EXPORT_MARGIN = 32;

/**
 * Image px per drawing unit in a PNG, so it stays sharp on high-density
 * screens and when zoomed.
 */
export const PNG_SCALE = 2;

/**
 * Each stroke color's explicit color, as other apps can't resolve the class.
 */
export type ExportColors = Record<StrokeColor, string>;

/**
 * An exported SVG document, and its size in px (one per drawing unit).
 */
export interface ExportedSvg {
  markup: string;
  width: number;
  height: number;
}

/**
 * Round caps reach half the stroke's width past its ends, and its sides as
 * far, so each path's shape is widened by that.  A lone dot thus
 * still has a size.
 *
 * @param paths - with at least one
 * @returns the area they draw on, plus `EXPORT_MARGIN` on every side
 */
export function exportBounds(paths: readonly Path[]): Rect {
  assert('Only a drawing with paths can be exported', paths.length > 0);
  const { x, y, width, height } = unionRects(
    paths.map(({ d, strokeWidth }) => {
      const bounds = pathBounds(parseShape(d));
      const reach = strokeWidth / 2;
      return {
        x: bounds.x - reach,
        y: bounds.y - reach,
        width: bounds.width + strokeWidth,
        height: bounds.height + strokeWidth,
      };
    }),
  );
  return {
    x: x - EXPORT_MARGIN,
    y: y - EXPORT_MARGIN,
    width: width + EXPORT_MARGIN * 2,
    height: height + EXPORT_MARGIN * 2,
  };
}

/**
 * A standalone SVG document of the paths, framed by `exportBounds`, so any
 * app shows it the same:  explicit colors, and only the attributes a stroke
 * needs, so no class, ID or style depends on this app.  The background is
 * left transparent.
 *
 * @param paths - with at least one, bottom to top
 * @param colors - each stroke color's explicit color (see `lightColors`)
 * @returns the document, and its size
 */
export function exportSvg(
  paths: readonly Path[],
  colors: ExportColors,
): ExportedSvg {
  const bounds = exportBounds(paths);
  const width = formatNumber(bounds.width);
  const height = formatNumber(bounds.height);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.setAttribute(
    'viewBox',
    [formatNumber(bounds.x), formatNumber(bounds.y), width, height].join(' '),
  );
  for (const { d, strokeColor, strokeWidth } of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', colors[strokeColor]);
    path.setAttribute('stroke-width', String(strokeWidth));
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
  }
  return {
    // Escapes whatever needs it, and declares the SVG namespace.
    markup: new XMLSerializer().serializeToString(svg),
    width: Number(width),
    height: Number(height),
  };
}

/**
 * The default stroke color draws white in dark mode, which would vanish on
 * the white an image is usually shown on, so it's always black.
 */
const DEFAULT_EXPORT_COLOR = '#000000';

/**
 * @param context - a 1×1 canvas's
 * @param color - any CSS color
 * @returns it in sRGB, as `#rrggbb`
 */
function toHex(context: CanvasRenderingContext2D, color: string): string {
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Each stroke color as light mode shows it, whatever the page's mode,
 * and the default as black (see `DEFAULT_EXPORT_COLOR`).
 *
 * Read from the stylesheet as each export is made, rather than written out,
 * so it can't drift from the theme:  the classes resolve through
 * `light-dark()` to Tailwind's palette, in OKLCH, which only
 * the browser computes.  A canvas converts each to sRGB hex,
 * which every app reads.
 *
 * @returns each stroke color's explicit color
 */
export function lightColors(): ExportColors {
  const probe = document.createElement('div');
  probe.hidden = true;
  probe.style.colorScheme = 'light';
  document.body.append(probe);
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  assert('A canvas has a 2D context', context);
  try {
    const colors = COLORS.map(({ stroke }) => {
      if (stroke === 'text-foreground') return [stroke, DEFAULT_EXPORT_COLOR];
      const swatch = document.createElement('span');
      swatch.className = stroke;
      probe.replaceChildren(swatch);
      return [stroke, toHex(context, getComputedStyle(swatch).color)];
    });
    return Object.fromEntries(colors) as ExportColors;
  } finally {
    probe.remove();
  }
}

/**
 * Draws an exported SVG as a PNG, `PNG_SCALE` px per unit, on opaque white,
 * so its strokes show in any viewer, the default's black among them.
 *
 * @param svg - from `exportSvg`
 * @returns the image
 */
export async function rasterize(svg: ExportedSvg): Promise<Blob> {
  const url = URL.createObjectURL(
    new Blob([svg.markup], { type: 'image/svg+xml' }),
  );
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(svg.width * PNG_SCALE);
    canvas.height = Math.ceil(svg.height * PNG_SCALE);
    const context = canvas.getContext('2d');
    assert('A canvas has a 2D context', context);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(
      image,
      0,
      0,
      svg.width * PNG_SCALE,
      svg.height * PNG_SCALE,
    );
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('The PNG could not be made'));
      }, 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
