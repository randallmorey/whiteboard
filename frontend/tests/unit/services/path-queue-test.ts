import { module, test } from 'qunit';
import { settled } from '@ember/test-helpers';
import { setupTest } from 'whiteboard-frontend/tests/helpers';
import {
  Deferred,
  setupApi,
  type ApiAnswer,
} from 'whiteboard-frontend/tests/helpers/api';
import PathQueueService, {
  RETRY_DELAYS,
} from 'whiteboard-frontend/services/path-queue';
import { CLIENT_ID } from 'whiteboard-frontend/utils/client-id';
import type { StoredPath } from 'whiteboard-frontend/services/api';

/**
 * Records its waits, which only end when told to.
 */
class TestQueue extends PathQueueService {
  /**
   * Each wait, in milliseconds.
   */
  delays: number[] = [];

  /**
   * Ends the last wait.
   */
  fire!: () => void;

  /**
   * @param callback - what to do
   * @param delay - after how long
   * @returns no timer
   */
  protected startTimer(callback: () => void, delay: number): number {
    this.delays.push(delay);
    this.fire = callback;
    return -1;
  }
}

/**
 * @param id - its ID
 * @returns a path
 */
function pathOf(id: string): StoredPath {
  return {
    id,
    whiteboardId: 'board',
    strokeColor: 'text-foreground',
    strokeWidth: 4,
    d: 'M0 0L1 1',
  };
}

/**
 * @returns whether leaving the page would ask for confirmation
 */
function asksToLeave(): boolean {
  return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
}

const OK: ApiAnswer = { status: 200, json: {} };
const REJECTED: ApiAnswer = {
  status: 422,
  json: { error: { code: 'validation_failed', message: 'No.' } },
};

module('Unit | Service | path-queue', function (hooks) {
  setupTest(hooks);
  const stub = setupApi(hooks);
  let queue: TestQueue;

  hooks.beforeEach(function () {
    this.owner.register('service:path-queue', TestQueue);
    queue = this.owner.lookup('service:path-queue') as TestQueue;
    stub().respond(() => OK);
  });

  test('it sends everything in order, one at a time', async function (assert) {
    queue.create(pathOf('a'));
    queue.update('a', { strokeColor: 'text-danger-500' });
    queue.create(pathOf('b'));
    queue.delete('a');
    assert.false(queue.isEmpty);
    await settled();

    assert.deepEqual(stub().requests, [
      {
        call: 'POST /api/paths',
        body: pathOf('a'),
        contentType: 'application/json',
        clientId: CLIENT_ID,
      },
      {
        call: 'PATCH /api/paths/a',
        body: { strokeColor: 'text-danger-500' },
        contentType: 'application/json',
        clientId: CLIENT_ID,
      },
      {
        call: 'POST /api/paths',
        body: pathOf('b'),
        contentType: 'application/json',
        clientId: CLIENT_ID,
      },
      { call: 'DELETE /api/paths/a', contentType: null, clientId: CLIENT_ID },
    ]);
    assert.strictEqual(stub().mostInFlight, 1);
    assert.true(queue.isEmpty);
  });

  test('a slow request holds back the rest', async function (assert) {
    const slow = new Deferred<ApiAnswer>();
    stub().respond(({ call }) =>
      call === 'POST /api/paths' ? slow.promise : OK,
    );

    queue.create(pathOf('a'));
    queue.update('a', { d: 'M1 1L2 2' });
    queue.delete('a');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(stub().calls, ['POST /api/paths']);

    slow.resolve({ status: 201, json: {} });
    await settled();
    assert.deepEqual(stub().calls, [
      'POST /api/paths',
      'PATCH /api/paths/a',
      'DELETE /api/paths/a',
    ]);
  });

  for (const [name, failure] of [
    ['no response', 'offline'],
    ['a 5xx without a JSON body', { status: 502, text: '<h1>Oops</h1>' }],
    ['a 500', { status: 500, json: { error: { code: 'internal_error' } } }],
  ] as const) {
    test(`${name} is retried in order, showing so until it succeeds`, async function (assert) {
      stub().respond(() => failure);

      queue.create(pathOf('a'));
      queue.create(pathOf('b'));
      await settled();
      assert.true(queue.isRetrying);
      assert.false(queue.hasRejected);
      assert.false(queue.isEmpty);
      assert.deepEqual(
        stub().requests.map(({ body }) => (body as StoredPath).id),
        ['a'],
      );

      queue.fire();
      await settled();
      assert.true(queue.isRetrying, 'still');

      stub().respond(() => OK);
      queue.fire();
      await settled();
      assert.false(queue.isRetrying);
      assert.true(queue.isEmpty);
      assert.deepEqual(
        stub().requests.map(({ body }) => (body as StoredPath).id),
        ['a', 'a', 'a', 'b'],
      );
    });
  }

  test('it waits longer after each failure, up to 10 seconds', async function (assert) {
    stub().respond(() => 'offline');
    queue.delete('a');
    await settled();
    for (let retry = 0; retry < 6; retry++) {
      queue.fire();
      await settled();
    }
    assert.deepEqual(
      queue.delays,
      [1000, 2000, 4000, 8000, 10000, 10000, 10000],
    );
    assert.deepEqual(RETRY_DELAYS, [1000, 2000, 4000, 8000, 10000]);

    stub().respond(({ call }) =>
      call === 'DELETE /api/paths/a' ? { status: 204 } : 'offline',
    );
    queue.delete('b');
    queue.fire();
    await settled();
    assert.strictEqual(queue.delays.at(-1), 1000, 'for another request');
  });

  test('it retries at once on coming back online, and only once', async function (assert) {
    stub().respond(() => 'offline');
    queue.delete('a');
    await settled();

    stub().respond(() => ({ status: 204 }));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
    await settled();

    assert.strictEqual(stub().calls.length, 2);
    assert.true(queue.isEmpty);
    assert.false(queue.isRetrying);
  });

  test('coming online does not send again what is being sent', async function (assert) {
    const slow = new Deferred<ApiAnswer>();
    stub().respond(() => slow.promise);
    queue.delete('a');
    window.dispatchEvent(new Event('online'));
    slow.resolve({ status: 204 });
    await settled();

    assert.strictEqual(stub().calls.length, 1);
  });

  test('a rejected request is dropped with the rest for its path, and never retried', async function (assert) {
    stub().respond(({ body }) =>
      (body as StoredPath | undefined)?.id === 'a' ? REJECTED : OK,
    );
    const drains: boolean[] = [];
    queue.onDrain((rejected) => drains.push(rejected));

    queue.create(pathOf('a'));
    queue.create(pathOf('b'));
    queue.update('a', { d: 'M1 1L2 2' });
    queue.update('b', { d: 'M1 1L2 2' });
    queue.delete('a');
    await settled();

    assert.deepEqual(stub().calls, [
      'POST /api/paths',
      'POST /api/paths',
      'PATCH /api/paths/b',
    ]);
    assert.true(queue.hasRejected);
    assert.false(queue.isRetrying);
    assert.true(queue.isEmpty);
    assert.deepEqual(queue.delays, []);
    assert.deepEqual(drains, [true], 'it says so once, when it empties');

    queue.delete('b');
    await settled();
    assert.deepEqual(drains, [true, false]);
  });

  test('a rejection after a failure stops retrying', async function (assert) {
    stub().respond(() => 'offline');
    queue.delete('a');
    await settled();
    stub().respond(() => REJECTED);
    queue.fire();
    await settled();

    assert.false(queue.isRetrying);
    assert.true(queue.isEmpty);
  });

  test('a drain callback is no longer called once it is removed', async function (assert) {
    let drains = 0;
    const unsubscribe = queue.onDrain(() => drains++);
    queue.delete('a');
    await settled();
    unsubscribe();
    queue.delete('b');
    await settled();

    assert.strictEqual(drains, 1);
  });

  test('leaving asks for confirmation only while there is something to save', async function (assert) {
    assert.false(asksToLeave(), 'nothing yet');

    stub().respond(() => 'offline');
    queue.create(pathOf('a'));
    assert.true(asksToLeave(), 'sending');
    await settled();
    assert.true(asksToLeave(), 'retrying');

    stub().respond(() => OK);
    queue.fire();
    await settled();
    assert.false(asksToLeave(), 'saved');

    stub().respond(() => REJECTED);
    queue.delete('a');
    await settled();
    assert.false(asksToLeave(), 'rejected');
  });

  test('it says which paths have changes waiting, until they are saved', async function (assert) {
    const slow = new Deferred<ApiAnswer>();
    stub().respond(() => slow.promise);
    queue.create(pathOf('a'));
    queue.update('b', {});

    assert.true(queue.hasWrites('a'), 'being sent');
    assert.true(queue.hasWrites('b'), 'waiting');
    assert.false(queue.hasWrites('c'));

    slow.resolve(OK);
    await settled();
    assert.false(queue.hasWrites('a'));
    assert.false(queue.hasWrites('b'));
  });

  test('its revision counts every change', async function (assert) {
    queue.create(pathOf('a'));
    queue.update('a', {});
    await settled();
    queue.delete('a');
    await settled();

    assert.strictEqual(queue.revision, 3);
  });

  test('a queue that is torn down stops', async function (assert) {
    stub().respond(() => 'offline');
    queue.create(pathOf('a'));
    await settled();
    (queue as unknown as { destroy(): void }).destroy();
    await settled();
    window.dispatchEvent(new Event('online'));

    assert.strictEqual(stub().calls.length, 1);
    assert.false(asksToLeave());
  });

  for (const [name, answer] of [
    ['succeeds', { status: 201, json: {} }],
    ['fails', 'offline'],
  ] as const) {
    test(`a queue torn down while a request is out sends nothing more once it ${name}`, async function (assert) {
      const slow = new Deferred<ApiAnswer>();
      stub().respond(({ call }) =>
        call === 'POST /api/paths' ? slow.promise : OK,
      );
      queue.create(pathOf('a'));
      queue.delete('a');
      await new Promise((resolve) => setTimeout(resolve, 20));

      (queue as unknown as { destroy(): void }).destroy();
      slow.resolve(answer);
      await settled();

      assert.deepEqual(stub().calls, ['POST /api/paths']);
      assert.deepEqual(queue.delays, [], 'nor waits to retry');
    });
  }
});
