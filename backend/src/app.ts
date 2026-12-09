import express, { type Express } from 'express';
import type { ChangeHub } from './changes.js';
import type { Database } from './db.js';
import { handleError, notFound } from './errors.js';
import { addPathRoutes } from './paths.js';
import { addSiteRoutes } from './site.js';
import { addWhiteboardRoutes } from './whiteboards.js';

/**
 * What the application needs to run.
 */
export interface AppDependencies {
  /**
   * The database.
   */
  db: Database;

  /**
   * Tells open whiteboards about path changes.
   */
  hub: ChangeHub;

  /**
   * The folder of the site to serve outside `/api`.  Without one,
   * only the API is served.
   */
  siteDir?: string;
}

/**
 * Creates the Express application.  It doesn't listen on a port, so it can be
 * used by both the server and the tests.
 *
 * @param dependencies what the application needs to run
 * @param dependencies.db the database
 * @param dependencies.hub tells open whiteboards about path changes
 * @param dependencies.siteDir the folder of the site to serve outside `/api`
 * @returns the configured application
 */
export function createApp({ db, hub, siteDir }: AppDependencies): Express {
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
  addWhiteboardRoutes(api, db, hub);
  addPathRoutes(api, db, hub);
  api.use(() => {
    throw notFound('endpoint');
  });
  api.use(handleError);

  app.use('/api', api);

  if (siteDir !== undefined) {
    addSiteRoutes(app, siteDir);
  }

  return app;
}
