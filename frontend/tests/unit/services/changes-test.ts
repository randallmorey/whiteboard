import { module, test } from 'qunit';
import { setupTest } from 'whiteboard-frontend/tests/helpers';
import {
  ALICE,
  BOB,
  setupChanges,
  TEST_IDENTITY,
} from 'whiteboard-frontend/tests/helpers/changes';
import {
  changesUrl,
  GONE,
  OPEN_TIMEOUT,
  parseChange,
  type ChangeHandlers,
  type Changes,
} from 'whiteboard-frontend/services/changes';
import { RETRY_DELAYS } from 'whiteboard-frontend/services/path-queue';
import { SEND_INTERVAL } from 'whiteboard-frontend/utils/presence';
import { CLIENT_ID } from 'whiteboard-frontend/utils/client-id';

/**
 * What a connection reported, in order.
 */
type Report = ['change', string, boolean] | ['open', boolean] | ['gone'];

/**
 * @param reports - where to record what's reported
 * @returns handlers that record it
 */
function recorder(reports: Report[]): ChangeHandlers {
  return {
    /**
     * @param id - the path's
     * @param deleted - whether it was deleted
     * @returns how many reports there are
     */
    onChange: (id, deleted) => reports.push(['change', id, deleted]),
    /**
     * @param isReconnect - whether it's a reconnect
     * @returns how many reports there are
     */
    onOpen: (isReconnect) => reports.push(['open', isReconnect]),
    /**
     * @returns how many reports there are
     */
    onGone: () => reports.push(['gone']),
  };
}

/**
 * @param changes - a connection
 * @returns whether its `opened` has settled, once pending callbacks have run
 */
async function hasOpened(changes: Changes): Promise<boolean> {
  let settled = false;
  void changes.opened.then(() => (settled = true));
  await Promise.resolve();
  await Promise.resolve();
  return settled;
}

module('Unit | Service | changes', function (hooks) {
  setupTest(hooks);
  const service = setupChanges(hooks);
  let reports: Report[];
  let open: Changes[];

  hooks.beforeEach(function () {
    reports = [];
    open = [];
    service().autoOpen = false;
  });

  hooks.afterEach(function () {
    for (const changes of open) changes.close();
  });

  /**
   * @param slug - the whiteboard's
   * @returns its changes, closed after the test
   */
  function connect(slug = 'team-planning'): Changes {
    const changes = service().connect(slug);
    open.push(changes);
    return changes;
  }

  test('it connects to the board on the same origin, with this tab’s ID', function (assert) {
    connect('a/b ?');

    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    assert.strictEqual(
      service().socket.url,
      `${scheme}//${location.host}/api/whiteboards/a%2Fb%20%3F/changes?clientId=${CLIENT_ID}`,
    );
    assert.strictEqual(
      changesUrl('b', { protocol: 'https:', host: 'example.com:8443' }),
      `wss://example.com:8443/api/whiteboards/b/changes?clientId=${CLIENT_ID}`,
    );
    assert.strictEqual(
      changesUrl('b', { protocol: 'http:', host: 'localhost:4200' }),
      `ws://localhost:4200/api/whiteboards/b/changes?clientId=${CLIENT_ID}`,
    );
  });

  test('it reads both messages, and ignores anything else', function (assert) {
    assert.deepEqual(parseChange('{"id":"a"}'), { id: 'a', deleted: false });
    assert.deepEqual(parseChange('{"id":"a","deleted":true}'), {
      id: 'a',
      deleted: true,
    });
    for (const data of [
      '',
      'nope',
      'null',
      '[]',
      '{"id":1}',
      '{}',
      null,
      '{"type":"cursor","id":"a"}',
    ]) {
      assert.strictEqual(parseChange(data), undefined, String(data));
    }
  });

  test('it says hello on every open, and sends nothing while closed', function (assert) {
    const changes = connect();
    changes.presence.moveCursor({ x: 1, y: 2 });
    const first = service().socket;
    first.open();
    changes.presence.moveCursor({ x: 3, y: 4 });
    service().fire(SEND_INTERVAL);
    first.drop();
    changes.presence.moveCursor({ x: 5, y: 6 });
    service().fire();
    service().socket.open();

    const hello = { type: 'hello' as const, ...TEST_IDENTITY };
    assert.deepEqual(first.said, [hello, { type: 'cursor', x: 3, y: 4 }]);
    assert.deepEqual(service().socket.said, [hello], 'nothing queued');
    assert.strictEqual(changes.presence.identity, TEST_IDENTITY);
  });

  test('messages with a type are about the others, not changes', function (assert) {
    const changes = connect();
    changes.attach(recorder(reports));
    service().socket.open();
    service().socket.welcome(ALICE);
    service().socket.peer({
      type: 'hello',
      from: BOB.id,
      name: BOB.name,
      color: BOB.color,
    });
    service().socket.peer({
      type: 'cursor',
      from: BOB.id,
      x: 1,
      y: 2,
      id: 'a',
    });
    service().socket.peer({ type: 'later', from: BOB.id, id: 'a' });

    assert.deepEqual(reports, [['open', false]]);
    assert.deepEqual(changes.presence.peers, [ALICE, BOB]);
    assert.deepEqual(changes.presence.cursors, [{ ...BOB, x: 1, y: 2 }]);
  });

  test('the others are forgotten as the socket closes, until its next welcome', function (assert) {
    const changes = connect();
    service().socket.open();
    service().socket.welcome(ALICE, BOB);
    service().socket.peer({ type: 'cursor', from: BOB.id, x: 1, y: 2 });
    service().socket.drop();

    assert.deepEqual(changes.presence.peers, []);
    assert.deepEqual(changes.presence.cursors, []);

    service().fire();
    service().socket.open();
    service().socket.welcome(BOB);
    assert.deepEqual(changes.presence.peers, [BOB], 'a fresh roster');

    changes.close();
    assert.deepEqual(changes.presence.peers, [], 'and once closed');
  });

  test('it reports changes and opens, once attached, buffering until then', function (assert) {
    const changes = connect();
    service().socket.open();
    service().socket.push({ id: 'a' });
    service().socket.push({ id: 'b', deleted: true });
    assert.deepEqual(reports, []);

    changes.attach(recorder(reports));
    service().socket.push({ id: 'a' });

    assert.deepEqual(reports, [
      ['open', false],
      ['change', 'a', false],
      ['change', 'b', true],
      ['change', 'a', false],
    ]);
  });

  test('opened settles on the first open, without waiting', async function (assert) {
    const changes = connect();
    assert.false(await hasOpened(changes));
    assert.deepEqual(service().delays, [OPEN_TIMEOUT]);

    service().socket.open();
    assert.true(await hasOpened(changes));
    assert.deepEqual(service().delays, [], 'the timeout is stopped');
  });

  test('opened settles after the timeout, and a later first open is a reconnect', async function (assert) {
    const changes = connect();
    changes.attach(recorder(reports));

    service().fire(OPEN_TIMEOUT);
    assert.true(await hasOpened(changes));

    service().socket.open();
    assert.deepEqual(reports, [['open', true]], 'what was listed may be stale');
  });

  test('it reconnects after 1, 2, 4, 8, then every 10 seconds, and opening resets that', function (assert) {
    const changes = connect();
    changes.attach(recorder(reports));
    service().socket.open();

    for (let retry = 0; retry < 6; retry++) {
      service().socket.fail();
      service().fire(service().delays.at(-1));
    }
    assert.strictEqual(service().sockets.length, 7);
    service().socket.open();
    service().socket.drop(1003);

    assert.deepEqual(service().delays, [RETRY_DELAYS[0]], 'after an open');
    assert.deepEqual(RETRY_DELAYS, [1000, 2000, 4000, 8000, 10000]);
    assert.deepEqual(reports, [
      ['open', false],
      ['open', true],
    ]);
  });

  test('it records each wait as it fails', function (assert) {
    connect();
    service().fire(OPEN_TIMEOUT);
    const delays: number[] = [];
    for (let retry = 0; retry < 6; retry++) {
      service().socket.fail();
      delays.push(...service().delays);
      service().fire();
    }

    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 10000, 10000]);
  });

  test('it reconnects at once on coming back online, and only once', function (assert) {
    connect();
    service().socket.open();
    service().socket.drop();

    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));

    assert.strictEqual(service().sockets.length, 2);
    assert.deepEqual(service().delays, [], 'the wait is stopped');
  });

  test('a stale socket’s events are ignored', function (assert) {
    const changes = connect();
    changes.attach(recorder(reports));
    const first = service().socket;
    first.open();
    first.drop();
    service().fire();

    first.push({ id: 'a' });
    first.drop();
    assert.deepEqual(reports, [['open', false]]);
    assert.deepEqual(service().delays, []);
  });

  test('4404 says the board is gone, and never reconnects', async function (assert) {
    const changes = connect();
    service().socket.open();
    service().socket.drop(GONE);
    changes.attach(recorder(reports));

    window.dispatchEvent(new Event('online'));
    assert.deepEqual(reports, [['open', false], ['gone']]);
    assert.strictEqual(service().sockets.length, 1);
    assert.deepEqual(service().delays, []);
    assert.true(await hasOpened(changes));
  });

  test('closing closes the socket, and stops reconnecting', function (assert) {
    const changes = connect();
    changes.attach(recorder(reports));
    service().socket.open();
    service().socket.drop();
    service().fire();

    const socket = service().socket;
    changes.close();
    changes.close();
    socket.push({ id: 'a' });
    window.dispatchEvent(new Event('online'));

    assert.true(socket.isClosed);
    assert.strictEqual(service().sockets.length, 2);
    assert.deepEqual(service().delays, []);
    assert.deepEqual(reports, [['open', false]]);
  });

  test('closing while waiting to reconnect stops the wait', function (assert) {
    const changes = connect();
    service().socket.fail();
    changes.close();
    window.dispatchEvent(new Event('online'));

    assert.strictEqual(service().sockets.length, 1);
    assert.deepEqual(service().delays, []);
  });
});
