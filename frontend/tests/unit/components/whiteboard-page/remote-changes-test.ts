import { module, test } from 'qunit';
import { settled, waitUntil } from '@ember/test-helpers';
import { setupTest } from 'whiteboard-frontend/tests/helpers';
import {
  Deferred,
  NOT_FOUND,
  setupApi,
  type ApiAnswer,
} from 'whiteboard-frontend/tests/helpers/api';
import RemoteChanges, {
  MAX_READS,
} from 'whiteboard-frontend/components/whiteboard-page/remote-changes';
import type ApiService from 'whiteboard-frontend/services/api';
import type { StoredPath } from 'whiteboard-frontend/services/api';

/**
 * What was drawn:  a path's ID and data, or a removed path's ID.
 */
type Applied = ['put', string, string] | ['remove', string];

/**
 * @param id - its ID
 * @param d - its data
 * @returns a path, as stored
 */
function pathOf(id: string, d = 'M0 0L1 1'): StoredPath {
  return {
    id,
    whiteboardId: 'board',
    strokeColor: 'text-foreground',
    strokeWidth: 4,
    d,
  };
}

/**
 * @param call - a request's method and URL
 * @returns the path ID it reads
 */
function idIn(call: string): string {
  return call.replace('GET /api/paths/', '');
}

module('Unit | Component | whiteboard-page | remote-changes', function (hooks) {
  setupTest(hooks);
  const stub = setupApi(hooks);
  let applied: Applied[];
  let failures: number;
  let held: boolean;
  let writes: Set<string>;
  let remote: RemoteChanges;

  hooks.beforeEach(function () {
    applied = [];
    failures = 0;
    held = false;
    writes = new Set();
    stub().respond(({ call }) => ({
      status: 200,
      json: pathOf(idIn(call)),
    }));
    remote = new RemoteChanges({
      api: this.owner.lookup('service:api') as ApiService,
      pathQueue: {
        /**
         * @param id - a path's
         * @returns whether it has writes waiting
         */
        hasWrites: (id) => writes.has(id),
      },
      /**
       * @returns whether every change is held
       */
      isHeld: () => held,
      /**
       * @param path - as stored
       * @param path.id - its ID
       * @param path.d - its data
       * @returns how many were applied
       */
      put: ({ id, d }) => applied.push(['put', id, d]),
      /**
       * @param id - the path's
       * @returns how many were applied
       */
      remove: (id) => applied.push(['remove', id]),
      /**
       * @returns how many failures there were before
       */
      onFailed: () => failures++,
    });
  });

  hooks.afterEach(function () {
    remote.stop();
  });

  test('changes are applied in the order they came, each path read once', async function (assert) {
    held = true;
    remote.receive('a', false);
    remote.receive('b', false);
    remote.receive('a', false);
    remote.receive('c', false);
    await settled();
    assert.deepEqual(stub().calls, [], 'nothing while held');

    held = false;
    remote.drain();
    await settled();

    assert.deepEqual(stub().calls.map(idIn), ['a', 'b', 'c']);
    assert.deepEqual(applied, [
      ['put', 'a', 'M0 0L1 1'],
      ['put', 'b', 'M0 0L1 1'],
      ['put', 'c', 'M0 0L1 1'],
    ]);
  });

  test('a path is read again only if it changes again', async function (assert) {
    remote.receive('a', false);
    await settled();
    remote.drain();
    await settled();
    remote.receive('a', false);
    await settled();

    assert.deepEqual(stub().calls.map(idIn), ['a', 'a']);
    assert.strictEqual(applied.length, 2);
  });

  test('held while a read is in flight, those read after it are read again', async function (assert) {
    const slow = new Deferred<ApiAnswer>();
    stub().respond(({ call }) =>
      idIn(call) === 'a'
        ? slow.promise
        : { status: 200, json: pathOf(idIn(call)) },
    );
    remote.receive('a', false);
    remote.receive('b', false);
    await new Promise((resolve) => setTimeout(resolve, 20));

    held = true;
    remote.drain();
    held = false;
    slow.resolve({ status: 200, json: pathOf('a') });
    await settled();

    assert.deepEqual(stub().calls.map(idIn), ['a', 'b', 'b']);
    assert.deepEqual(applied, [
      ['put', 'a', 'M0 0L1 1'],
      ['put', 'b', 'M0 0L1 1'],
    ]);
  });

  test('changes are held during a drag, then read once it ends', async function (assert) {
    held = true;
    remote.receive('a', false);
    remote.receive('b', true);
    await settled();
    assert.deepEqual(stub().calls, []);
    assert.deepEqual(applied, [], 'even deletes');

    held = false;
    remote.drain();
    await settled();
    assert.deepEqual(stub().calls.map(idIn), ['a']);
    assert.deepEqual(applied, [
      ['remove', 'b'],
      ['put', 'a', 'M0 0L1 1'],
    ]);
  });

  test('a path with writes waiting is held until they are saved, others are not', async function (assert) {
    writes.add('a');
    remote.receive('a', false);
    remote.receive('b', false);
    remote.receive('c', true);
    await settled();
    assert.deepEqual(stub().calls.map(idIn), ['b']);
    assert.deepEqual(applied, [
      ['remove', 'c'],
      ['put', 'b', 'M0 0L1 1'],
    ]);

    writes.delete('a');
    remote.drain();
    await settled();
    assert.deepEqual(stub().calls.map(idIn), ['b', 'a']);
    assert.deepEqual(applied.at(-1), ['put', 'a', 'M0 0L1 1']);
  });

  test('a read that a hold starts during is not drawn, but read again after', async function (assert) {
    const slow = new Deferred<ApiAnswer>();
    stub().respond(() => slow.promise);
    remote.receive('a', false);
    await waitUntil(() => stub().inFlight === 1);

    writes.add('a');
    slow.resolve({ status: 200, json: pathOf('a', 'M1 1L2 2') });
    await settled();
    assert.deepEqual(applied, []);

    writes.delete('a');
    stub().respond(() => ({ status: 200, json: pathOf('a', 'M5 5L6 6') }));
    remote.drain();
    await settled();
    assert.strictEqual(stub().calls.length, 2);
    assert.deepEqual(applied, [['put', 'a', 'M5 5L6 6']]);
  });

  for (const [name, change] of [
    ['an edit here', (changes: RemoteChanges) => changes.touch('a')],
    [
      'another change elsewhere',
      (changes: RemoteChanges) => changes.receive('a', false),
    ],
  ] as const) {
    test(`a read made stale by ${name} is discarded, and done again`, async function (assert) {
      const slow = new Deferred<ApiAnswer>();
      let reads = 0;
      stub().respond(() =>
        reads++ === 0
          ? slow.promise
          : { status: 200, json: pathOf('a', 'M5 5L6 6') },
      );
      remote.receive('a', false);
      await waitUntil(() => stub().inFlight === 1);

      change(remote);
      slow.resolve({ status: 200, json: pathOf('a', 'M1 1L2 2') });
      await settled();

      assert.strictEqual(reads, 2);
      assert.deepEqual(applied, [['put', 'a', 'M5 5L6 6']]);
    });
  }

  test('a path read again keeps its place, as later ones wait for it', async function (assert) {
    const slow = new Deferred<ApiAnswer>();
    let readsOfA = 0;
    stub().respond(({ call }) => {
      const id = idIn(call);
      if (id === 'a' && readsOfA++ === 0) return slow.promise;
      return {
        status: 200,
        json: pathOf(id, id === 'a' ? 'M5 5L6 6' : undefined),
      };
    });
    remote.receive('a', false);
    remote.receive('b', false);
    await waitUntil(() => stub().inFlight === 1);
    assert.deepEqual(applied, [], 'b waits for a');

    remote.receive('a', false);
    slow.resolve({ status: 200, json: pathOf('a') });
    await settled();

    assert.deepEqual(stub().calls.map(idIn), ['a', 'b', 'a']);
    assert.deepEqual(applied, [
      ['put', 'a', 'M5 5L6 6'],
      ['put', 'b', 'M0 0L1 1'],
    ]);
  });

  test('a delete during a read is applied instead', async function (assert) {
    const slow = new Deferred<ApiAnswer>();
    stub().respond(() => slow.promise);
    remote.receive('a', false);
    await waitUntil(() => stub().inFlight === 1);

    remote.receive('a', true);
    slow.resolve({ status: 200, json: pathOf('a') });
    await settled();

    assert.strictEqual(stub().calls.length, 1);
    assert.deepEqual(applied, [['remove', 'a']]);
  });

  test('editing a path that is not pending changes nothing', async function (assert) {
    remote.touch('a');
    remote.drain();
    await settled();

    assert.deepEqual(stub().calls, []);
    assert.deepEqual(applied, []);
  });

  test('a delete makes no request', async function (assert) {
    remote.receive('a', true);
    await settled();

    assert.deepEqual(stub().calls, []);
    assert.deepEqual(applied, [['remove', 'a']]);
  });

  test('a path not found was deleted since', async function (assert) {
    stub().respond(({ call }) =>
      idIn(call) === 'a' ? NOT_FOUND : { status: 200, json: pathOf('b') },
    );
    remote.receive('a', false);
    remote.receive('b', false);
    await settled();

    assert.deepEqual(applied, [
      ['remove', 'a'],
      ['put', 'b', 'M0 0L1 1'],
    ]);
    assert.strictEqual(failures, 0);
  });

  for (const [name, failure] of [
    ['a 5xx', { status: 503 }],
    ['no response', 'offline'],
  ] as const) {
    test(`${name} drops what is pending, and asks for every path`, async function (assert) {
      held = true;
      for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
        remote.receive(id, false);
      }
      stub().respond(({ call }) =>
        idIn(call) === 'a' ? failure : { status: 200, json: pathOf('x') },
      );
      held = false;
      remote.drain();
      await settled();

      assert.strictEqual(failures, 1);
      assert.deepEqual(applied, [], 'the whole board is read instead');
      assert.strictEqual(stub().calls.length, MAX_READS, 'and nothing more');

      remote.drain();
      await settled();
      assert.strictEqual(stub().calls.length, MAX_READS);
    });
  }

  test(`at most ${MAX_READS} paths are read at once, and applied in order`, async function (assert) {
    const slow = new Deferred<void>();
    stub().respond(async ({ call }) => {
      await slow.promise;
      return { status: 200, json: pathOf(idIn(call)) };
    });
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const id of ids) remote.receive(id, false);
    await waitUntil(() => stub().inFlight === MAX_READS);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(stub().calls.length, MAX_READS);

    slow.resolve();
    await settled();
    assert.strictEqual(stub().mostInFlight, MAX_READS);
    assert.deepEqual(stub().calls.map(idIn), ids);
    assert.deepEqual(
      applied.map(([, id]) => id),
      ids,
    );
  });

  test('once stopped, nothing more is applied', async function (assert) {
    const slow = new Deferred<ApiAnswer>();
    stub().respond(() => slow.promise);
    remote.receive('a', false);
    await waitUntil(() => stub().inFlight === 1);

    remote.stop();
    remote.receive('b', true);
    slow.resolve({ status: 200, json: pathOf('a') });
    await settled();

    assert.deepEqual(applied, []);
  });
});
