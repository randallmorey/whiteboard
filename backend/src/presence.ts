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
 * The longest display name, in characters.
 */
export const MAX_NAME_LENGTH = 40;

/**
 * The largest coordinate, as for path data:  seven digits and two decimals.
 */
export const MAX_COORDINATE = 9_999_999.99;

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
 * A message that a client may send.
 */
export type ClientMessage =
  | HelloMessage
  | CursorMessage
  | CursorGoneMessage
  | StrokeMessage
  | StrokeEndMessage;

/**
 * The fields of each message type, besides `v` and `type`.
 */
const FIELDS: Record<ClientMessage['type'], readonly string[]> = {
  hello: ['name', 'color'],
  cursor: ['x', 'y'],
  cursorGone: [],
  stroke: ['pathId', 'strokeColor', 'strokeWidth', 'points'],
  strokeEnd: ['pathId', 'cancelled'],
};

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

  if (
    record.v !== PRESENCE_VERSION ||
    typeof type !== 'string' ||
    !Object.hasOwn(FIELDS, type)
  ) {
    return undefined;
  }

  const fields = FIELDS[type as ClientMessage['type']];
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

    default:
      return undefined;
  }
}
