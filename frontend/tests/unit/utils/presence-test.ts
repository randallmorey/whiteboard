import { module, test } from 'qunit';
import {
  MAX_STROKE_POINTS,
  parsePeerMessage,
  Presence,
  SEND_INTERVAL,
  SWEEP_INTERVAL,
  type ClientMessage,
  type LiveStroke,
  type PeerMessage,
} from 'whiteboard-frontend/utils/presence';

const SELF = { name: 'Test Tab', color: '#0369a1' };
const ALICE = { id: 'conn-alice', name: 'Brave Otter', color: '#b91c1c' };
const BOB = { id: 'conn-bob', name: 'Calm Heron', color: '#15803d' };
const STROKE: LiveStroke = {
  id: '6f9c1b2a-3d4e-4f50-8a61-7b8c9d0e1f23',
  strokeColor: 'text-danger-500',
  strokeWidth: 8,
};
const OTHER_STROKE = '0a1b2c3d-4e5f-4061-8728-394a5b6c7d8e';

/**
 * A presence, with fake timers and a socket that can be closed.
 */
class Harness {
  /**
   * What was sent, oldest first.
   */
  sent: ClientMessage[] = [];

  /**
   * Whether the socket is open.
   */
  isOpen = true;

  /**
   * The paths drawn, by ID.
   */
  drawn = new Set<string>();

  /**
   * Pending timers, by ID.
   */
  timers = new Map<number, { callback: () => void; delay: number }>();

  /**
   * The last timer's ID.
   */
  lastTimer = 0;

  /**
   * Under test.
   */
  presence = new Presence({
    identity: SELF,
    /**
     * @param message - what to send
     * @returns whether it was sent
     */
    send: (message) => {
      if (this.isOpen) this.sent.push(message);
      return this.isOpen;
    },
    /**
     * @param id - a path's
     * @returns whether it's drawn
     */
    isDrawn: (id) => this.drawn.has(id),
    platform: {
      /**
       * @param callback - what to do
       * @param delay - after how long
       * @returns the timer's ID
       */
      startTimer: (callback, delay) => {
        this.timers.set(++this.lastTimer, { callback, delay });
        return this.lastTimer;
      },
      /**
       * @param id - a timer's ID, if there is one
       */
      stopTimer: (id) => {
        if (id !== undefined) this.timers.delete(id);
      },
    },
  });

  /**
   * @returns how long each pending timer waits
   */
  get delays(): number[] {
    return [...this.timers.values()].map(({ delay }) => delay);
  }

  /**
   * Fires the pending timers that wait this long, but not those they start.
   *
   * @param delay - how long
   */
  fire(delay: number): void {
    for (const [id, timer] of [...this.timers]) {
      if (timer.delay !== delay || !this.timers.delete(id)) continue;
      timer.callback();
    }
  }

  /**
   * @returns what was sent since last asked
   */
  take(): ClientMessage[] {
    const { sent } = this;
    this.sent = [];
    return sent;
  }

  /**
   * As the server relays a message.
   *
   * @param message - the message
   */
  receive(message: PeerMessage): void {
    this.presence.receive(message);
  }
}

module('Unit | Utility | presence', function (hooks) {
  let h: Harness;

  hooks.beforeEach(function () {
    h = new Harness();
  });

  hooks.afterEach(function () {
    h.presence.close();
  });

  module('sending the cursor', function () {
    test('it is sent at once, then at most every interval, with only the latest', function (assert) {
      h.presence.moveCursor({ x: 1.234, y: 5.678 });
      assert.deepEqual(h.take(), [{ type: 'cursor', x: 1.23, y: 5.68 }]);
      assert.deepEqual(h.delays, [SEND_INTERVAL]);

      h.presence.moveCursor({ x: 2, y: 2 });
      h.presence.moveCursor({ x: 3, y: 3 });
      assert.deepEqual(h.take(), [], 'held');

      h.fire(SEND_INTERVAL);
      assert.deepEqual(h.take(), [{ type: 'cursor', x: 3, y: 3 }]);
      assert.deepEqual(h.delays, [SEND_INTERVAL], 'spaced out again');

      h.fire(SEND_INTERVAL);
      assert.deepEqual(h.take(), []);
      assert.deepEqual(h.delays, [], 'and stops, with nothing to send');

      h.presence.moveCursor({ x: 4, y: 4 });
      assert.deepEqual(h.take(), [{ type: 'cursor', x: 4, y: 4 }], 'at once');
    });

    test('it is sent only when it moves', function (assert) {
      h.presence.moveCursor({ x: 1, y: 1 });
      h.presence.moveCursor({ x: 1.001, y: 0.999 });
      h.presence.moveCursor({ x: 2, y: 2 });
      h.presence.moveCursor({ x: 1, y: 1 });
      h.fire(SEND_INTERVAL);

      assert.deepEqual(
        h.take(),
        [{ type: 'cursor', x: 1, y: 1 }],
        'back where it was sent, before it went',
      );

      h.presence.moveCursor({ x: 1, y: 1 });
      assert.deepEqual(h.take(), []);
    });

    test('it is gone once, only if it was shown, and dropped if pending', function (assert) {
      h.presence.moveCursor(null);
      assert.deepEqual(h.take(), [], 'never shown');

      h.presence.moveCursor({ x: 1, y: 1 });
      h.presence.moveCursor({ x: 2, y: 2 });
      h.presence.moveCursor(null);
      h.presence.moveCursor(null);
      h.fire(SEND_INTERVAL);

      assert.deepEqual(h.take(), [
        { type: 'cursor', x: 1, y: 1 },
        { type: 'cursorGone' },
      ]);

      h.presence.moveCursor({ x: 1, y: 1 });
      assert.deepEqual(
        h.take(),
        [{ type: 'cursor', x: 1, y: 1 }],
        'shown again where it was',
      );
    });

    test('it is gone as the tab hides or blurs', function (assert) {
      h.presence.moveCursor({ x: 1, y: 1 });
      window.dispatchEvent(new Event('blur'));
      h.fire(SEND_INTERVAL);
      h.presence.moveCursor({ x: 2, y: 2 });
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      try {
        document.dispatchEvent(new Event('visibilitychange'));
      } finally {
        // Back to the prototype's.
        Reflect.deleteProperty(document, 'visibilityState');
      }

      assert.deepEqual(h.take(), [
        { type: 'cursor', x: 1, y: 1 },
        { type: 'cursorGone' },
        { type: 'cursor', x: 2, y: 2 },
        { type: 'cursorGone' },
      ]);

      h.presence.close();
      window.dispatchEvent(new Event('blur'));
      assert.deepEqual(h.take(), [], 'not once closed');
    });

    test('nothing is queued while the socket is closed', function (assert) {
      h.isOpen = false;
      h.presence.moveCursor({ x: 1, y: 1 });
      h.presence.drawStroke(STROKE, { x: 1, y: 1 });
      h.presence.endStroke(STROKE.id, false);
      h.presence.moveCursor(null);
      h.fire(SEND_INTERVAL);
      h.isOpen = true;
      h.fire(SEND_INTERVAL);
      h.presence.reset();
      h.presence.moveCursor(null);

      assert.deepEqual(h.take(), []);

      h.presence.moveCursor({ x: 1, y: 1 });
      assert.deepEqual(
        h.take(),
        [{ type: 'cursor', x: 1, y: 1 }],
        'what failed is sent afresh',
      );
    });

    test('a reset drops what was pending', function (assert) {
      h.presence.moveCursor({ x: 1, y: 1 });
      h.presence.moveCursor({ x: 2, y: 2 });
      h.presence.reset();
      h.fire(SEND_INTERVAL);

      assert.deepEqual(h.take(), [{ type: 'cursor', x: 1, y: 1 }]);
      assert.deepEqual(h.delays, []);
    });

    test('a coordinate out of range is not sent', function (assert) {
      h.presence.moveCursor({ x: 1e8, y: 1 });
      h.presence.moveCursor({ x: Number.NaN, y: 1 });
      h.presence.drawStroke(STROKE, { x: 1, y: -1e8 });

      assert.deepEqual(h.take(), []);
    });
  });

  module('sending a live stroke', function () {
    test('it sends only new points, batched, then its end', function (assert) {
      const { id: pathId, strokeColor, strokeWidth } = STROKE;
      const stroke = {
        type: 'stroke' as const,
        pathId,
        strokeColor,
        strokeWidth,
      };
      h.presence.drawStroke(STROKE, { x: 1, y: 1 });
      h.presence.drawStroke(STROKE, { x: 2, y: 2.005 });
      h.presence.drawStroke(STROKE, { x: 3, y: 3 });
      assert.deepEqual(h.take(), [{ ...stroke, points: [1, 1] }], 'the first');

      h.fire(SEND_INTERVAL);
      assert.deepEqual(h.take(), [{ ...stroke, points: [2, 2.01, 3, 3] }]);

      h.presence.drawStroke(STROKE, { x: 4, y: 4 });
      h.presence.endStroke(STROKE.id, false);
      assert.deepEqual(
        h.take(),
        [
          { ...stroke, points: [4, 4] },
          { type: 'strokeEnd', pathId, cancelled: false },
        ],
        'its last points, first',
      );

      h.fire(SEND_INTERVAL);
      assert.deepEqual(h.take(), []);
    });

    test('a cancelled stroke drops its last points', function (assert) {
      h.presence.drawStroke(STROKE, { x: 1, y: 1 });
      h.presence.drawStroke(STROKE, { x: 2, y: 2 });
      h.presence.endStroke(STROKE.id, true);
      h.fire(SEND_INTERVAL);

      assert.deepEqual(
        h.take().map(({ type }) => type),
        ['stroke', 'strokeEnd'],
      );
      assert.deepEqual(h.sent, []);
      h.presence.drawStroke(STROKE, { x: 1, y: 1 });
      h.presence.endStroke(STROKE.id, true);
      assert.deepEqual(h.take().at(-1), {
        type: 'strokeEnd',
        pathId: STROKE.id,
        cancelled: true,
      });
    });

    test('a stroke none of which was sent sends no end', function (assert) {
      h.isOpen = false;
      h.presence.drawStroke(STROKE, { x: 1, y: 1 });
      h.isOpen = true;
      h.presence.endStroke(STROKE.id, false);
      h.presence.endStroke(OTHER_STROKE, true);

      assert.deepEqual(h.take(), []);
    });

    test('a full batch goes at once, split as one message can take', function (assert) {
      for (let i = 0; i <= MAX_STROKE_POINTS + 2; i++) {
        h.presence.drawStroke(STROKE, { x: i, y: i });
      }
      const sent = h.take() as Extract<ClientMessage, { type: 'stroke' }>[];

      assert.deepEqual(
        sent.map(({ points }) => points.length / 2),
        [1, MAX_STROKE_POINTS],
      );
      h.fire(SEND_INTERVAL);
      const [rest] = h.take() as Extract<ClientMessage, { type: 'stroke' }>[];
      assert.deepEqual(rest?.points, [129, 129, 130, 130]);
    });

    test('another stroke sends what was left of the last', function (assert) {
      h.presence.drawStroke(STROKE, { x: 1, y: 1 });
      h.presence.drawStroke(STROKE, { x: 2, y: 2 });
      h.presence.drawStroke({ ...STROKE, id: OTHER_STROKE }, { x: 9, y: 9 });

      assert.deepEqual(
        h
          .take()
          .map((message) => [
            'pathId' in message && message.pathId,
            'points' in message && message.points,
          ]),
        [
          [STROKE.id, [1, 1]],
          [STROKE.id, [2, 2]],
        ],
      );
      h.fire(SEND_INTERVAL);
      assert.deepEqual(
        h.take().map((message) => 'pathId' in message && message.pathId),
        [OTHER_STROKE],
      );
    });

    test('cursor and stroke share the spacing', function (assert) {
      h.presence.moveCursor({ x: 1, y: 1 });
      h.presence.drawStroke(STROKE, { x: 1, y: 1 });
      h.presence.moveCursor({ x: 2, y: 2 });
      h.presence.drawStroke(STROKE, { x: 2, y: 2 });

      assert.deepEqual(
        h.take().map(({ type }) => type),
        ['cursor'],
      );
      h.fire(SEND_INTERVAL);
      assert.deepEqual(
        h.take().map(({ type }) => type),
        ['cursor', 'stroke'],
      );
      assert.deepEqual(h.delays, [SEND_INTERVAL]);
    });
  });

  module('showing the others', function () {
    test('welcome, hello and bye make the roster', function (assert) {
      h.receive({ type: 'welcome', peers: [ALICE] });
      assert.deepEqual(h.presence.peers, [ALICE]);
      assert.strictEqual(h.presence.count, 2);

      h.receive({
        type: 'hello',
        from: BOB.id,
        name: BOB.name,
        color: BOB.color,
      });
      assert.deepEqual(h.presence.peers, [ALICE, BOB]);

      h.receive({ type: 'bye', from: ALICE.id });
      assert.deepEqual(h.presence.peers, [BOB]);

      h.receive({ type: 'welcome', peers: [] });
      assert.deepEqual(h.presence.peers, [], 'a welcome starts afresh');
      assert.strictEqual(h.presence.identity, SELF);
    });

    test('cursors show until gone, or their peer leaves', function (assert) {
      h.receive({ type: 'welcome', peers: [ALICE, BOB] });
      h.receive({ type: 'cursor', from: ALICE.id, x: 1, y: 2 });
      h.receive({ type: 'cursor', from: BOB.id, x: 3, y: 4 });
      h.receive({ type: 'cursor', from: ALICE.id, x: 5, y: 6 });
      h.receive({ type: 'cursor', from: 'conn-unknown', x: 5, y: 6 });

      assert.deepEqual(h.presence.cursors, [
        { ...ALICE, x: 5, y: 6 },
        { ...BOB, x: 3, y: 4 },
      ]);

      h.receive({ type: 'cursorGone', from: ALICE.id });
      assert.deepEqual(h.presence.cursors, [{ ...BOB, x: 3, y: 4 }]);

      h.receive({ type: 'bye', from: BOB.id });
      assert.deepEqual(h.presence.cursors, []);
    });

    test('a live stroke grows, and goes as it is cancelled, or its peer leaves', function (assert) {
      const { id: pathId, strokeColor, strokeWidth } = STROKE;
      const stroke = {
        type: 'stroke' as const,
        from: ALICE.id,
        pathId,
        strokeColor,
        strokeWidth,
      };
      h.receive({ type: 'welcome', peers: [ALICE, BOB] });
      h.receive({ ...stroke, points: [1, 1] });
      assert.deepEqual(h.presence.previews, [
        { id: pathId, strokeColor, strokeWidth, d: 'M1 1L1 1' },
      ]);

      h.receive({ ...stroke, points: [2, 2, 3.5, 3] });
      assert.deepEqual(
        h.presence.previews.map(({ d }) => d),
        ['M1 1L1 1L2 2L3.5 3'],
      );

      h.receive({ ...stroke, from: BOB.id, points: [9, 9] });
      h.receive({
        type: 'strokeEnd',
        from: BOB.id,
        pathId,
        cancelled: true,
      });
      assert.deepEqual(
        h.presence.previews.map(({ d }) => d),
        ['M1 1L1 1L2 2L3.5 3'],
        'only its own peer can add to it, or end it',
      );

      h.receive({ type: 'strokeEnd', from: ALICE.id, pathId, cancelled: true });
      assert.deepEqual(h.presence.previews, [], 'cancelled');

      h.receive({ ...stroke, points: [1, 1] });
      h.receive({ type: 'bye', from: ALICE.id });
      assert.deepEqual(h.presence.previews, [], 'left');
    });

    test('a saved stroke shows until its path lands, whichever comes first', function (assert) {
      const { id: pathId, strokeColor, strokeWidth } = STROKE;
      const stroke = {
        type: 'stroke' as const,
        from: ALICE.id,
        pathId,
        strokeColor,
        strokeWidth,
      };
      h.receive({ type: 'welcome', peers: [ALICE] });
      h.receive({ ...stroke, points: [1, 1] });
      h.receive({
        type: 'strokeEnd',
        from: ALICE.id,
        pathId,
        cancelled: false,
      });
      assert.strictEqual(h.presence.previews.length, 1, 'saved, not landed');

      h.presence.landed(pathId);
      h.drawn.add(pathId);
      assert.deepEqual(h.presence.previews, [], 'landed');

      h.receive({ ...stroke, points: [2, 2] });
      assert.deepEqual(h.presence.previews, [], 'late points are ignored');
    });

    test('what has not changed for a while is swept away', function (assert) {
      const { id: pathId, strokeColor, strokeWidth } = STROKE;
      h.receive({ type: 'welcome', peers: [ALICE, BOB] });
      h.receive({ type: 'cursor', from: ALICE.id, x: 1, y: 2 });
      h.receive({
        type: 'stroke',
        from: BOB.id,
        pathId,
        strokeColor,
        strokeWidth,
        points: [1, 1],
      });
      assert.deepEqual(h.delays, [SWEEP_INTERVAL], 'one timer for both');

      h.fire(SWEEP_INTERVAL);
      h.receive({ type: 'cursor', from: ALICE.id, x: 3, y: 4 });
      h.fire(SWEEP_INTERVAL);
      assert.strictEqual(h.presence.cursors.length, 1, 'updated meanwhile');
      assert.deepEqual(h.presence.previews, [], 'not updated since');

      h.fire(SWEEP_INTERVAL);
      assert.deepEqual(h.presence.cursors, []);
      assert.deepEqual(h.delays, [], 'and stops, with nothing to sweep');
      assert.deepEqual(h.presence.peers, [ALICE, BOB], 'who stay');
    });

    test('a reset forgets the others, and what they showed', function (assert) {
      h.receive({ type: 'welcome', peers: [ALICE] });
      h.receive({ type: 'cursor', from: ALICE.id, x: 1, y: 2 });
      h.presence.reset();

      assert.deepEqual(h.presence.peers, []);
      assert.deepEqual(h.presence.cursors, []);
      assert.deepEqual(h.delays, []);
    });
  });

  test('it reads only well-formed peer messages', function (assert) {
    const { id: pathId, strokeColor, strokeWidth } = STROKE;
    const valid: Record<string, unknown>[] = [
      {
        type: 'welcome',
        peers: [{ from: 'a', name: 'Ann', color: '#b91c1c' }],
      },
      { type: 'hello', from: 'a', name: 'Ann', color: '#b91c1c' },
      { type: 'bye', from: 'a' },
      { type: 'cursor', from: 'a', x: 1, y: -2 },
      { type: 'cursorGone', from: 'a' },
      {
        type: 'stroke',
        from: 'a',
        pathId,
        strokeColor,
        strokeWidth,
        points: [1, 2],
      },
      { type: 'strokeEnd', from: 'a', pathId, cancelled: false },
    ];
    for (const message of valid) {
      assert.notStrictEqual(
        parsePeerMessage(message),
        undefined,
        String(message['type']),
      );
    }
    assert.deepEqual(parsePeerMessage(valid[0] ?? {}), {
      type: 'welcome',
      peers: [{ id: 'a', name: 'Ann', color: '#b91c1c' }],
    });

    const invalid: Record<string, unknown>[] = [
      { type: 'nope', from: 'a' },
      { type: 'welcome', peers: [{ from: 'a', name: 'Ann' }] },
      { type: 'welcome', peers: 'a' },
      { type: 'hello', name: 'Ann', color: '#b91c1c' },
      { type: 'hello', from: 'a', name: '', color: '#b91c1c' },
      { type: 'hello', from: 'a', name: 'Ann', color: 'red' },
      { type: 'hello', from: 'a', name: 'Ann', color: 'url(#x)' },
      { type: 'cursor', from: 'a', x: '1', y: 2 },
      { type: 'cursor', from: 'a', x: 1e8, y: 2 },
      {
        type: 'stroke',
        from: 'a',
        pathId,
        strokeColor: 'red',
        strokeWidth,
        points: [1, 2],
      },
      {
        type: 'stroke',
        from: 'a',
        pathId,
        strokeColor,
        strokeWidth: 3,
        points: [1, 2],
      },
      {
        type: 'stroke',
        from: 'a',
        pathId,
        strokeColor,
        strokeWidth,
        points: [1],
      },
      {
        type: 'stroke',
        from: 'a',
        pathId,
        strokeColor,
        strokeWidth,
        points: [],
      },
      { type: 'stroke', from: 'a', strokeColor, strokeWidth, points: [1, 2] },
      { type: 'strokeEnd', from: 'a', pathId, cancelled: 'no' },
    ];
    for (const message of invalid) {
      assert.strictEqual(
        parsePeerMessage(message),
        undefined,
        JSON.stringify(message),
      );
    }
  });
});
