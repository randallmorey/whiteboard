import { randomInt, randomUUID } from 'node:crypto';

import type { IRouter } from 'express';

import type { ChangeHub } from './changes.js';
import { type Database, isSqliteError, queryOne, SQLITE_ERROR } from './db.js';
import { notFound, slugTaken } from './errors.js';
import {
  getBody,
  isSlug,
  parseBody,
  validateNewWhiteboard,
  validateWhiteboardChanges,
} from './validation.js';

/**
 * A whiteboard, as the API returns it.
 */
export interface Whiteboard {
  /**
   * The ID.
   */
  id: string;

  /**
   * The slug.
   */
  slug: string;
}

/**
 * The characters of generated slugs.  None of them look alike.
 */
const SLUG_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/**
 * The length of generated slugs.
 */
const SLUG_LENGTH = 12;

/**
 * Generates a slug that can't be guessed.
 *
 * @returns the slug
 */
function generateSlug(): string {
  return Array.from({ length: SLUG_LENGTH }, () =>
    SLUG_ALPHABET.charAt(randomInt(SLUG_ALPHABET.length)),
  ).join('');
}

/**
 * Creates a whiteboard, unless its slug is taken.
 *
 * @param db the database
 * @param slug the slug
 * @returns the whiteboard, or `undefined` if the slug is taken
 */
function insert(db: Database, slug: string): Whiteboard | undefined {
  return queryOne<Whiteboard>(
    db,
    `INSERT INTO whiteboards (id, slug) VALUES (?1, ?2)
     ON CONFLICT (slug) DO NOTHING
     RETURNING id, slug`,
    randomUUID(),
    slug,
  );
}

/**
 * Creates a whiteboard with a generated slug.
 *
 * @param db the database
 * @returns the whiteboard
 */
function insertWithGeneratedSlug(db: Database): Whiteboard {
  for (;;) {
    const whiteboard = insert(db, generateSlug());

    if (whiteboard) {
      return whiteboard;
    }
  }
}

/**
 * Adds the whiteboard endpoints to a router.
 *
 * @param router the router
 * @param db the database
 * @param hub closes the sockets of deleted whiteboards
 */
export function addWhiteboardRoutes(
  router: IRouter,
  db: Database,
  hub: ChangeHub,
): void {
  router.post('/whiteboards', parseBody, (req, res) => {
    const { slug } = validateNewWhiteboard(getBody(req));
    const whiteboard =
      slug === undefined ? insertWithGeneratedSlug(db) : insert(db, slug);

    if (!whiteboard) {
      throw slugTaken();
    }

    res.status(201).json(whiteboard);
  });

  router.get('/whiteboards/:slug', (req, res) => {
    const { slug } = req.params;

    if (!isSlug(slug)) {
      throw notFound('whiteboard');
    }

    const whiteboard = queryOne<Whiteboard>(
      db,
      'SELECT id, slug FROM whiteboards WHERE slug = ?1',
      slug,
    );

    if (!whiteboard) {
      throw notFound('whiteboard');
    }

    res.json(whiteboard);
  });

  router.patch('/whiteboards/:slug', parseBody, (req, res) => {
    const { slug } = req.params;
    const body = getBody(req);

    if (!isSlug(slug)) {
      throw notFound('whiteboard');
    }

    const changes = validateWhiteboardChanges(body);

    let whiteboard: Whiteboard | undefined;

    try {
      whiteboard = queryOne<Whiteboard>(
        db,
        `UPDATE whiteboards SET slug = COALESCE(?2, slug)
         WHERE slug = ?1
         RETURNING id, slug`,
        slug,
        changes.slug,
      );
    } catch (error) {
      throw isSqliteError(error, SQLITE_ERROR.uniqueViolation)
        ? slugTaken()
        : error;
    }

    if (!whiteboard) {
      throw notFound('whiteboard');
    }

    res.json(whiteboard);
  });

  router.delete('/whiteboards/:slug', (req, res) => {
    const { slug } = req.params;

    if (isSlug(slug)) {
      const deleted = queryOne<{ id: string }>(
        db,
        'DELETE FROM whiteboards WHERE slug = ?1 RETURNING id',
        slug,
      );

      if (deleted) {
        hub.closeRoom(deleted.id);
      }
    }

    res.status(204).end();
  });
}
