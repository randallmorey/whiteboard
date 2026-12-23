import Component from '@glimmer/component';
import { cached, tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { on } from '@ember/modifier';
import { fn, uniqueId } from '@ember/helper';
import { assert } from '@ember/debug';
import { service } from '@ember/service';
import { waitForPromise } from '@ember/test-waiters';
import { modifier } from 'ember-modifier';
import pointerDrag from 'whiteboard-frontend/modifiers/pointer-drag';
import chooseValue from 'whiteboard-frontend/modifiers/choose-value';
import {
  COLORS,
  DEFAULT_VIEW_BOX,
  SIZES,
  SVG_NS,
  formatViewBox,
  zoomOf,
  zoomView,
  type Path,
  type PathChanges,
  type StrokeColor,
  type StrokeWidth,
  type ViewBox,
} from 'whiteboard-frontend/utils/drawing';
import {
  allNodes,
  formatPath,
  formatShape,
  isPathData,
  mapNodes,
  parseShape,
  segmentEnds,
  type HandleSide,
  type Node as PathNode,
  type Point,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';
import {
  eraseShape,
  pathBounds,
  shapeIntersectsRect,
  spotOnShape,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import { smoothPath } from 'whiteboard-frontend/components/whiteboard-editor/utils/smooth-path';
import {
  outlineOf,
  recognizeShape,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-shape';
import {
  attachHead,
  recognizeArrow,
  reversed,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-arrow';
import {
  deletePoints,
  reshape,
  withGlued,
  type PointsEdit,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/edit-points';
import {
  arrowParts,
  attachedEnds,
  findAttachments,
  followArrow,
  followReshape,
  type ArrowParts,
  type Attachments,
  type Ends,
  type Target,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/sticky-arrows';
import {
  applyMatrix,
  distanceToSegment,
  inflateRect,
  nearestPoint,
  pointsOf,
  rectContains,
  rectFromPoints,
  rectsIntersect,
  rotationAbout,
  translation,
  unionRects,
  type AffineMatrix,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
import {
  MIN_SCALE_PX,
  ROTATE_CENTER_PX,
  boxCorners,
  cursorAngle,
  hitBox,
  isSmallBox,
  normalizeAngle,
  orientedBounds,
  rotationBetween,
  scaleFactors,
  scaleMatrix,
  snapAngle,
  type BoxHit,
  type Corner,
  type OrientedBox,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/bounding-box';
import {
  transformCursor,
  type TransformKind,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/cursors';
import {
  addPoints,
  isSelected,
  removePoints,
  samePaths,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selection';
import {
  MAX_GROUP_DEPTH,
  copyGroups,
  itemOf,
  withGroups,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import {
  clipboardMarkup,
  parseClipboard,
  type CopiedPath,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/clipboard';
import {
  exportSvg,
  lightColors,
  rasterize,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/export';
import { randomUuid } from 'whiteboard-frontend/utils/uuid';
import type {
  EditPreview,
  LiveEditPaths,
  LiveStroke,
  RemoteCursor,
  StrokePreview,
} from 'whiteboard-frontend/utils/presence';
import type DownloadsService from 'whiteboard-frontend/services/downloads';

/**
 * What dragging on the canvas does.
 */
export type Tool = 'select' | 'direct' | 'pan' | 'marker' | 'eraser';

/**
 * Screen px a smoothed stroke may stray from the drawn one, so smoothing
 * doesn't depend on zoom.  Jitter passes 2px and slow wobble as far again,
 * so 6px fits a few long curves across both while shapes stay recognizable.
 * Corners use their own scale (see `CORNER_WINDOW_SHORT`), so loosening this
 * doesn't lose them.
 */
const SIMPLIFY_TOLERANCE_PX = 6;

/**
 * Screen px a curve may be off by when tested against the marquee
 * (see `cubicIntersectsRect`), which tests a path by its stroke,
 * not its bounds.  A quarter pixel is past seeing, and costs little,
 * as curves are only halved near the marquee's edges.
 */
const MARQUEE_TOLERANCE_PX = 0.25;

/**
 * Screen px a press may be from a point or a handle and still grab it with
 * direct selection:  a little past how they're drawn, so they're easy to hit,
 * but no farther, so the line between them can be pressed too.
 */
export const POINT_REACH_PX = 6;

/**
 * Screen px the selection tools' presses must travel to become a drag.
 * A click drifts a pixel or two, and moving things by that would make every
 * selection an edit (and a save).  3px is past the drift but short of any
 * intended move.
 */
export const DRAG_THRESHOLD_PX = 3;

/**
 * Screen px the eraser reaches from the pointer's path, so it feels the same
 * at any zoom.  Wider than a fine stroke's ink, so it's easy to hit,
 * but narrow enough to rub out part of a small sketch.
 */
export const ERASER_RADIUS_PX = 8;

/**
 * `iconPath` is a 24px icon:  stroked, or if it's `solid`, filled.
 */
interface ToolButton {
  id: Tool;
  label: string;
  /**
   * The letter that chooses it (see `toolShortcut`), as `KeyboardEvent.key`
   * has it with Caps Lock on, and as `aria-keyshortcuts` names it.
   */
  key: string;
  iconPath: string;
  solid?: boolean;
}

/**
 * In toolbar order.
 */
const TOOLS: ToolButton[] = [
  {
    // Heroicons has no plain pointer, so this is one in its style.
    id: 'select',
    label: 'Select',
    key: 'V',
    iconPath: 'M6 3v16l4-4 2.75 6 2.25-1-2.75-5.75h5.25L6 3Z',
  },
  {
    // One in the same style, solid, as Illustrator's is, to tell it from
    // Select's:  a pointer on an arc, with squares for the arc's anchors.
    // Every subpath winds clockwise, so where they overlap, they join.
    id: 'direct',
    label: 'Direct selection',
    key: 'A',
    solid: true,
    iconPath:
      'M2.86 11.47A12.13 12.13 0 0 1 20.79 4.05L20.03 5.34A10.63 10.63 0 0 0 4.32 11.84ZM1.89 9.95h3.41v3.41h-3.41ZM8.55 2.25h3.41v3.41h-3.41ZM18.7 2.98h3.41v3.41h-3.41ZM10.26 3.97L20.93 14.64H17.02L19.86 20.68L17.37 21.75L14.53 15.34L10.26 19.61Z',
  },
  {
    // Heroicons' `hand-raised`.
    id: 'pan',
    label: 'Pan',
    key: 'H',
    iconPath:
      'M10.05 4.575a1.575 1.575 0 1 0-3.15 0v3m3.15-3v-1.5a1.575 1.575 0 0 1 3.15 0v1.5m-3.15 0 .075 5.925m3.075.75V4.575m0 0a1.575 1.575 0 0 1 3.15 0V15M6.9 7.575a1.575 1.575 0 1 0-3.15 0v8.175a6.75 6.75 0 0 0 6.75 6.75h2.018a5.25 5.25 0 0 0 3.712-1.538l1.732-1.732a5.25 5.25 0 0 0 1.538-3.712l.003-2.024a.668.668 0 0 1 .198-.471 1.575 1.575 0 1 0-2.228-2.228 3.818 3.818 0 0 0-1.12 2.687M6.9 7.575V12m6.27 4.318A4.49 4.49 0 0 1 16.35 15m.002 0h-.002',
  },
  {
    // Heroicons has no felt-tip marker, so this is one in its style.
    id: 'marker',
    label: 'Marker',
    key: 'M',
    iconPath:
      'M15.54 4.77L19.78 9.01L11.3 17.5L8.11 18.56L5.99 16.44L7.05 13.25ZM5.99 16.44L4.23 18.2L7.41 19.26L8.11 18.56M11.65 8.66L15.89 12.9',
  },
  {
    // Our own eraser, as Heroicons has none:  a block on its corner,
    // its tip banded, on the line it rubs out.
    id: 'eraser',
    label: 'Eraser',
    key: 'E',
    iconPath:
      'M3.51 14.83L14.83 3.51L20.49 9.17L9.17 20.49ZM7.76 10.58L13.42 16.24M9.17 20.49H20.25',
  },
];

/**
 * Heroicons' `x-mark`.
 */
const DELETE_ICON_PATH = 'M6 18 18 6M6 6l12 12';

/**
 * Heroicons' arrow-uturn-left, for undo.
 */
const UNDO_ICON_PATH = 'M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3';

/**
 * Heroicons' arrow-uturn-right, for redo.
 */
const REDO_ICON_PATH = 'm15 15 6-6m0 0-6-6m6 6H9a6 6 0 0 0 0 12h3';

/**
 * Heroicons' `arrow-down-tray`, for export.
 */
const EXPORT_ICON_PATH =
  'M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3';

/**
 * Heroicons' `chevron-down`, so the export menu's button reads as a select.
 */
const CHEVRON_ICON_PATH = 'm19.5 8.25-7.5 7.5-7.5-7.5';

/**
 * What a drawing exports as.
 */
type ExportFormat = 'svg' | 'png' | 'jpeg';

/**
 * Each image format's type, and the file it's saved as.
 */
const RASTERS = {
  png: { type: 'image/png', filename: 'whiteboard.png' },
  jpeg: { type: 'image/jpeg', filename: 'whiteboard.jpg' },
} as const;

/**
 * Drawing units a paste steps right and down, each way, off drawn paths it
 * would hide exactly (see `pasteOffset`):  clear at any width the toolbar
 * offers, yet near enough to read as a copy of what it's beside.
 */
export const PASTE_OFFSET = 24;

/**
 * Drawing units an arrow key nudges the selection, and with Shift.
 * Units, not screen px as the handles' sizes are, so a nudge moves paths by
 * the same whole amount however wide the window, keeping their coordinates
 * round, as Illustrator's keyboard increment does.  Shift moves ten times as
 * far, as in most drawing apps.
 */
export const NUDGE = 1;

/**
 * See `NUDGE`.
 */
export const SHIFT_NUDGE = 10;

/**
 * Each arrow key's direction, in drawing coordinates (y runs down).
 */
const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/**
 * How many edits undo reaches back, as in ProseMirror's history.
 */
export const HISTORY_DEPTH = 100;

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
 * Whether ⌘, not Ctrl, is the shortcut modifier, as on Apple platforms.
 */
export const IS_APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform);

/**
 * The history shortcuts (see `historyCommand`), for `aria-keyshortcuts`.
 *
 * @param apple - whether ⌘ is the modifier
 * @returns the undo shortcut, and the redo shortcuts
 */
export function historyShortcuts(apple = IS_APPLE): {
  undo: string;
  redo: string;
} {
  const mod = apple ? 'Meta' : 'Control';
  return { undo: `${mod}+Z`, redo: `${mod}+Shift+Z ${mod}+Y` };
}

/**
 * This platform's history shortcuts.
 */
const { undo: UNDO_KEYS, redo: REDO_KEYS } = historyShortcuts();

/**
 * The keys of a shortcut.
 */
type ShortcutKeys = Pick<
  KeyboardEvent,
  'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'
>;

/**
 * Reads the history shortcuts:  Mod-z undoes, and Shift-Mod-z and Mod-y redo,
 * where Mod is ⌘ on Apple platforms and Ctrl elsewhere.  Any other modifier
 * makes it another shortcut.
 *
 * @param event - a `keydown`
 * @param apple - whether ⌘ is the modifier
 * @returns what the keys do, if they're a history shortcut
 */
export function historyCommand(
  event: ShortcutKeys,
  apple = IS_APPLE,
): 'undo' | 'redo' | undefined {
  const mod = apple ? event.metaKey : event.ctrlKey;
  const other = apple ? event.ctrlKey : event.metaKey;
  if (!mod || other || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !event.shiftKey) return 'redo';
  return undefined;
}

/**
 * What an editing shortcut does (see `editCommand`).
 */
export type EditCommand = 'duplicate' | 'selectAll' | 'group' | 'ungroup';

/**
 * Reads the editing shortcuts as `historyCommand` reads its own:
 * Mod-d duplicates, Mod-a selects every path, and as in Illustrator,
 * Mod-g groups and Shift-Mod-g ungroups, where Mod is ⌘ on Apple platforms
 * and Ctrl elsewhere.  Alt or the other platform's modifier makes it another
 * shortcut, and so does Shift, but for ungrouping.  Shift may uppercase
 * the key, so case doesn't matter.
 *
 * @param event - a `keydown`
 * @param apple - whether ⌘ is the modifier
 * @returns what the keys do, if they're an editing shortcut
 */
export function editCommand(
  event: ShortcutKeys,
  apple = IS_APPLE,
): EditCommand | undefined {
  const mod = apple ? event.metaKey : event.ctrlKey;
  const other = apple ? event.ctrlKey : event.metaKey;
  if (!mod || other || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  if (key === 'g') return event.shiftKey ? 'ungroup' : 'group';
  if (event.shiftKey) return undefined;
  if (key === 'd') return 'duplicate';
  if (key === 'a') return 'selectAll';
  return undefined;
}

/**
 * Only Shift may be held, which nudges further; any other modifier makes it
 * another shortcut (⌘-arrows move a text caret, Alt-arrows a word).
 *
 * @param event - a `keydown`
 * @returns which way an arrow key nudges, in steps of `NUDGE` or
 *          `SHIFT_NUDGE`, if it's one
 */
export function nudgeOf(event: ShortcutKeys): Point | undefined {
  const direction = ARROWS[event.key];
  if (!direction || event.altKey || event.ctrlKey || event.metaKey) {
    return undefined;
  }
  const step = event.shiftKey ? SHIFT_NUDGE : NUDGE;
  return { x: direction.x * step, y: direction.y * step };
}

/**
 * Reads the tool keys:  V selects, A selects points, H pans (the hand),
 * M draws and E erases, as in most drawing apps' V, H and E, and as in
 * Illustrator's A.  Plain letters, so any modifier makes it another shortcut,
 * Shift included (Figma's Shift-letters are other tools), but Caps Lock,
 * which only changes the case, doesn't.
 *
 * @param event - a `keydown`
 * @returns the tool the key chooses, if it's a tool key
 */
export function toolShortcut(event: ShortcutKeys): Tool | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return undefined;
  }
  const key = event.key.toUpperCase();
  return TOOLS.find((tool) => tool.key === key)?.id;
}

/**
 * Space pans while held, with or without Shift, which only changes which way
 * the page would scroll.  ⌘, Ctrl or Alt makes it another shortcut, such as
 * the system's input source or Spotlight.
 *
 * @param event - a `keydown`
 * @returns whether it's the pan key
 */
export function isPanKey(event: ShortcutKeys): boolean {
  return event.key === ' ' && !event.altKey && !event.ctrlKey && !event.metaKey;
}

/**
 * One path, before and after an edit; `null` where it isn't drawn.
 */
interface PathChange {
  id: string;
  before: Path | null;
  after: Path | null;
}

/**
 * One edit, as undo and redo take it:  every path it changed, bottom to top,
 * and for a move, scale or rotate, the bounding box's angle before and after,
 * so the box turns back and forth with its paths, and the arrows that
 * followed them (see `FollowItem`), which the box doesn't frame.
 */
interface HistoryStep {
  changes: PathChange[];
  angles?: { before: number; after: number };
  followers?: readonly string[];
}

/**
 * A selected path as the overlay draws it.  `color` is its color class,
 * so the overlay can stand out from it (see `overlayStroke`).  `points` are
 * the anchors that direct selection has selected, by index (see `Shape`);
 * the select tool, which takes paths whole, leaves them out.
 */
interface Selection {
  path: SVGPathElement;
  d: string;
  color: string | null;
  points?: readonly number[] | undefined;
}

/**
 * A pointer's position on screen.
 */
interface ScreenPoint {
  clientX: number;
  clientY: number;
}

/**
 * A selection tool's press, which stays a click, ignoring moves, until it
 * passes `DRAG_THRESHOLD_PX`.
 */
interface Press extends ScreenPoint {
  dragging: boolean;
}

/**
 * A selected path being moved, scaled or rotated.  `shape` is as it was at
 * the start, and `start` its data as this app writes it, which stored data
 * needn't match, so a drag back to the start is no edit.  `original` is its
 * data as it was, byte for byte, for undo.  `points` are its selected anchors
 * (see `Selection`), and `edit` which of its points move, if not all.
 */
interface TransformItem {
  path: SVGPathElement;
  shape: Shape;
  start: string;
  original: string;
  points?: readonly number[] | undefined;
  edit?: PointsEdit | undefined;
}

/**
 * An arrow attached to what a move, scale or rotate moves (see `followArrow`),
 * which follows it, though it isn't selected.  `parts` and `start` are as it
 * was at the start, as for a `TransformItem`, and so is `original`, for undo.
 * `attachments` are where on it it's attached, if only some of the points of
 * what moves do (see `followReshape`).
 */
interface FollowItem {
  path: SVGPathElement;
  parts: ArrowParts;
  ends: Ends;
  attachments?: Attachments<TransformItem> | undefined;
  start: string;
  original: string;
}

/**
 * Data that may be an arrow's (see `arrowParts`):  its last subpath is a move
 * and two lines.  Tested before a path is parsed, so most paths never are.
 */
const ARROW_DATA = /M[^A-Z]+L[^A-Z]+L[^A-Z]+$/;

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
interface MarqueeCandidate {
  selection: Selection;
  item: string;
  geometry?: MarqueeGeometry;
}

/**
 * A scale or rotate by the bounding box.  `box` is as it started, `corner` is
 * the one pressed, and `from` is the press in drawing coordinates.
 */
interface TransformBase {
  press: Press;
  box: OrientedBox;
  corner: Corner;
  from: Point;
  items: TransformItem[];
  /**
   * The pointer's last screen position, so pressing or releasing Shift
   * applies at once, without a move.
   */
  last: ScreenPoint;
  /**
   * Its paths, once reported live (see `reportTransform`).
   */
  live?: LiveEditPaths;
  /**
   * The arrows that follow its paths, found once it's a drag
   * (see `findFollowers`).
   */
  followers?: FollowItem[];
}

/**
 * See `TransformBase`.
 */
interface ScaleDrag extends TransformBase {
  tool: 'scale';
}

/**
 * `theta` is the unsnapped turn so far, kept for when the pointer is right on
 * the center, where it has no direction.
 */
interface RotateDrag extends TransformBase {
  tool: 'rotate';
  theta: number;
}

/**
 * Between drags, for showing what a press would do (see `boxCursor`).
 */
interface Hover extends ScreenPoint {
  target: EventTarget | null;
}

/**
 * A marker stroke:  the path it draws, and its points so far in
 * drawing coordinates.
 */
interface StrokeDrag {
  tool: 'marker';
  path: SVGPathElement;
  drawn: Path;
  points: Point[];
}

/**
 * A move of the selection:  its paths, or with direct selection, its points,
 * or a handle of one.  Alt held as the select tool presses drags copies
 * instead, leaving the selected paths where they are, as in Illustrator.
 */
interface MoveDrag {
  tool: 'move';
  press: Press;
  origin: Point;
  inverse: DOMMatrix;
  items: TransformItem[];
  /**
   * Whether Alt was held as it was pressed.  The copies are made once
   * the press becomes a drag (see `startCopies`), so an Alt-click
   * copies nothing.
   */
  copy: boolean;
  /**
   * Once the copies are made, the paths they copy, which stay put.
   */
  originals?: SVGPathElement[];
  /**
   * Its paths, once reported live (see `reportTransform`).
   */
  live?: LiveEditPaths;
  /**
   * The arrows that follow its paths, found once it's a drag
   * (see `findFollowers`):  none for copies, which nothing is attached to.
   */
  followers?: FollowItem[];
}

/**
 * A path the eraser may reach:  its data as it was, byte for byte, for undo
 * and Escape, and its shape as erased so far, unrounded so each move's
 * rounding doesn't add up.  `width` is its stroke's, and `bounds` its shape's
 * (see `pathBounds`), both in drawing units, so a move can tell it's out of
 * reach without sampling it (see `eraseTo`).  The bounds follow the shape,
 * and are gone once it's erased whole.
 */
interface EraseItem {
  path: SVGPathElement;
  original: string;
  shape: Shape;
  width: number;
  bounds: Rect | undefined;
  /**
   * Whether the drag has erased any of it.
   */
  erased: boolean;
}

/**
 * An erase.  `last` is the pointer's previous position, in drawing
 * coordinates, so the next move sweeps from there.  `items` are every drawn
 * path, bottom to top.
 */
interface EraseDrag {
  tool: 'eraser';
  last: Point;
  items: EraseItem[];
}

/**
 * Someone else's erase, replayed here over the drawn paths
 * (see `renderEdits`):  how many of its points have been swept, and each path
 * as it erases it, from that path's data as it was when first swept,
 * so a path whose data changes since is swept again from the start.
 */
interface EraseReplay {
  swept: number;
  items: Map<SVGPathElement, EraseItem>;
}

/**
 * A path someone else is moving, whole or only some of its points, as it was
 * when their edit first showed here.
 */
interface ReshapedPath {
  shape: Shape;
  edit?: PointsEdit;
}

/**
 * @param path - a drawn path
 * @returns whether it's hidden for someone else's edit (see `renderEdits`)
 */
function isPreviewed(path: SVGPathElement): boolean {
  return path.hasAttribute('data-previewed');
}

/**
 * @param path - a drawn path
 * @returns its stroke's width, in drawing units
 */
function widthOf(path: SVGPathElement): number {
  return Number(path.getAttribute('stroke-width'));
}

/**
 * @param path - a drawn path
 * @returns it, for the eraser, nothing erased yet
 */
function eraseItem(path: SVGPathElement): EraseItem {
  const original = dataOf(path);
  const shape = parseShape(original);
  return {
    path,
    original,
    shape,
    width: widthOf(path),
    bounds: pathBounds(shape),
    erased: false,
  };
}

/**
 * Sweeps the eraser over the paths from one point to the next, as `eraseTo`
 * describes, changing only the items, not the paths they're of.
 *
 * @param items - the paths it may reach
 * @param last - where it swept from, in drawing coordinates
 * @param point - where it sweeps to, in drawing coordinates
 * @param toScreen - from drawing coordinates to the screen's, whose scale
 *                   sets the eraser's reach
 * @param to - `point` on screen, if known exactly
 * @returns each item it changed, with its new data
 */
function sweepEraser(
  items: readonly EraseItem[],
  last: Point,
  point: Point,
  toScreen: AffineMatrix,
  to: Point = applyMatrix(toScreen, point),
): { item: EraseItem; data: string }[] {
  const scale = toScreen.a;
  const from = applyMatrix(toScreen, last);
  // In drawing units, for the paths' bounds.
  const sweep = inflateRect(
    rectFromPoints(last, point),
    (ERASER_RADIUS_PX + 1) / scale,
  );
  const swept = rectFromPoints(from, to);
  const changed = [];
  for (const item of items) {
    const { bounds, width } = item;
    if (!bounds || !rectsIntersect(inflateRect(bounds, width / 2), sweep)) {
      continue;
    }
    const reach = ERASER_RADIUS_PX + (width * scale) / 2;
    const shape = eraseShape(
      item.shape,
      toScreen,
      (spot) => distanceToSegment(spot, from, to) <= reach,
      inflateRect(swept, reach + 1),
    );
    if (shape === item.shape) continue;
    const data = formatShape(shape);
    if (shape.length > 0 && !isPathData(data)) continue;
    item.shape = shape;
    item.bounds = shape.length > 0 ? pathBounds(shape) : undefined;
    item.erased = true;
    changed.push({ item, data });
  }
  return changed;
}

/**
 * Where the eraser's outline shows, and its radius, in drawing units.
 */
interface EraserOutline {
  x: number;
  y: number;
  r: number;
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
 * @param pointers - two fingers
 * @returns their midpoint, on screen
 */
function midpoint(pointers: readonly [ScreenPoint, ScreenPoint]): ScreenPoint {
  const [a, b] = pointers;
  return {
    clientX: (a.clientX + b.clientX) / 2,
    clientY: (a.clientY + b.clientY) / 2,
  };
}

/**
 * @param pointers - two fingers
 * @returns how far apart they are, in screen px
 */
function spread(pointers: readonly [ScreenPoint, ScreenPoint]): number {
  const [a, b] = pointers;
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

/**
 * The drag in progress, and what it needs.  A pan keeps its start's screen
 * matrix, as panning changes it.  A move only counts as an edit if something
 * ends up elsewhere.  A marquee's `base` is what was selected before
 * (empty unless Shift was held), kept apart so the selection follows
 * the marquee live without losing earlier paths.
 *
 * The select tool's gestures keep their `press`, as they only start once it's
 * a drag.  A marker's starts at once, as a click draws a dot, and so does
 * a pan's, as it never edits, and an eraser's, as a click rubs out a spot.
 */
type Gesture =
  | StrokeDrag
  | EraseDrag
  | { tool: 'pan'; origin: Point; start: ViewBox; inverse: DOMMatrix }
  | MoveDrag
  | {
      tool: 'marquee';
      press: Press;
      origin: Point;
      candidates: MarqueeCandidate[];
      base: readonly Selection[];
    }
  | ScaleDrag
  | RotateDrag;

/**
 * For cursors CSS can't name in advance (see `transformCursor`).  A modifier,
 * as template-lint forbids inline styles.
 */
const cursor = modifier(
  (element: HTMLElement, [value]: [string | undefined]) => {
    element.style.cursor = value ?? '';
  },
);

/**
 * A pointer's arrow, in screen pixels, after the macOS one:  a head with
 * a vertical left edge and a 45° right one, and a tail that leans right.
 * Every corner is a circular arc:  the tip just slightly, at 0.5,
 * and the others as round as their edges allow up to 2:  the head's base and
 * the tail's end are too short for 2 at both ends, so their arcs meet, at 1.2
 * to 1.4.  It's set so its outline, 2 wide and painted under the fill
 * (half of it showing), comes to its point at the origin:  the outermost
 * point of the tip's arc, along the tip's bisector.
 */
const CURSOR_ARROW_PATH =
  'M0.07 1.39L0.07 12.59A1.33 1.33 0 0 0 2.32 13.55' +
  'A1.33 1.33 0 0 1 4.44 13.97L5.6 16.51A1.42 1.42 0 0 0 7.45 17.23' +
  'A1.42 1.42 0 0 0 8.19 15.36L7.1 12.84A1.19 1.19 0 0 1 8.19 11.17' +
  'A1.19 1.19 0 0 0 9.03 9.14L0.93 1.03A0.5 0.5 0 0 0 0.07 1.39Z';

/**
 * The arrow's transform:  a little larger than its path, about its tip,
 * so the tip stays on the cursor's point.
 */
const CURSOR_ARROW_TRANSFORM = 'scale(1.2)';

/**
 * Its drop shadow's transform:  the arrow's, nudged down and right.
 */
const CURSOR_SHADOW_TRANSFORM = `${CURSOR_ARROW_TRANSFORM} translate(0.5 1)`;

/**
 * @param drawn - a stroke, as drawn so far
 * @returns its own fields, for `@onLiveStroke`
 */
function liveStroke(drawn: Path): LiveStroke {
  const { id, strokeColor, strokeWidth } = drawn;
  return { id, strokeColor, strokeWidth };
}

/**
 * @param cursor - someone else's
 * @param pixel - drawing units per screen pixel
 * @returns its transform:  at its point, scaled so it's the same size on
 *          screen whatever the view
 */
function cursorTransform(cursor: RemoteCursor, pixel: number): string {
  return `translate(${cursor.x} ${cursor.y}) scale(${pixel})`;
}

/**
 * @param tool - the button's tool
 * @param current - the chosen tool
 * @returns the button's `aria-pressed`
 */
function pressed(tool: Tool, current: Tool): string {
  return String(tool === current);
}

/**
 * Read fresh, as scrolling, resizing and panning all change it.
 *
 * @param svg - the rendered drawing
 * @returns the matrix from its coordinates to the screen's
 */
function screenMatrix(svg: SVGSVGElement): DOMMatrix {
  const matrix = svg.getScreenCTM();
  assert('The drawing must be rendered to map pointer positions', matrix);
  // Browsers may return a legacy `SVGMatrix`.
  return DOMMatrix.fromMatrix(matrix);
}

/**
 * @param at - a pointer's position
 * @param inverse - the inverse of the drawing's screen matrix
 * @returns the position, in drawing coordinates
 */
function toDrawing(at: ScreenPoint, inverse: DOMMatrix): Point {
  const { x, y } = new DOMPoint(at.clientX, at.clientY).matrixTransform(
    inverse,
  );
  return { x, y };
}

/**
 * @param event - the `pointerdown`
 * @returns a press, still a click
 */
function pressAt(event: PointerEvent): Press {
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
function isDragging(press: Press, event: PointerEvent): boolean {
  press.dragging ||=
    Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) >=
    DRAG_THRESHOLD_PX;
  return press.dragging;
}

/**
 * @param path - the path to draw
 * @returns its element, not yet in the drawing
 */
function createPath(path: Path): SVGPathElement {
  const element = document.createElementNS(SVG_NS, 'path');
  element.dataset['id'] = path.id;
  setGroups(element, path.groupIds);
  element.setAttribute('d', path.d);
  element.setAttribute('class', path.strokeColor);
  element.setAttribute('stroke', 'currentColor');
  element.setAttribute('stroke-width', String(path.strokeWidth));
  element.setAttribute('fill', 'none');
  element.setAttribute('stroke-linecap', 'round');
  element.setAttribute('stroke-linejoin', 'round');
  return element;
}

/**
 * Asserts it's there, as every path drawn has one.
 *
 * @param path - a drawn path
 * @returns its ID
 */
function idOf(path: SVGPathElement): string {
  const { id } = path.dataset;
  assert('A drawn path has an ID', id);
  return id;
}

/**
 * Asserts it's there, as every path drawn has some.
 *
 * @param path - a drawn path
 * @returns its data
 */
function dataOf(path: SVGPathElement): string {
  const d = path.getAttribute('d');
  assert('A drawn path has data', d);
  return d;
}

/**
 * Where a drawn path's groups are, outermost first, space-separated, as IDs
 * have no spaces.  Left off a path in none.
 */
const GROUPS_ATTRIBUTE = 'data-groups';

/**
 * @param path - a drawn path
 * @returns the groups it's in, outermost first (see `itemOf`)
 */
function groupsOf(path: SVGPathElement): string[] {
  return path.getAttribute(GROUPS_ATTRIBUTE)?.split(' ') ?? [];
}

/**
 * @param path - a drawn path, or one being made
 * @param groupIds - the groups it's in now, outermost first
 */
function setGroups(
  path: SVGPathElement,
  groupIds: readonly string[] = [],
): void {
  if (groupIds.length > 0) {
    path.setAttribute(GROUPS_ATTRIBUTE, groupIds.join(' '));
  } else {
    path.removeAttribute(GROUPS_ATTRIBUTE);
  }
}

/**
 * @param path - a drawn path
 * @returns its item, which the select tool takes whole (see `itemOf`)
 */
function itemOfPath(path: SVGPathElement): string {
  return itemOf({ id: idOf(path), groupIds: groupsOf(path) });
}

/**
 * @param path - a drawn path
 * @returns what it draws now
 */
function pathOf(path: SVGPathElement): Path {
  return pathWith(path, dataOf(path));
}

/**
 * @param path - a drawn path
 * @param d - other data, such as what it drew before an erase (see `endErase`)
 * @returns it, with its color, width and groups, but that data
 */
function pathWith(path: SVGPathElement, d: string): Path {
  return withGroups<Path>(
    {
      id: idOf(path),
      // The editor only ever sets these to a stroke color and width.
      strokeColor: path.getAttribute('class') as StrokeColor,
      strokeWidth: Number(path.getAttribute('stroke-width')) as StrokeWidth,
      d,
    },
    groupsOf(path),
  );
}

/**
 * @param a - a drawn path
 * @param b - another
 * @returns which is drawn first:  negative for `a`, positive for `b`
 */
function byDrawingOrder(a: SVGPathElement, b: SVGPathElement): number {
  return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
    ? -1
    : 1;
}

/**
 * @param target - where a key was pressed
 * @returns whether it edits text, which has its own undo
 */
function editsText(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('input, textarea'))
  );
}

/**
 * A copy or cut of the page's own text mustn't be taken for the selection's.
 * The canvas is `select-none`, so text selected is never the editor's.
 *
 * @returns whether any text is selected on the page
 */
function hasTextSelection(): boolean {
  const selection = document.getSelection();
  return selection !== null && !selection.isCollapsed;
}

/**
 * The tool keys, Space and Escape are left to these (see `toolKeys`).
 *
 * @param target - where a key was pressed
 * @returns whether it has keys of its own:  text, which edits
 *          (see `editsText`); a select, which picks an option by typing its
 *          label (M for Medium), opens on Space and closes on Escape;
 *          or an open popover's, such as the export menu, which Escape closes
 */
function hasOwnKeys(target: EventTarget | null): boolean {
  return (
    editsText(target) ||
    (target instanceof Element && target.closest('select, [popover]') !== null)
  );
}

/**
 * @param tool - a toolbar button's
 * @returns its tooltip, with its key, e.g. `Marker (M)`
 */
function toolTitle(tool: ToolButton): string {
  return `${tool.label} (${tool.key})`;
}

/**
 * @param path - a drawn path
 * @returns it, selected
 */
function selectPath(path: SVGPathElement): Selection {
  return { path, d: dataOf(path), color: path.getAttribute('class') };
}

/**
 * @param selection - the selected path
 * @param selection.color - its color class
 * @returns whether it's in the primary color, as the overlay is
 */
function isBlue({ color }: Selection): boolean {
  const blue: StrokeColor = 'text-primary-500';
  return color === blue;
}

/**
 * The overlay draws in the primary color, which a blue path shares, so over
 * one it draws in white instead.
 *
 * @param selection - the selected path
 * @returns the stroke class for its overlay
 */
function overlayStroke(selection: Selection): string {
  return isBlue(selection) ? 'stroke-white' : 'stroke-primary-500';
}

/**
 * Direct selection's points are drawn in the primary color even over a blue
 * path, as its handles are, which may be off it, where white wouldn't show.
 * They stand out from it by an edge in the background's color instead.
 *
 * @param selection - the selected path
 * @returns whether its points need that edge
 */
function edgesPoints(selection: Selection): boolean {
  return selection.points !== undefined && isBlue(selection);
}

/**
 * Points are only told apart by their index, so once a path's data has
 * changed, they only stay selected if it has as many as before.
 *
 * @param selection - a path as it was selected
 * @returns it, selected, as it is now, or nothing if its points are lost
 */
function reselect(
  selection: Pick<Selection, 'path' | 'd' | 'points'>,
): Selection[] {
  const { path, d, points } = selection;
  const current = selectPath(path);
  if (!points) return [current];
  const count = allNodes(parseShape(current.d)).length;
  if (count !== allNodes(parseShape(d)).length) return [];
  return [{ ...current, points }];
}

/**
 * @param items - paths dragged or nudged
 * @returns them, selected, as they are now (see `reselect`)
 */
function reselectItems(items: readonly TransformItem[]): Selection[] {
  return items.flatMap(({ path, original, points }) =>
    reselect({ path, d: original, points }),
  );
}

/**
 * @param selections - the selected paths
 * @param handle - for a drag of a handle of the only point selected, which
 * @returns them, to drag from where they are
 */
function transformItems(
  selections: readonly Selection[],
  handle: HandleSide | null = null,
): TransformItem[] {
  return selections.map(({ path, d, points }) => {
    const shape = parseShape(d);
    // With every point selected, it moves whole.
    const partly = points && (handle || points.length < allNodes(shape).length);
    return {
      path,
      shape,
      start: formatShape(shape),
      original: d,
      points,
      // A handle is of one point, though others may go with that one.
      edit: partly
        ? { anchors: handle ? points.slice(0, 1) : points, handle }
        : undefined,
    };
  });
}

/**
 * @param item - a dragged path
 * @param item.shape - its shape at the start
 * @param item.edit - which of its points move, if not all
 * @param matrix - in drawing coordinates
 * @returns its shape, moved
 */
function movedShape(
  { shape, edit }: Pick<TransformItem, 'shape' | 'edit'>,
  matrix: AffineMatrix,
): Shape {
  return edit ? reshape(shape, edit, matrix) : mapNodes(shape, matrix);
}

/**
 * @param item - a dragged path
 * @param matrix - in drawing coordinates
 * @returns its data, moved, or if only some of its points move, and that
 *          would take them out of the API's range
 *          (see `isPathData`), as it was
 */
function movedData(
  item: Pick<TransformItem, 'shape' | 'edit' | 'original'>,
  matrix: AffineMatrix,
): string {
  const d = formatShape(movedShape(item, matrix));
  return item.edit && !isPathData(d) ? item.original : d;
}

/**
 * Maps each path from its shape at the start (see `movedData`),
 * and redraws it.
 *
 * @param items - the dragged paths
 * @param matrix - in drawing coordinates
 * @returns the mapped selection
 */
function transform(items: TransformItem[], matrix: AffineMatrix): Selection[] {
  return items.map((item) => {
    const { path, points } = item;
    const d = movedData(item, matrix);
    path.setAttribute('d', d);
    return { path, d, color: path.getAttribute('class'), points };
  });
}

/**
 * Where each arrow goes as what it's attached to is mapped
 * (see `followArrow`), or as some of its points are (see `followReshape`).
 *
 * @param followers - the arrows following the dragged paths
 * @param matrix - in drawing coordinates
 * @returns each arrow's data, in the same order
 */
function followedData(
  followers: readonly FollowItem[],
  matrix: AffineMatrix,
): string[] {
  const shapes = new Map<TransformItem, Shape>();
  /**
   * @param item - a dragged path
   * @returns its shape, moved, found once for every arrow attached to it
   */
  const shapeOf = (item: TransformItem) => {
    const shape = shapes.get(item) ?? movedShape(item, matrix);
    shapes.set(item, shape);
    return shape;
  };
  return followers.map(({ parts, ends, attachments }) =>
    formatShape(
      attachments
        ? followReshape(parts, attachments, shapeOf)
        : followArrow(parts, ends, matrix),
    ),
  );
}

/**
 * Maps each arrow as what it's attached to is mapped (see `followedData`),
 * and redraws it.  One that would leave the API's range (see `isPathData`)
 * stays as it was.
 *
 * @param followers - the arrows following the dragged paths
 * @param matrix - in drawing coordinates
 */
function follow(followers: readonly FollowItem[], matrix: AffineMatrix): void {
  const data = followedData(followers, matrix);
  followers.forEach(({ path, original }, index) => {
    const d = data[index];
    path.setAttribute('d', isPathData(d) ? d : original);
  });
}

/**
 * @param items - the dragged paths, or the arrows following them
 * @returns those that aren't where they started
 */
function movedItems<T extends { path: SVGPathElement; start: string }>(
  items: readonly T[],
): T[] {
  return items.filter(
    ({ path, start }) => formatShape(parseShape(dataOf(path))) !== start,
  );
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
function touchesMarquee(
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

/**
 * A zero-length segment:  with square caps and a non-scaling stroke it draws
 * as a fixed-size square on screen at any zoom, without measuring anything.
 *
 * @param point - the point
 * @returns the marker's path data
 */
function marker(point: Point): string {
  return `${formatPath([{ type: 'M', values: [point.x, point.y] }])}h0`;
}

/**
 * @param points - the points
 * @returns each one's marker path data (see `marker`)
 */
function squares(points: Point[]): string[] {
  return points.map(marker);
}

/**
 * Every anchor of a selected path is shown, so it's clear which others direct
 * selection could select.
 *
 * @param selection - the selected path
 * @param selection.d - its data
 * @param selection.points - its selected anchors; all, if left out
 * @returns each anchor's marker path data, and whether it's selected
 */
function anchorMarkers({
  d,
  points,
}: Selection): { d: string; selected: boolean }[] {
  const selected = points && new Set(points);
  return allNodes(parseShape(d)).map(({ point }, index) => ({
    d: marker(point),
    selected: !selected || selected.has(index),
  }));
}

/**
 * A handle as the overlay draws it:  a dot, and the line from its anchor.
 */
interface HandleMarker {
  side: HandleSide;
  point: Point;
  line: string;
  dot: string;
}

/**
 * A handle on its anchor can't be seen or grabbed apart from it,
 * so it's left out.
 *
 * @param node - an anchor
 * @returns its handles, `in` first
 */
function handleMarkers(node: PathNode): HandleMarker[] {
  const { x, y } = node.point;
  return (['in', 'out'] as const).flatMap((side) => {
    const point = node[side];
    if (!point || (point.x === x && point.y === y)) return [];
    const line = formatPath([
      { type: 'M', values: [x, y] },
      { type: 'L', values: [point.x, point.y] },
    ]);
    return [{ side, point, line, dot: marker(point) }];
  });
}

/**
 * @param rect - the marquee
 * @returns each corner's marker path data
 */
function corners(rect: Rect): string[] {
  const { x, y, width, height } = rect;
  return squares([
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ]);
}

/**
 * Draws changes made elsewhere into the live drawing, in place,
 * keeping the undo history and as much of the selection as is still drawn.
 * Not for mid-drag, which they'd disrupt:  hold them until `@onDragChange`
 * says it's over.
 */
export interface RemotePaths {
  /**
   * Draws a path as given:  in place if it's drawn, else on top.
   */
  put(path: Path): void;
  /**
   * Takes a path off the drawing, and the selection, if it's there.
   */
  remove(id: string): void;
  /**
   * Whether a path is drawn.
   */
  has(id: string): boolean;
  /**
   * Draws the paths as given, bottom to top, reordering those already drawn,
   * and takes any others off.
   */
  sync(paths: readonly Path[]): void;
}

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * The paths to draw, bottom to top.  Passing another array draws
     * the whiteboard afresh; edits needn't be passed back.
     */
    paths: readonly Path[];
    /**
     * Called with each path drawn, once its stroke ends.
     */
    onCreate: (path: Path) => void;
    /**
     * Called with what each edit changes, once per path it changes.
     */
    onUpdate: (id: string, changes: PathChanges) => void;
    /**
     * Called with each path deleted.
     */
    onDelete: (id: string) => void;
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
     * Called as the pointer moves over the canvas, or drags from it,
     * with where it is in drawing coordinates, and with `null` as it leaves.
     * A pinch's is the point under its fingers (see `zoomTo`).
     */
    onCursor?: (point: Point | null) => void;
    /**
     * Called with each point of a marker stroke as it's drawn, the first as
     * it starts:  raw, as the stroke is only smoothed once it ends.
     */
    onLiveStroke?: (stroke: LiveStroke, point: Point) => void;
    /**
     * Called as a marker stroke ends:  saved, just before `@onCreate`,
     * or cancelled, and so taken off.
     */
    onLiveStrokeEnd?: (id: string, cancelled: boolean) => void;
    /**
     * Others' pointers, drawn over the canvas (see `cursorTransform`).
     */
    cursors?: readonly RemoteCursor[];
    /**
     * Others' strokes as they're drawn, over the canvas.
     */
    previews?: readonly StrokePreview[];
    /**
     * Called as a move, scale or rotate moves its paths, with them and
     * the arrows that follow them, the same object throughout the gesture,
     * and the transform from their data as it started.  An Alt-drag's are its
     * copies' (see `LiveEditPaths`).
     */
    onLiveTransform?: (paths: LiveEditPaths, matrix: AffineMatrix) => void;
    /**
     * Called as the eraser sweeps, with where to, in drawing coordinates,
     * and screen pixels per drawing unit, as its reach is on screen.
     */
    onLiveErase?: (point: Point, scale: number) => void;
    /**
     * Called as a move, scale, rotate or erase ends:  saved, just before its
     * edits are reported, or cancelled, as by Escape, or as it
     * changed nothing.
     */
    onLiveEditEnd?: (cancelled: boolean) => void;
    /**
     * Others' edits as they happen, drawn over the canvas in place of
     * the paths they change (see `renderEdits`).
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
 * (see `endStroke`).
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
 * mid-drag, nor mid-pinch (see `zoomLocked`).  It stops at `MIN_ZOOM`
 * and `MAX_ZOOM`.  Sizes meant for the screen, such as the eraser's reach,
 * the handles and others' pointers, stay the same on screen at any zoom;
 * strokes, nudges and pastes are in drawing units, so they scale with it.
 *
 * Panning and zooming only change the view (see `viewBox`), so neither is
 * an edit:  they're never reported, undo leaves them be, and the view stays
 * as other `@paths` are drawn, as they're the same whiteboard.
 *
 * Shift extends the selection on every platform, as in most drawing apps:
 * Shift-click toggles, and a Shift-marquee adds.  Mod-a selects every path
 * (see `selectAll`).  Delete and Backspace delete the selection,
 * and the arrow keys nudge it (see `nudge`).
 *
 * Direct selection selects a path's points, not the path (see `startDirect`),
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
 * The eraser rubs out whatever ink it sweeps over (see `eraseTo`),
 * splitting strokes where it cuts them:  their pieces stay one path, with its
 * ID, color and width.  A path erased whole is deleted.  Its outline, at its
 * reach, is the cursor (see `eraser`).
 *
 * Every edit (stroke, erase, move, nudge, scale, rotate, restyle, group,
 * ungroup, delete, cut, paste, duplicate) is reported at once, path by path.
 * Selecting isn't an edit.
 *
 * Each edit is one step of the undo history (see `undo` and `redo`), but for
 * a stroke replaced with a shape or an arrow, which is two:  the stroke,
 * then the shape or arrow, and for a head joined to the stroke before,
 * also two:  the head's stroke, then the join (see `endStroke`).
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
 * The bounding box (see `box`) scales from the opposite corner by its handles,
 * freely with Shift, mirroring past it, and rotates from just outside
 * a corner, in 45° steps with Shift.  The box turns with its paths until
 * the selection changes, and its angle is never saved.  Both rewrite path
 * data (see `mapNodes`), leaving stroke widths alone.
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
 * Copy, cut and paste use the system clipboard (see `clipboard`), so paths
 * paste between boards.  Copies are this app's own SVG (see `copy`),
 * and a paste takes nothing else:  new paths on top, where they were copied
 * from or in view, off any drawn paths they'd hide exactly, and selected
 * (see `paste`).  A cut and a paste are each one step of the history.
 * Mod-d duplicates the selection the same way, without the clipboard
 * (see `duplicate`), and so does an Alt-drag, where the drag leaves
 * the copies (see `MoveDrag`).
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
 * (see `renderEdits`).  This tab's own gesture always shows over them.
 *
 * The live SVG element is the source of truth, edited in place so strokes
 * needn't re-render on every move; tracked state is only for the UI around it.
 */
export default class WhiteboardEditor extends Component<Signature> {
  /**
   * The toolbar's chosen tool.
   */
  @tracked tool: Tool = 'marker';

  /**
   * The next stroke's color class.
   */
  @tracked color: StrokeColor = COLORS[0].stroke;

  /**
   * The next stroke's width, in drawing units.
   */
  @tracked size: StrokeWidth = SIZES[1].width;

  /**
   * The area shown, in drawing units.  Panning moves it and zooming sizes it,
   * keeping its proportions, and the overlay follows to stay aligned.
   */
  @tracked viewBox: ViewBox = { ...DEFAULT_VIEW_BOX };

  /**
   * How wide the view shows on screen, in px (see `measure`):  only resizing
   * changes it, as zooming keeps the view's proportions.
   */
  @tracked private viewWidthPx = DEFAULT_VIEW_BOX.width;

  /**
   * The zoom or pinch in progress, if any (see `zoomTo`).
   */
  private pinch?: Pinch;

  /**
   * Whether a pointer is dragging on the canvas, from `onDragStart` to
   * `onDragEnd`, even once Escape or other `@paths` have ended its gesture.
   */
  private dragging = false;

  /**
   * @returns drawing units per screen pixel, for others' pointers
   */
  get pixel(): number {
    return this.viewBox.width / this.viewWidthPx;
  }

  /**
   * Where others' edits are drawn, once it's there (see `showEdits`).
   */
  private editLayer?: SVGGElement;

  /**
   * `@edits`, as last drawn, untracked, so redrawing them as the drawing
   * changes, even from a modifier such as `mount`, doesn't make that
   * depend on them.
   */
  private lastEdits: readonly EditPreview[] = [];

  /**
   * Others' edits' paths, drawn in the edit layer, by ID.
   */
  private editElements = new Map<string, SVGPathElement>();

  /**
   * Others' erases, replayed here, by their keys.
   */
  private eraseReplays = new Map<number, EraseReplay>();

  /**
   * The paths others' edits reshape, by those edits' keys
   * (see `reshapedPaths`).
   */
  private reshaped = new Map<number, ReshapedPath[]>();

  /**
   * Each drawn path's shape, as last parsed for others' edits,
   * with the data it's of.
   */
  private shapes = new WeakMap<SVGPathElement, { d: string; shape: Shape }>();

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
   * Backs `selections`.
   */
  @tracked private selected: readonly Selection[] = [];

  /**
   * Untracked copy of `selected` for the setter to compare against:
   * reading the tracked one there would consume it, and a modifier that then
   * replaced it (as `mount` does) would update a value it had used.
   */
  private previous: readonly Selection[] = [];

  /**
   * Radians, clockwise.  Rotating turns the box with its paths, until other
   * paths are selected.  It frames the selection, not the drawing, so it's
   * never saved.
   */
  @tracked boxAngle = 0;

  /**
   * Kept only while there's a bounding box, as only its handles
   * change the cursor.
   */
  @tracked hover: Hover | null = null;

  /**
   * Held for the whole scale or rotate, wherever the pointer goes, turning as
   * the corner does.
   */
  @tracked dragCursor: { kind: TransformKind; angle: number } | null = null;

  /**
   * In drawing coordinates; `null` when there's none.
   */
  @tracked marquee: Rect | null = null;

  /**
   * Where the eraser's outline would show, while the pointer is over
   * the canvas with the eraser chosen; `null` otherwise.  Kept while Space is
   * held or a pan is under way, though hidden then (see `eraserOutline`),
   * so it's where the pointer is once they end.
   */
  @tracked eraser: EraserOutline | null = null;

  /**
   * The live drawing, once mounted.
   */
  private svg?: SVGSVGElement;

  /**
   * Saves exports.
   */
  @service declare downloads: DownloadsService;

  /**
   * How many paths are drawn, recounted wherever they're added or removed
   * (see `countPaths`), as the live drawing isn't tracked.
   */
  @tracked private pathCount = 0;

  /**
   * @returns whether there's nothing to export
   */
  get cannotExport(): boolean {
    return this.pathCount === 0;
  }

  /**
   * Wherever paths are added or removed:  as the drawing mounts, as a stroke
   * ends, as paths are deleted, pasted, undone or redone, and as changes made
   * elsewhere are drawn.
   */
  private countPaths(): void {
    this.pathCount = this.drawing.querySelectorAll('path').length;
  }

  /**
   * Replaced whole on every change, so the overlay follows a move.
   *
   * @returns the selection
   */
  get selections(): readonly Selection[] {
    return this.selected;
  }

  /**
   * Selecting other paths, or none, straightens the box; moving, scaling or
   * rotating the same ones keeps it.
   *
   * @param selections - the new selection
   */
  set selections(selections: readonly Selection[]) {
    if (!samePaths(this.previous, selections)) this.boxAngle = 0;
    this.previous = selections;
    this.selected = selections;
    this.syncHittable();
  }

  /**
   * The drag in progress, if any.
   */
  private gesture?: Gesture;

  /**
   * The edits that undo takes back, oldest first.
   */
  @tracked private done: readonly HistoryStep[] = [];

  /**
   * The edits that redo makes again, most recently undone last.
   */
  @tracked private undone: readonly HistoryStep[] = [];

  /**
   * The step the last nudge recorded or extended, which the next nudge
   * extends while it's still the last edit (see `nudge`).  Undo and
   * redo clear it.
   */
  private nudged?: HistoryStep;

  /**
   * Which points that nudge moved, for direct selection, so nudging others of
   * the same path is another step.
   */
  private nudgedPoints = '';

  /**
   * The last plain marker stroke, and the step it recorded, which a separate
   * arrowhead joins while it's still the last edit (see `lastStroke`).
   * Redo puts the same step back, so it still counts.
   */
  private strokeStep?: { step: HistoryStep; stroke: Path };

  /**
   * @returns whether there's nothing to undo
   */
  get cannotUndo(): boolean {
    return this.done.length === 0;
  }

  /**
   * @returns whether there's nothing to redo
   */
  get cannotRedo(): boolean {
    return this.undone.length === 0;
  }

  /**
   * Binds the history and editing shortcuts for as long as
   * the editor is shown.
   */
  historyKeys = modifier(() => {
    document.addEventListener('keydown', this.onHistoryKey);
    document.addEventListener('keydown', this.onEditKey);
    return () => {
      document.removeEventListener('keydown', this.onHistoryKey);
      document.removeEventListener('keydown', this.onEditKey);
    };
  });

  /**
   * Binds the tool keys (see `toolShortcut`), Space to pan while held
   * (see `spaceHeld`) and Escape (see `onEscape`) for as long as
   * the editor is shown.
   *
   * Like undo, they're taken wherever focus is, as the marker never focuses
   * the canvas, so after a stroke focus is wherever it was.  Unlike undo,
   * they're also left to selects and the export menu, which have keys of
   * their own (see `hasOwnKeys`).  The arrows, which the selects also use,
   * stay the canvas's alone (see `onKeyDown`).
   *
   * Space is default-prevented on the way down and up, so it neither scrolls
   * the page nor presses a focused button.  Pressed mid-drag, it's ignored,
   * so a stroke or a move goes on as it was, though held on, its repeats take
   * over once the drag ends.  Letting go of Space, or the window losing focus
   * while it's held, which would hide its `keyup`, goes back to the tool.
   * A `keyup` anywhere lets go, even in text, so it can't stick.  The tool
   * keys are ignored mid-drag, like undo, so they can't end one.
   */
  toolKeys = modifier(() => {
    /**
     * @param event - a `keydown` anywhere in the document
     */
    const onKeyDown = (event: KeyboardEvent) => {
      if (hasOwnKeys(event.target)) return;
      if (isPanKey(event)) {
        event.preventDefault();
        if (!this.gesture && !this.spaceHeld) this.spaceHeld = true;
      } else if (event.key === 'Escape') {
        if (!event.altKey && !event.ctrlKey && !event.metaKey) {
          this.onEscape(event);
        }
      } else {
        const tool = toolShortcut(event);
        if (!tool || this.gesture) return;
        event.preventDefault();
        this.selectTool(tool);
      }
    };

    /**
     * @param event - a `keyup` anywhere in the document
     */
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== ' ') return;
      if (!hasOwnKeys(event.target)) event.preventDefault();
      if (this.spaceHeld) this.spaceHeld = false;
    };

    /**
     * The window lost focus, so a held Space's `keyup` won't come here.
     */
    const onBlur = () => {
      if (this.spaceHeld) this.spaceHeld = false;
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });

  /**
   * Takes copy, cut and paste for as long as the editor is shown.
   *
   * Uses clipboard events, not keys, so every platform's shortcuts and
   * the Edit menu work, the system clipboard carries paths between boards and
   * tabs, and reading it needs no permission.  Like the history shortcuts,
   * they're taken wherever focus is, as a board has one editor and the marker
   * never focuses the canvas.  Focus in text leaves them to it
   * (see `takesClipboard`).  An event taken is default-prevented,
   * so the browser doesn't also act; one that isn't is left alone.
   *
   * Safari only fires copy, cut or paste outside editable content and without
   * a text selection if `beforecopy`, `beforecut` or `beforepaste` is
   * default-prevented, so each is whenever its event would be taken.
   */
  clipboard = modifier(() => {
    /**
     * @param event - a `copy`, `cut` or `paste` anywhere in the document
     */
    const onClipboard = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      if (!data || !this.takesClipboard(event)) return;
      if (event.type === 'paste') {
        if (this.paste(data)) event.preventDefault();
      } else {
        this.copy(data);
        event.preventDefault();
        // Whole, as they were copied, even with direct selection.
        if (event.type === 'cut') this.deletePaths();
      }
    };

    /**
     * Lets Safari fire the events this editor takes (see above).
     *
     * @param event - a `beforecopy`, `beforecut` or `beforepaste`
     */
    const onBefore = (event: Event) => {
      if (this.takesClipboard(event)) event.preventDefault();
    };

    const types = ['copy', 'cut', 'paste'] as const;
    const befores = ['beforecopy', 'beforecut', 'beforepaste'];
    for (const type of types) document.addEventListener(type, onClipboard);
    for (const type of befores) document.addEventListener(type, onBefore);
    return () => {
      for (const type of types) {
        document.removeEventListener(type, onClipboard);
      }
      for (const type of befores) document.removeEventListener(type, onBefore);
    };
  });

  /**
   * Draws the paths afresh whenever the parent passes others,
   * dropping the selection and any drag in progress, as what
   * they're of is gone.
   */
  mount = modifier((svg: SVGSVGElement, [paths]: [readonly Path[]]) => {
    this.svg = svg;
    const gesture = this.gesture;
    if (gesture?.tool === 'marker') {
      this.args.onLiveStrokeEnd?.(gesture.drawn.id, true);
    } else if (
      gesture &&
      gesture.tool !== 'pan' &&
      gesture.tool !== 'marquee'
    ) {
      this.args.onLiveEditEnd?.(true);
    }
    this.gesture = undefined;
    this.marquee = null;
    this.selections = [];
    this.done = [];
    this.undone = [];
    svg.replaceChildren(...paths.map(createPath));
    this.countPaths();
    this.renderEdits();
  });

  /**
   * Keeps `viewWidthPx`, and so `pixel`, up to date as the canvas resizes,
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
        this.viewWidthPx = width * scale;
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
   * doesn't zoom (see `zoomLocked`), so the page never scrolls or zooms
   * instead:  so the wheel's listener isn't passive.  The canvas is
   * `touch-none`, so fingers never zoom the page either (see `onPinchStart`).
   */
  zoomEvents = modifier((canvas: HTMLElement) => {
    /**
     * @param event - a `wheel` on the canvas
     */
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (this.zoomLocked) return;
      const view = this.viewBox;
      const anchor = toDrawing(event, screenMatrix(this.drawing).inverse());
      this.showView(zoomView(view, zoomOf(view) * wheelZoom(event), anchor));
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
        if (!this.zoomLocked) {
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
  get zoomLocked(): boolean {
    return this.dragging || this.pinch !== undefined;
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
    const inverse = screenMatrix(this.drawing).inverse();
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
    this.showView(
      zoomView(start, zoom * scale, anchor, toDrawing(at, inverse)),
    );
    this.args.onCursor?.(anchor);
  }

  /**
   * Shows another view, sizing the eraser's outline to match, as its reach is
   * on screen.  Its center stays, as a zoom keeps the point under
   * the pointer put.
   *
   * @param view - the area to show
   */
  private showView(view: ViewBox): void {
    const ratio = view.width / this.viewBox.width;
    this.viewBox = view;
    if (this.eraser && ratio !== 1) {
      this.eraser = { ...this.eraser, r: this.eraser.r * ratio };
    }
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
      if (this.gesture?.tool === 'pan') this.endGesture();
      else this.cancelGesture();
      this.finishDrag(null);
    }
    this.pinch = this.startPinch('touch', midpoint(pointers), spread(pointers));
  }

  /**
   * Two fingers that start on one spot have no spread to scale, so they
   * only pan.  The pinch is the fingers' from `onPinchStart` to `onPinchEnd`,
   * as Safari's gestures don't start while it's on (see `zoomLocked`).
   *
   * @param pointers - both fingers
   */
  @action
  onPinchMove(pointers: readonly [PointerEvent, PointerEvent]): void {
    const pinch = this.pinch;
    assert('The fingers pinch', pinch?.source === 'touch');
    const scale = pinch.span > 0 ? spread(pointers) / pinch.span : 1;
    this.zoomTo(pinch, midpoint(pointers), scale);
  }

  /**
   * A finger lifted, so the view stays as it is.
   */
  @action
  onPinchEnd(): void {
    assert('The fingers pinch', this.pinch?.source === 'touch');
    this.pinch = undefined;
  }

  /**
   * Draws others' edits as they change (see `renderEdits`),
   * into the layer it's on.
   */
  showEdits = modifier(
    (layer: SVGGElement, [edits]: [readonly EditPreview[] | undefined]) => {
      this.editLayer = layer;
      this.lastEdits = edits ?? [];
      this.renderEdits();
    },
  );

  /**
   * Hands the parent `remotePaths` once the drawing is there.
   */
  ready = modifier(
    (_svg: SVGSVGElement, [onReady]: [Signature['Args']['onReady']]) => {
      onReady?.(this.remotePaths);
    },
  );

  /**
   * See `RemotePaths`.  The parent may call these as the drawing mounts,
   * so they read the selection's untracked copy (see `previous`).
   */
  readonly remotePaths: RemotePaths = {
    /**
     * @param path - what to draw
     */
    put: (path) => {
      this.draw(path, this.drawnPaths());
      this.countPaths();
      this.refreshSelection();
      this.renderEdits();
    },
    /**
     * @param id - the path's
     */
    remove: (id) => {
      this.drawnPaths().get(id)?.remove();
      this.countPaths();
      this.refreshSelection();
      this.renderEdits();
    },
    /**
     * @param id - the path's
     * @returns whether it's drawn
     */
    has: (id) => this.drawnPaths().has(id),
    /**
     * @param paths - what to draw, bottom to top
     */
    sync: (paths) => {
      const drawing = this.drawing;
      const drawn = this.drawnPaths();
      const kept = new Set<SVGPathElement>();
      for (const path of paths) {
        const element = this.draw(path, drawn);
        // Moves it to the top, so they end up in the given order.
        drawing.appendChild(element);
        kept.add(element);
      }
      for (const element of drawn.values()) {
        if (!kept.has(element)) element.remove();
      }
      this.countPaths();
      this.refreshSelection();
      this.renderEdits();
    },
  };

  /**
   * Asserts it's mounted.
   *
   * @returns the live drawing
   */
  private get drawing(): SVGSVGElement {
    assert('The drawing has not mounted yet', this.svg);
    return this.svg;
  }

  /**
   * Then restyling only sets the next stroke, and deleting is disabled.
   *
   * @returns whether nothing is selected
   */
  get nothingSelected(): boolean {
    return this.selections.length === 0;
  }

  /**
   * As tight as the paths' shape (see `pathBounds`), along axes turned
   * by `boxAngle`.  Derived, not stored:  every move, scale and rotate
   * replaces the selection, and scaling or turning along the box's axes keeps
   * it tight.  None during a marquee, or for a dot, which has no size, or for
   * direct selection, whose points only move.
   *
   * @returns the box, or `null`
   */
  @cached
  get box(): OrientedBox | null {
    const { boxAngle: angle, selections } = this;
    if (this.tool === 'direct') return null;
    if (this.marquee || selections.length === 0) return null;
    const unturn = rotationAbout({ x: 0, y: 0 }, -angle);
    const rect = unionRects(
      selections.map(({ d }) => pathBounds(mapNodes(parseShape(d), unturn))),
    );
    if (rect.width === 0 && rect.height === 0) return null;
    return orientedBounds(rect, angle);
  }

  /**
   * Only for a lone point, as with more, which ones a drag moves would
   * be unclear.  Points that go together count as one (see `withGlued`),
   * the first of which has the handles, as an arrow's tail does at its tip.
   * Derived from the selection's data, which a drag replaces on every move,
   * so they follow it.
   *
   * @returns the direct selection's handles, if it has any
   */
  @cached
  get handles(): HandleMarker[] {
    const [selection, ...others] = this.selections;
    if (!selection?.points || others.length > 0) return [];
    const { d, points } = selection;
    const [anchor] = points;
    assert('A selected path has a selected point', anchor !== undefined);
    const shape = parseShape(d);
    if (withGlued(shape, [anchor]).length < points.length) return [];
    const node = allNodes(shape)[anchor];
    // Mid-drag, a closed path's last point may be on its first, as one.
    return node ? handleMarkers(node) : [];
  }

  /**
   * @returns what the delete button deletes
   */
  get deleteLabel(): string {
    return this.tool === 'direct'
      ? 'Delete selected points'
      : 'Delete selected paths';
  }

  /**
   * A path, not a `rect`, as the box may be turned, or have no width or
   * height (around a straight line), where a `rect` draws nothing.
   * Handles are square on screen, like anchors.
   *
   * @returns the outline and each handle's path data, or `null` with no box
   */
  get boxOverlay(): { outline: string; handles: string[] } | null {
    const box = this.box;
    if (!box) return null;
    const corners = boxCorners(box);
    return {
      outline: `${formatPath(
        corners.map((corner, index) => ({
          type: index === 0 ? 'M' : 'L',
          values: [corner.x, corner.y],
        })),
      )}Z`,
      handles: squares(corners),
    };
  }

  /**
   * Mid-drag, the drag's own cursor wherever the pointer goes;
   * otherwise the cursor for what a press at the hover would do.  None while
   * panning, or while Space is held, as a press would pan.
   *
   * @returns a CSS cursor, or `undefined` for the tool's usual one
   */
  get boxCursor(): string | undefined {
    if (this.isPanning || this.spaceHeld) return undefined;
    let active = this.dragCursor;
    const { box, hover } = this;
    if (!active && box && hover) {
      const hit = this.boxHitAt(hover);
      if (hit) active = { kind: hit.kind, angle: cursorAngle(box, hit.corner) };
    }
    return active ? transformCursor(active.kind, active.angle) : undefined;
  }

  /**
   * @returns the shown area, for both SVGs' `viewBox`
   */
  get viewBoxAttribute(): string {
    return formatViewBox(this.viewBox);
  }

  /**
   * Hidden while a drag would pan, as the grab cursor shows then.
   *
   * @returns the eraser's outline, if it shows
   */
  get eraserOutline(): EraserOutline | null {
    if (this.tool !== 'eraser' || this.isPanning || this.spaceHeld) {
      return null;
    }
    return this.eraser;
  }

  /**
   * @returns a Tailwind cursor class for what dragging does
   */
  get cursorClass(): string {
    // A pan may be a middle drag, or under Space, with any tool.
    if (this.isPanning) return 'cursor-grabbing';
    if (this.tool === 'pan' || this.spaceHeld) return 'cursor-grab';
    if (this.tool === 'marker') return 'cursor-crosshair';
    // Its outline (see `eraserOutline`) is the cursor.
    if (this.tool === 'eraser') return 'cursor-none';
    // A transform cursor is set on the canvas (see `cursor`), and must win
    // over paths too.
    return this.boxCursor
      ? '[&_*]:cursor-[inherit]'
      : 'cursor-default [&_path]:cursor-pointer';
  }

  /**
   * Only the selection tools keep the selection:  from Select to Direct
   * selection, with every point selected, and back, whole items
   * (see `wholeItems`).
   *
   * @param tool - the tool
   */
  @action
  selectTool(tool: Tool): void {
    this.endGesture();
    const previous = this.tool;
    this.tool = tool;
    if (tool !== 'select' && tool !== 'direct') {
      this.selections = [];
    } else if (tool !== previous && !this.nothingSelected) {
      const paths = this.selections.map(({ path }) => path);
      this.selections = (
        tool === 'select' ? this.wholeItems(paths) : paths
      ).map(this.selectWhole);
      this.showStyleOf(this.selections);
    }
    // The pointer is on the toolbar, or, after a key, shows the outline once
    // it next moves (see `onHover`).
    this.eraser = null;
  }

  /**
   * @param path - a drawn path
   * @returns it, selected as the tool does it:  with direct selection,
   *          every point of it
   */
  private selectWhole = (path: SVGPathElement): Selection => {
    const selection = selectPath(path);
    if (this.tool !== 'direct') return selection;
    return {
      ...selection,
      points: allNodes(this.shapeOf(path)).map((_, index) => index),
    };
  };

  /**
   * Mid-drag, cancels the drag (see `cancelGesture`), and nothing else,
   * so a second Escape deselects.  Otherwise it clears the selection.
   * Default-prevented only when it acts.
   *
   * @param event - Escape's `keydown`
   */
  private onEscape(event: KeyboardEvent): void {
    if (this.gesture) {
      event.preventDefault();
      this.cancelGesture();
    } else if (!this.nothingSelected) {
      event.preventDefault();
      this.selections = [];
    }
  }

  /**
   * Puts back what the drag did, reporting nothing, as nothing is reported
   * until a drag ends:  a stroke is taken off, a pan goes back to its view,
   * erased paths, even those erased whole, go back to their data, byte for
   * byte, and moved, scaled or rotated paths, and the arrows that followed
   * them, go back to their data, byte for byte, and the box to its angle,
   * an Alt-drag's copies are taken off, reselecting the originals,
   * and a marquee's selection goes back to its base.  What the press itself
   * did stays, as with a click:  a path grabbed stays selected, and a marquee
   * started without Shift has deselected.  The pointer may still be down;
   * the rest of its drag does nothing, as with no gesture (see `onDragMove`).
   */
  private cancelGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    this.dragCursor = null;
    this.isPanning = false;
    if (gesture.tool === 'marker') {
      gesture.path.remove();
      this.args.onLiveStrokeEnd?.(gesture.drawn.id, true);
    } else if (gesture.tool === 'eraser') {
      for (const { path, original, erased } of gesture.items) {
        if (erased) path.setAttribute('d', original);
      }
      this.args.onLiveEditEnd?.(true);
    } else if (gesture.tool === 'pan') {
      this.viewBox = gesture.start;
    } else if (gesture.tool === 'marquee') {
      this.marquee = null;
      this.selections = gesture.base;
      this.showStyleOf(this.selections);
    } else if (gesture.tool === 'move' && gesture.originals) {
      this.args.onLiveEditEnd?.(true);
      // The box framed the copies as it did the originals (see `startCopies`).
      const angle = this.boxAngle;
      for (const { path } of gesture.items) path.remove();
      this.countPaths();
      this.selections = gesture.originals.map(selectPath);
      this.boxAngle = angle;
    } else {
      this.args.onLiveEditEnd?.(true);
      for (const { path, original } of [
        ...gesture.items,
        ...(gesture.followers ?? []),
      ]) {
        path.setAttribute('d', original);
      }
      this.selections = reselectItems(gesture.items);
      if ('box' in gesture) this.boxAngle = gesture.box.angle;
    }
    this.renderEdits();
  }

  /**
   * Also restyles the selection, where it differs.
   *
   * @param event - the color select's `change`
   */
  @action
  onColorChange(event: Event): void {
    // Every option value is a stroke color class.
    const color = (event.target as HTMLSelectElement).value as StrokeColor;
    this.color = color;
    const changes: PathChange[] = [];
    for (const { path } of this.selections) {
      if (path.getAttribute('class') === color) continue;
      const before = pathOf(path);
      path.setAttribute('class', color);
      changes.push({ id: before.id, before, after: pathOf(path) });
      this.args.onUpdate(before.id, { strokeColor: color });
    }
    // So the overlay follows the new color (see `overlayStroke`).
    if (changes.length > 0) this.selections = this.selections.flatMap(reselect);
    this.record(changes);
  }

  /**
   * Also restyles the selection, where it differs.
   *
   * @param event - the size select's `change`
   */
  @action
  onSizeChange(event: Event): void {
    const { value } = event.target as HTMLSelectElement;
    // Every option value is a stroke width.
    const size = Number(value) as StrokeWidth;
    this.size = size;
    const changes: PathChange[] = [];
    for (const { path } of this.selections) {
      if (path.getAttribute('stroke-width') === value) continue;
      const before = pathOf(path);
      path.setAttribute('stroke-width', value);
      changes.push({ id: before.id, before, after: pathOf(path) });
      this.args.onUpdate(before.id, { strokeWidth: size });
    }
    this.record(changes);
  }

  /**
   * The delete button, Delete and Backspace (see `onKeyDown`) all come here,
   * so they can't drift apart; each checks `nothingSelected` first.
   * With direct selection, only the selected points go.
   */
  @action
  deleteSelection(): void {
    this.endGesture();
    if (this.tool === 'direct') this.deleteSelectedPoints();
    else this.deletePaths();
  }

  /**
   * One edit:  takes out each selected path's selected points, healing it
   * (see `deletePoints`), or deletes it, if that leaves nothing.  The arrows
   * attached to it stay put, as when it's erased.  Nothing is left selected.
   */
  private deleteSelectedPoints(): void {
    const changes = [...this.selections]
      .sort((a, b) => byDrawingOrder(a.path, b.path))
      .map(({ path, points }): PathChange => {
        assert('Direct selection selects points', points);
        const before = pathOf(path);
        const { id } = before;
        const left = deletePoints(parseShape(before.d), points);
        if (left.length === 0) {
          path.remove();
          this.args.onDelete(id);
          return { id, before, after: null };
        }
        const d = formatShape(left);
        path.setAttribute('d', d);
        this.args.onUpdate(id, { d });
        return { id, before, after: pathOf(path) };
      });
    this.selections = [];
    this.countPaths();
    this.record(changes);
  }

  /**
   * One edit:  deletes the selected paths, whole.
   */
  private deletePaths(): void {
    // Bottom to top, so undo puts them back in the same order.
    const changes = this.selections
      .map(({ path }) => path)
      .sort(byDrawingOrder)
      .map((path) => ({ id: idOf(path), before: pathOf(path), after: null }));
    for (const { path } of this.selections) {
      path.remove();
      this.args.onDelete(idOf(path));
    }
    this.selections = [];
    this.countPaths();
    this.record(changes);
  }

  /**
   * Leaves the clipboard to text being edited, which has its own, as undo
   * does (see `onHistoryKey`), and to a drag, which it would fight.  Copy and
   * cut need a selection, or they'd empty the clipboard, and no text selected
   * on the page, which they'd copy (see `hasTextSelection`).
   * Paste needs neither.
   *
   * @param event - a clipboard event, or the `before` event Safari sends
   *                ahead of one
   * @returns whether the editor takes it
   */
  private takesClipboard(event: Event): boolean {
    if (this.gesture) return false;
    if (editsText(event.target) || editsText(document.activeElement)) {
      return false;
    }
    if (event.type === 'paste' || event.type === 'beforepaste') return true;
    return !this.nothingSelected && !hasTextSelection();
  }

  /**
   * Copies the selected paths, bottom to top, so they paste in the same order,
   * as this app's own SVG (see `clipboardMarkup`).  Written as text and as
   * HTML, for whatever it's pasted into.  Changes nothing, so it isn't
   * an edit; a cut deletes what it copied after (see `clipboard`).
   *
   * @param data - the event's clipboard
   */
  private copy(data: DataTransfer): void {
    assert('Something must be selected to copy it', !this.nothingSelected);
    const markup = clipboardMarkup(
      this.selections
        .map(({ path }) => path)
        .sort(byDrawingOrder)
        .map(pathOf),
    );
    data.setData('text/plain', markup);
    data.setData('text/html', markup);
  }

  /**
   * Takes this app's copy as HTML, else as text, and nothing else
   * (see `parseClipboard`), and adds it (see `addCopies`).
   *
   * @param data - the paste event's clipboard
   * @returns whether anything was pasted
   */
  private paste(data: DataTransfer): boolean {
    const copied = ['text/html', 'text/plain']
      .map((type) => parseClipboard(data.getData(type)))
      .find((paths) => paths !== undefined);
    return copied ? this.addCopies(copied) : false;
  }

  /**
   * Pastes the selection without the clipboard (see `addCopies`),
   * so the copies land just beside it.  Mid-drag it does nothing, like undo.
   */
  @action
  duplicate(): void {
    if (this.gesture || this.nothingSelected) return;
    this.addCopies(
      this.selections
        .map(({ path }) => path)
        .sort(byDrawingOrder)
        .map(pathOf),
    );
  }

  /**
   * One edit, for a paste and a duplicate.  Each path is drawn anew,
   * with a new ID, in new groups grouped as the copied ones are
   * (see `copyGroups`), on top, in the order given, and reported as created,
   * so it's saved like a stroke.  They become the selection, switching to
   * the select tool from any that doesn't keep one, and focusing the canvas,
   * so Delete and the arrow keys act on them at once (see `focusCanvas`).
   * Placed by `pasteOffset`; if that would take a path out of the API's range
   * (see `isPathData`), nothing is added.
   *
   * @param copied - the paths, bottom to top
   * @returns whether anything was added
   */
  private addCopies(copied: readonly CopiedPath[]): boolean {
    const shapes = copied.map(({ d }) => parseShape(d));
    const offset = this.pasteOffset(shapes);
    const created: Path[] = copyGroups(copied).map((path, index) => {
      const shape = shapes[index];
      assert('Each copied path has a shape', shape);
      const d = formatShape(mapNodes(shape, offset));
      return { ...path, id: randomUuid(), d };
    });
    if (!created.every(({ d }) => isPathData(d))) return false;
    const drawing = this.drawing;
    const added = created.map((path) => {
      const element = createPath(path);
      drawing.append(element);
      this.args.onCreate(path);
      return element;
    });
    this.countPaths();
    this.record(
      created.map((path) => ({ id: path.id, before: null, after: path })),
    );
    this.selectAs(added);
    return true;
  }

  /**
   * Selects every path, as a marquee around them all would.  Mid-drag it does
   * nothing, like undo.  Paths hidden for others' edits are skipped,
   * unless they're selected already (see `canHit`).
   */
  @action
  selectAll(): void {
    if (this.gesture) return;
    const all = [...this.drawing.querySelectorAll('path')].filter((path) =>
      this.canHit(path),
    );
    if (all.length > 0) this.selectAs(all);
  }

  /**
   * Read from the drawing, so it's only as fresh as the selection,
   * which grouping and ungrouping replace too.
   *
   * @returns whether grouping is possible, which needs two or more items
   *          selected (see `itemOf`), as one is already one thing to select,
   *          even a group
   */
  get canGroup(): boolean {
    return (
      new Set(this.selections.map(({ path }) => itemOfPath(path))).size > 1
    );
  }

  /**
   * @returns whether ungrouping is possible, which needs a group selected
   */
  get canUngroup(): boolean {
    return this.selections.some(({ path }) => groupsOf(path).length > 0);
  }

  /**
   * One edit:  puts every path of the selected items (see `itemsOf`) in a new
   * group, inside the groups each was in, so a group grouped with others is
   * nested in the new one.  Each path is reported with its new groups,
   * and stays where it's stacked.  The whole group becomes the selection,
   * which it already was if the select tool chose it, so the box keeps its
   * angle; direct selection, which ignores groups, keeps its points.  If it
   * would put a path in more than `MAX_GROUP_DEPTH` groups, as the API takes,
   * nothing is grouped.
   *
   * Mod-g (see `onEditKey`) comes here, only if `canGroup`, and never
   * mid-drag, as with undo.
   */
  @action
  group(): void {
    const paths = this.itemsOf(this.selections.map(({ path }) => path));
    if (paths.some((path) => groupsOf(path).length >= MAX_GROUP_DEPTH)) return;
    const groupId = randomUuid();
    this.regroup(paths, (groupIds) => [groupId, ...groupIds]);
    if (this.tool !== 'direct') this.selections = paths.map(selectPath);
  }

  /**
   * One edit:  takes every path of each selected group (see `itemOf`) out of
   * that group, one level, so a group nested in it is a group of its
   * own again.  Each path is reported with its new groups, and the selection
   * stays as it was, so the box keeps its angle.
   *
   * Shift-Mod-g (see `onEditKey`) comes here, only if `canUngroup`, and never
   * mid-drag, as with undo.
   */
  @action
  ungroup(): void {
    const grouped = this.selections
      .map(({ path }) => path)
      .filter((path) => groupsOf(path).length > 0);
    this.regroup(this.itemsOf(grouped), (groupIds) => groupIds.slice(1));
  }

  /**
   * Reports each path's new groups, as one step of the history.
   *
   * @param paths - the paths to regroup, bottom to top
   * @param change - from a path's groups to its new ones, outermost first
   */
  private regroup(
    paths: readonly SVGPathElement[],
    change: (groupIds: string[]) => string[],
  ): void {
    const changes = paths.map((path): PathChange => {
      const before = pathOf(path);
      const groupIds = change(groupsOf(path));
      setGroups(path, groupIds);
      this.args.onUpdate(before.id, { groupIds });
      return { id: before.id, before, after: pathOf(path) };
    });
    this.record(changes);
  }

  /**
   * Every path of the paths' items, even those hidden for others' edits,
   * which are as much in their groups as any.
   *
   * @param paths - drawn paths
   * @returns every drawn path in their items (see `itemOf`), bottom to top
   */
  private itemsOf(paths: readonly SVGPathElement[]): SVGPathElement[] {
    const items = new Set(paths.map(itemOfPath));
    return [...this.drawing.querySelectorAll('path')].filter((path) =>
      items.has(itemOfPath(path)),
    );
  }

  /**
   * What the select tool takes for the paths, as it takes whole items:
   * every path of their items (see `itemsOf`), but those hidden for others'
   * edits, unless already selected (see `canHit`), as a marquee skips them.
   *
   * @param paths - drawn paths, such as one clicked
   * @returns them, and the rest of their items, bottom to top
   */
  private wholeItems(paths: readonly SVGPathElement[]): SVGPathElement[] {
    return this.itemsOf(paths).filter(
      (path) => paths.includes(path) || this.canHit(path),
    );
  }

  /**
   * Selects the paths whole, with the select tool, unless direct selection is
   * chosen, as only those keep a selection, shows their shared style in
   * the selects, as a marquee does, and focuses the canvas
   * (see `focusCanvas`).
   *
   * @param paths - at least one drawn path
   */
  private selectAs(paths: SVGPathElement[]): void {
    if (this.tool !== 'direct') this.tool = 'select';
    this.selections = paths.map(this.selectWhole);
    this.showStyleOf(this.selections);
    this.focusCanvas();
  }

  /**
   * So the canvas's keys (Delete, Backspace and the arrows, see `onKeyDown`)
   * act on a selection made by a shortcut, with no click first,
   * without scrolling to it, as a press of the select tool focuses it.
   */
  private focusCanvas(): void {
    const canvas = this.drawing.parentElement;
    assert('The drawing is in the canvas', canvas);
    canvas.focus({ preventScroll: true });
  }

  /**
   * Moves the selection by whole drawing units (see `NUDGE`), reporting each
   * path's data at once, as there's no end to wait for, as a drag has.
   * The arrows attached to it follow, as they do a move (see `findFollowers`),
   * found afresh on each press.  Nudges in a row of the same paths,
   * with the same arrows following, are one step of the history, as a drag is
   * however far it goes:  each extends the last, until any other edit,
   * undo or redo, or another selection, even of other points of the same
   * paths, ends the run (see `nudged`).  Direct selection's points are nudged
   * as they're dragged (see `reshape`), and an arrow that wouldn't move
   * isn't changed.  A nudge that would take a path or an arrow out of
   * the API's range (see `isPathData`) does nothing.  The box keeps its angle,
   * as a move's does.
   *
   * @param by - how far, in drawing units
   */
  private nudge(by: Point): void {
    const matrix = translation(by.x, by.y);
    const items = transformItems(this.selections).sort((a, b) =>
      byDrawingOrder(a.path, b.path),
    );
    const found = this.findFollowers(items);
    const data = followedData(found, matrix);
    const followers = found.flatMap(({ path, start, original }, index) => {
      const d = data[index];
      return d === undefined || d === start ? [] : [{ path, original, d }];
    });
    const moves = [
      ...items.map((item) => ({
        path: item.path,
        original: item.original,
        d: formatShape(movedShape(item, matrix)),
      })),
      ...followers,
    ].sort((a, b) => byDrawingOrder(a.path, b.path));
    if (!moves.every(({ d }) => isPathData(d))) return;
    const changes = moves.map(({ path, d, original }) => {
      path.setAttribute('d', d);
      const after = pathOf(path);
      this.args.onUpdate(after.id, { d });
      return { id: after.id, before: { ...after, d: original }, after };
    });
    this.selections = reselectItems(items);
    const points = items.map((item) => String(item.points)).join(' ');
    const last = this.done.at(-1);
    const ids = new Set(changes.map(({ id }) => id));
    if (
      last &&
      last === this.nudged &&
      points === this.nudgedPoints &&
      last.changes.length === ids.size &&
      last.changes.every(({ id }) => ids.has(id))
    ) {
      const afters = new Map(changes.map(({ id, after }) => [id, after]));
      const extended = {
        ...last,
        changes: last.changes.map((change) => {
          const after = afters.get(change.id);
          assert('The same paths are nudged', after);
          return { ...change, after };
        }),
      };
      this.done = [...this.done.slice(0, -1), extended];
      this.nudged = extended;
    } else {
      this.record(
        changes,
        { before: this.boxAngle, after: this.boxAngle },
        followers.map(({ path }) => idOf(path)),
      );
      this.nudged = this.done.at(-1);
      this.nudgedPoints = points;
    }
  }

  /**
   * Where a paste goes:  where it was copied from, if any of it is in view,
   * so a copy stays beside what it copies and a cut pastes back in place;
   * else centred in view, so it's always seen.  From there it steps
   * `PASTE_OFFSET` right and down until none of its paths would sit exactly
   * on a drawn one, so a copy never hides what it copies, and each paste of
   * it lands clear of the last.
   *
   * @param shapes - the pasted paths', as copied
   * @returns the matrix to move them by, in drawing coordinates
   */
  private pasteOffset(shapes: Shape[]): AffineMatrix {
    const bounds = unionRects(shapes.map(pathBounds));
    const view = this.viewBox;
    let dx = 0;
    let dy = 0;
    if (!rectsIntersect(bounds, view)) {
      dx = view.x + view.width / 2 - (bounds.x + bounds.width / 2);
      dy = view.y + view.height / 2 - (bounds.y + bounds.height / 2);
    }
    // As written here, as stored data needn't match (see `TransformItem`).
    const drawn = new Set(
      [...this.drawing.querySelectorAll('path')].map((path) =>
        formatShape(parseShape(dataOf(path))),
      ),
    );
    /**
     * @param step - how many `PASTE_OFFSET`s off
     * @returns the matrix
     */
    const at = (step: number) =>
      translation(dx + step * PASTE_OFFSET, dy + step * PASTE_OFFSET);
    let step = 0;
    while (
      shapes.some((shape) => drawn.has(formatShape(mapNodes(shape, at(step)))))
    ) {
      step++;
    }
    return at(step);
  }

  /**
   * Downloads the whole drawing, whatever is selected or panned to, framed by
   * its paths (see `exportSvg`), in light mode's colors (see `lightColors`).
   * A PNG or a JPEG is drawn from the SVG (see `rasterize`).  Its menu item
   * also closes the menu, and is disabled with nothing to export
   * (see `cannotExport`).
   *
   * @param format - what to export as
   */
  @action
  async exportAs(format: ExportFormat): Promise<void> {
    const svg = exportSvg(
      [...this.drawing.querySelectorAll('path')].map(pathOf),
      lightColors(),
    );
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
   * Takes back the last edit, if not mid-drag.
   */
  @action
  undo(): void {
    const step = this.done.at(-1);
    if (!step || this.gesture) return;
    this.nudged = undefined;
    this.done = this.done.slice(0, -1);
    this.undone = [...this.undone, step];
    this.replay(step, 'before');
  }

  /**
   * Makes the last undone edit again, if not mid-drag.
   */
  @action
  redo(): void {
    const step = this.undone.at(-1);
    if (!step || this.gesture) return;
    this.nudged = undefined;
    this.undone = this.undone.slice(0, -1);
    this.done = [...this.done, step];
    this.replay(step, 'after');
  }

  /**
   * Adds an edit to the history, forgetting the oldest past `HISTORY_DEPTH`.
   * A new edit can't be redone over, so it ends what redo could do.
   *
   * @param changes - the paths it changed; none, and it isn't an edit
   * @param angles - the box's angle before and after, for a transform
   * @param followers - the arrows among `changes` that followed
   *                    a transform's paths
   */
  private record(
    changes: PathChange[],
    angles?: HistoryStep['angles'],
    followers?: readonly string[],
  ): void {
    if (changes.length === 0) return;
    this.done = [...this.done, { changes, angles, followers }].slice(
      -HISTORY_DEPTH,
    );
    this.undone = [];
    this.renderEdits();
  }

  /**
   * Draws each path of a step as it was on one side of it, and reports
   * the difference, path by path, as edits.  A path that comes back goes on
   * top (see the class's docs).
   *
   * @param step - the edit
   * @param side - `before` to undo it, `after` to redo it
   */
  private replay(step: HistoryStep, side: 'before' | 'after'): void {
    const drawing = this.drawing;
    const drawn = new Map(
      [...drawing.querySelectorAll('path')].map((path) => [idOf(path), path]),
    );
    for (const { id, [side]: target } of step.changes) {
      const path = drawn.get(id);
      if (!target) {
        path?.remove();
        if (path) this.args.onDelete(id);
      } else if (!path) {
        drawing.append(createPath(target));
        this.args.onCreate(target);
      } else {
        const changes = this.restyle(path, target);
        if (Object.keys(changes).length > 0) this.args.onUpdate(id, changes);
      }
    }
    this.countPaths();
    const selections = this.selections
      .filter(({ path }) => path.isConnected)
      .flatMap(reselect);
    this.selections = selections;
    // The arrows that followed are no part of what the box framed.
    const followed = new Set(step.followers);
    const ids = new Set(
      step.changes.map(({ id }) => id).filter((id) => !followed.has(id)),
    );
    const sameItems =
      selections.length === ids.size &&
      selections.every(({ path }) => ids.has(idOf(path)));
    if (step.angles && sameItems) this.boxAngle = step.angles[side];
    this.showStyleOf(selections);
    this.renderEdits();
  }

  /**
   * A path hidden for someone else's edit can't be clicked, marqueed,
   * erased or selected with all, as it isn't seen there, unless it's selected
   * already:  then its outline shows where it's stored, so it can be grabbed
   * there, and dragged, as before the edit started.
   *
   * @param path - a drawn path
   * @returns whether a click can hit it
   */
  private canHit(path: SVGPathElement): boolean {
    return (
      !isPreviewed(path) ||
      this.previous.some((selection) => selection.path === path)
    );
  }

  /**
   * Keeps the browser's hit-testing in step with `canHit`, so a click on
   * a hidden path falls through to what's beneath.
   */
  private syncHittable(): void {
    for (const path of this.drawing.querySelectorAll<SVGPathElement>(
      'path[data-previewed]',
    )) {
      if (this.canHit(path)) path.removeAttribute('pointer-events');
      else path.setAttribute('pointer-events', 'none');
    }
  }

  /**
   * The browser already skips paths that can't be hit (see `syncHittable`);
   * this checks again, for an event sent to one anyway, and then
   * looks beneath it.
   *
   * @param event - a press
   * @param svg - the drawing
   * @returns the drawn path it hits, if any
   */
  private pathAt(
    event: PointerEvent,
    svg: SVGSVGElement,
  ): SVGPathElement | undefined {
    /**
     * @param element - anything
     * @returns whether it's a drawn path a click can hit
     */
    const hits = (element: unknown): element is SVGPathElement =>
      element instanceof SVGPathElement &&
      svg.contains(element) &&
      this.canHit(element);
    const { target, clientX, clientY } = event;
    if (hits(target)) return target;
    if (!(target instanceof SVGPathElement && svg.contains(target))) {
      return undefined;
    }
    return document.elementsFromPoint(clientX, clientY).find(hits);
  }

  /**
   * Reports where a move, scale or rotate has taken its paths, naming them,
   * and the arrows that follow them, once for the whole gesture.
   *
   * @param gesture - the move, scale or rotate
   * @param matrix - from its paths' data as it started
   * @param followers - the arrows that follow its paths
   */
  private reportTransform(
    gesture: MoveDrag | ScaleDrag | RotateDrag,
    matrix: AffineMatrix,
    followers: readonly FollowItem[],
  ): void {
    const report = this.args.onLiveTransform;
    if (!report) return;
    if (!gesture.live) {
      const { items } = gesture;
      const ids = items
        .filter(({ edit }) => !edit)
        .map(({ path }) => idOf(path));
      const reshapes = items.flatMap(({ path, edit }) =>
        edit ? [{ id: idOf(path), ...edit }] : [],
      );
      const follows = followers.map(({ path, ends }) => ({
        id: idOf(path),
        ends,
      }));
      gesture.live =
        gesture.tool === 'move' && gesture.originals
          ? { ids: gesture.originals.map(idOf), copies: ids, reshapes, follows }
          : { ids, copies: [], reshapes, follows };
    }
    report(gesture.live, matrix);
  }

  /**
   * Others' edits never show over this tab's own:  the paths it's moving,
   * scaling or rotating, and the arrows following them, or that its eraser
   * may reach (those not hidden for others' edits as it started).
   * An Alt-drag's originals stay put, so they're not its own.
   *
   * @returns the paths this tab's gesture is changing
   */
  private ownPaths(): Set<SVGPathElement> {
    const gesture = this.gesture;
    if (gesture?.tool === 'eraser') {
      return new Set(gesture.items.map(({ path }) => path));
    }
    if (
      gesture?.tool === 'move' ||
      gesture?.tool === 'scale' ||
      gesture?.tool === 'rotate'
    ) {
      return new Set(
        [...gesture.items, ...(gesture.followers ?? [])].map(
          ({ path }) => path,
        ),
      );
    }
    return new Set();
  }

  /**
   * Finds the arrows that follow a move, scale or rotate, or a nudge:
   * every drawn arrow (see `arrowParts`) with an end attached to any of
   * the paths it moves (see `attachedEnds`), but those it moves itself,
   * which move whole, as an arrow selected with a box does.  Paths hidden for
   * others' edits (see `renderEdits`) are neither arrows that follow nor what
   * they follow, as they're not seen here, and an arrow that follows has
   * nothing following it in turn.  Only data that may be an arrow's is parsed
   * (see `ARROW_DATA`), so this costs little more than reading every
   * path's data.
   *
   * @param items - the paths it moves, as they were at the start
   * @returns the arrows, as they were at the start, bottom to top
   */
  private findFollowers(items: readonly TransformItem[]): FollowItem[] {
    const moving = new Set(items.map(({ path }) => path));
    const seen = items.filter(({ path }) => !isPreviewed(path));
    const targets: Target[] = seen.map(({ path, shape }) => ({
      shape,
      width: widthOf(path),
      bounds: pathBounds(shape),
    }));
    const partly = items.some(({ edit }) => edit);
    const followers: FollowItem[] = [];
    for (const path of this.drawing.querySelectorAll('path')) {
      const original = dataOf(path);
      if (moving.has(path) || isPreviewed(path)) continue;
      if (!ARROW_DATA.test(original)) continue;
      const shape = parseShape(original);
      const parts = arrowParts(shape);
      const ends = parts && attachedEnds(parts, widthOf(path), targets);
      if (!parts || !ends) continue;
      followers.push({
        path,
        parts,
        ends,
        attachments: partly ? findAttachments(parts, ends, seen) : undefined,
        start: formatShape(shape),
        original,
      });
    }
    return followers;
  }

  /**
   * @param path - a drawn path
   * @returns its shape, parsed once for each data it has
   */
  private shapeOf(path: SVGPathElement): Shape {
    const d = dataOf(path);
    const cached = this.shapes.get(path);
    if (cached?.d === d) return cached.shape;
    const shape = parseShape(d);
    this.shapes.set(path, { d, shape });
    return shape;
  }

  /**
   * Draws others' edits, as they are now, over the drawing:  each path they
   * change hidden (made transparent, and out of reach, as `canHit` says,
   * but still exported as stored), and drawn in the edit layer as they
   * change it.  A transform maps each path's data as it's drawn here;
   * an Alt-drag's copies are drawn by their new IDs, their originals left be.
   * A path only some of whose points move is reshaped (see `reshape`).
   * The arrows that follow a transform's paths are drawn as they follow
   * (see `followArrow` and `followReshape`), from their data as it's drawn
   * here, unless they're among its paths, or are no longer arrows
   * (see `arrowParts`).  An erase is replayed over the drawn paths
   * (see `replayErase`), so it cuts what it cuts for its sender.  A path
   * drawn as stored since (see `EditPreview.landed`), or one this tab's
   * gesture is changing (see `ownPaths`), shows as it is here; a copy already
   * drawn isn't drawn again.  Where two edits change one path,
   * the later shows.
   *
   * Nothing here is state:  it's redrawn from `@edits` and the drawing
   * whenever either changes.
   */
  private renderEdits(): void {
    const edits = this.lastEdits;
    const layer = this.editLayer;
    const svg = this.svg;
    if (!layer || !svg) return;
    const drawn = this.drawnPaths();
    const own = this.ownPaths();
    const shown = new Map<string, Path>();
    const hidden = new Set<SVGPathElement>();
    const keys = new Set<number>();
    for (const edit of edits) {
      keys.add(edit.key);
      const { landed } = edit;
      if (edit.kind === 'transform') {
        const { copies, follows, ids, matrix, reshapes } = edit;
        ids.forEach((id, index) => {
          const path = drawn.get(id);
          if (!path || own.has(path)) return;
          const copy = copies[index];
          const previewId = copy ?? id;
          if (landed.has(previewId) || (copy && drawn.has(copy))) return;
          const d = formatShape(mapNodes(this.shapeOf(path), matrix));
          shown.set(previewId, { ...pathWith(path, d), id: previewId });
          if (!copy) hidden.add(path);
        });
        for (const { id, ...points } of reshapes) {
          const path = drawn.get(id);
          if (!path || own.has(path) || landed.has(id)) continue;
          const shape = this.shapeOf(path);
          const item = { shape, edit: points, original: dataOf(path) };
          shown.set(id, pathWith(path, movedData(item, matrix)));
          hidden.add(path);
        }
        const changing = new Set([...ids, ...reshapes.map(({ id }) => id)]);
        const targets = this.reshapedPaths(edit, drawn);
        for (const { id, ends } of follows) {
          const path = drawn.get(id);
          if (!path || own.has(path) || landed.has(id) || changing.has(id)) {
            continue;
          }
          const parts = arrowParts(this.shapeOf(path));
          if (!parts) continue;
          const shape =
            targets.length > 0
              ? followReshape(
                  parts,
                  findAttachments(parts, ends, targets),
                  (target) => movedShape(target, matrix),
                )
              : followArrow(parts, ends, matrix);
          shown.set(id, pathWith(path, formatShape(shape)));
          hidden.add(path);
        }
        continue;
      }
      for (const { path, shape } of this.replayErase(edit, drawn)) {
        const id = idOf(path);
        if (landed.has(id) || own.has(path)) continue;
        hidden.add(path);
        shown.delete(id);
        if (shape.length > 0) {
          shown.set(id, pathWith(path, formatShape(shape)));
        }
      }
    }
    for (const kept of [this.eraseReplays, this.reshaped]) {
      for (const key of kept.keys()) {
        if (!keys.has(key)) kept.delete(key);
      }
    }
    for (const path of drawn.values()) {
      if (hidden.has(path)) {
        path.setAttribute('data-previewed', '');
        path.setAttribute('opacity', '0');
      } else if (isPreviewed(path)) {
        path.removeAttribute('data-previewed');
        path.removeAttribute('opacity');
        path.removeAttribute('pointer-events');
      }
    }
    this.syncHittable();
    for (const [id, element] of this.editElements) {
      if (shown.has(id)) continue;
      element.remove();
      this.editElements.delete(id);
    }
    for (const [id, path] of shown) {
      let element = this.editElements.get(id);
      if (element) {
        element.setAttribute('d', path.d);
        element.setAttribute('class', path.strokeColor);
        element.setAttribute('stroke-width', String(path.strokeWidth));
      } else {
        element = createPath(path);
        // Not a drawn path, so nothing looking for those finds it.
        element.removeAttribute('data-id');
        element.dataset['edit'] = id;
        this.editElements.set(id, element);
      }
      // In order, as moving it to the end puts it on top.
      layer.append(element);
    }
  }

  /**
   * Where the arrows that follow a reshape go depends on the paths they're
   * attached to (see `findAttachments`), so those are kept as they were when
   * it first showed:  they're saved, and so drawn as they end up,
   * before the arrows are.
   *
   * @param edit - someone else's move
   * @param drawn - every drawn path, by ID
   * @returns the paths it moves, or none if it moves them all whole
   */
  private reshapedPaths(
    edit: Extract<EditPreview, { kind: 'transform' }>,
    drawn: Map<string, SVGPathElement>,
  ): ReshapedPath[] {
    const { key, ids, reshapes } = edit;
    if (reshapes.length === 0) return [];
    let paths = this.reshaped.get(key);
    if (!paths) {
      /**
       * @param id - a path's
       * @param points - which of its points move, if not all
       * @returns it, as it is now, if it's drawn
       */
      const asDrawn = (id: string, points?: PointsEdit): ReshapedPath[] => {
        const path = drawn.get(id);
        return path ? [{ shape: this.shapeOf(path), edit: points }] : [];
      };
      paths = [
        ...ids.flatMap((id) => asDrawn(id)),
        ...reshapes.flatMap(({ id, ...points }) => asDrawn(id, points)),
      ];
      this.reshaped.set(key, paths);
    }
    return paths;
  }

  /**
   * Sweeps someone else's eraser over the drawn paths, from where it last got
   * to, as their eraser does (see `sweepEraser`), at their scale.  A path new
   * since, or whose data has changed, is swept from the start.
   *
   * @param edit - their erase
   * @param drawn - every drawn path, by ID
   * @returns the paths it has erased, with what's left of each
   */
  private replayErase(
    edit: Extract<EditPreview, { kind: 'erase' }>,
    drawn: Map<string, SVGPathElement>,
  ): EraseItem[] {
    let replay = this.eraseReplays.get(edit.key);
    if (!replay) {
      replay = { swept: 0, items: new Map() };
      this.eraseReplays.set(edit.key, replay);
    }
    const { items } = replay;
    const { points, scale } = edit;
    const toScreen = { a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 };
    const spots = pointsOf(points);
    /**
     * Sweeps from one point to another, the first a spot.
     *
     * @param sweeping - the paths
     * @param start - the first point's index
     * @param end - past the last's
     */
    const sweep = (sweeping: EraseItem[], start: number, end: number) => {
      spots.slice(start, end).forEach((point, offset) => {
        const last = spots[start + offset - 1] ?? point;
        sweepEraser(sweeping, last, point, toScreen);
      });
    };
    const fresh: EraseItem[] = [];
    const current = new Set(drawn.values());
    for (const path of items.keys()) {
      if (!current.has(path)) items.delete(path);
    }
    for (const path of current) {
      const item = items.get(path);
      if (item?.original === dataOf(path)) continue;
      const replaced = eraseItem(path);
      items.set(path, replaced);
      fresh.push(replaced);
    }
    sweep(fresh, 0, replay.swept);
    const count = spots.length;
    sweep([...items.values()], replay.swept, count);
    replay.swept = count;
    return [...items.values()].filter(({ erased }) => erased);
  }

  /**
   * @returns every drawn path, by ID
   */
  private drawnPaths(): Map<string, SVGPathElement> {
    return new Map(
      [...this.drawing.querySelectorAll('path')].map((path) => [
        idOf(path),
        path,
      ]),
    );
  }

  /**
   * Reports nothing, as it isn't an edit made here.
   *
   * @param path - what to draw
   * @param drawn - every drawn path, by ID (see `drawnPaths`)
   * @returns its element:  the one drawn, updated, or a new one on top
   */
  private draw(path: Path, drawn: Map<string, SVGPathElement>): SVGPathElement {
    const element = drawn.get(path.id);
    if (!element) {
      const created = createPath(path);
      this.drawing.append(created);
      return created;
    }
    element.setAttribute('d', path.d);
    element.setAttribute('class', path.strokeColor);
    element.setAttribute('stroke-width', String(path.strokeWidth));
    setGroups(element, path.groupIds);
    return element;
  }

  /**
   * After a change made elsewhere:  drops selected paths no longer drawn,
   * redraws the overlay for those whose data or color changed, and shows
   * their style in the selects.  Reads `previous`, not the tracked selection
   * (see there).
   */
  private refreshSelection(): void {
    const before = this.previous;
    const after = before
      .filter(({ path }) => path.isConnected)
      .flatMap(reselect);
    const same =
      after.length === before.length &&
      after.every(
        ({ d, color }, index) =>
          d === before[index]?.d && color === before[index]?.color,
      );
    if (!same) this.selections = after;
    this.showStyleOf(after);
  }

  /**
   * @param path - a drawn path
   * @param target - what it should draw
   * @returns what had to change
   */
  private restyle(path: SVGPathElement, target: Path): PathChanges {
    const changes: PathChanges = {};
    if (path.getAttribute('class') !== target.strokeColor) {
      path.setAttribute('class', target.strokeColor);
      changes.strokeColor = target.strokeColor;
    }
    if (path.getAttribute('stroke-width') !== String(target.strokeWidth)) {
      path.setAttribute('stroke-width', String(target.strokeWidth));
      changes.strokeWidth = target.strokeWidth;
    }
    if (dataOf(path) !== target.d) {
      path.setAttribute('d', target.d);
      changes.d = target.d;
    }
    const groupIds = target.groupIds ?? [];
    if (groupsOf(path).join(' ') !== groupIds.join(' ')) {
      setGroups(path, groupIds);
      changes.groupIds = groupIds;
    }
    return changes;
  }

  /**
   * Undoes or redoes on the history shortcuts, unless focus is in text,
   * which has its own undo.  With nothing to undo or redo, the browser's
   * default is left alone, as ProseMirror does.
   *
   * @param event - a `keydown` anywhere in the document
   */
  private onHistoryKey = (event: KeyboardEvent): void => {
    const command = historyCommand(event);
    if (!command || editsText(event.target)) return;
    if (command === 'undo' ? this.cannotUndo : this.cannotRedo) return;
    event.preventDefault();
    this[command]();
  };

  /**
   * Duplicates, selects all, groups or ungroups on the editing shortcuts
   * (see `editCommand`), wherever focus is, as undo does, unless it's in text,
   * which has its own select all.
   *
   * Select all is always default-prevented there, as the page's own would
   * only highlight the toolbar.  Duplicate is only with a selection, so with
   * none the browser's bookmark shortcut still works, as undo with nothing to
   * undo leaves the browser's.  Mid-drag both do nothing (see `duplicate`
   * and `selectAll`).  Group and ungroup are only when they'd act,
   * so otherwise the browser's own (⌘G finds the next match) still works;
   * mid-drag they're left to it too.
   *
   * @param event - a `keydown` anywhere in the document
   */
  private onEditKey = (event: KeyboardEvent): void => {
    const command = editCommand(event);
    if (!command || editsText(event.target)) return;
    if (command === 'duplicate' && this.nothingSelected) return;
    if (command === 'group' && (this.gesture || !this.canGroup)) return;
    if (command === 'ungroup' && (this.gesture || !this.canUngroup)) return;
    event.preventDefault();
    this[command]();
  };

  /**
   * Shows the paths' shared color and size in the selects, so picking another
   * restyles them all.  Where they differ, the selects stay as they were,
   * as no one value describes them.
   *
   * @param selections - the newly selected paths
   */
  private showStyleOf(selections: readonly Selection[]): void {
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

  /**
   * In order:  the box's handles and rotate zones (see `boxHitAt`), even over
   * a path, as they're only there to be pressed; then a path; then empty
   * canvas, which starts a marquee (see `startMarquee`).
   *
   * @param event - the `pointerdown`
   * @param svg - the drawing
   */
  private startSelect(event: PointerEvent, svg: SVGSVGElement): void {
    const hit = this.boxHitAt(event);
    if (hit) {
      this.startTransform(event, hit);
      return;
    }
    const path = this.pathAt(event, svg);
    if (path) {
      this.grab(event, svg, path);
    } else {
      this.startMarquee(event, svg);
    }
  }

  /**
   * A box too small on screen (see `isSmallBox`) yields to its own paths,
   * so pressing one moves it, rather than scaling it by handles that cover it.
   *
   * @param at - the pointer, and what it's over
   * @param at.clientX - its screen x
   * @param at.clientY - its screen y
   * @param at.target - what it's over
   * @returns the hit, or `undefined`
   */
  private boxHitAt({ clientX, clientY, target }: Hover): BoxHit | undefined {
    const box = this.box;
    if (!box) return undefined;
    const matrix = screenMatrix(this.drawing);
    const pxPerUnit = matrix.a;
    if (
      isSmallBox(box, pxPerUnit) &&
      this.selections.some(({ path }) => path === target)
    ) {
      return undefined;
    }
    return hitBox(
      box,
      toDrawing({ clientX, clientY }, matrix.inverse()),
      pxPerUnit,
    );
  }

  /**
   * Changes nothing until the press becomes a drag, so a click there
   * does nothing.  Shift is read on each move (see `scaleTo` and `rotateTo`).
   *
   * @param event - the `pointerdown`
   * @param hit - what the press does, at which corner
   */
  private startTransform(event: PointerEvent, hit: BoxHit): void {
    const box = this.box;
    assert('A transform starts from the bounding box', box);
    const { clientX, clientY } = event;
    const base = {
      press: pressAt(event),
      box,
      corner: hit.corner,
      from: toDrawing(event, screenMatrix(this.drawing).inverse()),
      items: transformItems(this.selections),
      last: { clientX, clientY },
    };
    this.gesture =
      hit.kind === 'scale'
        ? { ...base, tool: 'scale' }
        : { ...base, tool: 'rotate', theta: 0 };
    this.dragCursor = { kind: hit.kind, angle: cursorAngle(box, hit.corner) };
  }

  /**
   * The cursor follows the corner's diagonal, which a free scale changes and
   * a mirror flips.
   *
   * @param gesture - the scale
   * @param at - the pointer
   * @param free - whether the sides scale independently (Shift)
   */
  private scaleTo(gesture: ScaleDrag, at: ScreenPoint, free: boolean): void {
    const { box, corner, from, items } = gesture;
    const screen = screenMatrix(this.drawing);
    const point = toDrawing(at, screen.inverse());
    const { kx, ky } = scaleFactors(
      box,
      corner,
      { x: point.x - from.x, y: point.y - from.y },
      free,
      MIN_SCALE_PX / screen.a,
    );
    gesture.last = { clientX: at.clientX, clientY: at.clientY };
    const matrix = scaleMatrix(box, corner, kx, ky);
    gesture.followers ??= this.findFollowers(items);
    this.selections = transform(items, matrix);
    follow(gesture.followers, matrix);
    this.reportTransform(gesture, matrix, gesture.followers);
    this.dragCursor = {
      kind: 'scale',
      angle: cursorAngle(box, corner, kx, ky),
    };
  }

  /**
   * About the box's center, the box turning too (see `boxAngle`).
   * `snap` rounds the turn to 45° steps from the start (see `snapAngle`).
   * On the center the pointer has no direction, so the turn holds.
   *
   * @param gesture - the rotate
   * @param at - the pointer
   * @param snap - whether to snap (Shift)
   */
  private rotateTo(gesture: RotateDrag, at: ScreenPoint, snap: boolean): void {
    const { box, corner, from, items } = gesture;
    const screen = screenMatrix(this.drawing);
    const point = toDrawing(at, screen.inverse());
    gesture.last = { clientX: at.clientX, clientY: at.clientY };
    gesture.theta =
      rotationBetween(box.center, from, point, ROTATE_CENTER_PX / screen.a) ??
      gesture.theta;
    const theta = snap ? snapAngle(gesture.theta) : gesture.theta;
    const matrix = rotationAbout(box.center, theta);
    gesture.followers ??= this.findFollowers(items);
    this.selections = transform(items, matrix);
    follow(gesture.followers, matrix);
    this.reportTransform(gesture, matrix, gesture.followers);
    this.boxAngle = normalizeAngle(box.angle + theta);
    this.dragCursor = {
      kind: 'rotate',
      angle: cursorAngle({ ...box, angle: box.angle + theta }, corner),
    };
  }

  /**
   * So pressing or releasing Shift mid-drag shows at once,
   * without a pointer move.
   *
   * @param event - the Shift key's `keydown` or `keyup`
   */
  private reapplyShift(event: KeyboardEvent): void {
    const gesture = this.gesture;
    if (event.key !== 'Shift') return;
    if (gesture?.tool !== 'scale' && gesture?.tool !== 'rotate') return;
    if (!gesture.press.dragging) return;
    if (gesture.tool === 'scale') {
      this.scaleTo(gesture, gesture.last, event.shiftKey);
    } else {
      this.rotateTo(gesture, gesture.last, event.shiftKey);
    }
  }

  /**
   * Grabbing a selected path drags the whole selection; another is selected
   * alone first, with the rest of its item (see `wholeItems`).  Shift adds it
   * instead, so a Shift-drag adds and moves in one go.  If it's selected,
   * Shift removes it, with its item, and the drag does nothing, as moving
   * what's left would surprise.  After a Shift, the selects show the whole
   * selection's style, as that's what they'd restyle.
   *
   * @param event - the `pointerdown`
   * @param svg - the drawing
   * @param path - the path grabbed
   */
  private grab(
    event: PointerEvent,
    svg: SVGSVGElement,
    path: SVGPathElement,
  ): void {
    const shift = event.shiftKey;
    const selected = this.selections.some((other) => other.path === path);
    const item = new Set(this.wholeItems([path]));
    const others = this.selections.filter((other) => !item.has(other.path));
    if (shift && selected) {
      this.selections = others;
      this.showStyleOf(this.selections);
      return;
    }
    const grabbed = [...item].map(selectPath);
    if (!selected) {
      this.selections = shift ? [...others, ...grabbed] : grabbed;
    }
    this.showStyleOf(shift ? this.selections : grabbed);
    this.startMove(event, svg, transformItems(this.selections), event.altKey);
  }

  /**
   * @param event - the `pointerdown`
   * @param svg - the drawing
   * @param items - what it moves
   * @param copy - whether it moves copies instead (see `MoveDrag`)
   */
  private startMove(
    event: PointerEvent,
    svg: SVGSVGElement,
    items: TransformItem[],
    copy: boolean,
  ): void {
    const inverse = screenMatrix(svg).inverse();
    this.gesture = {
      tool: 'move',
      press: pressAt(event),
      origin: toDrawing(event, inverse),
      inverse,
      items,
      copy,
    };
  }

  /**
   * Direct selection's press, in order:  a handle that shows (see `handles`);
   * a point of any path, a selected one's first, both within `POINT_REACH_PX`;
   * the line between two points, which takes both, or where it's nearest one,
   * as past an end, that one; then empty canvas, which starts a marquee over
   * points (see `startMarquee`).
   *
   * @param event - the `pointerdown`
   * @param svg - the drawing
   */
  private startDirect(event: PointerEvent, svg: SVGSVGElement): void {
    const screen = screenMatrix(svg);
    const at = toDrawing(event, screen.inverse());
    const reach = POINT_REACH_PX / screen.a;
    const { handles } = this;
    const dots = handles.map(({ point }) => point);
    const handle = handles[nearestPoint(dots, at, reach) ?? -1];
    if (handle) {
      const items = transformItems(this.selections, handle.side);
      this.startMove(event, svg, items, false);
      return;
    }
    const near = this.pointNear(at, reach);
    if (near) {
      this.grabPoints(event, svg, near.path, [near.anchor], true);
      return;
    }
    const path = this.pathAt(event, svg);
    if (!path) {
      this.startMarquee(event, svg);
      return;
    }
    const shape = this.shapeOf(path);
    const { spot } = spotOnShape(at, shape, MARQUEE_TOLERANCE_PX / screen.a);
    const ends =
      'anchor' in spot ? [spot.anchor] : segmentEnds(shape)[spot.segment];
    assert('A spot is on one of the segments', ends);
    this.grabPoints(event, svg, path, ends, false);
  }

  /**
   * @param at - where to look, in drawing coordinates
   * @param reach - how far, in drawing units
   * @returns the nearest point there of a selected path, or else of any other
   *          a click can hit (see `canHit`), and the topmost of any
   *          equally near
   */
  private pointNear(
    at: Point,
    reach: number,
  ): { path: SVGPathElement; anchor: number } | undefined {
    const selected = new Set(this.selections.map(({ path }) => path));
    const others = [...this.drawing.querySelectorAll('path')].filter(
      (path) => !selected.has(path) && this.canHit(path),
    );
    for (const paths of [[...selected], others]) {
      const points = paths.flatMap((path) =>
        allNodes(this.shapeOf(path)).map(({ point }, anchor) => ({
          ...point,
          path,
          anchor,
        })),
      );
      const found = points[nearestPoint(points, at, reach) ?? -1];
      if (found) return found;
    }
    return undefined;
  }

  /**
   * As `grab`, for direct selection:  grabbing selected points drags
   * the whole selection, and others are selected alone first, or added
   * with Shift.  Groups don't matter, only points that go together
   * (see `withGlued`).  Alt doesn't copy, as only paths are copied.
   *
   * @param event - the `pointerdown`
   * @param svg - the drawing
   * @param path - the path grabbed
   * @param anchors - which of its points
   * @param toggles - whether Shift takes them out if they're selected, as it
   *                  does a point, but not a line, which isn't one thing
   */
  private grabPoints(
    event: PointerEvent,
    svg: SVGSVGElement,
    path: SVGPathElement,
    anchors: readonly number[],
    toggles: boolean,
  ): void {
    const shift = event.shiftKey;
    const points = withGlued(this.shapeOf(path), anchors);
    const selected = isSelected(this.selections, path, points);
    if (shift && selected && toggles) {
      this.selections = removePoints(this.selections, path, points);
      this.showStyleOf(this.selections);
      return;
    }
    const grabbed: Selection[] = [{ ...selectPath(path), points }];
    if (!selected) {
      this.selections = shift ? addPoints(this.selections, grabbed) : grabbed;
    }
    this.showStyleOf(shift ? this.selections : grabbed);
    this.startMove(event, svg, transformItems(this.selections), false);
  }

  /**
   * For an Alt-drag (see `MoveDrag`), once it's a drag:  draws a copy of each
   * path it moves, with a new ID, in new groups (see `copyGroups`), on top,
   * bottom to top, and moves those instead, so the selection follows them.
   * Nothing is reported until the drag ends (see `endCopies`), as a stroke is
   * only once it's drawn.
   *
   * @param gesture - the move
   */
  private startCopies(gesture: MoveDrag): void {
    const items = [...gesture.items].sort((a, b) =>
      byDrawingOrder(a.path, b.path),
    );
    const drawing = this.drawing;
    gesture.originals = items.map(({ path }) => path);
    const copies = copyGroups(
      items.map(({ path }) => ({ ...pathOf(path), id: randomUuid() })),
    );
    gesture.items = items.map((item, index) => {
      const copied = copies[index];
      assert('Each path has a copy', copied);
      const copy = createPath(copied);
      drawing.append(copy);
      return { ...item, path: copy };
    });
    this.countPaths();
    // The copies are other paths, but the box frames them as it did
    // the originals, so it keeps its angle.
    const angle = this.boxAngle;
    this.selections = gesture.items.map(({ path }) => selectPath(path));
    this.boxAngle = angle;
  }

  /**
   * One edit:  the copies an Alt-drag moved, reported as created, where they
   * ended up, as `addCopies` reports a paste's.  If none moved, they'd only
   * hide what they copy, so they're taken off again, and the originals
   * selected, as the drag began.
   *
   * @param gesture - the move, with its copies made
   * @param originals - the paths they copy
   */
  private endCopies(gesture: MoveDrag, originals: SVGPathElement[]): void {
    const moved = movedItems(gesture.items).length > 0;
    this.args.onLiveEditEnd?.(!moved);
    if (!moved) {
      for (const { path } of gesture.items) path.remove();
      this.countPaths();
      this.selections = originals.map(selectPath);
      return;
    }
    const created = gesture.items.map(({ path }) => pathOf(path));
    for (const path of created) this.args.onCreate(path);
    this.record(
      created.map((path) => ({ id: path.id, before: null, after: path })),
    );
  }

  /**
   * Without Shift it clears the selection first, so a click on empty
   * canvas deselects.  With Shift the selection becomes the base it only adds
   * to, so a Shift-click there leaves it be:  marquees reach paths too many
   * or too small to Shift-click, and mustn't undo the clicks they add to.
   *
   * The select tool's skips base paths, which stay selected anyway;
   * direct selection's doesn't, as they may have points left to add.
   *
   * @param event - the `pointerdown`
   * @param svg - the drawing
   */
  private startMarquee(event: PointerEvent, svg: SVGSVGElement): void {
    const base = event.shiftKey ? this.selections : [];
    this.selections = base;
    const skipped = new Set(
      this.tool === 'direct' ? [] : base.map(({ path }) => path),
    );
    // Nothing is measured yet (see `MarqueeCandidate`).
    const candidates = [...svg.querySelectorAll('path')]
      .filter((path) => !skipped.has(path))
      .map((path) => ({ selection: selectPath(path), item: itemOfPath(path) }));
    // Others' edits are checked as it moves, as they come and go meanwhile.
    this.gesture = {
      tool: 'marquee',
      press: pressAt(event),
      origin: toDrawing(event, screenMatrix(svg).inverse()),
      candidates,
      base,
    };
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
      if (this.nothingSelected) return;
      event.preventDefault();
      if (!this.gesture) this.nudge(by);
      return;
    }
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (this.nothingSelected) return;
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
   * Only a bounding box changes the cursor, so without one the hover is just
   * cleared, not tracked on every move.  The eraser's outline follows
   * the pointer.
   *
   * @param event - a `pointermove` between drags
   */
  @action
  onHover(event: PointerEvent): void {
    const { clientX, clientY, target } = event;
    if (this.tool === 'eraser') this.showEraser(event);
    if (this.box) this.hover = { clientX, clientY, target };
    else if (this.hover) this.hover = null;
  }

  /**
   * Hides the eraser's outline, as the pointer has gone, and says so.
   */
  @action
  onPointerLeave(): void {
    this.eraser = null;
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
    // A pinch reports the point under its fingers instead (see `zoomTo`).
    if (!onCursor || !this.svg || this.pinch?.source === 'touch') return;
    onCursor(toDrawing(event, screenMatrix(this.svg).inverse()));
  }

  /**
   * @param at - the pointer
   */
  private showEraser(at: ScreenPoint): void {
    const screen = screenMatrix(this.drawing);
    this.eraser = {
      ...toDrawing(at, screen.inverse()),
      r: ERASER_RADIUS_PX / screen.a,
    };
  }

  /**
   * Takes every drawn path, bottom to top, with its shape and bounds,
   * then erases under the press, so a click rubs out a spot.
   * Unlike a marquee's (see `MarqueeCandidate`), they're found at once,
   * as the press itself tests them all, but from their data,
   * measuring nothing in the DOM.  Unlike the select tool, it leaves focus be,
   * as the marker does:  Escape works wherever focus is (see `toolKeys`),
   * and it has no selection for the canvas's keys.
   *
   * @param event - the `pointerdown`
   * @param svg - the drawing
   */
  private startErase(event: PointerEvent, svg: SVGSVGElement): void {
    const gesture: EraseDrag = {
      tool: 'eraser',
      last: toDrawing(event, screenMatrix(svg).inverse()),
      // Not those hidden for others' edits, which it can't be seen to touch.
      items: [...svg.querySelectorAll('path')]
        .filter((path) => !isPreviewed(path))
        .map(eraseItem),
    };
    this.gesture = gesture;
    this.eraseTo(gesture, event);
  }

  /**
   * Sweeps the eraser from the pointer's last position to this one:
   * a capsule of radius `ERASER_RADIUS_PX` on screen, reaching each path's
   * ink, not just its centerline, by half its stroke (see `eraseShape`).
   * Each path it changes is redrawn at once, as a move redraws what it moves;
   * one erased whole is left without data, drawing nothing, until the drag
   * ends (see `endErase`).
   *
   * A move costs as much as the ink near it:  a path whose bounds, with its
   * ink, miss the sweep's is skipped, and so is each segment out of reach of
   * a path that isn't (see `erasedSpans`).  Both are a pixel wider than they
   * need be, so rounding can't skip a hit.  A path is left as it was where
   * erasing would leave it out of the API's range (see `isPathData`), as data
   * too long to store, so what's shown is what's saved.
   *
   * @param gesture - the erase
   * @param at - the pointer
   */
  private eraseTo(gesture: EraseDrag, at: ScreenPoint): void {
    const screen = screenMatrix(this.drawing);
    // Plain, as a `DOMMatrix` is read through the DOM.
    const { a, b, c, d, e, f } = screen;
    const toScreen = { a, b, c, d, e, f };
    const point = toDrawing(at, screen.inverse());
    const changed = sweepEraser(gesture.items, gesture.last, point, toScreen, {
      x: at.clientX,
      y: at.clientY,
    });
    gesture.last = point;
    for (const { item, data } of changed) item.path.setAttribute('d', data);
    // The sweep itself, so the others can replay it (see `renderEdits`).
    this.args.onLiveErase?.(point, screen.a);
  }

  /**
   * One edit, if anything was erased:  each path erased in part reported with
   * its new data, and each erased whole deleted, so undo puts it back on top,
   * as it does a deleted path.
   *
   * @param gesture - the erase
   */
  private endErase(gesture: EraseDrag): void {
    this.args.onLiveEditEnd?.(!gesture.items.some(({ erased }) => erased));
    const changes = gesture.items
      .filter(({ erased }) => erased)
      .map(({ path, original, shape }): PathChange => {
        const before = pathWith(path, original);
        if (shape.length === 0) {
          path.remove();
          this.args.onDelete(before.id);
          return { id: before.id, before, after: null };
        }
        const after = pathOf(path);
        this.args.onUpdate(after.id, { d: after.d });
        return { id: after.id, before, after };
      });
    this.countPaths();
    this.record(changes);
  }

  /**
   * A marker stroke shows as a dot until it moves, and an erase rubs out
   * a spot (see `startErase`).  The select tool focuses the canvas, so Delete
   * and Backspace work, without scrolling to it:  `pointerDrag` prevents
   * the `pointerdown` default, which would have focused it (and lets
   * a Shift-click extend the page's text selection).  The pan tool pans,
   * and so does any tool with Space held (see `spaceHeld`) or with the middle
   * button, which leaves the tool and its selection be.
   *
   * @param event - the `pointerdown`, on the canvas
   */
  @action
  onDragStart(event: PointerEvent): void {
    this.dragging = true;
    this.args.onDragChange?.(true);
    // The drag's own cursor (see `dragCursor`) shows until it ends, not the
    // hover's.
    this.hover = null;
    const svg = this.drawing;
    const pans = this.tool === 'pan' || this.spaceHeld || event.button === 1;
    if (pans) {
      const inverse = screenMatrix(svg).inverse();
      this.gesture = {
        tool: 'pan',
        origin: toDrawing(event, inverse),
        start: this.viewBox,
        inverse,
      };
      this.isPanning = true;
    } else if (this.tool === 'marker') {
      const point = toDrawing(event, screenMatrix(svg).inverse());
      const drawn: Path = {
        id: randomUuid(),
        strokeColor: this.color,
        strokeWidth: this.size,
        d: formatPath([
          { type: 'M', values: [point.x, point.y] },
          { type: 'L', values: [point.x, point.y] },
        ]),
      };
      const path = createPath(drawn);
      svg.append(path);
      this.gesture = { tool: 'marker', path, drawn, points: [point] };
      this.args.onLiveStroke?.(liveStroke(drawn), point);
    } else if (this.tool === 'eraser') {
      this.startErase(event, svg);
    } else {
      const canvas = event.currentTarget;
      assert('The drag is on the canvas', canvas instanceof HTMLElement);
      canvas.focus({ preventScroll: true });
      if (this.tool === 'direct') this.startDirect(event, svg);
      else this.startSelect(event, svg);
    }
    // Others' edits of its paths give way to it.
    this.renderEdits();
  }

  /**
   * Moves keep the grabbed point under the pointer, and so do pans,
   * mapping it by the view they started from.  A marquee selects live, on top
   * of its base (see `startMarquee`), so it's clear what letting go
   * leaves selected.  The select tool does nothing until the press becomes
   * a drag (see `isDragging`), so a click's drift neither moves anything nor
   * flashes a marquee.  Marker strokes are only smoothed when they end.
   *
   * @param event - the `pointermove`
   */
  @action
  onDragMove(event: PointerEvent): void {
    // Even once Escape has ended the erase, as the pointer is still there.
    if (this.tool === 'eraser') this.showEraser(event);
    const gesture = this.gesture;
    if (!gesture) return;
    if ('press' in gesture && !isDragging(gesture.press, event)) return;
    if (gesture.tool === 'marker') {
      const { drawn, path, points } = gesture;
      const point = toDrawing(event, screenMatrix(this.drawing).inverse());
      points.push(point);
      drawn.d += formatPath([{ type: 'L', values: [point.x, point.y] }]);
      path.setAttribute('d', drawn.d);
      this.args.onLiveStroke?.(liveStroke(drawn), point);
    } else if (gesture.tool === 'pan') {
      const { inverse, origin, start } = gesture;
      const point = toDrawing(event, inverse);
      this.viewBox = {
        ...start,
        x: start.x - (point.x - origin.x),
        y: start.y - (point.y - origin.y),
      };
    } else if (gesture.tool === 'move') {
      if (gesture.copy && !gesture.originals) this.startCopies(gesture);
      const { inverse, items, origin } = gesture;
      gesture.followers ??= gesture.copy ? [] : this.findFollowers(items);
      const point = toDrawing(event, inverse);
      const matrix = translation(point.x - origin.x, point.y - origin.y);
      this.selections = transform(items, matrix);
      follow(gesture.followers, matrix);
      this.reportTransform(gesture, matrix, gesture.followers);
    } else if (gesture.tool === 'scale') {
      this.scaleTo(gesture, event, event.shiftKey);
    } else if (gesture.tool === 'rotate') {
      this.rotateTo(gesture, event, event.shiftKey);
    } else if (gesture.tool === 'eraser') {
      this.eraseTo(gesture, event);
    } else {
      const { base, candidates, origin } = gesture;
      const matrix = screenMatrix(this.drawing);
      const point = toDrawing(event, matrix.inverse());
      const marquee = rectFromPoints(origin, point);
      const tolerance = MARQUEE_TOLERANCE_PX / matrix.a;
      this.marquee = marquee;
      const reachable = candidates.filter(
        ({ selection }) => !isPreviewed(selection.path),
      );
      if (this.tool === 'direct') {
        this.selections = addPoints(
          base,
          reachable.flatMap(({ selection }) =>
            this.pointsWithin(selection, marquee),
          ),
        );
        return;
      }
      // Whole items, as a click takes (see `wholeItems`).
      const touched = new Set(
        reachable
          .filter((candidate) => touchesMarquee(candidate, marquee, tolerance))
          .map(({ item }) => item),
      );
      this.selections = [
        ...base,
        ...reachable
          .filter(({ item }) => touched.has(item))
          .map(({ selection }) => selection),
      ];
    }
  }

  /**
   * @param selection - a path
   * @param marquee - in drawing coordinates
   * @returns it, with its points in the marquee selected, if there are any
   */
  private pointsWithin(selection: Selection, marquee: Rect): Selection[] {
    const shape = this.shapeOf(selection.path);
    const inside = allNodes(shape).flatMap(({ point }, index) =>
      rectContains(marquee, point) ? [index] : [],
    );
    if (inside.length === 0) return [];
    return [{ ...selection, points: withGlued(shape, inside) }];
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
    this.dragCursor = null;
    this.isPanning = false;
    this.hover = hover;
    if (!hover) this.eraser = null;
    this.args.onDragChange?.(false);
  }

  /**
   * Reports only real changes:  a smoothed marker stroke, an erase that
   * erased something, or a move, scale or rotate that moved something,
   * with the arrows that followed it, all one step of the history.
   * Clicks, marquees and pans only change the view.  However the drag ends,
   * even by choosing a tool or deleting, what it showed is kept.
   */
  private endGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    if (gesture.tool === 'marker') {
      this.endStroke(gesture);
    } else if (gesture.tool === 'eraser') {
      this.endErase(gesture);
    } else if (gesture.tool === 'marquee') {
      this.marquee = null;
      this.showStyleOf(this.selections);
    } else if (gesture.tool === 'move' && gesture.originals) {
      this.endCopies(gesture, gesture.originals);
    } else if (gesture.tool !== 'pan') {
      const moved = movedItems(gesture.items);
      // One taken off meanwhile, as by a change made elsewhere, isn't written.
      const followed = movedItems(gesture.followers ?? []).filter(
        ({ path }) => path.isConnected,
      );
      const changed = [...moved, ...followed];
      this.args.onLiveEditEnd?.(changed.length === 0);
      // A turn back to the start undoes the pointer's drift, too.
      if (gesture.tool === 'rotate' && moved.length === 0) {
        this.boxAngle = gesture.box.angle;
      }
      for (const { path } of changed) {
        this.args.onUpdate(idOf(path), { d: dataOf(path) });
      }
      this.record(
        changed
          .map(({ path, original }) => {
            const after = pathOf(path);
            return {
              path,
              change: {
                id: after.id,
                before: { ...after, d: original },
                after,
              },
            };
          })
          .sort((a, b) => byDrawingOrder(a.path, b.path))
          .map(({ change }) => change),
        {
          // A move keeps the box's angle.
          before: 'box' in gesture ? gesture.box.angle : this.boxAngle,
          after: this.boxAngle,
        },
        followed.map(({ path }) => idOf(path)),
      );
      // A closed path's last point, left on its first, is one with it now.
      if (this.tool === 'direct') {
        this.selections = reselectItems(gesture.items);
      }
    }
    // Others' edits of its paths show again.
    this.renderEdits();
  }

  /**
   * Smooths the stroke, and reports it.  A closed stroke that's clearly
   * an ellipse, a rectangle or a triangle (see `recognizeShape`) is replaced
   * with that shape, and an arrow drawn in one stroke (see `recognizeArrow`)
   * with its smoothed tail and a clean head; either is what's shown and saved.
   * It's still two steps of the history, the smoothed stroke and then
   * the shape or arrow, so one undo turns it back into the smoothed stroke,
   * with the same ID, color and width, and a second takes it away.  A head
   * drawn on its own at either end of the stroke just before joins it instead
   * (see `joinHead`).  Undo and redo report each step as any other
   * (see `replay`).  It's recognized on screen, as it's smoothed, so it works
   * alike at any zoom, and the result is mapped back into the drawing.
   *
   * @param gesture - the marker stroke
   */
  private endStroke(gesture: StrokeDrag): void {
    const { drawn, path, points } = gesture;
    const screen = screenMatrix(this.drawing);
    const scale = screen.a;
    const smoothed: Path = {
      ...drawn,
      d: formatPath(
        smoothPath(points, SIMPLIFY_TOLERANCE_PX / scale, 1 / scale),
      ),
    };
    const onScreen = points.map((point) => applyMatrix(screen, point));
    const shape = recognizeShape(onScreen);
    const arrow = shape
      ? undefined
      : recognizeArrow(onScreen, SIMPLIFY_TOLERANCE_PX);
    // A closed head bigger than a letter's loop is a triangle too, so one at
    // the stroke before's end is taken as a head first.
    if (
      !arrow &&
      shape?.kind !== 'ellipse' &&
      shape?.kind !== 'rectangle' &&
      this.joinHead(gesture, smoothed, onScreen, screen)
    ) {
      return;
    }
    const outline = shape ? outlineOf(shape) : arrow;
    const created = outline
      ? { ...drawn, d: formatShape(mapNodes(outline, screen.inverse())) }
      : smoothed;
    path.setAttribute('d', created.d);
    this.countPaths();
    this.args.onLiveStrokeEnd?.(created.id, false);
    this.args.onCreate(created);
    const { id } = created;
    this.record([{ id, before: null, after: smoothed }]);
    if (created !== smoothed) {
      this.record([{ id, before: smoothed, after: created }]);
    } else {
      const step = this.done.at(-1);
      assert('The stroke is recorded', step);
      this.strokeStep = { step, stroke: smoothed };
    }
  }

  /**
   * A path counts only while the last edit is the plain stroke that drew it,
   * still drawn as it was, so nothing since, here or elsewhere, changed it.
   *
   * @returns the stroke just before, as drawn now, if there's one
   */
  private lastStroke(): Path | undefined {
    const last = this.strokeStep;
    if (!last || last.step !== this.done.at(-1)) return undefined;
    const element = this.drawnPaths().get(last.stroke.id);
    if (!element || dataOf(element) !== last.stroke.d) return undefined;
    return pathOf(element);
  }

  /**
   * Joins a separate arrowhead to the stroke just before (see `lastStroke`),
   * if it's in the same color and width and fits either end of it
   * (see `attachHead`):  that stroke keeps its data, reversed if the head's
   * at its start, and gains a clean head, and the head's own stroke is
   * dropped, its live stroke ended cancelled, so others drop it too.
   * It's two steps of the history, as a shape is:  the head's smoothed stroke,
   * then the join, which changes the tail and takes the head away at once.
   * So one undo puts the tail back and the head's stroke with it,
   * and a second takes that away.
   *
   * @param gesture - the head's marker stroke
   * @param smoothed - the head's stroke, smoothed
   * @param onScreen - its points, on screen
   * @param screen - the drawing's screen matrix
   * @returns whether it joined
   */
  private joinHead(
    gesture: StrokeDrag,
    smoothed: Path,
    onScreen: Point[],
    screen: DOMMatrix,
  ): boolean {
    const tail = this.lastStroke();
    const { drawn } = gesture;
    if (
      !tail ||
      tail.strokeColor !== drawn.strokeColor ||
      tail.strokeWidth !== drawn.strokeWidth
    ) {
      return false;
    }
    const [line, ...more] = parseShape(tail.d);
    assert('A smoothed stroke is one line', line && more.length === 0);
    const [onScreenLine] = mapNodes([line], screen);
    const joined = onScreenLine && attachHead(onScreenLine, onScreen);
    if (!joined) return false;
    const after: Path = {
      ...tail,
      d: formatShape([
        joined.atStart ? reversed(line) : line,
        ...mapNodes([joined.head], screen.inverse()),
      ]),
    };
    gesture.path.remove();
    this.countPaths();
    this.args.onLiveStrokeEnd?.(drawn.id, true);
    this.drawnPaths().get(tail.id)?.setAttribute('d', after.d);
    this.args.onUpdate(tail.id, { d: after.d });
    this.refreshSelection();
    this.record([{ id: drawn.id, before: null, after: smoothed }]);
    this.record([
      { id: tail.id, before: tail, after },
      { id: drawn.id, before: smoothed, after: null },
    ]);
    return true;
  }

  <template>
    <div
      class="flex flex-col"
      ...attributes
      {{this.historyKeys}}
      {{this.toolKeys}}
      {{this.clipboard}}
    >
      <div
        role="toolbar"
        aria-label="Drawing tools"
        class="overflow-clip border-b border-default-200 p-3 @container"
      >
        {{! On a narrow screen the groups wrap.  Each starts with a divider
            and a padding, the first's and the export menu's clear.  The
            groups' row starts that far before the clipped toolbar's padding,
            so the group that starts each line hides its divider and lines up
            with the rest.  It ends a padding past the toolbar's, so the group
            that ends each line takes no more room than its controls, and
            the export menu ends at the toolbar's padding. }}
        <div
          class="-ms-[calc(--spacing(3)+1px)] -me-3 flex flex-wrap items-center gap-y-3"
        >
          {{! Narrower on a phone, so all five fit beside the color and size. }}
          <div
            class="flex gap-0.5 border-s border-transparent px-3 @md:gap-1.5"
          >
            {{#each TOOLS as |tool|}}
              <button
                type="button"
                aria-label={{tool.label}}
                title={{toolTitle tool}}
                aria-keyshortcuts={{tool.key}}
                aria-pressed={{pressed tool.id this.tool}}
                class="flex h-12 w-10 cursor-pointer items-center justify-center rounded-md text-default-500 transition-colors hover:bg-default-100 hover:text-primary-600 active:bg-primary-50 active:text-primary-700 aria-pressed:bg-primary-50 aria-pressed:text-primary-700 @md:w-12"
                {{on "click" (fn this.selectTool tool.id)}}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill={{if tool.solid "currentColor" "none"}}
                  stroke={{if tool.solid "none" "currentColor"}}
                  stroke-width="1.5"
                  aria-hidden="true"
                  class="h-7.5 w-7.5"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d={{tool.iconPath}}
                  />
                </svg>
              </button>
            {{/each}}
          </div>

          <div class="flex gap-1.5 border-s border-default-200 px-3">
            {{! A customizable select's button only shows the chosen option; it
              isn't a second control. }}
            {{! template-lint-disable no-nested-interactive }}
            <select
              class="drawing-select"
              aria-label="Color"
              title="Color"
              {{on "change" this.onColorChange}}
              {{chooseValue this.color}}
            >
              <button type="button"><selectedcontent></selectedcontent></button>
              {{#each COLORS as |color|}}
                <option value={{color.stroke}}>
                  <span class="block size-6 rounded-sm {{color.swatch}}"></span>
                  <span class="sr-only">{{color.label}}</span>
                </option>
              {{/each}}
            </select>

            <select
              class="drawing-select"
              aria-label="Size"
              title="Size"
              {{on "change" this.onSizeChange}}
              {{chooseValue this.size}}
            >
              <button type="button"><selectedcontent></selectedcontent></button>
              {{#each SIZES as |size|}}
                <option value={{size.width}}>
                  <span class="flex size-6 items-center justify-center">
                    <span
                      class="block rounded-full bg-current {{size.dot}}"
                    ></span>
                  </span>
                  <span class="sr-only">{{size.label}}</span>
                </option>
              {{/each}}
            </select>
          </div>

          <div class="flex gap-1.5 border-s border-default-200 px-3">
            <button
              type="button"
              aria-label={{this.deleteLabel}}
              title={{this.deleteLabel}}
              disabled={{this.nothingSelected}}
              class="flex h-12 w-12 cursor-pointer items-center justify-center rounded-md text-default-500 transition-colors hover:bg-default-100 hover:text-danger-600 active:bg-danger-50 active:text-danger-700 disabled:cursor-default disabled:bg-transparent disabled:text-default-300"
              {{on "click" this.deleteSelection}}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                aria-hidden="true"
                class="h-7.5 w-7.5"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d={{DELETE_ICON_PATH}}
                />
              </svg>
            </button>
          </div>

          <div class="flex gap-1.5 border-s border-default-200 px-3">
            <button
              type="button"
              aria-label="Undo"
              title="Undo"
              aria-keyshortcuts={{UNDO_KEYS}}
              disabled={{this.cannotUndo}}
              class="flex h-12 w-12 cursor-pointer items-center justify-center rounded-md text-default-500 transition-colors hover:bg-default-100 hover:text-primary-600 active:bg-primary-50 active:text-primary-700 disabled:cursor-default disabled:bg-transparent disabled:text-default-300"
              {{on "click" this.undo}}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                aria-hidden="true"
                class="h-7.5 w-7.5"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d={{UNDO_ICON_PATH}}
                />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Redo"
              title="Redo"
              aria-keyshortcuts={{REDO_KEYS}}
              disabled={{this.cannotRedo}}
              class="flex h-12 w-12 cursor-pointer items-center justify-center rounded-md text-default-500 transition-colors hover:bg-default-100 hover:text-primary-600 active:bg-primary-50 active:text-primary-700 disabled:cursor-default disabled:bg-transparent disabled:text-default-300"
              {{on "click" this.redo}}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                aria-hidden="true"
                class="h-7.5 w-7.5"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d={{REDO_ICON_PATH}}
                />
              </svg>
            </button>
          </div>

          {{! A button and a popover rather than a select, as choosing a format
            acts at once and leaves nothing chosen.  Each item closes the
            popover as it exports. }}
          {{! Apart, on the right, before the export menu. }}
          {{#if (has-block "toolbar")}}
            <div
              class="ml-auto flex items-center border-s border-transparent px-3"
            >
              {{yield to="toolbar"}}
            </div>
          {{/if}}
          {{#let (uniqueId) as |menuId|}}
            {{! No divider, as it's apart, on the right. }}
            <div
              class="{{unless (has-block 'toolbar') 'ml-auto'}}
                flex border-s border-transparent px-3"
            >
              <button
                type="button"
                class="drawing-menu-button"
                popovertarget={{menuId}}
                disabled={{this.cannotExport}}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  aria-hidden="true"
                  class="h-7.5 w-7.5"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d={{EXPORT_ICON_PATH}}
                  />
                </svg>
                Export
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  aria-hidden="true"
                  class="drawing-menu-chevron h-6 w-6"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d={{CHEVRON_ICON_PATH}}
                  />
                </svg>
              </button>
              <div id={{menuId}} popover class="drawing-menu">
                <button
                  type="button"
                  popovertarget={{menuId}}
                  popovertargetaction="hide"
                  disabled={{this.cannotExport}}
                  {{on "click" (fn this.exportAs "svg")}}
                >SVG</button>
                <button
                  type="button"
                  popovertarget={{menuId}}
                  popovertargetaction="hide"
                  disabled={{this.cannotExport}}
                  {{on "click" (fn this.exportAs "png")}}
                >PNG</button>
                <button
                  type="button"
                  popovertarget={{menuId}}
                  popovertargetaction="hide"
                  disabled={{this.cannotExport}}
                  {{on "click" (fn this.exportAs "jpeg")}}
                >JPEG</button>
              </div>
            </div>
          {{/let}}
        </div>
      </div>

      {{! touch-none keeps touch drags drawing, not scrolling, and two fingers
          zooming the board, not the page (see `onPinchStart`).  An application,
          as its gestures and keys follow no standard widget's, so screen
          readers pass keys such as Delete through to it. }}
      <div
        role="application"
        aria-label="Drawing canvas"
        tabindex="0"
        class="relative min-h-0 flex-1 touch-none select-none focus-visible:outline-0 focus-visible:outline-offset-2 focus-visible:outline-primary-500
          {{this.cursorClass}}"
        {{on "keydown" this.onKeyDown}}
        {{on "keyup" this.onKeyUp}}
        {{on "pointerleave" this.onPointerLeave}}
        {{on "pointermove" this.onPointerMove}}
        {{pointerDrag
          onStart=this.onDragStart
          onMove=this.onDragMove
          onEnd=this.onDragEnd
          onHover=this.onHover
          onPinchStart=this.onPinchStart
          onPinchMove=this.onPinchMove
          onPinchEnd=this.onPinchEnd
          middle=true
        }}
        {{this.zoomEvents}}
        {{cursor this.boxCursor}}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          data-drawing
          class="absolute inset-0 size-full text-foreground"
          viewBox={{this.viewBoxAttribute}}
          {{this.mount @paths}}
          {{this.ready @onReady}}
        ></svg>
        {{! Shares the drawing's box, viewBox and aspect handling, so it
            lines up. }}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          data-overlay
          class="pointer-events-none absolute inset-0 size-full"
          viewBox={{this.viewBoxAttribute}}
        >
          {{! Keyed, so moves and marquees, which replace the selection on every
              pointer move, update these in place. }}
          {{#each this.selections key="path" as |selection|}}
            <g data-selection fill="none" class={{overlayStroke selection}}>
              <path
                d={{selection.d}}
                data-outline
                stroke-width="1"
                vector-effect="non-scaling-stroke"
              />
              {{! Only for a lone point, so only in its path's group, under its
                  squares.  Dots, smaller than the squares, so they're never
                  mistaken for points. }}
              {{#each this.handles key="side" as |handle|}}
                <path
                  d={{handle.line}}
                  data-handle-line={{handle.side}}
                  class="stroke-primary-500"
                  stroke-width="1"
                  vector-effect="non-scaling-stroke"
                />
                <path
                  d={{handle.dot}}
                  data-handle={{handle.side}}
                  class="stroke-primary-500"
                  stroke-width="5"
                  stroke-linecap="round"
                  vector-effect="non-scaling-stroke"
                />
              {{/each}}
              {{! See `marker` for how these draw as fixed-size squares. }}
              {{#each (anchorMarkers selection) key="@index" as |anchor|}}
                {{#if (edgesPoints selection)}}
                  <path
                    d={{anchor.d}}
                    data-anchor-edge
                    class="stroke-background"
                    stroke-width="9"
                    stroke-linecap="square"
                    vector-effect="non-scaling-stroke"
                  />
                {{/if}}
                <path
                  d={{anchor.d}}
                  data-anchor={{if anchor.selected "selected" "unselected"}}
                  class={{if (edgesPoints selection) "stroke-primary-500"}}
                  stroke-width="7"
                  stroke-linecap="square"
                  vector-effect="non-scaling-stroke"
                />
                {{#unless anchor.selected}}
                  {{! Hollows it out, leaving a ring. }}
                  <path
                    d={{anchor.d}}
                    data-anchor-hollow
                    class="stroke-background"
                    stroke-width="5"
                    stroke-linecap="square"
                    vector-effect="non-scaling-stroke"
                  />
                {{/unless}}
              {{/each}}
            </g>
          {{/each}}
          {{! Like the marquee, but paths, as the box may be turned.  See
              `marker` for its handles. }}
          {{#if this.boxOverlay}}
            <g data-bounding-box class="stroke-primary-500">
              <path
                d={{this.boxOverlay.outline}}
                fill="none"
                stroke-width="1"
                stroke-dasharray="4 3"
                vector-effect="non-scaling-stroke"
              />
              {{#each this.boxOverlay.handles as |handle|}}
                <path
                  d={{handle}}
                  data-box-handle
                  stroke-width="7"
                  stroke-linecap="square"
                  vector-effect="non-scaling-stroke"
                />
              {{/each}}
            </g>
          {{/if}}
          {{! Its radius is in drawing units, scaled to be ERASER_RADIUS_PX
              on screen (see `showEraser`). }}
          {{#if this.eraserOutline}}
            <circle
              data-eraser
              cx={{this.eraserOutline.x}}
              cy={{this.eraserOutline.y}}
              r={{this.eraserOutline.r}}
              fill="none"
              class="stroke-primary-500"
              stroke-width="1"
              vector-effect="non-scaling-stroke"
            />
          {{/if}}
          {{#if this.marquee}}
            <g data-marquee class="stroke-primary-500">
              <rect
                fill="none"
                x={{this.marquee.x}}
                y={{this.marquee.y}}
                width={{this.marquee.width}}
                height={{this.marquee.height}}
                stroke-width="1"
                stroke-dasharray="4 3"
                vector-effect="non-scaling-stroke"
              />
              {{#each (corners this.marquee) as |corner|}}
                <path
                  d={{corner}}
                  stroke-width="7"
                  stroke-linecap="square"
                  vector-effect="non-scaling-stroke"
                />
              {{/each}}
            </g>
          {{/if}}
        </svg>
        {{! Others' pointers, strokes and edits, over everything, and apart from
            the drawing and overlay, so they're never selected, hit or
            exported.  Shares the drawing's box and viewBox, so it lines up. }}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          data-presence
          class="pointer-events-none absolute inset-0 size-full"
          viewBox={{this.viewBoxAttribute}}
          {{this.measure}}
        >
          {{! Others' edits, drawn imperatively (see `renderEdits`). }}
          <g data-edits {{this.showEdits @edits}}></g>
          {{#each @previews key="id" as |preview|}}
            <path
              d={{preview.d}}
              data-preview={{preview.id}}
              class={{preview.strokeColor}}
              stroke="currentColor"
              stroke-width={{preview.strokeWidth}}
              fill="none"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          {{/each}}
          {{! Drawn in screen pixels:  scaled by drawing units per pixel. }}
          {{#each @cursors key="id" as |cursor|}}
            <g
              data-cursor={{cursor.id}}
              transform={{cursorTransform cursor this.pixel}}
            >
              {{! A drop shadow:  the arrow again, nudged down and faint. }}
              <path
                d={{CURSOR_ARROW_PATH}}
                data-shadow
                transform={{CURSOR_SHADOW_TRANSFORM}}
                opacity="0.2"
                fill="black"
                stroke="black"
                stroke-width="2"
              />
              <path
                d={{CURSOR_ARROW_PATH}}
                data-arrow
                transform={{CURSOR_ARROW_TRANSFORM}}
                fill={{cursor.color}}
                stroke="white"
                stroke-width="2"
                stroke-linejoin="round"
                paint-order="stroke"
              />
              {{! Outlined in the background's color, so it reads on
                  either theme, over anything. }}
              <text
                x="15"
                y="32"
                fill={{cursor.color}}
                font-size="13"
                font-weight="600"
                paint-order="stroke"
                stroke-width="4"
                stroke-linejoin="round"
                class="stroke-background font-sans"
              >{{cursor.name}}</text>
            </g>
          {{/each}}
        </svg>
      </div>
    </div>
  </template>
}
