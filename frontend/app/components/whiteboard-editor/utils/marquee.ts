import {
  pathBounds,
  shapeIntersectsRect,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import { rectsIntersect, type Rect } from 'whiteboard-frontend/utils/geometry';
import { parseShape, type Shape } from 'whiteboard-frontend/utils/path-data';
import type { Selection } from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';

/**
 * Screen px a curve may be off by when tested against the marquee
 * (see `cubicIntersectsRect`), which tests a path by its stroke,
 * not its bounds.  A quarter pixel is past seeing, and costs little,
 * as curves are only halved near the marquee's edges.
 */
export const MARQUEE_TOLERANCE_PX = 0.25;

/**
 * A path's shape and bounds, for testing it against a marquee.
 */
interface MarqueeGeometry {
  shape: Shape;
  bounds: Rect;
}

/**
 * A path a marquee may select, and its item (see `itemOf`), all of whose
 * paths a marquee touching it selects.  `geometry` is found from its data
 * the first time a move tests it, not as the marquee starts, so a press stays
 * quick however long the strokes.  It's kept from then on, as nothing changes
 * it meanwhile (see `touchesMarquee`).
 */
export interface MarqueeCandidate {
  selection: Selection;
  item: string;
  geometry?: MarqueeGeometry;
}

/**
 * Works from the path's data, not the DOM, which would measure its
 * stroke synchronously.  Paths are drawn in drawing coordinates, with no
 * `transform`, so the data meets the marquee as it is.  Bounds go first,
 * so on most moves most paths cost one comparison; only those whose bounds
 * the marquee meets are tested by their stroke (see `shapeIntersectsRect`).
 *
 * @param candidate - a path a marquee may select, which keeps its
 *                    geometry once found
 * @param marquee - in drawing coordinates
 * @param tolerance - drawing units a curve may be off by
 * @returns whether its stroke touches the marquee
 */
export function touchesMarquee(
  candidate: MarqueeCandidate,
  marquee: Rect,
  tolerance: number,
): boolean {
  if (!candidate.geometry) {
    const shape = parseShape(candidate.selection.d);
    candidate.geometry = { shape, bounds: pathBounds(shape) };
  }
  const { shape, bounds } = candidate.geometry;
  return (
    rectsIntersect(bounds, marquee) &&
    shapeIntersectsRect(shape, marquee, tolerance)
  );
}
