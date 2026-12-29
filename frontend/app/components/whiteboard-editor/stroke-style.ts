import { tracked } from '@glimmer/tracking';
import {
  COLORS,
  SIZES,
  type StrokeColor,
  type StrokeWidth,
} from 'whiteboard-frontend/utils/drawing';
import type { Selection } from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';

/**
 * The next stroke's style, as the color and size selects show it.
 */
export default class StrokeStyle {
  /**
   * The next stroke's color class.
   */
  @tracked color: StrokeColor = COLORS[0].stroke;

  /**
   * The next stroke's width, in drawing units.
   */
  @tracked size: StrokeWidth = SIZES[1].width;

  /**
   * Shows the paths' shared color and size in the selects, so picking another
   * restyles them all.  Where they differ, the selects stay as they were,
   * as no one value describes them.
   *
   * @param selections - the newly selected paths
   */
  showStyleOf(selections: readonly Selection[]): void {
    // With no paths, every style would be "shared".
    if (selections.length === 0) return;
    const color = COLORS.find(({ stroke }) =>
      selections.every(({ path }) => path.getAttribute('class') === stroke),
    );
    if (color) this.color = color.stroke;
    const size = SIZES.find(({ width }) =>
      selections.every(
        ({ path }) => path.getAttribute('stroke-width') === String(width),
      ),
    );
    if (size) this.size = size.width;
  }
}
