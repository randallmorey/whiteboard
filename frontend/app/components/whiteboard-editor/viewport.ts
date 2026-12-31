import { assert } from '@ember/debug';
import { tracked } from '@glimmer/tracking';
import { modifier } from 'ember-modifier';
import {
  midpoint,
  spread,
  toDrawing,
  type ScreenPoint,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import { wheelZoom } from 'whiteboard-frontend/components/whiteboard-editor/utils/wheel-zoom';
import {
  DEFAULT_VIEW_BOX,
  formatViewBox,
  zoomOf,
  zoomView,
  type ViewBox,
} from 'whiteboard-frontend/utils/drawing';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import type { EditorReports } from 'whiteboard-frontend/components/whiteboard-editor/reports';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * Safari's own pinch event, from a trackpad (WebKit's `GestureEvent`,
 * which TypeScript doesn't know), as it sends no wheel for one.  `scale` is
 * the spread since the gesture started.
 */
interface GestureEvent extends UIEvent {
  scale: number;
  clientX?: number;
  clientY?: number;
}

/**
 * A zoom by two fingers or a trackpad's pinch (see `zoomTo`):  the view,
 * the screen matrix's inverse and the zoom as it started, the drawing point
 * under its middle then, and, for fingers, how far apart they were,
 * in screen px.  Safari sends a trackpad's as `gesture` events.
 */
interface Pinch {
  source: 'touch' | 'gesture';
  start: ViewBox;
  inverse: DOMMatrix;
  zoom: number;
  anchor: Point;
  span: number;
}

/**
 * What a `Viewport` works with.
 */
export interface ViewportOptions {
  /**
   * The area to show first.
   */
  view: ViewBox;
  /**
   * What it shows.
   */
  drawing: LiveDrawing;
  /**
   * Whether a pointer is dragging on the canvas, even once its gesture has
   * ended, as by Escape.
   */
  isDragging: () => boolean;
  /**
   * Called with how many times as wide the view is, as it zooms.
   */
  onZoom: (ratio: number) => void;
  /**
   * Told the point under a pinch.
   */
  report: Pick<EditorReports, 'onCursor'>;
}

/**
 * The area of the drawing shown, and zooming it by a wheel, a trackpad's
 * pinch or two fingers.  Panning and zooming only change the view,
 * so neither is an edit.
 */
export default class Viewport {
  /**
   * See the constructor.
   */
  private readonly options: ViewportOptions;

  /**
   * The area shown, in drawing units.  Panning moves it and zooming sizes it,
   * keeping its proportions, and the overlay follows to stay aligned.
   */
  @tracked viewBox: ViewBox;

  /**
   * How wide the view shows on screen, in px (see `measure`):  only resizing
   * changes it, as zooming keeps the view's proportions.
   */
  @tracked private widthPx = DEFAULT_VIEW_BOX.width;

  /**
   * The zoom or pinch in progress, if any (see `zoomTo`).
   */
  private pinch?: Pinch;

  /**
   * @param options - what it works with
   */
  constructor(options: ViewportOptions) {
    this.options = options;
    this.viewBox = options.view;
  }

  /**
   * @returns drawing units per screen pixel, for others' pointers
   */
  get pixel(): number {
    return this.viewBox.width / this.widthPx;
  }

  /**
   * @returns the shown area, for every SVG's `viewBox`
   */
  get attribute(): string {
    return formatViewBox(this.viewBox);
  }

  /**
   * @returns whether two fingers are pinching
   */
  get isPinched(): boolean {
    return this.pinch?.source === 'touch';
  }

  /**
   * Keeps `widthPx`, and so `pixel`, up to date as the canvas resizes,
   * which is all that changes it, as panning only moves the view, and zooming
   * keeps its frame on screen (see `zoomView`).
   */
  measure = modifier((svg: SVGSVGElement) => {
    /**
     * Reads it afresh, from the view as drawn.
     */
    const update = () => {
      const scale = svg.getScreenCTM()?.a;
      const { width } = svg.viewBox.baseVal;
      if (scale && Number.isFinite(scale) && scale > 0 && width > 0) {
        this.widthPx = width * scale;
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(svg);
    return () => {
      observer.disconnect();
    };
  });

  /**
   * Zooms on the canvas's wheel (see `wheelZoom`) and on Safari's trackpad
   * pinch, which sends `gesture` events, not a wheel, for as long as
   * the editor is shown.  Every one is default-prevented, even when it
   * doesn't zoom (see `isLocked`), so the page never scrolls or zooms instead:
   * so the wheel's listener isn't passive.  The canvas is `touch-none`,
   * so fingers never zoom the page either (see `onPinchStart`).
   */
  zoomEvents = modifier((canvas: HTMLElement) => {
    /**
     * @param event - a `wheel` on the canvas
     */
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (this.isLocked) return;
      const view = this.viewBox;
      const anchor = this.options.drawing.pointAt(event);
      this.show(zoomView(view, zoomOf(view) * wheelZoom(event), anchor));
    };

    /**
     * Safari's gestures may not say where they are, so they're then about
     * the canvas's middle.
     *
     * @param event - a `gesturestart` or `gesturechange`
     * @returns where it is, on screen
     */
    const gestureAt = (event: GestureEvent): ScreenPoint => {
      const { clientX, clientY } = event;
      if (clientX !== undefined && clientY !== undefined) {
        return { clientX, clientY };
      }
      const rect = canvas.getBoundingClientRect();
      return {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      };
    };

    /**
     * @param event - a `gesturestart`, `gesturechange` or `gestureend`
     */
    const onGesture = (event: Event) => {
      event.preventDefault();
      const gesture = event as GestureEvent;
      if (event.type === 'gesturestart') {
        if (!this.isLocked) {
          this.pinch = this.startPinch('gesture', gestureAt(gesture), 1);
        }
      } else if (this.pinch?.source === 'gesture') {
        if (event.type === 'gestureend') this.pinch = undefined;
        else this.zoomTo(this.pinch, gestureAt(gesture), gesture.scale);
      }
    };

    const gestures = ['gesturestart', 'gesturechange', 'gestureend'];
    canvas.addEventListener('wheel', onWheel, { passive: false });
    for (const type of gestures) canvas.addEventListener(type, onGesture);
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      for (const type of gestures) canvas.removeEventListener(type, onGesture);
    };
  });

  /**
   * Zooming mid-drag would shift the drawing under the pointer, so the drag
   * would jump, or a stroke kink, and mid-pinch it would fight the fingers.
   *
   * @returns whether a wheel or pinch is ignored:  while a pointer drags,
   *          even once its gesture has ended, as by Escape, and while
   *          a pinch zooms
   */
  private get isLocked(): boolean {
    return this.options.isDragging() || this.pinch !== undefined;
  }

  /**
   * @param source - what's pinching
   * @param at - its middle, on screen
   * @param span - how far apart its fingers are, in screen px, or 1 for
   *               a gesture, which gives its own scale
   * @returns the pinch, as it starts
   */
  private startPinch(
    source: Pinch['source'],
    at: ScreenPoint,
    span: number,
  ): Pinch {
    const inverse = this.options.drawing.screen().inverse();
    const start = this.viewBox;
    return {
      source,
      start,
      inverse,
      zoom: zoomOf(start),
      anchor: toDrawing(at, inverse),
      span,
    };
  }

  /**
   * Zooms by how far the pinch has spread, keeping the drawing point that was
   * under its middle under it now (see `zoomView`), so it pans as it moves.
   * That point is where this tab's pointer is, for the others.
   *
   * @param pinch - the pinch
   * @param at - its middle now, on screen
   * @param scale - how far it's spread since it started:  2 is twice as far
   */
  private zoomTo(pinch: Pinch, at: ScreenPoint, scale: number): void {
    const { anchor, inverse, start, zoom } = pinch;
    if (!(scale > 0 && Number.isFinite(scale))) return;
    this.show(zoomView(start, zoom * scale, anchor, toDrawing(at, inverse)));
    this.options.report.onCursor?.(anchor);
  }

  /**
   * @param view - the area to show
   */
  private show(view: ViewBox): void {
    const ratio = view.width / this.viewBox.width;
    this.viewBox = view;
    this.options.onZoom(ratio);
  }

  /**
   * The pinch is the fingers' from here to `endPinch`, as Safari's gestures
   * don't start while it's on (see `isLocked`).
   *
   * @param pointers - both fingers
   */
  pinchFrom(pointers: readonly [PointerEvent, PointerEvent]): void {
    this.pinch = this.startPinch('touch', midpoint(pointers), spread(pointers));
  }

  /**
   * Two fingers that start on one spot have no spread to scale,
   * so they only pan.
   *
   * @param pointers - both fingers
   */
  movePinch = (pointers: readonly [PointerEvent, PointerEvent]): void => {
    const pinch = this.pinch;
    assert('The fingers pinch', pinch?.source === 'touch');
    const scale = pinch.span > 0 ? spread(pointers) / pinch.span : 1;
    this.zoomTo(pinch, midpoint(pointers), scale);
  };

  /**
   * A finger lifted, so the view stays as it is.
   */
  endPinch = (): void => {
    assert('The fingers pinch', this.isPinched);
    this.pinch = undefined;
  };
}
