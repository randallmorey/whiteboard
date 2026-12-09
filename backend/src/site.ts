import { STATUS_CODES } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import express, { type ErrorRequestHandler, type IRouter } from 'express';

/**
 * The folder of the site that the server serves beside the API.  The path is
 * the same from `src/` and from `dist/`, so the server finds the site whether
 * it runs from source or compiled.
 */
export const SITE_DIR = fileURLToPath(
  new URL('../dist/public/', import.meta.url),
);

/**
 * Responds to errors with the status and its name in plain text,
 * without the details, which can include file paths.
 *
 * @param error what was thrown
 * @param _req the request
 * @param res the response
 * @param next passes the error on if a response has already started
 */
const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  const status =
    error instanceof Error &&
    'status' in error &&
    typeof error.status === 'number' &&
    error.status >= 400 &&
    error.status < 500
      ? error.status
      : 500;

  if (status >= 500) {
    console.error(error);
  }

  if (res.headersSent) {
    next(error);
    return;
  }

  res.status(status).type('text').send(STATUS_CODES[status]);
};

/**
 * Whether a file couldn't be sent because there's no file by that name:
 * it doesn't exist, it's hidden, or it's a folder.
 *
 * @param error the error that sending the file failed with
 * @returns whether there's no such file
 */
function isNoFile(error: Error): boolean {
  return (
    ('status' in error && error.status === 404) ||
    ('code' in error && error.code === 'EISDIR')
  );
}

/**
 * Serves a single-page site from a folder:
 *
 * - `/assets/<name>` is the file of that name in `assets/`, or a 404.
 *   The files are cached for good, so a file's name must change when its
 *   contents do.
 * - `/<name>` is the file of that name in the folder itself, if there is one,
 *   such as `robots.txt`.  Hidden files and folders are never served.
 * - Any other `GET` is `index.html`, so that the site's own router can
 *   handle the URL.
 *
 * Files outside `assets/` are revalidated on every load.  Add these routes
 * after the API's, which they would otherwise hide.  If the folder or its
 * `index.html` is missing, as it is in development until the site is built,
 * every request is a 404.
 *
 * @param router the router
 * @param dir the folder
 */
export function addSiteRoutes(router: IRouter, dir: string): void {
  const site = express.Router();
  const options = { root: dir, headers: { 'Cache-Control': 'no-cache' } };

  site.use(
    '/assets',
    express.static(join(dir, 'assets'), {
      fallthrough: false,
      immutable: true,
      index: false,
      maxAge: '1y',
      redirect: false,
    }),
  );
  site.get('/:name', (req, res, next) => {
    const { name } = req.params;

    // An encoded slash would name a file in a subfolder.
    if (/[/\\]/.test(name)) {
      next();
      return;
    }

    res.sendFile(name, options, (error) => {
      if (error) {
        next(isNoFile(error) ? undefined : error);
      }
    });
  });
  site.get('/{*path}', (_req, res, next) => {
    res.sendFile('index.html', options, (error) => {
      if (error) {
        next(error);
      }
    });
  });
  site.use(handleError);

  router.use(site);
}
