import { tracked } from '@glimmer/tracking';
import { cursorAngle } from 'whiteboard-frontend/components/whiteboard-editor/utils/bounding-box';
import {
  transformCursor,
  type CornerCursor,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/cursors';
import {
  ERASER_RADIUS_PX,
  type EraserOutline,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/eraser';
import {
  toDrawing,
  type Hover,
  type ScreenPoint,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import type EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';

/**
 * The pointer's cursor over the canvas, which shows what a press there would
 * do, or what the drag in progress does, and the eraser's outline,
 * which is its cursor.
 */
export default class CanvasCursor {
  /**
   * What the pointer is over.
   */
  private readonly drawing: LiveDrawing;

  /**
   * The chosen tool, and the bounding box, which has cursors of its own.
   */
  private readonly selection: EditorSelection;

  /**
   * For the grabbing cursor.
   */
  @tracked isPanning = false;

  /**
   * While Space is held, a drag pans, whatever the tool (see `toolKeys`).
   * The tool stays chosen, with its selection, for when Space is let go.
   */
  @tracked spaceHeld = false;

  /**
   * Kept only while there's a bounding box, as only its handles and its
   * inside change the cursor.
   */
  @tracked private hover: Hover | null = null;

  /**
   * A CSS cursor, held for the whole move, scale or rotate,
   * wherever the pointer goes, the last two's turning as the corner does.
   */
  @tracked private held: string | null = null;

  /**
   * Where the eraser's outline would show, while the pointer is over
   * the canvas with the eraser chosen; `null` otherwise.  Kept while Space is
   * held or a pan is under way, though hidden then (see `eraserOutline`),
   * so it's where the pointer is once they end.
   */
  @tracked private eraser: EraserOutline | null = null;

  /**
   * @param drawing - what the pointer is over
   * @param selection - the chosen tool, and the bounding box
   */
  constructor(drawing: LiveDrawing, selection: EditorSelection) {
    this.drawing = drawing;
    this.selection = selection;
  }

  /**
   * @returns whether a drag would pan
   */
  get pans(): boolean {
    return this.selection.tool === 'pan' || this.spaceHeld;
  }

  /**
   * Mid-drag, the drag's own cursor wherever the pointer goes;
   * otherwise the cursor for what a press at the hover would do:  a handle's,
   * else inside the box, a pointer, as a drag there moves it.  None while
   * panning, or while Space is held, as a press would pan.
   *
   * @returns a CSS cursor, or `undefined` for the tool's usual one
   */
  get boxCursor(): string | undefined {
    if (this.isPanning || this.spaceHeld) return undefined;
    if (this.held) return this.held;
    const { hover, selection } = this;
    const { box } = selection;
    if (!box || !hover) return undefined;
    const hit = selection.boxHitAt(hover);
    if (hit) return transformCursor(hit.kind, cursorAngle(box, hit.corner));
    return selection.isInBox(hover) ? 'pointer' : undefined;
  }

  /**
   * @returns a Tailwind cursor class for what dragging does
   */
  get className(): string {
    const { tool } = this.selection;
    // A pan may be a middle drag, or under Space, with any tool.
    if (this.isPanning) return 'cursor-grabbing';
    if (this.pans) return 'cursor-grab';
    if (tool === 'marker') return 'cursor-crosshair';
    // Its outline (see `eraserOutline`) is the cursor.
    if (tool === 'eraser') return 'cursor-none';
    // The box's cursor is set on the canvas (see `boxCursor`), and must win
    // over paths too.
    return this.boxCursor
      ? '[&_*]:cursor-[inherit]'
      : 'cursor-default [&_path]:cursor-pointer';
  }

  /**
   * Hidden while a drag would pan, as the grab cursor shows then.
   *
   * @returns the eraser's outline, if it shows
   */
  get eraserOutline(): EraserOutline | null {
    if (this.selection.tool !== 'eraser' || this.isPanning || this.spaceHeld) {
      return null;
    }
    return this.eraser;
  }

  /**
   * Only a bounding box changes the cursor, so without one the hover is just
   * cleared, not tracked on every move.  The eraser's outline follows
   * the pointer.
   *
   * @param event - a `pointermove` between drags
   */
  onHover = (event: PointerEvent): void => {
    const { clientX, clientY, target } = event;
    this.followEraser(event);
    if (this.selection.box) this.hover = { clientX, clientY, target };
    else if (this.hover) this.hover = null;
  };

  /**
   * With the eraser chosen, moves its outline to the pointer.
   *
   * @param at - the pointer
   */
  followEraser(at: ScreenPoint): void {
    if (this.selection.tool !== 'eraser') return;
    const screen = this.drawing.screen();
    this.eraser = {
      ...toDrawing(at, screen.inverse()),
      r: ERASER_RADIUS_PX / screen.a,
    };
  }

  /**
   * Sizes the eraser's outline to match a zoom, as its reach is on screen.
   * Its center stays, as a zoom keeps the point under the pointer put.
   *
   * @param ratio - how many times as wide the view is
   */
  zoomEraser(ratio: number): void {
    if (this.eraser && ratio !== 1) {
      this.eraser = { ...this.eraser, r: this.eraser.r * ratio };
    }
  }

  /**
   * Until the pointer next moves over the canvas.
   */
  hideEraser(): void {
    this.eraser = null;
  }

  /**
   * A drag starts, whose own cursor shows until it ends (see `grab`
   * and `turn`), not the hover's.
   */
  startDrag(): void {
    this.hover = null;
  }

  /**
   * A move of the selection starts, which keeps the pointer it's hovered with.
   */
  grab(): void {
    this.held = 'pointer';
  }

  /**
   * @param cursor - the scale or rotate's, as its corner turns
   */
  turn = (cursor: CornerCursor): void => {
    this.held = transformCursor(cursor.kind, cursor.angle);
  };

  /**
   * The drag's gesture is over, though the pointer may still be down.
   */
  release(): void {
    this.held = null;
    this.isPanning = false;
  }

  /**
   * The drag is over.
   *
   * @param hover - where the pointer still hovers, if it does
   */
  endDrag(hover: Hover | null): void {
    this.release();
    this.hover = hover;
    if (!hover) this.eraser = null;
  }
}
