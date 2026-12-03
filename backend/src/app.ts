import express, { type Express } from 'express';

/**
 * Creates the Express application.  It doesn't listen on a port, so it can be
 * used by both the server and the tests.
 *
 * @returns the configured application
 */
export function createApp(): Express {
  const app = express();

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  return app;
}
