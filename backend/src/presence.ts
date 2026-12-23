import { isUuid, STROKE_COLORS, STROKE_WIDTHS } from './validation.js';

/**
 * The version of the messages that clients send.  Every client message
 * carries it as `v`, so that a later version can be told apart.
 */
export const PRESENCE_VERSION = 1;

/**
 * The largest message a client may send, in bytes.  A larger frame closes
 * the socket with 1009.
 */
export const MAX_MESSAGE_BYTES = 4096;

/**
 * The most points that one `stroke` message may carry.  At 12 bytes for
 * the longest number, 128 points stay well under `MAX_MESSAGE_BYTES`.
 */
export const MAX_STROKE_POINTS = 128;

/**
 * The most paths that one `edit` message may name.  At 39 bytes for a UUID in
 * a list, 40 paths and their 40 copies stay well under `MAX_MESSAGE_BYTES`.
 * A longer selection is named in several.
 */
export const MAX_EDIT_PATHS = 40;

/**
 * The most points that one `reshape` message may name.  At 6 bytes for
 * the longest in a list, 512 points stay well under `MAX_MESSAGE_BYTES`.
 * More of a path's are named in several.
 */
export const MAX_RESHAPE_POINTS = 512;

/**
 * The largest index of a point in a path, more than any path's data can hold.
 */
export const MAX_POINT_INDEX = 99_999;

/**
 * The range of an `erase` message's `scale`, in screen pixels per
 * drawing unit.
 */
export const MIN_ERASE_SCALE = 0.001;

/**
 * See `MIN_ERASE_SCALE`.
 */
export const MAX_ERASE_SCALE = 1000;

/**
 * The longest display name, in characters.
 */
export const MAX_NAME_LENGTH = 40;

/**
 * The largest coordinate, as for path data:  seven digits and two decimals.
 */
export const MAX_COORDINATE = 9_999_999.99;

/**
 * The ends of an arrow that may be attached, as a `follow` message names them.
 */
const ENDS: readonly unknown[] = ['start', 'end', 'both'];

/**
 * A color, as `#rrggbb` in lowercase.
 */
const COLOR = /^#[0-9a-f]{6}$/;

/**
 * Any control character, which a name can't contain.
 */
const CONTROL = /\p{Cc}/u;

/**
 * A client's name and color.
 */
export interface Identity {
  /**
   * The display name.
   */
  name: string;

  /**
   * The color, as `#rrggbb`.
   */
  color: string;
}

/**
 * Announces a client.  Sent once, before anything else.
 */
export interface HelloMessage extends Identity {
  /**
   * The message type.
   */
  type: 'hello';
}

/**
 * Where a client's pointer is, in drawing coordinates.
 */
export interface CursorMessage {
  /**
   * The message type.
   */
  type: 'cursor';

  /**
   * The x coordinate.
   */
  x: number;

  /**
   * The y coordinate.
   */
  y: number;
}

/**
 * A client's pointer left the drawing.
 */
export interface CursorGoneMessage {
  /**
   * The message type.
   */
  type: 'cursorGone';
}

/**
 * New points of a stroke that's being drawn.
 */
export interface StrokeMessage {
  /**
   * The message type.
   */
  type: 'stroke';

  /**
   * The ID that the path will be created with.
   */
  pathId: string;

  /**
   * The stroke color.
   */
  strokeColor: string;

  /**
   * The stroke width.
   */
  strokeWidth: number;

  /**
   * The new points, as `[x1, y1, x2, y2, ...]`.
   */
  points: number[];
}

/**
 * A stroke stopped being drawn:  it's either about to be created,
 * or was cancelled.
 */
export interface StrokeEndMessage {
  /**
   * The message type.
   */
  type: 'strokeEnd';

  /**
   * The ID that the path will be created with.
   */
  pathId: string;

  /**
   * Whether the stroke was abandoned, so that it won't be created.
   */
  cancelled: boolean;
}

/**
 * Names paths that a client is moving, scaling or rotating, live.  The first
 * after none, or after an `editEnd`, starts an edit; more before its first
 * `transform` add to it, so a long selection can be named in several.
 */
export interface EditMessage {
  /**
   * The message type.
   */
  type: 'edit';

  /**
   * The paths' IDs.
   */
  ids: string[];

  /**
   * For a drag that copies them, the ID that each copy will be created with,
   * in the same order as `ids`; otherwise empty.
   */
  copies: string[];
}

/**
 * Names a path that a client is moving only some points of, live, or a curve
 * handle of one.  It starts an edit, or adds to one, as `edit` does,
 * so the same `transform` places both.  A path with many points moving is
 * named in several.
 */
export interface ReshapeMessage {
  /**
   * The message type.
   */
  type: 'reshape';

  /**
   * The path's ID.
   */
  id: string;

  /**
   * The points that move, by index, counted across the path's subpaths.
   */
  anchors: number[];

  /**
   * To move a handle of the one point named, not the point, which handle:
   * `in`, before it along the path, or `out`, after it.
   */
  handle: 'in' | 'out' | null;
}

/**
 * Names arrows that follow the paths of a client's edit, as their ends
 * touch them.  Sent after the edit's `edit` and `reshape` messages and before
 * its first `transform`; more add to it, so many arrows can be
 * named in several.
 */
export interface FollowMessage {
  /**
   * The message type.
   */
  type: 'follow';

  /**
   * The arrows' IDs.
   */
  ids: string[];

  /**
   * Which end of each arrow is attached, in the same order as `ids`:
   * `start`, `end` or `both`.
   */
  ends: string[];
}

/**
 * Where the paths of a client's edit are, as one affine transform from their
 * stored data.
 */
export interface TransformMessage {
  /**
   * The message type.
   */
  type: 'transform';

  /**
   * The transform, as `[a, b, c, d, e, f]`, as in SVG.
   */
  matrix: number[];
}

/**
 * New points of an eraser's sweep, live.  The first after none, or after
 * an `editEnd`, starts an edit.
 */
export interface EraseMessage {
  /**
   * The message type.
   */
  type: 'erase';

  /**
   * The client's screen pixels per drawing unit, as the eraser's reach and
   * sampling are on screen.
   */
  scale: number;

  /**
   * The new points, as `[x1, y1, x2, y2, ...]`.
   */
  points: number[];
}

/**
 * A client's edit stopped:  either its changes are about to be written, or it
 * was cancelled.
 */
export interface EditEndMessage {
  /**
   * The message type.
   */
  type: 'editEnd';

  /**
   * Whether the edit was abandoned, so that nothing will be written.
   */
  cancelled: boolean;
}

/**
 * A message that a client may send.
 */
export type ClientMessage =
  | HelloMessage
  | CursorMessage
  | CursorGoneMessage
  | StrokeMessage
  | StrokeEndMessage
  | EditMessage
  | ReshapeMessage
  | FollowMessage
  | TransformMessage
  | EraseMessage
  | EditEndMessage;

/**
 * The fields of each message type, besides `v` and `type`.
 */
const FIELDS: Record<ClientMessage['type'], readonly string[]> = {
  hello: ['name', 'color'],
  cursor: ['x', 'y'],
  cursorGone: [],
  stroke: ['pathId', 'strokeColor', 'strokeWidth', 'points'],
  strokeEnd: ['pathId', 'cancelled'],
  edit: ['ids', 'copies'],
  reshape: ['id', 'anchors', 'handle'],
  follow: ['ids', 'ends'],
  transform: ['matrix'],
  erase: ['scale', 'points'],
  editEnd: ['cancelled'],
};

/**
 * Checks whether a value is a message type.
 *
 * @param value the value
 * @returns whether clients may send messages of that type
 */
function isType(value: unknown): value is ClientMessage['type'] {
  return typeof value === 'string' && Object.hasOwn(FIELDS, value);
}

/**
 * Checks whether a value is a coordinate.
 *
 * @param value the value
 * @returns whether it's a finite number within the range of path data
 */
function isCoordinate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= MAX_COORDINATE
  );
}

/**
 * Checks whether a value is a display name.
 *
 * @param value the value
 * @returns whether it's 1 to `MAX_NAME_LENGTH` characters, with no control
 *          characters and no space at either end
 */
function isName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    [...value].length <= MAX_NAME_LENGTH &&
    !CONTROL.test(value)
  );
}

/**
 * Checks whether a value is a list of stroke points.
 *
 * @param value the value
 * @returns whether it holds 1 to `MAX_STROKE_POINTS` points, as pairs
 *          of coordinates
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
 * Checks whether a value is a list of path IDs.
 *
 * @param value the value
 * @param min the fewest it may hold
 * @returns whether it holds `min` to `MAX_EDIT_PATHS` distinct UUIDs
 */
function isIds(value: unknown, min: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= min &&
    value.length <= MAX_EDIT_PATHS &&
    value.every(isUuid) &&
    new Set(value).size === value.length
  );
}

/**
 * Checks whether a value is a list of a path's points.
 *
 * @param value the value
 * @returns whether it holds 1 to `MAX_RESHAPE_POINTS` distinct indices
 */
function isAnchors(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_RESHAPE_POINTS &&
    value.every(
      (index) =>
        Number.isInteger(index) && index >= 0 && index <= MAX_POINT_INDEX,
    ) &&
    new Set(value).size === value.length
  );
}

/**
 * Parses and validates a message from a client.  Validation is strict:
 * the message must be a JSON object with the current `v`, a known `type`,
 * exactly that type's fields, and valid values.
 *
 * @param data the text of the message
 * @returns the message, without `v`, or `undefined` if it's invalid
 */
export function parseClientMessage(data: string): ClientMessage | undefined {
  let message: unknown;

  try {
    message = JSON.parse(data);
  } catch {
    return undefined;
  }

  if (
    typeof message !== 'object' ||
    message === null ||
    Array.isArray(message)
  ) {
    return undefined;
  }

  const record = message as Record<string, unknown>;
  const { type } = record;

  if (record.v !== PRESENCE_VERSION || !isType(type)) {
    return undefined;
  }

  const fields = FIELDS[type];
  const keys = Object.keys(record);

  if (
    keys.length !== fields.length + 2 ||
    !fields.every((field) => Object.hasOwn(record, field))
  ) {
    return undefined;
  }

  switch (type) {
    case 'hello': {
      const { name, color } = record;

      return isName(name) && typeof color === 'string' && COLOR.test(color)
        ? { type, name, color }
        : undefined;
    }

    case 'cursor': {
      const { x, y } = record;

      return isCoordinate(x) && isCoordinate(y) ? { type, x, y } : undefined;
    }

    case 'cursorGone':
      return { type };

    case 'stroke': {
      const { pathId, strokeColor, strokeWidth, points } = record;

      return isUuid(pathId) &&
        typeof strokeColor === 'string' &&
        STROKE_COLORS.includes(strokeColor) &&
        typeof strokeWidth === 'number' &&
        STROKE_WIDTHS.includes(strokeWidth) &&
        isPoints(points)
        ? { type, pathId, strokeColor, strokeWidth, points }
        : undefined;
    }

    case 'strokeEnd': {
      const { pathId, cancelled } = record;

      return isUuid(pathId) && typeof cancelled === 'boolean'
        ? { type, pathId, cancelled }
        : undefined;
    }

    case 'edit': {
      const { ids, copies } = record;

      return isIds(ids, 1) &&
        isIds(copies, 0) &&
        (copies.length === 0 || copies.length === ids.length) &&
        !copies.some((id) => ids.includes(id))
        ? { type, ids, copies }
        : undefined;
    }

    case 'reshape': {
      const { id, anchors, handle } = record;

      return isUuid(id) &&
        isAnchors(anchors) &&
        (handle === null ||
          ((handle === 'in' || handle === 'out') && anchors.length === 1))
        ? { type, id, anchors, handle }
        : undefined;
    }

    case 'follow': {
      const { ids, ends } = record;

      return isIds(ids, 1) &&
        Array.isArray(ends) &&
        ends.length === ids.length &&
        ends.every((end): end is string => ENDS.includes(end))
        ? { type, ids, ends }
        : undefined;
    }

    case 'transform': {
      const { matrix } = record;

      return Array.isArray(matrix) &&
        matrix.length === 6 &&
        matrix.every(isCoordinate)
        ? { type, matrix: matrix }
        : undefined;
    }

    case 'erase': {
      const { scale, points } = record;

      return typeof scale === 'number' &&
        scale >= MIN_ERASE_SCALE &&
        scale <= MAX_ERASE_SCALE &&
        isPoints(points)
        ? { type, scale, points }
        : undefined;
    }

    case 'editEnd': {
      const { cancelled } = record;

      return typeof cancelled === 'boolean' ? { type, cancelled } : undefined;
    }
  }
}
