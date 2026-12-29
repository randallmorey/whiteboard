/**
 * How much a plain wheel zooms per pixel it scrolls, as a power of e:
 * a mouse's notch, 100px in most browsers, zooms about a fifth, as in most
 * drawing apps, and a trackpad's two-finger scroll, which sends far more
 * pixels, but in many small steps, zooms smoothly.
 */
const WHEEL_ZOOM_RATE = 0.002;

/**
 * As `WHEEL_ZOOM_RATE`, with Ctrl, which is how Chrome, Edge and Firefox send
 * a trackpad's pinch:  in far fewer pixels than a scroll, so this rate has
 * the drawing keep up with the fingers, about as two on a screen do.
 * Ctrl held on a mouse's wheel zooms faster, until capped
 * (see `MAX_WHEEL_ZOOM_STEP`).
 */
const PINCH_ZOOM_RATE = 0.01;

/**
 * The most one wheel event zooms, as a power of e:  about a fifth, so a burst
 * of notches, or of momentum, can't fly past what's wanted.
 */
const MAX_WHEEL_ZOOM_STEP = 0.2;

/**
 * Pixels a wheel's line or page counts as, by its `deltaMode`, as Firefox
 * sends a mouse's notches in lines.  A page is more than a step ever takes.
 */
const WHEEL_UNIT_PX = [1, 16, 800];

/**
 * Reads a wheel as a zoom:  scrolling up, or pinching out, zooms in.
 * Only its vertical scroll counts.  Every wheel zooms, with or without Ctrl,
 * as there's no telling a mouse from a trackpad, and the canvas has nothing
 * to scroll:  panning drags (see `onDragStart`).
 *
 * @param event - a `wheel`
 * @returns the factor it zooms by:  above 1 zooms in
 */
export function wheelZoom(
  event: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>,
): number {
  const px = event.deltaY * (WHEEL_UNIT_PX[event.deltaMode] ?? 1);
  const rate = event.ctrlKey ? PINCH_ZOOM_RATE : WHEEL_ZOOM_RATE;
  const step = Math.min(
    MAX_WHEEL_ZOOM_STEP,
    Math.max(-MAX_WHEEL_ZOOM_STEP, px * rate),
  );
  return Math.exp(-step);
}
