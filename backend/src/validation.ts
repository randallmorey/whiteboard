import express, { type Request } from 'express';

import { invalidBody, validationFailed } from './errors.js';

/**
 * Checks the value of a body field.  It returns the problem, if there is one.
 */
type Rule = (value: unknown) => string | undefined;

/**
 * The fields of a whiteboard that clients can set.
 */
export interface WhiteboardInput {
  /**
   * The slug.
   */
  slug: string;
}

/**
 * The fields of a path that clients can change.
 */
export interface PathInput {
  /**
   * The stroke color.
   */
  strokeColor: string;

  /**
   * The stroke width.
   */
  strokeWidth: number;

  /**
   * The path data.
   */
  d: string;

  /**
   * The IDs of the groups that the path is in, outermost first.
   */
  groupIds: string[];
}

/**
 * The fields that clients create a path with.
 */
export interface NewPathInput extends Omit<PathInput, 'groupIds'> {
  /**
   * The ID, if the client generated one.
   */
  id?: string;

  /**
   * The groups, if the path is in any.
   */
  groupIds?: string[];

  /**
   * The ID of the whiteboard that the path is in.
   */
  whiteboardId: string;
}

/**
 * The slugs that collide with app URLs.
 */
const RESERVED_SLUGS = ['api', 'assets', 'tests'];

/**
 * The allowed stroke colors.
 */
export const STROKE_COLORS = [
  'text-foreground',
  'text-danger-500',
  'text-warning-500',
  'text-success-500',
  'text-primary-500',
];

/**
 * The allowed stroke widths.
 */
export const STROKE_WIDTHS = [2, 4, 8, 16];

/**
 * The maximum length of path data.
 */
const MAX_D_LENGTH = 100_000;

/**
 * The most groups that a path can be in, one inside another.
 */
export const MAX_GROUP_DEPTH = 100;

const SLUG = /^[A-Za-z0-9_-]{1,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The grammar of path data.
const N = String.raw`-?\d{1,7}(?:\.\d{1,2})?`;
const P = `${N} ${N}`;
const D = new RegExp(`^(?:M${P}(?:(?:L${P}|C${P} ${P} ${P})+Z?|Z))+$`);

/**
 * Checks whether a value has the form of a slug.  Anything else can't be in
 * the database.
 *
 * @param value the value
 * @returns whether it's a well-formed slug
 */
export function isSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG.test(value);
}

/**
 * Checks whether a value has the form of an ID.  The database stores IDs as
 * lowercase text, so another spelling of an ID would never match it.
 *
 * @param value the value
 * @returns whether it's a well-formed ID
 */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/**
 * Checks a slug.
 *
 * @param value the value
 * @returns the problem, if there is one
 */
const slug: Rule = (value) => {
  if (!isSlug(value)) {
    return 'Must be 1 to 100 letters, digits, hyphens or underscores.';
  }

  return RESERVED_SLUGS.includes(value) ? 'Is reserved.' : undefined;
};

/**
 * Checks an ID.
 *
 * @param value the value
 * @returns the problem, if there is one
 */
const uuid: Rule = (value) =>
  isUuid(value) ? undefined : 'Must be a lowercase UUID.';

/**
 * Creates a rule that accepts certain values.
 *
 * @param allowed the values to accept
 * @returns the rule
 */
function oneOf(allowed: readonly unknown[]): Rule {
  return (value) =>
    allowed.includes(value)
      ? undefined
      : `Must be one of ${allowed.join(', ')}.`;
}

/**
 * Checks path data.
 *
 * @param value the value
 * @returns the problem, if there is one
 */
const d: Rule = (value) => {
  if (typeof value !== 'string' || value === '') {
    return 'Must be path data.';
  }

  if (value.length > MAX_D_LENGTH) {
    return `Must be at most ${MAX_D_LENGTH} characters.`;
  }

  return D.test(value)
    ? undefined
    : 'Must be path data with absolute M, L, C and Z commands only, and at most 2 decimals.';
};

/**
 * Checks the groups of a path.  The server doesn't otherwise interpret them,
 * so an ID needn't be in use by another path.
 *
 * @param value the value
 * @returns the problem, if there is one
 */
const groupIds: Rule = (value) =>
  Array.isArray(value) &&
  value.length <= MAX_GROUP_DEPTH &&
  value.every(isUuid) &&
  new Set(value).size === value.length
    ? undefined
    : `Must be an array of at most ${MAX_GROUP_DEPTH} distinct lowercase UUIDs.`;

/**
 * Rejects any value of a field that only the server sets.
 *
 * @returns the problem
 */
const readOnly: Rule = () => "Can't be set.";

/**
 * Rejects any value of a field that can't change.
 *
 * @returns the problem
 */
const immutable: Rule = () => "Can't be changed.";

const PATH_RULES = {
  strokeColor: oneOf(STROKE_COLORS),
  strokeWidth: oneOf(STROKE_WIDTHS),
  d,
  groupIds,
};

/**
 * Checks the fields of a body.
 *
 * @param body the body
 * @param rules the rules by field name; any other field is an error
 * @param required the names of the fields that must be there
 * @throws {ApiError} if any field is invalid
 */
function validate(
  body: Record<string, unknown>,
  rules: Record<string, Rule>,
  required: string[] = [],
): void {
  // A map and own-property checks, because field names come from the client and
  // can be anything, such as `__proto__`.
  const problems = new Map<string, string>();

  for (const name of required) {
    if (!Object.hasOwn(body, name)) {
      problems.set(name, 'Is required.');
    }
  }

  for (const [name, value] of Object.entries(body)) {
    const rule = Object.hasOwn(rules, name) ? rules[name] : undefined;
    const problem = rule ? rule(value) : 'Unknown field.';

    if (problem !== undefined) {
      problems.set(name, problem);
    }
  }

  if (problems.size > 0) {
    throw validationFailed(Object.fromEntries(problems));
  }
}

/**
 * Validates the body of a request to create a whiteboard.
 *
 * @param body the body
 * @returns the valid fields
 */
export function validateNewWhiteboard(
  body: Record<string, unknown>,
): Partial<WhiteboardInput> {
  validate(body, { id: readOnly, slug });

  return body;
}

/**
 * Validates the body of a request to update a whiteboard.
 *
 * @param body the body
 * @returns the valid fields
 */
export function validateWhiteboardChanges(
  body: Record<string, unknown>,
): Partial<WhiteboardInput> {
  validate(body, { id: immutable, slug });

  return body;
}

/**
 * Validates the body of a request to create a path.
 *
 * @param body the body
 * @returns the valid fields
 */
export function validateNewPath(body: Record<string, unknown>): NewPathInput {
  validate(body, { id: uuid, whiteboardId: uuid, ...PATH_RULES }, [
    'whiteboardId',
    'strokeColor',
    'strokeWidth',
    'd',
  ]);

  return body as unknown as NewPathInput;
}

/**
 * Validates the body of a request to update a path.
 *
 * @param body the body
 * @returns the valid fields
 */
export function validatePathChanges(
  body: Record<string, unknown>,
): Partial<PathInput> {
  validate(body, { id: immutable, whiteboardId: immutable, ...PATH_RULES });

  return body;
}

/**
 * Parses JSON request bodies.  Use it only on routes that take a body,
 * so that the body of any other request is ignored.
 */
export const parseBody = express.json({
  limit: '256kb',
  /**
   * Rejects an empty body, which the parser would turn into `{}`.
   *
   * @param _req the request
   * @param _res the response
   * @param body the raw body
   */
  verify: (_req, _res, body): void => {
    if (body.length === 0) {
      throw new Error('The body is empty.');
    }
  },
});

/**
 * Gets the body of a request.
 *
 * @param req a request that `parseBody` has handled
 * @returns the body
 * @throws {ApiError} if it isn't a JSON object
 */
export function getBody(req: Request): Record<string, unknown> {
  const body: unknown = req.body;

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalidBody();
  }

  return body as Record<string, unknown>;
}
