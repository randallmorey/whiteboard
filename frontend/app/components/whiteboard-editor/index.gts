import Component from '@glimmer/component';
import { action } from '@ember/object';
import { on } from '@ember/modifier';
import { assert } from '@ember/debug';
import { service } from '@ember/service';
import { waitForPromise } from '@ember/test-waiters';
import { modifier } from 'ember-modifier';
import CanvasCursor from 'whiteboard-frontend/components/whiteboard-editor/canvas-cursor';
import EditHistory from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import EditorClipboard from 'whiteboard-frontend/components/whiteboard-editor/editor-clipboard';
import EditorKeys, {
  type EditorCommands,
} from 'whiteboard-frontend/components/whiteboard-editor/editor-keys';
import EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import PresenceOverlay from 'whiteboard-frontend/components/whiteboard-editor/presence-overlay';
import RemoteEdits from 'whiteboard-frontend/components/whiteboard-editor/remote-edits';
import SelectionEdits from 'whiteboard-frontend/components/whiteboard-editor/selection-edits';
import SelectionOverlay from 'whiteboard-frontend/components/whiteboard-editor/selection-overlay';
import StrokeStyle from 'whiteboard-frontend/components/whiteboard-editor/stroke-style';
import Toolbar from 'whiteboard-frontend/components/whiteboard-editor/toolbar';
import Viewport from 'whiteboard-frontend/components/whiteboard-editor/viewport';
import EraseGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/erase';
import PanGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/pan';
import StrokeGesture from 'whiteboard-frontend/components/whiteboard-editor/gestures/stroke';
import { pressDirect } from 'whiteboard-frontend/components/whiteboard-editor/gestures/press-direct';
import { pressSelect } from 'whiteboard-frontend/components/whiteboard-editor/gestures/press-select';
import {
  remotePaths,
  type RemotePaths,
} from 'whiteboard-frontend/components/whiteboard-editor/remote-paths';
import {
  RASTERS,
  exportSvg,
  lightColors,
  rasterize,
  type ExportFormat,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/export';
import { pathOf } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import {
  loadView,
  saveView,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/view-settings';
import {
  loadChoices,
  saveChoices,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/toolbar-choices';
import type { Hover } from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import { nudgeOf } from 'whiteboard-frontend/components/whiteboard-editor/utils/shortcuts';
import pointerDrag from 'whiteboard-frontend/modifiers/pointer-drag';
import {
  isDragging,
  type Gesture,
  type GestureParts,
} from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import type { EditorReports } from 'whiteboard-frontend/components/whiteboard-editor/reports';
import type { Tool } from 'whiteboard-frontend/components/whiteboard-editor/utils/tools';
import type DownloadsService from 'whiteboard-frontend/services/downloads';
import {
  DEFAULT_VIEW_BOX,
  type Path,
  type StrokeColor,
  type StrokeWidth,
  type ViewBox,
} from 'whiteboard-frontend/utils/drawing';
import type {
  EditPreview,
  RemoteCursor,
  StrokePreview,
} from 'whiteboard-frontend/utils/presence';

/**
 * For cursors CSS can't name in advance (see `transformCursor`).  A modifier,
 * as template-lint forbids inline styles.
 */
const cssCursor = modifier(
  (element: HTMLElement, [value]: [string | undefined]) => {
    element.style.cursor = value ?? '';
  },
);

/**
 * The component's types.
 */
interface Signature {
  Args: EditorReports & {
    /**
     * The paths to draw, bottom to top.  Passing another array draws
     * the whiteboard afresh; edits needn't be passed back.
     */
    paths: readonly Path[];
    /**
     * The whiteboard's slug, which this browser's view of it is kept under
     * (see `saveView`).  Another whiteboard needs another editor.  Without it,
     * the view isn't kept.
     */
    boardSlug?: string;
    /**
     * Called as a drag starts, and once it has ended and its edits have been
     * reported:  passing other `@paths` during one would drop it.
     */
    onDragChange?: (isDragging: boolean) => void;
    /**
     * Called once, as the drawing mounts, with a handle for drawing changes
     * made elsewhere without clearing the history (see `RemotePaths`).
     */
    onReady?: (remote: RemotePaths) => void;
    /**
     * Others' pointers, drawn over the canvas (see `PresenceOverlay`).
     */
    cursors?: readonly RemoteCursor[];
    /**
     * Others' strokes as they're drawn, over the canvas.
     */
    previews?: readonly StrokePreview[];
    /**
     * Others' edits as they happen, drawn over the canvas in place of
     * the paths they change (see `RemoteEdits`).
     */
    edits?: readonly EditPreview[];
  };
  Blocks: {
    /**
     * Shown at the toolbar's end, before the export menu.
     */
    toolbar: [];
  };
  Element: HTMLDivElement;
}

/**
 * An SVG whiteboard editor:  marker, eraser, select, direct selection and pan
 * tools, with stroke color and size.  A marker stroke is smoothed as it ends,
 * or, if it's clearly an ellipse, a rectangle or a triangle, replaced with
 * that shape, or if it's clearly an arrow, given a clean head; a head drawn
 * on its own at either end of the stroke just before joins it
 * (see `StrokeGesture`).
 *
 * V, A, H, M and E choose the tools (see `toolShortcut`).  Holding Space pans
 * with any tool, as does dragging with the middle button (see `onDragStart`).
 * Escape cancels a drag, else deselects (see `onEscape`).
 *
 * A wheel zooms about the pointer, keeping the drawing under it put
 * (see `wheelZoom`), and so does a trackpad's pinch.  Two fingers pinch,
 * zooming about their midpoint and panning as it moves, so the drawing under
 * them stays there (see `zoomView`); a second finger on a drag cancels it,
 * as Escape does (see `onPinchStart`).  Zooming works with any tool, but not
 * mid-drag, nor mid-pinch (see `Viewport`).  It stops at `MIN_ZOOM`
 * and `MAX_ZOOM`.  Sizes meant for the screen, such as the eraser's reach,
 * the handles and others' pointers, stay the same on screen at any zoom;
 * strokes, nudges and pastes are in drawing units, so they scale with it.
 *
 * Panning and zooming only change the view (see `viewBox`), so neither is
 * an edit:  they're never reported, undo leaves them be, and the view stays
 * as other `@paths` are drawn, as they're the same whiteboard.  The view is
 * kept in this browser for each whiteboard (see `keepView`), so it opens as
 * it was left.
 *
 * Shift extends the selection on every platform, as in most drawing apps:
 * Shift-click toggles, and a Shift-marquee adds.  Mod-a selects every path
 * (see `selectAll`).  Delete and Backspace delete the selection,
 * and the arrow keys nudge it (see `nudge`).
 *
 * Direct selection selects a path's points, not the path (see `pressDirect`),
 * ignoring groups:  a click takes a point, or the two either side of a line,
 * and a marquee those inside it.  Dragging or nudging them reshapes the path
 * (see `reshape`), Delete takes them out, healing it (see `deletePoints`),
 * and a lone one shows its handles, which drag its curve (see `handles`).
 * Whatever else acts on a selection, such as restyling, copying and cutting,
 * takes its paths whole.  There's no bounding box.
 *
 * Groups are stored on their paths, as a board is a flat list (see `itemOf`):
 * Mod-g groups two or more selected items, nesting groups in the new one,
 * and Shift-Mod-g ungroups each selected group one level (see `group`
 * and `ungroup`).  Neither restacks anything, as the API never reorders paths,
 * so a group's paths may have others between them.  The select tool takes
 * whole items:  a click, a Shift-click or a marquee that reaches a grouped
 * path takes every path of its outermost group (see `wholeItems`), so moving,
 * scaling, rotating, restyling, deleting and copying act on whole groups.
 * The eraser ignores groups:  pieces stay in their path's groups, and a group
 * goes once its last path does.  Copies, however made, are grouped as what
 * they copy, in new groups of their own (see `copyGroups`).
 *
 * The eraser rubs out whatever ink it sweeps over (see `EraseGesture`),
 * splitting strokes where it cuts them:  their pieces stay one path, with its
 * ID, color and width.  A path erased whole is deleted.  Its outline, at its
 * reach, is the cursor (see `eraserOutline`).
 *
 * Every edit (stroke, erase, move, nudge, scale, rotate, restyle, group,
 * ungroup, delete, cut, paste, duplicate) is reported at once, path by path.
 * Selecting isn't an edit.
 *
 * Each edit is one step of the undo history (see `undo` and `redo`), but for
 * a stroke replaced with a shape or an arrow, which is two:  the stroke,
 * then the shape or arrow, and for a head joined to the stroke before,
 * also two:  the head's stroke, then the join (see `StrokeGesture`).
 * Mod-z undoes, Shift-Mod-z and Mod-y redo, wherever focus is
 * (see `historyCommand`), and the toolbar has buttons for both.  Undo and
 * redo report what they change as edits too, so they're saved like any other.
 * A path that comes back, whether undeleted or redrawn, goes on top,
 * as the API stores a re-created path.  The selection survives undo and redo,
 * keeping the paths still drawn, and the box turns back and forth with
 * a rotate.  Mid-drag, both are ignored.  Other `@paths` clear the history,
 * as the paths it changed may be gone.  Changes made elsewhere don't:
 * they're drawn in place through `@onReady`'s handle (see `RemotePaths`),
 * and undo over one writes the earlier values back, as the API
 * is last-write-wins.
 *
 * Dragging anywhere inside the bounding box (see `box`) moves the selection,
 * even from empty canvas or another path, but a click there does what it does
 * anywhere (see `pressSelect`).  The box scales from the opposite corner by
 * its handles, freely with Shift, mirroring past it, and rotates from just
 * outside a corner, in 45° steps with Shift.  The box turns with its paths
 * until the selection changes, and its angle is never saved.  Both rewrite
 * path data (see `mapNodes`), leaving stroke widths alone.
 *
 * Arrows stick to what they point from and to:  an arrow (see `arrowParts`)
 * whose end's ink is close to a path's follows it as it's moved, scaled,
 * rotated or nudged, that end keeping its place beside it, the other staying
 * put, and the head turning to the tail's new end, the tail's hand-drawn
 * curve kept (see `followArrow`).  Nothing is stored of it:  which paths it's
 * attached to is read from the drawing as the gesture starts
 * (see `findFollowers`), so an arrow is attached as it's drawn, gap and all,
 * without being moved.  Where only some of a path's points move, each end
 * goes with the part of it nearest (see `followReshape`).  An arrow moved
 * itself, even by its group, moves whole, as before, and an Alt-drag's copies
 * have nothing attached.  The path and its arrows are one step of the history,
 * so one undo takes back both.
 *
 * Copy, cut and paste use the system clipboard (see `EditorClipboard`),
 * so paths paste between boards.  Copies are this app's own SVG (see `copy`),
 * and a paste takes nothing else:  new paths on top, where they were copied
 * from or in view, off any drawn paths they'd hide exactly, and selected
 * (see `paste`).  A cut and a paste are each one step of the history.
 * Mod-d duplicates the selection the same way, without the clipboard
 * (see `duplicate`), and so does an Alt-drag, where the drag leaves
 * the copies (see `MoveGesture`).
 *
 * The export menu downloads the whole drawing as an SVG, a PNG or a JPEG,
 * framed by its paths, in light mode's colors (see `exportAs`).
 *
 * Others' pointers and strokes, as they're drawn (`@cursors` and `@previews`),
 * are drawn over everything, in an SVG of their own, so they're never part of
 * the drawing:  never selected, hit, erased, undone or exported.
 * Pointers keep their size on screen whatever the view (see `measure`).
 * What this tab's pointer and marker do is reported for the others as it
 * happens (`@onCursor`, `@onLiveStroke` and `@onLiveStrokeEnd`).
 *
 * So are its moves, of paths or points, scales, rotates, Alt-drags and erases
 * (`@onLiveTransform`, `@onLiveErase` and `@onLiveEditEnd`), and others' are
 * drawn over the canvas (`@edits`) in place of the paths they change,
 * which are made transparent, and can't be clicked, marqueed, erased or
 * selected with all until the edit ends, unless they're selected already
 * (see `canHit`), but are otherwise left as stored, and exported so
 * (see `RemoteEdits`).  This tab's own gesture always shows over them.
 *
 * The live SVG element is the source of truth, edited in place so strokes
 * needn't re-render on every move; tracked state is only for the UI around it.
 *
 * This wires the parts together, each of which has its own state, and hands
 * the pointer to the gesture in progress (see `Gesture`), at most one at
 * a time, which only this starts and ends.
 */
export default class WhiteboardEditor
  extends Component<Signature>
  implements EditorCommands
{
  /**
   * Saves exports.
   */
  @service declare downloads: DownloadsService;

  /**
   * The live drawing.
   */
  readonly drawing = new LiveDrawing();

  /**
   * What was chosen in the toolbar when this browser last showed one.
   */
  private readonly choices = loadChoices();

  /**
   * The next stroke's color and size.
   */
  readonly style = new StrokeStyle(this.choices);

  /**
   * The chosen tool, and what's selected.
   */
  readonly selection = new EditorSelection(
    this.drawing,
    this.style,
    this.choices.tool,
  );

  /**
   * The pointer's cursor over the canvas.
   */
  readonly cursor = new CanvasCursor(this.drawing, this.selection);

  /**
   * The area shown.
   */
  readonly viewport = new Viewport({
    view:
      this.args.boardSlug === undefined
        ? DEFAULT_VIEW_BOX
        : loadView(this.args.boardSlug),
    drawing: this.drawing,
    /**
     * @returns whether a pointer is dragging
     */
    isDragging: () => this.dragging,
    /**
     * @param ratio - how many times as wide the view is
     */
    onZoom: (ratio) => {
      this.cursor.zoomEraser(ratio);
    },
    report: this.args,
  });

  /**
   * Others' edits, drawn over the drawing.  Rendered again wherever
   * the drawing, or what the gesture in progress is changing, does.
   */
  readonly remoteEdits = new RemoteEdits({
    drawing: this.drawing,
    selection: this.selection,
    /**
     * @returns the paths this tab's gesture is changing
     */
    ownPaths: () => this.gesture?.ownPaths ?? [],
  });

  /**
   * The undo history.
   */
  readonly history = new EditHistory({
    drawing: this.drawing,
    selection: this.selection,
    style: this.style,
    report: this.args,
    onChange: this.remoteEdits.render,
  });

  /**
   * What gestures, and the edits made without one, work with.
   */
  private readonly parts: GestureParts = {
    drawing: this.drawing,
    selection: this.selection,
    style: this.style,
    history: this.history,
    report: this.args,
  };

  /**
   * The edits made to the selection with no drag.
   */
  private readonly edits = new SelectionEdits(this.parts);

  /**
   * @returns whether a gesture is in progress, which most commands wait for
   */
  private readonly isBusy = (): boolean => this.gesture !== undefined;

  /**
   * Copy, cut, paste and duplicate.
   */
  readonly clipboard = new EditorClipboard({
    ...this.parts,
    edits: this.edits,
    viewport: this.viewport,
    isBusy: this.isBusy,
  });

  /**
   * The shortcuts taken wherever focus is.
   */
  readonly keys = new EditorKeys({
    selection: this.selection,
    history: this.history,
    edits: this.edits,
    cursor: this.cursor,
    isBusy: this.isBusy,
    commands: this,
  });

  /**
   * The drag in progress, if any.
   */
  private gesture?: Gesture;

  /**
   * Whether a pointer is dragging on the canvas, from `onDragStart` to
   * `onDragEnd`, even once Escape or other `@paths` have ended its gesture.
   */
  private dragging = false;

  /**
   * Draws the paths afresh whenever the parent passes others,
   * dropping the selection and any drag in progress, as what
   * they're of is gone.
   */
  mount = modifier((svg: SVGSVGElement, [paths]: [readonly Path[]]) => {
    this.drawing.attach(svg);
    this.gesture?.abandon?.();
    this.gesture = undefined;
    this.selection.marquee = null;
    this.selection.current = [];
    this.history.clear();
    this.drawing.replace(paths);
    this.remoteEdits.render();
  });

  /**
   * Keeps what the toolbar shows for the next visit, as it changes,
   * however it does:  selecting paths changes it too, as does pasting them.
   */
  keepChoices = modifier(
    (
      _element: HTMLElement,
      [tool, color, size]: [Tool, StrokeColor, StrokeWidth],
    ) => {
      saveChoices({ tool, color, size });
    },
  );

  /**
   * Keeps the view for the next visit to this whiteboard, as it changes.
   */
  keepView = modifier(
    (
      _element: HTMLElement,
      [boardSlug, view]: [string | undefined, ViewBox],
    ) => {
      if (boardSlug !== undefined) saveView(boardSlug, view);
    },
  );

  /**
   * Hands the parent a `RemotePaths` once the drawing is there.
   */
  ready = modifier(
    (_svg: SVGSVGElement, [onReady]: [Signature['Args']['onReady']]) => {
      onReady?.(this.remotePaths);
    },
  );

  /**
   * Draws changes made elsewhere.
   */
  private readonly remotePaths = remotePaths(
    this.drawing,
    this.selection,
    this.remoteEdits.render,
  );

  /**
   * @returns what the delete button deletes
   */
  get deleteLabel(): string {
    return this.selection.isDirect
      ? 'Delete selected points'
      : 'Delete selected paths';
  }

  /**
   * Ends any drag in progress, keeping what it did.
   *
   * @param tool - the tool
   */
  @action
  selectTool(tool: Tool): void {
    this.endGesture();
    this.selection.chooseTool(tool);
    // The pointer is on the toolbar, or, after a key, shows the outline once
    // it next moves (see `onHover`).
    this.cursor.hideEraser();
  }

  /**
   * Mid-drag, cancels the drag (see `cancelGesture`), and nothing else,
   * so a second Escape deselects.  Otherwise it clears the selection.
   * Default-prevented only when it acts.
   *
   * @param event - Escape's `keydown`
   */
  @action
  onEscape(event: KeyboardEvent): void {
    if (this.gesture) {
      event.preventDefault();
      this.cancelGesture();
    } else if (!this.selection.isEmpty) {
      event.preventDefault();
      this.selection.current = [];
    }
  }

  /**
   * Also restyles the selection, where it differs.
   *
   * @param event - the color select's `change`
   */
  @action
  onColorChange(event: Event): void {
    // Every option value is a stroke color class.
    const { value } = event.target as HTMLSelectElement;
    this.edits.setColor(value as StrokeColor);
  }

  /**
   * Also restyles the selection, where it differs.
   *
   * @param event - the size select's `change`
   */
  @action
  onSizeChange(event: Event): void {
    // Every option value is a stroke width.
    const { value } = event.target as HTMLSelectElement;
    this.edits.setSize(Number(value) as StrokeWidth);
  }

  /**
   * The delete button, Delete and Backspace (see `onKeyDown`) all come here,
   * so they can't drift apart; each checks there's a selection first.
   */
  @action
  deleteSelection(): void {
    this.endGesture();
    this.edits.delete();
  }

  /**
   * Takes back the last edit, if not mid-drag.
   */
  @action
  undo(): void {
    if (!this.gesture) this.history.undo();
  }

  /**
   * Makes the last undone edit again, if not mid-drag.
   */
  @action
  redo(): void {
    if (!this.gesture) this.history.redo();
  }

  /**
   * Copies the selection beside itself, if not mid-drag.
   */
  duplicate(): void {
    this.clipboard.duplicate();
  }

  /**
   * Selects every path, if not mid-drag.
   */
  selectAll(): void {
    if (!this.gesture) this.selection.selectAll();
  }

  /**
   * Mod-g comes here, only if it's possible, and never mid-drag, as with undo.
   */
  group(): void {
    this.edits.group();
  }

  /**
   * Shift-Mod-g comes here, only if it's possible, and never mid-drag,
   * as with undo.
   */
  ungroup(): void {
    this.edits.ungroup();
  }

  /**
   * Downloads the whole drawing, whatever is selected or panned to, framed by
   * its paths (see `exportSvg`), in light mode's colors (see `lightColors`).
   * A PNG or a JPEG is drawn from the SVG (see `rasterize`).  Its menu item
   * also closes the menu, and is disabled with nothing to export.
   *
   * @param format - what to export as
   */
  @action
  async exportAs(format: ExportFormat): Promise<void> {
    const svg = exportSvg(this.drawing.paths.map(pathOf), lightColors());
    if (format === 'svg') {
      const blob = new Blob([svg.markup], { type: 'image/svg+xml' });
      this.downloads.start(blob, 'whiteboard.svg');
    } else {
      const { type, filename } = RASTERS[format];
      const image = await waitForPromise(rasterize(svg, type));
      this.downloads.start(image, filename);
    }
  }

  /**
   * The canvas holds only the drawing, so keys typed in the toolbar never
   * reach it:  not text, nor the selects, which the arrows would change.
   * Delete, Backspace and the arrow keys are default-prevented,
   * so the browser doesn't also act (the arrows would scroll), unless there's
   * nothing selected.  The arrows nudge the selection (see `nudgeOf`
   * and `nudge`), but not mid-drag, which they'd fight.
   *
   * @param event - the canvas's `keydown`
   */
  @action
  onKeyDown(event: KeyboardEvent): void {
    this.reapplyShift(event);
    const by = nudgeOf(event);
    if (by) {
      if (this.selection.isEmpty) return;
      event.preventDefault();
      if (!this.gesture) this.edits.nudge(by);
      return;
    }
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (this.selection.isEmpty) return;
    event.preventDefault();
    this.deleteSelection();
  }

  /**
   * For releasing Shift (see `reapplyShift`).
   *
   * @param event - the canvas's `keyup`
   */
  @action
  onKeyUp(event: KeyboardEvent): void {
    this.reapplyShift(event);
  }

  /**
   * So pressing or releasing Shift mid-drag shows at once,
   * without a pointer move.
   *
   * @param event - the Shift key's `keydown` or `keyup`
   */
  private reapplyShift(event: KeyboardEvent): void {
    const gesture = this.gesture;
    if (event.key !== 'Shift' || !gesture?.press?.dragging) return;
    gesture.reapplyShift?.(event.shiftKey);
  }

  /**
   * Hides the eraser's outline, as the pointer has gone, and says so.
   */
  @action
  onPointerLeave(): void {
    this.cursor.hideEraser();
    this.args.onCursor?.(null);
  }

  /**
   * Reports where the pointer is, hovering or dragging, but not pinching.
   *
   * @param event - a `pointermove` on the canvas
   */
  @action
  onPointerMove(event: PointerEvent): void {
    const { onCursor } = this.args;
    // A pinch reports the point under its fingers instead (see `Viewport`).
    if (!onCursor || !this.drawing.isMounted || this.viewport.isPinched) return;
    onCursor(this.drawing.pointAt(event));
  }

  /**
   * A second finger on a touch drag:  the drag's gesture is cancelled, as by
   * Escape (see `cancelGesture`), so a stroke the first finger began is taken
   * off, and reported cancelled, and nothing is an edit, as the fingers meant
   * to pinch.  A pan is kept, as it's only the view, which the pinch goes
   * on moving.  Then the drag is over, as though the finger had lifted.
   *
   * @param pointers - both fingers
   */
  @action
  onPinchStart(pointers: readonly [PointerEvent, PointerEvent]): void {
    if (this.dragging) {
      if (this.gesture instanceof PanGesture) this.endGesture();
      else this.cancelGesture();
      this.finishDrag(null);
    }
    this.viewport.pinchFrom(pointers);
  }

  /**
   * Starts what the tool does (see `press`).
   *
   * @param event - the `pointerdown`, on the canvas
   */
  @action
  onDragStart(event: PointerEvent): void {
    this.dragging = true;
    this.args.onDragChange?.(true);
    this.cursor.startDrag();
    this.gesture = this.press(event);
    this.gesture?.start?.(event);
    // Others' edits of its paths give way to it.
    this.remoteEdits.render();
  }

  /**
   * The select tool focuses the canvas, so Delete and Backspace work,
   * without scrolling to it:  `pointerDrag` prevents the `pointerdown`
   * default, which would have focused it (and lets a Shift-click extend
   * the page's text selection).  The pan tool pans, and so does any tool with
   * Space held or with the middle button, which leaves the tool and its
   * selection be.
   *
   * @param event - the `pointerdown`, on the canvas
   * @returns the gesture it starts, if any
   */
  private press(event: PointerEvent): Gesture | undefined {
    const { cursor, parts, selection } = this;
    if (cursor.pans || event.button === 1) {
      cursor.isPanning = true;
      return new PanGesture(parts, this.viewport, event);
    }
    if (selection.tool === 'marker') return new StrokeGesture(parts, event);
    if (selection.tool === 'eraser') return new EraseGesture(parts, event);
    const canvas = event.currentTarget;
    assert('The drag is on the canvas', canvas instanceof HTMLElement);
    canvas.focus({ preventScroll: true });
    return selection.isDirect
      ? pressDirect(parts, event)
      : pressSelect(parts, event, cursor);
  }

  /**
   * The selection tools do nothing until the press becomes a drag
   * (see `isDragging`), so a click's drift neither moves anything nor
   * flashes a marquee.
   *
   * @param event - the `pointermove`
   */
  @action
  onDragMove(event: PointerEvent): void {
    // Even once Escape has ended the erase, as the pointer is still there.
    this.cursor.followEraser(event);
    const gesture = this.gesture;
    if (!gesture) return;
    if (gesture.press && !isDragging(gesture.press, event)) return;
    gesture.move(event);
  }

  /**
   * The ending event's position isn't applied, as the last move reached it
   * and a cancelled pointer's may be meaningless; it only sets the new hover.
   *
   * @param event - the `pointerup`, `pointercancel` or `lostpointercapture`
   */
  @action
  onDragEnd(event: PointerEvent): void {
    this.endGesture();
    // A lifted mouse or pen still hovers, so the cursor can show what pressing
    // again would do; a finger, or a cancelled pointer, is gone.
    const { clientX, clientY, target, type, pointerType } = event;
    const hovers = type === 'pointerup' && pointerType !== 'touch';
    this.finishDrag(hovers ? { clientX, clientY, target } : null);
  }

  /**
   * Resets what a drag showed, even with no gesture:  other paths passed
   * mid-drag drop the gesture, but the drag only ends when the pointer lifts,
   * or a second finger makes it a pinch.
   *
   * @param hover - where the pointer still hovers, if it does
   */
  private finishDrag(hover: Hover | null): void {
    this.dragging = false;
    this.cursor.endDrag(hover);
    this.args.onDragChange?.(false);
  }

  /**
   * However the drag ends, even by choosing a tool or deleting, what it
   * showed is kept (see `Gesture.end`).
   */
  private endGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    gesture.end();
    // Others' edits of its paths show again.
    this.remoteEdits.render();
  }

  /**
   * Puts back what the drag did (see `Gesture.cancel`).  The pointer may
   * still be down; the rest of its drag does nothing, as with no gesture
   * (see `onDragMove`).
   */
  private cancelGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    this.cursor.release();
    gesture.cancel();
    this.remoteEdits.render();
  }

  <template>
    <div
      class="flex flex-col"
      ...attributes
      {{this.keys.historyKeys}}
      {{this.keys.toolKeys}}
      {{this.clipboard.events}}
      {{this.keepChoices this.selection.tool this.style.color this.style.size}}
      {{this.keepView @boardSlug this.viewport.viewBox}}
    >
      <Toolbar
        @tool={{this.selection.tool}}
        @onTool={{this.selectTool}}
        @color={{this.style.color}}
        @onColorChange={{this.onColorChange}}
        @size={{this.style.size}}
        @onSizeChange={{this.onSizeChange}}
        @deleteLabel={{this.deleteLabel}}
        @cannotDelete={{this.selection.isEmpty}}
        @onDelete={{this.deleteSelection}}
        @cannotUndo={{this.history.cannotUndo}}
        @onUndo={{this.undo}}
        @cannotRedo={{this.history.cannotRedo}}
        @onRedo={{this.redo}}
        @cannotExport={{this.drawing.isEmpty}}
        @onExport={{this.exportAs}}
        @hasExtras={{has-block "toolbar"}}
      >{{yield to="toolbar"}}</Toolbar>

      {{! touch-none keeps touch drags drawing, not scrolling, and two fingers
          zooming the board, not the page (see `onPinchStart`).  An application,
          as its gestures and keys follow no standard widget's, so screen
          readers pass keys such as Delete through to it. }}
      <div
        role="application"
        aria-label="Drawing canvas"
        tabindex="0"
        class="relative min-h-0 flex-1 touch-none select-none focus-visible:outline-0 focus-visible:outline-offset-2 focus-visible:outline-primary-500
          {{this.cursor.className}}"
        {{on "keydown" this.onKeyDown}}
        {{on "keyup" this.onKeyUp}}
        {{on "pointerleave" this.onPointerLeave}}
        {{on "pointermove" this.onPointerMove}}
        {{pointerDrag
          onStart=this.onDragStart
          onMove=this.onDragMove
          onEnd=this.onDragEnd
          onHover=this.cursor.onHover
          onPinchStart=this.onPinchStart
          onPinchMove=this.viewport.movePinch
          onPinchEnd=this.viewport.endPinch
          middle=true
        }}
        {{this.viewport.zoomEvents}}
        {{cssCursor this.cursor.boxCursor}}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          data-drawing
          class="absolute inset-0 size-full text-foreground"
          viewBox={{this.viewport.attribute}}
          {{this.mount @paths}}
          {{this.ready @onReady}}
        ></svg>
        <SelectionOverlay
          @viewBox={{this.viewport.attribute}}
          @selections={{this.selection.current}}
          @handles={{this.selection.handles}}
          @box={{this.selection.box}}
          @eraser={{this.cursor.eraserOutline}}
          @marquee={{this.selection.marquee}}
        />
        <PresenceOverlay
          @viewBox={{this.viewport.attribute}}
          @previews={{@previews}}
          @cursors={{@cursors}}
          @pixel={{this.viewport.pixel}}
          @edits={{@edits}}
          @showEdits={{this.remoteEdits.show}}
          {{this.viewport.measure}}
        />
      </div>
    </div>
  </template>
}
