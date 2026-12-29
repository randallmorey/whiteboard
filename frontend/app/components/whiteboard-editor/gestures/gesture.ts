import type EditHistory from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import type EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import type { EditorReports } from 'whiteboard-frontend/components/whiteboard-editor/reports';
import type StrokeStyle from 'whiteboard-frontend/components/whiteboard-editor/stroke-style';
import type { ScreenPoint } from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';

/**
 * Screen px the selection tools' presses must travel to become a drag.
 * A click drifts a pixel or two, and moving things by that would make every
 * selection an edit (and a save).  3px is past the drift but short of any
 * intended move.
 */
export const DRAG_THRESHOLD_PX = 3;

/**
 * A selection tool's press, which stays a click, ignoring moves, until it
 * passes `DRAG_THRESHOLD_PX`.
 */
export interface Press extends ScreenPoint {
  dragging: boolean;
}

/**
 * @param event - the `pointerdown`
 * @returns a press, still a click
 */
export function pressAt(event: PointerEvent): Press {
  return { clientX: event.clientX, clientY: event.clientY, dragging: false };
}

/**
 * Once a drag, always a drag, so one brought back near its start still
 * follows the pointer.  Callers move things from the press itself, not where
 * it crossed the threshold, so the grabbed point ends up under the pointer.
 *
 * @param press - the press
 * @param event - a `pointermove` of it
 * @returns whether it's a drag
 */
export function isDragging(press: Press, event: PointerEvent): boolean {
  press.dragging ||=
    Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) >=
    DRAG_THRESHOLD_PX;
  return press.dragging;
}

/**
 * What the gestures work with, each with only what it needs.
 */
export interface GestureParts {
  /**
   * What they change.
   */
  drawing: LiveDrawing;
  /**
   * What the selection tools' move and change.
   */
  selection: EditorSelection;
  /**
   * The next stroke's, and the selection's as the selects show it.
   */
  style: StrokeStyle;
  /**
   * Where each edit is recorded, once its gesture ends.
   */
  history: EditHistory;
  /**
   * Told of each as it happens, and of its edits, once it ends.
   */
  report: EditorReports;
}

/**
 * The drag in progress on the canvas, and what it needs, from its press until
 * exactly one of `end`, `cancel` or `abandon`.
 *
 * The selection tools' gestures have their `press`, as they only start once
 * it's a drag (see `isDragging`).  A marker's starts at once, as a click
 * draws a dot, and so does a pan's, as it never edits, and an eraser's,
 * as a click rubs out a spot.
 */
export interface Gesture {
  /**
   * If it has one, moves before it's a drag aren't passed on.
   */
  readonly press?: Press;
  /**
   * The drawn paths it's changing, so others' edits don't show over them:
   * those it's moving, scaling or rotating, and the arrows following them,
   * or that its eraser may reach (those not hidden for others' edits as
   * it started).  An Alt-drag's originals stay put, so they're not its own.
   */
  readonly ownPaths?: readonly SVGPathElement[];
  /**
   * Called once it's the drag in progress, for what a press alone does.
   */
  start?(event: PointerEvent): void;
  /**
   * Follows the pointer.
   */
  move(event: PointerEvent): void;
  /**
   * Shift was pressed or released, once it's a drag, without a move.
   */
  reapplyShift?(shift: boolean): void;
  /**
   * Keeps what it did, reporting and recording only real changes, all one
   * step of the history.  The last move reached the end, so it isn't given
   * the ending event, as a cancelled pointer's position may be meaningless.
   */
  end(): void;
  /**
   * Puts back what it did, but not what the press itself did, as with a click:
   * a path grabbed stays selected, and a marquee started without Shift
   * has deselected.  No edit is reported, as none is until a gesture ends.
   */
  cancel(): void;
  /**
   * The drawing is being replaced, so there's nothing to put back, only its
   * live preview to end.
   */
  abandon?(): void;
}
