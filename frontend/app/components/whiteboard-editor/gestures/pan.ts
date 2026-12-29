import { toDrawing } from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import type {
  Gesture,
  GestureParts,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import type Viewport from 'whiteboard-frontend/components/whiteboard-editor/viewport';
import type { ViewBox } from 'whiteboard-frontend/utils/drawing';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * A pan, which only moves the view, so it's never an edit.  It keeps
 * the point grabbed under the pointer, mapping it by the view it started from,
 * so it keeps that view's screen matrix, as panning changes it.
 */
export default class PanGesture implements Gesture {
  /**
   * What it moves.
   */
  private readonly viewport: Viewport;

  /**
   * The view as it started.
   */
  private readonly view: ViewBox;

  /**
   * The inverse of the drawing's screen matrix as it started.
   */
  private readonly inverse: DOMMatrix;

  /**
   * The point grabbed, in drawing coordinates.
   */
  private readonly origin: Point;

  /**
   * @param parts - what it works with
   * @param parts.drawing - what the view is of
   * @param viewport - what it moves
   * @param event - the `pointerdown`
   */
  constructor(
    { drawing }: Pick<GestureParts, 'drawing'>,
    viewport: Viewport,
    event: PointerEvent,
  ) {
    this.viewport = viewport;
    this.view = viewport.viewBox;
    this.inverse = drawing.screen().inverse();
    this.origin = toDrawing(event, this.inverse);
  }

  /**
   * @param event - the `pointermove`
   */
  move(event: PointerEvent): void {
    const { inverse, origin, view } = this;
    const point = toDrawing(event, inverse);
    this.viewport.viewBox = {
      ...view,
      x: view.x - (point.x - origin.x),
      y: view.y - (point.y - origin.y),
    };
  }

  /**
   * The view stays where it got to.
   */
  end(): void {
    // Nothing to report or record.
  }

  /**
   * Goes back to the view it started from.
   */
  cancel(): void {
    this.viewport.viewBox = this.view;
  }
}
