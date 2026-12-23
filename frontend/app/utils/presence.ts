import { tracked } from '@glimmer/tracking';
import {
  isStrokeColor,
  isStrokeWidth,
  type StrokeColor,
  type StrokeWidth,
} from 'whiteboard-frontend/utils/drawing';
import {
  pointsOf,
  type AffineMatrix,
} from 'whiteboard-frontend/utils/geometry';
import { isName, type Identity } from 'whiteboard-frontend/utils/identity';
import {
  formatPath,
  type HandleSide,
  type PathCommand,
  type Point,
} from 'whiteboard-frontend/utils/path-data';

/**
 * The version every message this app sends carries as `v`
 * (see `docs/api.md` §6).
 */
export const PRESENCE_VERSION = 1;

/**
 * Milliseconds between sends of the cursor, and of a live stroke's new points:
 * about 20 a second, each.
 */
export const SEND_INTERVAL = 50;

/**
 * Milliseconds between sweeps of others' cursors and live strokes.
 * Whatever hasn't changed since the last sweep is taken off, so it goes
 * between one and two of these after its last update.
 */
export const SWEEP_INTERVAL = 5000;

/**
 * The most points one `stroke` message carries, as the API takes.
 */
export const MAX_STROKE_POINTS = 128;

/**
 * The largest coordinate the API takes, as for path data.
 */
export const MAX_COORDINATE = 9_999_999.99;

/**
 * The most paths one `edit` message names, as the API takes.  A longer
 * selection is named in several, sent together.
 */
export const MAX_EDIT_PATHS = 40;

/**
 * The most points one `reshape` message names, as the API takes.  A path with
 * more moving is named in several, sent together.
 */
export const MAX_RESHAPE_POINTS = 512;

/**
 * The most `reshape` messages one live edit sends, well within
 * the API's burst.  Past it, the others see only the result, as it's saved.
 */
export const MAX_RESHAPES = 10;

/**
 * The most paths a live move, scale or rotate is shown for, with the arrows
 * that follow them:  ten `edit` or `follow` messages, well within
 * the API's burst.  Past it, the others see only the result, as it's saved.
 */
export const MAX_LIVE_EDIT_PATHS = 400;

/**
 * The range of an `erase` message's scale, as the API takes it.
 */
export const MIN_ERASE_SCALE = 0.001;

/**
 * See `MIN_ERASE_SCALE`.
 */
export const MAX_ERASE_SCALE = 1000;

/**
 * A path ID, as the API takes it.
 */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * A color, as the API takes it.
 */
const COLOR = /^#[0-9a-f]{6}$/;

/**
 * A live stroke's own fields, as the editor reports it (see `drawStroke`).
 */
export interface LiveStroke {
  id: string;
  strokeColor: StrokeColor;
  strokeWidth: StrokeWidth;
}

/**
 * Which of an arrow's ends follow:  its tail's start, its tip, or both.
 */
export type FollowEnds = 'start' | 'end' | 'both';

/**
 * Every `FollowEnds`, as the API takes them.
 */
const FOLLOW_ENDS: readonly unknown[] = ['start', 'end', 'both'];

/**
 * An arrow that follows a live move, scale or rotate's paths, though it isn't
 * one of them, by the ends attached to them (see `docs/api.md`
 * §6, *Sticky arrows*).
 */
export interface LiveFollow {
  id: string;
  ends: FollowEnds;
}

/**
 * A path only some of whose points a live move moves, by index (see `Shape`),
 * or one handle of a lone one.
 */
export interface LiveReshape {
  id: string;
  anchors: readonly number[];
  handle: HandleSide | null;
}

/**
 * The paths a live move, scale or rotate changes, as the editor reports them
 * (see `transformEdit`):  the same object for the whole gesture.  `ids` are
 * those it moves whole, and `reshapes` those it moves only points of.
 * `copies` are the new IDs of an Alt-drag's copies, one for each of `ids`,
 * or empty.  `follows` are the arrows that follow them, or none.
 */
export interface LiveEditPaths {
  ids: readonly string[];
  copies: readonly string[];
  reshapes: readonly LiveReshape[];
  follows: readonly LiveFollow[];
}

/**
 * Someone else's edit, as it happens (see `docs/api.md` §6):  paths moved,
 * scaled or rotated by one transform from what's stored, or copies of them so
 * moved, or only some of their points, with the arrows that follow them;
 * or an eraser's sweep, from its first point, with their screen pixels per
 * drawing unit, as its reach is on screen.  `key` tells edits apart for as
 * long as they show.  Paths in `landed` have been drawn as stored since,
 * so they're no longer previewed.
 */
export type EditPreview =
  | {
      kind: 'transform';
      key: number;
      ids: readonly string[];
      copies: readonly string[];
      reshapes: readonly LiveReshape[];
      follows: readonly LiveFollow[];
      matrix: AffineMatrix;
      landed: ReadonlySet<string>;
    }
  | {
      kind: 'erase';
      key: number;
      scale: number;
      points: readonly number[];
      landed: ReadonlySet<string>;
    };

/**
 * What this app sends on the changes socket, besides `v`
 * (see `docs/api.md` §6).
 */
export type ClientMessage =
  | ({ type: 'hello' } & Identity)
  | { type: 'cursor'; x: number; y: number }
  | { type: 'cursorGone' }
  | {
      type: 'stroke';
      pathId: string;
      strokeColor: StrokeColor;
      strokeWidth: StrokeWidth;
      points: number[];
    }
  | { type: 'strokeEnd'; pathId: string; cancelled: boolean }
  | { type: 'edit'; ids: string[]; copies: string[] }
  | {
      type: 'reshape';
      id: string;
      anchors: number[];
      handle: HandleSide | null;
    }
  | { type: 'follow'; ids: string[]; ends: FollowEnds[] }
  | { type: 'transform'; matrix: number[] }
  | { type: 'erase'; scale: number; points: number[] }
  | { type: 'editEnd'; cancelled: boolean };

/**
 * Someone else on the board, by the server's ID for their connection.
 */
export interface Peer extends Identity {
  id: string;
}

/**
 * What the server relays from the others on the board, stamped with who sent
 * it as `from`, and what it says of them itself (see `docs/api.md` §6).
 */
export type PeerMessage =
  | { type: 'welcome'; peers: Peer[] }
  | ({ type: 'hello'; from: string } & Identity)
  | { type: 'bye'; from: string }
  | { type: 'cursor'; from: string; x: number; y: number }
  | { type: 'cursorGone'; from: string }
  | {
      type: 'stroke';
      from: string;
      pathId: string;
      strokeColor: StrokeColor;
      strokeWidth: StrokeWidth;
      points: number[];
    }
  | { type: 'strokeEnd'; from: string; pathId: string; cancelled: boolean }
  | { type: 'edit'; from: string; ids: string[]; copies: string[] }
  | {
      type: 'reshape';
      from: string;
      id: string;
      anchors: number[];
      handle: HandleSide | null;
    }
  | { type: 'follow'; from: string; ids: string[]; ends: FollowEnds[] }
  | { type: 'transform'; from: string; matrix: AffineMatrix }
  | { type: 'erase'; from: string; scale: number; points: number[] }
  | { type: 'editEnd'; from: string; cancelled: boolean };

/**
 * Someone else's pointer, in drawing coordinates.
 */
export interface RemoteCursor extends Point {
  /**
   * Their connection's ID.
   */
  id: string;
  name: string;
  color: string;
}

/**
 * Someone else's stroke, as drawn so far:  its raw points, unsmoothed.
 */
export interface StrokePreview {
  /**
   * The path's ID, which its saved path will have.
   */
  id: string;
  strokeColor: StrokeColor;
  strokeWidth: StrokeWidth;
  d: string;
}

/**
 * Where a `Presence` gets its timers, which tests override.
 */
export interface PresencePlatform {
  startTimer(callback: () => void, delay: number): number;
  stopTimer(id: number | undefined): void;
}

/**
 * What a `Presence` works with.
 */
export interface PresenceOptions {
  /**
   * This browser's.
   */
  identity: Identity;
  /**
   * Sends a message, if the socket is open, never queuing it.
   */
  send: (message: ClientMessage) => boolean;
  /**
   * Whether a path is drawn, so a live stroke that comes after its saved
   * path is ignored.
   */
  isDrawn: (id: string) => boolean;
  /**
   * Where timers come from.
   */
  platform: PresencePlatform;
}

/**
 * A live stroke, as it's drawn here, not yet sent.
 */
interface Outgoing {
  stroke: LiveStroke;
  points: number[];
}

/**
 * A live stroke, as it's drawn elsewhere.
 */
interface Incoming {
  from: string;
  preview: StrokePreview;
}

/**
 * A live edit, as it's made here, not yet all sent.  `announced` says
 * the others were told of it, so its end is sent too.  A transform past
 * `MAX_LIVE_EDIT_PATHS`, or whose paths couldn't be named, is `skipped`.
 */
type OutgoingEdit =
  | {
      kind: 'transform';
      paths: LiveEditPaths;
      announced: boolean;
      skipped: boolean;
      sent?: AffineMatrix;
      pending?: AffineMatrix;
    }
  | { kind: 'erase'; scale: number; points: number[]; announced: boolean };

/**
 * A live edit, as it's made elsewhere.  A transform shows once its first
 * `transform` comes; until then, more `edit`s and `reshape`s add to its paths,
 * and `follow`s to the arrows that follow them.
 */
type IncomingEdit = {
  key: number;
  from: string;
  ended: boolean;
  landed: Set<string>;
} & (
  | {
      kind: 'transform';
      ids: string[];
      copies: string[];
      reshapes: LiveReshape[];
      follows: LiveFollow[];
      matrix?: AffineMatrix;
    }
  | { kind: 'erase'; scale: number; points: number[] }
);

/**
 * @param value - anything
 * @returns whether it's a coordinate the API takes
 */
function isCoordinate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= MAX_COORDINATE
  );
}

/**
 * @param value - anything
 * @returns whether it's a name and color, as the API takes them
 */
function isIdentityLike(value: Record<string, unknown>): boolean {
  return (
    isName(value['name']) &&
    typeof value['color'] === 'string' &&
    COLOR.test(value['color'])
  );
}

/**
 * @param value - anything
 * @returns whether it's a peer, as `welcome` lists them
 */
function isListedPeer(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const peer = value as Record<string, unknown>;
  return typeof peer['from'] === 'string' && isIdentityLike(peer);
}

/**
 * @param a - a point
 * @param b - another
 * @returns whether they're the same
 */
function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

/**
 * @param matrix - a transform
 * @returns it rounded:  its scale and turn to millionths, and its shift to
 *          hundredths, as path data is
 */
function roundMatrix(matrix: AffineMatrix): AffineMatrix {
  /**
   * @param value - a scale or turn
   * @returns it, rounded
   */
  const fine = (value: number) => Math.round(value * 1e6) / 1e6;
  const { a, b, c, d, e, f } = matrix;
  return {
    a: fine(a),
    b: fine(b),
    c: fine(c),
    d: fine(d),
    e: round(e),
    f: round(f),
  };
}

/**
 * @param a - a transform
 * @param b - another
 * @returns whether they're the same
 */
function sameMatrix(a: AffineMatrix, b: AffineMatrix): boolean {
  return (
    a.a === b.a &&
    a.b === b.b &&
    a.c === b.c &&
    a.d === b.d &&
    a.e === b.e &&
    a.f === b.f
  );
}

/**
 * @param value - anything
 * @param min - the fewest it may hold
 * @returns whether it's a list of `min` to `MAX_EDIT_PATHS` distinct path IDs
 */
function isIds(value: unknown, min: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= min &&
    value.length <= MAX_EDIT_PATHS &&
    value.every((id) => typeof id === 'string' && UUID.test(id)) &&
    new Set(value).size === value.length
  );
}

/**
 * @param value - anything
 * @returns whether it's a list of 1 to `MAX_RESHAPE_POINTS` points, by index
 */
function isAnchors(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_RESHAPE_POINTS &&
    value.every((index) => Number.isInteger(index) && index >= 0)
  );
}

/**
 * @param items - anything
 * @param size - the most each part holds
 * @returns them, in order, in parts
 */
function partsOf<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

/**
 * @param value - anything
 * @param length - how many it must hold
 * @returns whether it's a list of that many `FollowEnds`
 */
function isEnds(value: unknown, length: number): value is FollowEnds[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((ends) => FOLLOW_ENDS.includes(ends))
  );
}

/**
 * @param value - anything
 * @returns whether it's a list of points, as `[x1, y1, …]`,
 *          as the API takes it
 */
function isPoints(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= MAX_STROKE_POINTS * 2 &&
    value.length % 2 === 0 &&
    value.every(isCoordinate)
  );
}

/**
 * Points of one path named in several messages, one after another,
 * are one reshape.
 *
 * @param edit - someone else's move, scale or rotate, changed in place
 * @param message - more of its paths
 */
function nameMore(
  edit: Pick<
    Extract<IncomingEdit, { kind: 'transform' }>,
    'ids' | 'copies' | 'reshapes'
  >,
  message: Extract<PeerMessage, { type: 'edit' | 'reshape' }>,
): void {
  if (message.type === 'edit') {
    edit.ids.push(...message.ids);
    edit.copies.push(...message.copies);
    return;
  }
  const { id, anchors, handle } = message;
  const last = edit.reshapes.at(-1);
  if (last?.id === id) {
    edit.reshapes.pop();
    edit.reshapes.push({ ...last, anchors: [...last.anchors, ...anchors] });
  } else {
    edit.reshapes.push({ id, anchors, handle });
  }
}

/**
 * @param value - a coordinate
 * @returns it rounded to hundredths, as path data is
 */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * The server checks what it relays, but this checks again, so a server out of
 * step can't break the drawing.  Unknown types are ignored, so a later server
 * can add some.
 *
 * @param message - a parsed message with a `type`
 * @returns the peer message it is, if it's one
 */
export function parsePeerMessage(
  message: Record<string, unknown>,
): PeerMessage | undefined {
  const { type, from } = message;
  if (type === 'welcome') {
    const { peers } = message;
    if (!Array.isArray(peers) || !peers.every(isListedPeer)) return undefined;
    return {
      type,
      peers: (peers as { from: string; name: string; color: string }[]).map(
        ({ from: id, name, color }) => ({ id, name, color }),
      ),
    };
  }
  if (typeof from !== 'string') return undefined;
  if (type === 'hello') {
    if (!isIdentityLike(message)) return undefined;
    const { name, color } = message as unknown as Identity;
    return { type, from, name, color };
  }
  if (type === 'bye' || type === 'cursorGone') return { type, from };
  if (type === 'edit') {
    const { ids, copies } = message;
    return isIds(ids, 1) &&
      isIds(copies, 0) &&
      (copies.length === 0 || copies.length === ids.length)
      ? { type, from, ids, copies }
      : undefined;
  }
  if (type === 'reshape') {
    const { id, anchors, handle } = message;
    return typeof id === 'string' &&
      UUID.test(id) &&
      isAnchors(anchors) &&
      (handle === null || handle === 'in' || handle === 'out')
      ? { type, from, id, anchors, handle }
      : undefined;
  }
  if (type === 'follow') {
    const { ids, ends } = message;
    return isIds(ids, 1) && isEnds(ends, ids.length)
      ? { type, from, ids, ends }
      : undefined;
  }
  if (type === 'transform') {
    const { matrix } = message;
    if (!Array.isArray(matrix) || matrix.length !== 6) return undefined;
    if (!matrix.every(isCoordinate)) return undefined;
    const [a, b, c, d, e, f] = matrix;
    return { type, from, matrix: { a, b, c, d, e, f } as AffineMatrix };
  }
  if (type === 'erase') {
    const { scale, points } = message;
    return typeof scale === 'number' &&
      scale >= MIN_ERASE_SCALE &&
      scale <= MAX_ERASE_SCALE &&
      isPoints(points)
      ? { type, from, scale, points }
      : undefined;
  }
  if (type === 'editEnd') {
    const { cancelled } = message;
    return typeof cancelled === 'boolean'
      ? { type, from, cancelled }
      : undefined;
  }
  if (type === 'cursor') {
    const { x, y } = message;
    return isCoordinate(x) && isCoordinate(y)
      ? { type, from, x, y }
      : undefined;
  }
  const { pathId } = message;
  if (typeof pathId !== 'string') return undefined;
  if (type === 'stroke') {
    const { strokeColor, strokeWidth, points } = message;
    return isStrokeColor(strokeColor) &&
      isStrokeWidth(strokeWidth) &&
      isPoints(points)
      ? { type, from, pathId, strokeColor, strokeWidth, points }
      : undefined;
  }
  if (type === 'strokeEnd') {
    const { cancelled } = message;
    return typeof cancelled === 'boolean'
      ? { type, from, pathId, cancelled }
      : undefined;
  }
  return undefined;
}

/**
 * Who else is on a board, where their pointers are, and what they're drawing,
 * over its changes socket (see `docs/api.md` §6); and the same of this tab,
 * sent to them.  None of it is stored, so none of it is ever queued:
 * what can't be sent at once is dropped, and what's shown of the others is
 * cleared as the socket closes, until its next `welcome`.
 *
 * - **Sending.**  The cursor and a live stroke's new points are sent at once,
 *   then at most every `SEND_INTERVAL`, on one timer that runs only while
 *   there's something to send.  The cursor is sent only when it moves
 *   (to the hundredth), and `cursorGone` once it's gone:  off the canvas,
 *   or the tab hidden or blurred.  Before a stroke's end, its last points are
 *   sent, unless it's cancelled.
 * - **Showing.**  Others' cursors and live strokes are shown until they say
 *   they're gone or cancelled, or they leave, or a sweep finds them unchanged
 *   since the last (see `SWEEP_INTERVAL`), on one timer that runs only while
 *   there's something to sweep.  A finished stroke shows until its saved path
 *   is drawn (see `landed`), so there's no gap between them; anything more of
 *   it that comes after is ignored (see `isDrawn`).
 * - **Live edits.**  A move, scale or rotate here sends its paths' IDs once,
 *   in `edit`s, those it moves only points of in `reshape`s, and the arrows
 *   that follow them in `follow`s, then its transform, spaced out like
 *   the cursor, and only when it changes; an erase sends its sweep's new
 *   points, like a stroke's.  Others' edits are kept, as `edits`, the same
 *   way:  until cancelled, their sender leaves, or a sweep, and once finished,
 *   path by path until each is drawn as stored (see `landed`),
 *   whichever comes first.  How they're drawn is up to the editor.
 */
export class Presence {
  /**
   * This browser's.
   */
  readonly identity: Identity;

  /**
   * The others on the board, in the order they came.
   */
  @tracked peers: readonly Peer[] = [];

  /**
   * The others' pointers on the canvas.
   */
  @tracked cursors: readonly RemoteCursor[] = [];

  /**
   * The others' strokes, as they're drawn, in the order they started.
   */
  @tracked previews: readonly StrokePreview[] = [];

  /**
   * The others' edits, as they happen, in the order they started.
   */
  @tracked edits: readonly EditPreview[] = [];

  /**
   * See the constructor.
   */
  private options: PresenceOptions;

  /**
   * The others, by ID.
   */
  private peersById = new Map<string, Peer>();

  /**
   * Their cursors, by their IDs.
   */
  private cursorsById = new Map<string, RemoteCursor>();

  /**
   * Their strokes, by the paths' IDs.
   */
  private incoming = new Map<string, Incoming>();

  /**
   * The cursors, strokes and edits, as `cursor:`, `stroke:` or `edit:` and
   * an ID or key, that have changed since the last sweep.
   */
  private fresh = new Set<string>();

  /**
   * Set while there's something to sweep.
   */
  private sweepTimer?: number;

  /**
   * Where the others last saw the cursor:  `null` for nowhere.
   */
  private sentCursor: Point | null = null;

  /**
   * Where it's moved since, if it's to be sent.
   */
  private pendingCursor?: Point;

  /**
   * The live stroke being drawn here, with the points not yet sent.
   */
  private outgoing?: Outgoing;

  /**
   * The live stroke whose points have been sent, so its end is sent too.
   */
  private sentStroke?: string;

  /**
   * Set while sends are being spaced out.
   */
  private sendTimer?: number;

  /**
   * The live edit being made here.
   */
  private outEdit?: OutgoingEdit;

  /**
   * Others' edits, by key, in the order they started.
   */
  private incomingEdits = new Map<number, IncomingEdit>();

  /**
   * Each one's edit still in progress, by their ID.
   */
  private liveEdits = new Map<string, number>();

  /**
   * The last edit's key.
   */
  private lastEditKey = 0;

  /**
   * Listens for the tab's hiding and blurring at once.
   *
   * @param options - what it works with
   */
  constructor(options: PresenceOptions) {
    this.options = options;
    this.identity = options.identity;
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('blur', this.onBlur);
  }

  /**
   * @returns how many are on the board, counting this tab
   */
  get count(): number {
    return this.peers.length + 1;
  }

  /**
   * Sends where the pointer is, or that it's gone.
   *
   * @param point - in drawing coordinates, or `null` once it's gone
   */
  moveCursor = (point: Point | null): void => {
    if (!point) {
      this.pendingCursor = undefined;
      if (this.sentCursor && this.options.send({ type: 'cursorGone' })) {
        this.sentCursor = null;
      }
      return;
    }
    const { x, y } = point;
    if (!isCoordinate(x) || !isCoordinate(y)) return;
    const rounded = { x: round(x), y: round(y) };
    const { pendingCursor, sentCursor } = this;
    if (sentCursor && samePoint(sentCursor, rounded)) {
      // Back where it was sent.
      this.pendingCursor = undefined;
      return;
    }
    if (pendingCursor && samePoint(pendingCursor, rounded)) return;
    this.pendingCursor = rounded;
    this.sendSoon();
  };

  /**
   * Sends a stroke's new point, along with any others not yet sent.
   * Starting another stroke first sends what's left of the last.
   *
   * @param stroke - the stroke
   * @param point - its new point, in drawing coordinates
   */
  drawStroke = (stroke: LiveStroke, point: Point): void => {
    const { x, y } = point;
    if (!isCoordinate(x) || !isCoordinate(y)) return;
    if (this.outgoing && this.outgoing.stroke.id !== stroke.id) {
      this.sendStroke();
    }
    this.outgoing ??= { stroke, points: [] };
    this.outgoing.points.push(round(x), round(y));
    // Full, so sent now:  one message can't take more.
    if (this.outgoing.points.length >= MAX_STROKE_POINTS * 2) {
      this.sendStroke();
    }
    this.sendSoon();
  };

  /**
   * Sends a stroke's end:  first its last points, if it's saved,
   * so the others' previews end where it does.
   *
   * @param id - the stroke's
   * @param cancelled - whether it's taken off, rather than saved
   */
  endStroke = (id: string, cancelled: boolean): void => {
    if (this.outgoing?.stroke.id === id) {
      if (cancelled) this.outgoing = undefined;
      else this.sendStroke();
    }
    if (this.sentStroke !== id) return;
    this.sentStroke = undefined;
    this.options.send({ type: 'strokeEnd', pathId: id, cancelled });
  };

  /**
   * Sends where a move, scale or rotate has taken its paths:
   * first, for a gesture it hasn't seen, which paths, and which arrows follow
   * them, at once (see `LiveEditPaths`); then the transform, spaced out with
   * the cursor.  A gesture with more than `MAX_LIVE_EDIT_PATHS` paths and
   * arrows, or whose paths and arrows can't all be sent, isn't shown at all.
   *
   * @param paths - the gesture's
   * @param matrix - from the paths' data as the gesture started
   */
  transformEdit = (paths: LiveEditPaths, matrix: AffineMatrix): void => {
    const current = this.outEdit;
    let edit: OutgoingEdit & { kind: 'transform' };
    if (current?.kind === 'transform' && current.paths === paths) {
      edit = current;
    } else {
      if (current) this.endEdit(true);
      edit = this.announce(paths);
      this.outEdit = edit;
    }
    if (edit.skipped) return;
    const rounded = roundMatrix(matrix);
    const { a, b, c, d, e, f } = rounded;
    if (![a, b, c, d, e, f].every(isCoordinate)) return;
    if (edit.sent && sameMatrix(edit.sent, rounded)) {
      // Back where it was sent.
      edit.pending = undefined;
      return;
    }
    if (edit.pending && sameMatrix(edit.pending, rounded)) return;
    edit.pending = rounded;
    this.sendSoon();
  };

  /**
   * Sends an erase's new point, along with any others not yet sent,
   * as `drawStroke` does a stroke's.
   *
   * @param point - where the eraser has swept to, in drawing coordinates
   * @param scale - screen pixels per drawing unit, here
   */
  eraseEdit = (point: Point, scale: number): void => {
    const { x, y } = point;
    if (!isCoordinate(x) || !isCoordinate(y)) return;
    if (!(scale >= MIN_ERASE_SCALE && scale <= MAX_ERASE_SCALE)) return;
    if (this.outEdit?.kind !== 'erase') {
      if (this.outEdit) this.endEdit(true);
      this.outEdit = { kind: 'erase', scale, points: [], announced: false };
    }
    const edit = this.outEdit;
    edit.points.push(round(x), round(y));
    if (edit.points.length >= MAX_STROKE_POINTS * 2) this.sendEdit();
    this.sendSoon();
  };

  /**
   * Sends the live edit's end:  first what's pending, if it's saved,
   * so the others' previews end where it does.  Nothing, if no edit is live,
   * or the others were never told of it.
   *
   * @param cancelled - whether it was taken back, rather than saved
   */
  endEdit = (cancelled: boolean): void => {
    const edit = this.outEdit;
    if (!edit) return;
    if (!cancelled) this.sendEdit();
    this.outEdit = undefined;
    if (edit.announced) this.options.send({ type: 'editEnd', cancelled });
  };

  /**
   * Shows what the server says of the others.
   *
   * @param message - from the server
   */
  receive(message: PeerMessage): void {
    if (message.type === 'welcome') {
      this.clear();
      for (const peer of message.peers) this.peersById.set(peer.id, peer);
      this.peers = [...this.peersById.values()];
      return;
    }
    const { from } = message;
    if (message.type === 'hello') {
      const { name, color } = message;
      this.peersById.set(from, { id: from, name, color });
      this.peers = [...this.peersById.values()];
      return;
    }
    const peer = this.peersById.get(from);
    // Only from those it has heard from, which the server sees to.
    if (!peer) return;
    if (message.type === 'bye') {
      this.peersById.delete(from);
      this.peers = [...this.peersById.values()];
      this.cursorsById.delete(from);
      for (const [id, { from: sender }] of this.incoming) {
        if (sender === from) this.incoming.delete(id);
      }
      for (const [key, edit] of this.incomingEdits) {
        if (edit.from === from) this.incomingEdits.delete(key);
      }
      this.liveEdits.delete(from);
      this.showCursors();
      this.showPreviews();
      this.showEdits();
    } else if (message.type === 'cursor') {
      const { name, color } = peer;
      const { x, y } = message;
      this.cursorsById.set(from, { id: from, name, color, x, y });
      this.touch(`cursor:${from}`);
      this.showCursors();
    } else if (message.type === 'cursorGone') {
      if (this.cursorsById.delete(from)) this.showCursors();
    } else if (message.type === 'stroke') {
      this.receiveStroke(message);
    } else if (
      message.type === 'edit' ||
      message.type === 'reshape' ||
      message.type === 'follow' ||
      message.type === 'transform' ||
      message.type === 'erase' ||
      message.type === 'editEnd'
    ) {
      this.receiveEdit(message);
    } else if (this.incoming.get(message.pathId)?.from === from) {
      // A saved stroke shows until its path is drawn (see `landed`).
      if (!message.cancelled) return;
      this.incoming.delete(message.pathId);
      this.showPreviews();
    }
  }

  /**
   * A path has been drawn as stored, so its live stroke, if any, is done with.
   * Called in the same go as it's drawn, so the stroke is never shown twice,
   * nor gone a moment.
   *
   * @param id - the path's
   */
  landed(id: string): void {
    if (this.incoming.delete(id)) this.showPreviews();
    let changed = false;
    for (const edit of this.incomingEdits.values()) {
      if (edit.landed.has(id)) continue;
      const involves =
        edit.kind === 'erase' ||
        edit.ids.includes(id) ||
        edit.copies.includes(id) ||
        edit.reshapes.some((reshape) => reshape.id === id) ||
        edit.follows.some((follow) => follow.id === id);
      if (!involves) continue;
      edit.landed.add(id);
      changed = true;
    }
    if (changed) this.showEdits();
  }

  /**
   * The socket closed:  the others are gone, as far as it knows,
   * until the next `welcome`, and what wasn't sent is dropped, as it's
   * never queued.  The cursor is sent afresh once it next moves.
   */
  reset(): void {
    this.clear();
    this.options.platform.stopTimer(this.sendTimer);
    this.sendTimer = undefined;
    this.pendingCursor = undefined;
    this.sentCursor = null;
    this.outgoing = undefined;
    this.sentStroke = undefined;
    this.outEdit = undefined;
  }

  /**
   * For good:  stops its timers and listeners.
   */
  close(): void {
    this.reset();
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('blur', this.onBlur);
  }

  /**
   * Forgets the others, and what they showed.
   */
  private clear(): void {
    this.options.platform.stopTimer(this.sweepTimer);
    this.sweepTimer = undefined;
    this.fresh.clear();
    this.peersById.clear();
    this.cursorsById.clear();
    this.incoming.clear();
    this.incomingEdits.clear();
    this.liveEdits.clear();
    this.peers = [];
    this.cursors = [];
    this.previews = [];
    this.edits = [];
  }

  /**
   * Names a transform's paths, then the arrows that follow them, all at once,
   * as `MAX_EDIT_PATHS` fit in each message, unless there are too
   * many to show.
   *
   * @param paths - the gesture's
   * @returns the outgoing edit
   */
  private announce(paths: LiveEditPaths): OutgoingEdit & { kind: 'transform' } {
    const { ids, copies, reshapes, follows } = paths;
    const edit = { kind: 'transform' as const, paths };
    const reshaped = reshapes.flatMap(({ id, anchors, handle }) =>
      partsOf(anchors, MAX_RESHAPE_POINTS).map((part) => ({
        type: 'reshape' as const,
        id,
        anchors: part,
        handle,
      })),
    );
    if (
      ids.length + reshapes.length === 0 ||
      ids.length + follows.length > MAX_LIVE_EDIT_PATHS ||
      reshaped.length > MAX_RESHAPES
    ) {
      return { ...edit, announced: false, skipped: true };
    }
    const copied = partsOf(copies, MAX_EDIT_PATHS);
    const messages: ClientMessage[] = [
      ...partsOf(ids, MAX_EDIT_PATHS).map((part, index) => ({
        type: 'edit' as const,
        ids: part,
        copies: copied[index] ?? [],
      })),
      ...reshaped,
      ...partsOf(follows, MAX_EDIT_PATHS).map((part) => ({
        type: 'follow' as const,
        ids: part.map(({ id }) => id),
        ends: part.map(({ ends }) => ends),
      })),
    ];
    let announced = false;
    for (const message of messages) {
      // Any part missing, and what the others are shown would be wrong.
      if (!this.options.send(message)) {
        return { ...edit, announced, skipped: true };
      }
      announced = true;
    }
    return { ...edit, announced, skipped: false };
  }

  /**
   * Sends the live edit's pending transform or points, if any.
   */
  private sendEdit(): void {
    const edit = this.outEdit;
    if (!edit) return;
    if (edit.kind === 'transform') {
      const matrix = edit.pending;
      edit.pending = undefined;
      if (!matrix || edit.skipped) return;
      const { a, b, c, d, e, f } = matrix;
      const sent = this.options.send({
        type: 'transform',
        matrix: [a, b, c, d, e, f],
      });
      if (sent) edit.sent = matrix;
      return;
    }
    const { points, scale } = edit;
    if (points.length === 0) return;
    edit.points = [];
    if (this.options.send({ type: 'erase', scale, points })) {
      edit.announced = true;
    }
  }

  /**
   * @param message - about someone else's edit
   */
  private receiveEdit(
    message: Extract<
      PeerMessage,
      {
        type: 'edit' | 'reshape' | 'follow' | 'transform' | 'erase' | 'editEnd';
      }
    >,
  ): void {
    const { from } = message;
    const liveKey = this.liveEdits.get(from);
    const live =
      liveKey === undefined ? undefined : this.incomingEdits.get(liveKey);
    if (message.type === 'editEnd') {
      if (!live) return;
      this.liveEdits.delete(from);
      if (message.cancelled) this.incomingEdits.delete(live.key);
      else live.ended = true;
      this.showEdits();
      return;
    }
    if (message.type === 'follow') {
      // Only as the edit's paths are named, before its first transform.
      if (live?.kind !== 'transform' || live.matrix) return;
      const { ids, ends } = message;
      live.follows.push(
        ...ids.map((id, index) => ({ id, ends: ends[index] as FollowEnds })),
      );
      this.touch(`edit:${live.key}`);
      return;
    }
    if (message.type === 'transform') {
      if (live?.kind !== 'transform') return;
      live.matrix = { ...message.matrix };
      this.touch(`edit:${live.key}`);
      this.showEdits();
      return;
    }
    if (message.type === 'erase') {
      if (live?.kind === 'erase') {
        live.points.push(...message.points);
        this.touch(`edit:${live.key}`);
        this.showEdits();
        return;
      }
    } else if (live?.kind === 'transform' && !live.matrix) {
      nameMore(live, message);
      this.touch(`edit:${live.key}`);
      return;
    }
    // Another edit:  any before it, left unended, is dropped.
    if (live) this.incomingEdits.delete(live.key);
    const key = ++this.lastEditKey;
    const base = { key, from, ended: false, landed: new Set<string>() };
    if (message.type === 'erase') {
      const { scale, points } = message;
      this.incomingEdits.set(key, {
        ...base,
        kind: 'erase',
        scale,
        points: [...points],
      });
    } else {
      const edit = {
        ...base,
        kind: 'transform' as const,
        ids: [],
        copies: [],
        reshapes: [],
        follows: [],
      };
      nameMore(edit, message);
      this.incomingEdits.set(key, edit);
    }
    this.liveEdits.set(from, key);
    this.touch(`edit:${key}`);
    this.showEdits();
  }

  /**
   * @param message - a stroke's new points
   */
  private receiveStroke(
    message: Extract<PeerMessage, { type: 'stroke' }>,
  ): void {
    const { from, pathId, strokeColor, strokeWidth, points } = message;
    const existing = this.incoming.get(pathId);
    // Someone else's path, or one already drawn.
    if (existing ? existing.from !== from : this.options.isDrawn(pathId)) {
      return;
    }
    const commands: PathCommand[] = pointsOf(points).map(({ x, y }) => ({
      type: 'L',
      values: [x, y],
    }));
    const first = commands[0];
    // A dot until it moves, as the editor draws its own.
    if (!existing && first) commands.unshift({ ...first, type: 'M' });
    const d = (existing?.preview.d ?? '') + formatPath(commands);
    this.incoming.set(pathId, {
      from,
      preview: { id: pathId, strokeColor, strokeWidth, d },
    });
    this.touch(`stroke:${pathId}`);
    this.showPreviews();
  }

  /**
   * Sends what's pending now, unless something was just sent:  then it's sent
   * once `SEND_INTERVAL` has passed since.
   */
  private sendSoon(): void {
    if (this.sendTimer !== undefined) return;
    this.sendPending();
    this.sendTimer = this.options.platform.startTimer(
      this.onSendTimer,
      SEND_INTERVAL,
    );
  }

  /**
   * Sends anything that came in meanwhile, spacing out the next send;
   * otherwise stops.
   */
  private onSendTimer = (): void => {
    this.sendTimer = undefined;
    const edit = this.outEdit;
    const editPending =
      edit?.kind === 'transform'
        ? edit.pending !== undefined
        : (edit?.points.length ?? 0) > 0;
    if (this.pendingCursor || this.outgoing || editPending) this.sendSoon();
  };

  /**
   * Sends the pending cursor and stroke points, if any.
   */
  private sendPending(): void {
    const cursor = this.pendingCursor;
    this.pendingCursor = undefined;
    if (cursor && this.options.send({ type: 'cursor', ...cursor })) {
      this.sentCursor = cursor;
    }
    this.sendStroke();
    this.sendEdit();
  }

  /**
   * Sends the live stroke's pending points, if any.
   */
  private sendStroke(): void {
    const outgoing = this.outgoing;
    this.outgoing = undefined;
    if (!outgoing || outgoing.points.length === 0) return;
    const { stroke, points } = outgoing;
    const sent = this.options.send({
      type: 'stroke',
      pathId: stroke.id,
      strokeColor: stroke.strokeColor,
      strokeWidth: stroke.strokeWidth,
      points,
    });
    if (sent) this.sentStroke = stroke.id;
  }

  /**
   * Keeps a cursor or stroke through the next sweep, starting the sweeps if
   * they've stopped.
   *
   * @param key - which, as in `fresh`
   */
  private touch(key: string): void {
    this.fresh.add(key);
    this.sweepTimer ??= this.options.platform.startTimer(
      this.sweep,
      SWEEP_INTERVAL,
    );
  }

  /**
   * Takes off whatever hasn't changed since the last sweep, and sweeps again
   * while anything's left.
   */
  private sweep = (): void => {
    this.sweepTimer = undefined;
    const { fresh } = this;
    this.fresh = new Set();
    let changed = false;
    for (const id of this.cursorsById.keys()) {
      if (fresh.has(`cursor:${id}`)) continue;
      this.cursorsById.delete(id);
      changed = true;
    }
    if (changed) this.showCursors();
    changed = false;
    for (const id of this.incoming.keys()) {
      if (fresh.has(`stroke:${id}`)) continue;
      this.incoming.delete(id);
      changed = true;
    }
    if (changed) this.showPreviews();
    changed = false;
    for (const [key, { from }] of this.incomingEdits) {
      if (fresh.has(`edit:${key}`)) continue;
      this.incomingEdits.delete(key);
      if (this.liveEdits.get(from) === key) this.liveEdits.delete(from);
      changed = true;
    }
    if (changed) this.showEdits();
    if (
      this.cursorsById.size > 0 ||
      this.incoming.size > 0 ||
      this.incomingEdits.size > 0
    ) {
      this.sweepTimer = this.options.platform.startTimer(
        this.sweep,
        SWEEP_INTERVAL,
      );
    }
  };

  /**
   * Shows the cursors as they are.
   */
  private showCursors(): void {
    this.cursors = [...this.cursorsById.values()];
  }

  /**
   * Shows the edits as they are:  transforms once they have one.
   */
  private showEdits(): void {
    const edits: EditPreview[] = [];
    for (const edit of this.incomingEdits.values()) {
      const { key, landed } = edit;
      if (edit.kind === 'erase') {
        const { scale, points } = edit;
        edits.push({ kind: 'erase', key, scale, points, landed });
        continue;
      }
      const { ids, copies, reshapes, follows, matrix } = edit;
      if (!matrix) continue;
      edits.push({
        kind: 'transform',
        key,
        ids,
        copies,
        reshapes,
        follows,
        matrix,
        landed,
      });
    }
    this.edits = edits;
  }

  /**
   * Shows the live strokes as they are.
   */
  private showPreviews(): void {
    this.previews = [...this.incoming.values()].map(({ preview }) => preview);
  }

  /**
   * A hidden tab's pointer is gone.
   */
  private onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') this.moveCursor(null);
  };

  /**
   * So is a blurred one's, as it may be over another window.
   */
  private onBlur = (): void => {
    this.moveCursor(null);
  };
}
