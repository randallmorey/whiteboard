import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import express from 'express';

import { addSiteRoutes } from './site.js';
import { assertError, startTestApi } from './testing.js';

const INDEX = '<!DOCTYPE html><title>Site</title>';
const SCRIPT = 'console.log(1);';
const ROBOTS = 'User-agent: *';

const root = await mkdtemp(join(tmpdir(), 'whiteboard-site-'));
const siteDir = join(root, 'site');

await mkdir(join(siteDir, 'assets', 'nested'), { recursive: true });
await mkdir(join(siteDir, 'folder'));
await writeFile(join(siteDir, 'index.html'), INDEX);
await writeFile(join(siteDir, 'robots.txt'), ROBOTS);
await writeFile(join(siteDir, '.env'), 'SECRET=1');
await writeFile(join(siteDir, 'folder', 'page.txt'), 'nested');
await writeFile(join(siteDir, 'assets', 'app-C3x9.js'), SCRIPT);
await writeFile(join(siteDir, 'assets', 'nested', 'app.js'), SCRIPT);
await writeFile(join(siteDir, 'assets', '.env'), 'SECRET=1');
await writeFile(join(root, 'outside.txt'), 'outside');

const api = await startTestApi(siteDir);
const missing = await startTestApi(join(root, 'missing'));

after(async () => {
  await api.close();
  await missing.close();
  await rm(root, { recursive: true, force: true });
});

test('any other GET is the index, revalidated each time', async () => {
  for (const path of [
    '/',
    '/index.html',
    '/k7m2xq9hw4tp',
    '/team-planning?x=1',
    '/a/b/c',
    '/robots.txt/x',
    '/folder',
    '/folder/',
    '/folder/page.txt',
    '/folder%2Fpage.txt',
    '/folder%5Cpage.txt',
    '/.env',
    '/api-ideas',
    '/assets-board',
  ]) {
    const response = await fetch(`${api.origin}${path}`);

    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('Content-Type') ?? '', /^text\/html/);
    assert.equal(response.headers.get('Cache-Control'), 'no-cache');
    assert.equal(await response.text(), INDEX);
  }

  const head = await fetch(`${api.origin}/board`, { method: 'HEAD' });

  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('a file at the top of the site is served by name', async () => {
  const response = await fetch(`${api.origin}/robots.txt`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type') ?? '', /^text\/plain/);
  assert.equal(response.headers.get('Cache-Control'), 'no-cache');
  assert.equal(await response.text(), ROBOTS);

  const head = await fetch(`${api.origin}/robots.txt`, { method: 'HEAD' });

  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('an asset is served by name and cached for good', async () => {
  const response = await fetch(`${api.origin}/assets/app-C3x9.js`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type') ?? '', /^text\/javascript/);
  assert.equal(
    response.headers.get('Cache-Control'),
    'public, max-age=31536000, immutable',
  );
  assert.equal(await response.text(), SCRIPT);
});

test('a missing or hidden asset is a 404, not the index', async () => {
  for (const path of [
    '/assets',
    '/assets/',
    '/assets/nope.js',
    '/assets/nested',
    '/assets/nested/',
    '/assets/.env',
  ]) {
    const response = await fetch(`${api.origin}${path}`, {
      redirect: 'manual',
    });

    assert.equal(response.status, 404, path);
    assert.equal(await response.text(), 'Not Found');
  }
});

test('nothing outside the assets folder is served from /assets', async () => {
  for (const path of [
    '/assets/..%2findex.html',
    '/assets/..%2f..%2foutside.txt',
    '/assets/%2e%2e%2f..%2foutside.txt',
  ]) {
    const response = await fetch(`${api.origin}${path}`);
    const body = await response.text();

    assert.ok([403, 404].includes(response.status), path);
    assert.notEqual(body, INDEX);
    assert.notEqual(body, 'outside');
  }
});

test('the API is not hidden by the site', async () => {
  assert.deepEqual(await api.request('GET', '/api/health'), {
    status: 200,
    body: { status: 'ok' },
  });

  for (const path of ['/api', '/api/', '/api/nothing', '/api/index.html']) {
    assertError(await api.request('GET', path), 404, 'not_found');
  }
});

test('only GET and HEAD are the index', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const response = await fetch(`${api.origin}/board`, { method });

    assert.equal(response.status, 404, method);
    assert.notEqual(await response.text(), INDEX);
  }
});

test('a malformed URL is a 400', async () => {
  const response = await fetch(`${api.origin}/%E0%A4%A`);

  assert.equal(response.status, 400);
  assert.equal(await response.text(), 'Bad Request');
});

test('without a built site, everything outside /api is a 404', async () => {
  for (const path of ['/', '/board', '/assets/app-C3x9.js']) {
    const response = await fetch(`${missing.origin}${path}`);

    assert.equal(response.status, 404, path);
    assert.equal(await response.text(), 'Not Found');
  }

  assert.equal((await missing.request('GET', '/api/health')).status, 200);
});

test("a file that can't be read is a 500 that says nothing more", async (t) => {
  const log = t.mock.method(console, 'error', () => undefined);
  const dir = join(root, 'broken');

  // Links to themselves, which exist but can't be followed.
  await mkdir(dir);
  await symlink('index.html', join(dir, 'index.html'));
  await symlink('robots.txt', join(dir, 'robots.txt'));

  const broken = await startTestApi(dir);
  t.after(() => broken.close());

  for (const path of ['/robots.txt', '/a/b']) {
    log.mock.resetCalls();

    const response = await fetch(`${broken.origin}${path}`);

    assert.equal(response.status, 500, path);
    assert.equal(await response.text(), 'Internal Server Error');
    assert.equal(log.mock.callCount(), 1);
  }
});

test('an error after the response has started cuts it short', async (t) => {
  const log = t.mock.method(console, 'error', () => undefined);
  const app = express();

  // Express doesn't log the error too.
  app.set('env', 'test');
  app.use((_req, res, next) => {
    res.write('partial');
    next();
  });
  addSiteRoutes(app, siteDir);

  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');

  const { port } = server.address() as AddressInfo;

  // The connection may drop before or after the client sees the headers.
  await assert.rejects(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/a/b`);
    await response.text();
  });
  assert.equal(log.mock.callCount(), 1);
});
