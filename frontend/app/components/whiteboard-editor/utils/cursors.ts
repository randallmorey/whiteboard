/**
 * Scale from a corner's handle, or rotate from just outside it.
 */
export type TransformKind = 'scale' | 'rotate';

/**
 * A corner's cursor:  what a press there does, and the angle of its diagonal.
 */
export interface CornerCursor {
  kind: TransformKind;
  angle: number;
}

/**
 * A double arrow along +x, in a 32×32 frame centred on (16, 16), turned to
 * a corner's diagonal when used.
 */
export const SCALE_GLYPH = 'M4 16l6-5v3.5h12V11l6 5-6 5v-3.5H10V21Z';

/**
 * A curved double arrow in the same frame, bowing toward +x.  Turned so +x
 * points out of a corner, it wraps the corner with its arrows across
 * the diagonal, the way the box turns.
 */
export const ROTATE_GLYPH =
  'M14.6 6.7L16.7 5.3L10.5 3.6L10.2 10L12.3 8.6A9.5 11.5 0 0 1 12.3 23.4L10.2 22L10.5 28.4L16.7 26.7L14.6 25.3A12.5 14.5 0 0 0 14.6 6.7Z';

/**
 * CSS px, smaller than the glyphs' frame, like system cursors.  The hotspot
 * is the centre.
 */
export const CURSOR_SIZE = 20;

/**
 * In frame units, half outside the glyph:  about a pixel at `CURSOR_SIZE`,
 * enough to read on a dark drawing.
 */
const OUTLINE_WIDTH = 3.2;

/**
 * By kind.
 */
const GLYPHS: Record<TransformKind, string> = {
  scale: SCALE_GLYPH,
  rotate: ROTATE_GLYPH,
};

/**
 * For browsers without image cursors, by the diagonal's angle in 45° steps
 * clockwise from +x.
 */
const RESIZE_KEYWORDS = [
  'ew-resize',
  'nwse-resize',
  'ns-resize',
  'nesw-resize',
] as const;

/**
 * By kind and whole degree, so a rotate drag, which turns its cursor on every
 * move, reuses strings instead of encoding a new image each time.
 */
const CACHE = new Map<string, string>();

/**
 * Finer turns can't be seen at cursor size.
 *
 * @param radians - clockwise from +x
 * @returns whole degrees, in `[0, 360)`
 */
function wholeDegrees(radians: number): number {
  const degrees = Math.round((radians * 180) / Math.PI) % 360;
  // `+ 0` turns `-0` into `0`, so both share a cache entry.
  return (degrees < 0 ? degrees + 360 : degrees) + 0;
}

/**
 * No keyword means rotate, so a rotate falls back to `grab`.
 *
 * @param kind - scale or rotate
 * @param radians - the glyph's angle, clockwise from +x
 * @returns the nearest resize keyword, or `grab`
 */
export function fallbackCursor(kind: TransformKind, radians: number): string {
  if (kind === 'rotate') return 'grab';
  const step = Math.round(wholeDegrees(radians) / 45) % 4;
  return RESIZE_KEYWORDS[step as 0 | 1 | 2 | 3];
}

/**
 * Black with a white outline, like system cursors, so it shows on any drawing.
 * A CSS cursor, as the browser draws it without lag or clipping at
 * the canvas's edge, which a rotate drag often passes.  The image states its
 * size, which some browsers need to show an SVG cursor at all.
 *
 * @param kind - scale or rotate
 * @param radians - where the glyph's +x points, clockwise
 * @returns a CSS `cursor` value, with a keyword fallback
 */
export function transformCursor(kind: TransformKind, radians: number): string {
  const degrees = wholeDegrees(radians);
  const key = `${kind}:${degrees}`;
  const cached = CACHE.get(key);
  if (cached !== undefined) return cached;
  const glyph = GLYPHS[kind];
  const size = CURSOR_SIZE;
  const hotspot = size / 2;
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}' viewBox='0 0 32 32'>` +
    `<g transform='rotate(${degrees} 16 16)'>` +
    `<path d='${glyph}' fill='#fff' stroke='#fff' stroke-width='${OUTLINE_WIDTH}' stroke-linejoin='round'/>` +
    `<path d='${glyph}' fill='#000'/>` +
    `</g></svg>`;
  const cursor = `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hotspot} ${hotspot}, ${fallbackCursor(kind, radians)}`;
  CACHE.set(key, cursor);
  return cursor;
}
