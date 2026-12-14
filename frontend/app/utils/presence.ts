import { tracked } from '@glimmer/tracking';
import {
  isStrokeColor,
  isStrokeWidth,
  type StrokeColor,
  type StrokeWidth,
} from 'whiteboard-frontend/utils/drawing';
import { isName, type Identity } from 'whiteboard-frontend/utils/identity';
import {
  formatPath,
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
  | { type: 'strokeEnd'; pathId: string; cancelled: boolean };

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
  | { type: 'strokeEnd'; from: string; pathId: string; cancelled: boolean };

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
    const isPoints =
      Array.isArray(points) &&
      points.length >= 2 &&
      points.length <= MAX_STROKE_POINTS * 2 &&
      points.length % 2 === 0 &&
      points.every(isCoordinate);
    return isStrokeColor(strokeColor) && isStrokeWidth(strokeWidth) && isPoints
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
   * The cursors and strokes, as `cursor:` or `stroke:` and an ID, that have
   * changed since the last sweep.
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
      this.showCursors();
      this.showPreviews();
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
    this.peers = [];
    this.cursors = [];
    this.previews = [];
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
    const commands: PathCommand[] = [];
    for (let index = 0; index < points.length; index += 2) {
      const values = [points[index] ?? 0, points[index + 1] ?? 0];
      commands.push({ type: 'L', values });
    }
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
    if (this.pendingCursor || this.outgoing) this.sendSoon();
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
    if (this.cursorsById.size > 0 || this.incoming.size > 0) {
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
