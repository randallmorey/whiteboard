import { randomInt } from 'node:crypto';

import type { IRouter } from 'express';
import type { Pool } from 'pg';

import type { ChangeHub } from './changes.js';
import { isPgError, PG_ERROR } from './db.js';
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
 * @param pool the database
 * @param slug the slug
 * @returns the whiteboard, or `undefined` if the slug is taken
 */
async function insert(
  pool: Pool,
  slug: string,
): Promise<Whiteboard | undefined> {
  const { rows } = await pool.query<Whiteboard>(
    `INSERT INTO whiteboards (slug) VALUES ($1)
     ON CONFLICT (slug) DO NOTHING
     RETURNING id, slug`,
    [slug],
  );

  return rows[0];
}

/**
 * Creates a whiteboard with a generated slug.
 *
 * @param pool the database
 * @returns the whiteboard
 */
async function insertWithGeneratedSlug(pool: Pool): Promise<Whiteboard> {
  for (;;) {
    const whiteboard = await insert(pool, generateSlug());

    if (whiteboard) {
      return whiteboard;
    }
  }
}

/**
 * Adds the whiteboard endpoints to a router.
 *
 * @param router the router
 * @param pool the database
 * @param hub closes the sockets of deleted whiteboards
 */
export function addWhiteboardRoutes(
  router: IRouter,
  pool: Pool,
  hub: ChangeHub,
): void {
  router.post('/whiteboards', parseBody, async (req, res) => {
    const { slug } = validateNewWhiteboard(getBody(req));
    const whiteboard =
      slug === undefined
        ? await insertWithGeneratedSlug(pool)
        : await insert(pool, slug);

    if (!whiteboard) {
      throw slugTaken();
    }

    res.status(201).json(whiteboard);
  });

  router.get('/whiteboards/:slug', async (req, res) => {
    const { slug } = req.params;

    if (!isSlug(slug)) {
      throw notFound('whiteboard');
    }

    const { rows } = await pool.query<Whiteboard>(
      'SELECT id, slug FROM whiteboards WHERE slug = $1',
      [slug],
    );

    if (!rows[0]) {
      throw notFound('whiteboard');
    }

    res.json(rows[0]);
  });

  router.patch('/whiteboards/:slug', parseBody, async (req, res) => {
    const { slug } = req.params;
    const body = getBody(req);

    if (!isSlug(slug)) {
      throw notFound('whiteboard');
    }

    const changes = validateWhiteboardChanges(body);

    try {
      const { rows } = await pool.query<Whiteboard>(
        `UPDATE whiteboards SET slug = COALESCE($2, slug)
         WHERE slug = $1
         RETURNING id, slug`,
        [slug, changes.slug],
      );

      if (!rows[0]) {
        throw notFound('whiteboard');
      }

      res.json(rows[0]);
    } catch (error) {
      throw isPgError(error, PG_ERROR.uniqueViolation) ? slugTaken() : error;
    }
  });

  router.delete('/whiteboards/:slug', async (req, res) => {
    const { slug } = req.params;

    if (isSlug(slug)) {
      const { rows } = await pool.query<{ id: string }>(
        'DELETE FROM whiteboards WHERE slug = $1 RETURNING id',
        [slug],
      );

      if (rows[0]) {
        hub.closeRoom(rows[0].id);
      }
    }

    res.status(204).end();
  });
}
