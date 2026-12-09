import { randomUUID } from 'node:crypto';

import type { IRouter } from 'express';

import { type ChangeHub, originOf } from './changes.js';
import {
  type Database,
  isSqliteError,
  queryAll,
  queryOne,
  SQLITE_ERROR,
} from './db.js';
import { idTaken, notFound } from './errors.js';
import {
  getBody,
  isSlug,
  isUuid,
  type NewPathInput,
  parseBody,
  type PathInput,
  validateNewPath,
  validatePathChanges,
} from './validation.js';

/**
 * A path, as the API returns it.
 */
export interface Path extends PathInput {
  /**
   * The ID.
   */
  id: string;

  /**
   * The ID of the whiteboard that the path is in.
   */
  whiteboardId: string;
}

/**
 * The columns of a `Path`.
 */
const COLUMNS = `
  paths.id,
  paths.whiteboard_id AS "whiteboardId",
  paths.stroke_color AS "strokeColor",
  paths.stroke_width AS "strokeWidth",
  paths.d
`;

/**
 * Finds a path.
 *
 * @param db the database
 * @param id the ID of the path
 * @returns the path, or `undefined` if there is none
 */
function find(db: Database, id: string): Path | undefined {
  return queryOne<Path>(db, `SELECT ${COLUMNS} FROM paths WHERE id = ?1`, id);
}

/**
 * Creates a path, unless its ID is taken.
 *
 * @param db the database
 * @param id the ID
 * @param input the other fields
 * @returns the path, or `undefined` if the ID is taken
 * @throws {ApiError} if the whiteboard doesn't exist
 */
function insert(
  db: Database,
  id: string,
  input: NewPathInput,
): Path | undefined {
  try {
    return queryOne<Path>(
      db,
      `INSERT INTO paths (id, whiteboard_id, stroke_color, stroke_width, d)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (id) DO NOTHING
       RETURNING ${COLUMNS}`,
      id,
      input.whiteboardId,
      input.strokeColor,
      input.strokeWidth,
      input.d,
    );
  } catch (error) {
    throw isSqliteError(error, SQLITE_ERROR.foreignKeyViolation)
      ? notFound('whiteboard')
      : error;
  }
}

/**
 * Adds the path endpoints to a router.
 *
 * @param router the router
 * @param db the database
 * @param hub tells open whiteboards about path changes
 */
export function addPathRoutes(
  router: IRouter,
  db: Database,
  hub: ChangeHub,
): void {
  router.get('/whiteboards/:slug/paths', (req, res) => {
    const { slug } = req.params;

    if (!isSlug(slug)) {
      throw notFound('whiteboard');
    }

    // There are no rows if the whiteboard doesn't exist, and one row of nulls
    // if it's empty.
    const rows = queryAll<Path | { id: null }>(
      db,
      `SELECT ${COLUMNS}
       FROM whiteboards
       LEFT JOIN paths ON paths.whiteboard_id = whiteboards.id
       WHERE whiteboards.slug = ?1
       ORDER BY paths.position`,
      slug,
    );

    if (rows.length === 0) {
      throw notFound('whiteboard');
    }

    res.json(rows.filter(({ id }) => id !== null));
  });

  router.post('/paths', parseBody, (req, res) => {
    const input = validateNewPath(getBody(req));
    const id = input.id ?? randomUUID();

    for (;;) {
      const created = insert(db, id, input);

      if (created) {
        hub.publish(created.whiteboardId, { id: created.id }, originOf(req));
        res.status(201).json(created);
        return;
      }

      const existing = find(db, id);

      if (existing) {
        if (existing.whiteboardId !== input.whiteboardId) {
          throw idTaken();
        }

        res.json(existing);
        return;
      }

      // The path was deleted in between, so the ID is free again.
    }
  });

  router.get('/paths/:id', (req, res) => {
    const { id } = req.params;
    const path = isUuid(id) ? find(db, id) : undefined;

    if (!path) {
      throw notFound('path');
    }

    res.json(path);
  });

  router.patch('/paths/:id', parseBody, (req, res) => {
    const { id } = req.params;
    const body = getBody(req);

    if (!isUuid(id)) {
      throw notFound('path');
    }

    const changes = validatePathChanges(body);
    const path = queryOne<Path>(
      db,
      `UPDATE paths SET
         stroke_color = COALESCE(?2, stroke_color),
         stroke_width = COALESCE(?3, stroke_width),
         d = COALESCE(?4, d)
       WHERE id = ?1
       RETURNING ${COLUMNS}`,
      id,
      changes.strokeColor,
      changes.strokeWidth,
      changes.d,
    );

    if (!path) {
      throw notFound('path');
    }

    hub.publish(path.whiteboardId, { id }, originOf(req));
    res.json(path);
  });

  router.delete('/paths/:id', (req, res) => {
    const { id } = req.params;

    if (isUuid(id)) {
      const deleted = queryOne<{ whiteboardId: string }>(
        db,
        'DELETE FROM paths WHERE id = ?1 RETURNING whiteboard_id AS "whiteboardId"',
        id,
      );

      // Nothing changed if there was no such path.
      if (deleted) {
        hub.publish(deleted.whiteboardId, { id, deleted: true }, originOf(req));
      }
    }

    res.status(204).end();
  });
}
