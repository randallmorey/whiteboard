import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { type AddressInfo, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TestSocket, waitFor } from './testing.js';

/**
 * Makes the server exit normally on SIGTERM.  A process that a signal ends
 * doesn't write its coverage.
 */
const EXIT_ON_SIGTERM =
  'data:text/javascript,process.on("SIGTERM", () => process.exit())';

/**
 * How long a server may take to start, in milliseconds.
 */
const START_TIMEOUT = 20_000;

const folder = await mkdtemp(join(tmpdir(), 'whiteboard-index-'));
after(() => rm(folder, { recursive: true, force: true }));

/**
 * A server that runs in a process of its own.
 */
interface Run {
  /**
   * The process.
   */
  child: ChildProcess;

  /**
   * Resolves with the exit code once the process has ended.
   */
  exited: Promise<number | null>;

  /**
   * What it has printed so far, both output and errors.
   */
  printed: () => string;
}

/**
 * Runs the server, and stops it after the test.
 *
 * @param t the test
 * @param databasePath the path of its database
 * @param port its port, if set
 * @returns the running server
 */
function run(t: TestContext, databasePath: string, port?: number): Run {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_PATH: databasePath,
  };

  if (port === undefined) {
    delete env.PORT;
  } else {
    env.PORT = String(port);
  }

  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', EXIT_ON_SIGTERM, 'src/index.ts'],
    { cwd: fileURLToPath(new URL('..', import.meta.url)), env },
  );
  let text = '';

  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (data) => {
      text += String(data);
    });
  }

  const exited = once(child, 'close').then(([code]) => code as number | null);

  t.after(async () => {
    child.kill();
    await exited;
  });

  /**
   * @returns what the process has printed so far
   */
  const printed = (): string => text;

  return { child, exited, printed };
}

/**
 * Listens on a port that nothing else uses.
 *
 * @returns the listening server, and its port
 */
async function takePort(): Promise<{ server: Server; port: number }> {
  const server = createServer().listen(0);
  await once(server, 'listening');

  return { server, port: (server.address() as AddressInfo).port };
}

test('the server migrates its database, then serves the API and changes', async (t) => {
  const { server, port } = await takePort();
  server.close();
  await once(server, 'close');

  const path = join(folder, 'new', 'test.db');
  const listening = `Listening on http://localhost:${port}\n`;
  const first = run(t, path, port);

  await waitFor(() => first.printed().includes(listening), START_TIMEOUT);
  assert.match(first.printed(), /^Applied migration 001_init\.sql$/m);

  const origin = `http://localhost:${port}`;

  assert.equal((await fetch(`${origin}/api/health`)).status, 200);

  const created = await fetch(`${origin}/api/whiteboards`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"slug":"board"}',
  });

  assert.equal(created.status, 201);

  const socket = await TestSocket.open(
    `ws://localhost:${port}/api/whiteboards/board/changes?clientId=11111111-1111-4111-8111-111111111111`,
  );

  await socket.close();
  first.child.kill();
  assert.equal(await first.exited, 0);

  // The next start finds the same database, with nothing to migrate.
  const second = run(t, path, port);

  await waitFor(() => second.printed().includes(listening), START_TIMEOUT);
  assert.doesNotMatch(second.printed(), /Applied migration/);
  assert.equal((await fetch(`${origin}/api/whiteboards/board`)).status, 200);
});

test("a database that can't be opened ends the process with an explanation", async (t) => {
  const file = join(folder, 'file');
  await writeFile(file, '');

  // A file can't be a folder.  The process ends before it would listen on
  // the default port.
  const { exited, printed } = run(t, join(file, 'test.db'));

  assert.equal(await exited, 1);
  assert.match(printed(), /Couldn't prepare the database\./);
  assert.doesNotMatch(printed(), /Listening/);
});

test('a port in use ends the process with the error', async (t) => {
  const { server, port } = await takePort();
  t.after(() => server.close());

  const { exited, printed } = run(t, join(folder, 'port.db'), port);

  assert.equal(await exited, 1);
  assert.match(printed(), /EADDRINUSE/);
  assert.doesNotMatch(printed(), /Listening/);
});
