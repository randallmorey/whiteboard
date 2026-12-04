import express, { type Express } from 'express';
import type { Pool } from 'pg';

import { handleError, notFound } from './errors.js';
import { addPathRoutes } from './paths.js';
import { addWhiteboardRoutes } from './whiteboards.js';

/**
 * What the application needs to run.
 */
export interface AppDependencies {
  /**
   * The database.
   */
  pool: Pool;
}

/**
 * Creates the Express application.  It doesn't listen on a port, so it can be
 * used by both the server and the tests.
 *
 * @param dependencies what the application needs to run
 * @param dependencies.pool the database
 * @returns the configured application
 */
export function createApp({ pool }: AppDependencies): Express {
  const app = express();

  // Without this, conditional requests could get a 304, which isn't in the API
  // contract.
  app.disable('etag');

  // All routes are in one router under `/api`, so that the last handler also
  // catches `OPTIONS` requests, which Express would otherwise answer.
  const api = express.Router();

  api.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  addWhiteboardRoutes(api, pool);
  addPathRoutes(api, pool);
  api.use(() => {
    throw notFound('endpoint');
  });
  api.use(handleError);

  app.use('/api', api);

  return app;
}
