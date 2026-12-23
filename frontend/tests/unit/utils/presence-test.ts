import { module, test } from 'qunit';
import {
  MAX_EDIT_PATHS,
  MAX_LIVE_EDIT_PATHS,
  MAX_RESHAPES,
  MAX_RESHAPE_POINTS,
  MAX_STROKE_POINTS,
  parsePeerMessage,
  Presence,
  SEND_INTERVAL,
  SWEEP_INTERVAL,
  type ClientMessage,
  type LiveEditPaths,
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
const COPY = '1b2c3d4e-5f60-4172-8839-4a5b6c7d8e9f';
const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/**
 * @param count - how many
 * @returns that many made-up path IDs
 */
function uuids(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
}

/**
 * @param dx - across
 * @param dy - down
 * @returns a move by that much
 */
function moveBy(dx: number, dy: number) {
  return { ...IDENTITY, e: dx, f: dy };
}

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
   * Message types the socket won't take, as though it closed just as
   * one was sent.
   */
  refused = new Set<string>();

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
      const taken = this.isOpen && !this.refused.has(message.type);
      if (taken) this.sent.push(message);
      return taken;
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

    test('a move to where it is already going changes nothing', function (assert) {
      h.presence.moveCursor({ x: 1, y: 1 });
      h.presence.moveCursor({ x: 2, y: 2 });
      h.presence.moveCursor({ x: 2.001, y: 2 });
      h.fire(SEND_INTERVAL);

      assert.deepEqual(h.take(), [
        { type: 'cursor', x: 1, y: 1 },
        { type: 'cursor', x: 2, y: 2 },
      ]);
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

    test('it stays as the tab shows again', function (assert) {
      h.presence.moveCursor({ x: 1, y: 1 });
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      try {
        document.dispatchEvent(new Event('visibilitychange'));
      } finally {
        // Back to the prototype's.
        Reflect.deleteProperty(document, 'visibilityState');
      }
      h.fire(SEND_INTERVAL);

      assert.deepEqual(h.take(), [{ type: 'cursor', x: 1, y: 1 }]);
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

  module('sending a live edit', function () {
    test('a transform names its paths once, then is sent at once, then spaced out, only as it changes', function (assert) {
      const paths: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [],
        follows: [],
      };
      h.presence.transformEdit(paths, moveBy(1.234, 0));
      h.presence.transformEdit(paths, moveBy(2, 0));
      h.presence.transformEdit(paths, moveBy(3, 0));
      assert.deepEqual(h.take(), [
        { type: 'edit', ids: [STROKE.id], copies: [] },
        { type: 'transform', matrix: [1, 0, 0, 1, 1.23, 0] },
      ]);

      h.fire(SEND_INTERVAL);
      assert.deepEqual(h.take(), [
        { type: 'transform', matrix: [1, 0, 0, 1, 3, 0] },
      ]);

      h.presence.transformEdit(paths, moveBy(3.001, 0));
      h.presence.transformEdit(paths, { ...IDENTITY, a: 0.9999999, e: 3 });
      h.fire(SEND_INTERVAL);
      assert.deepEqual(h.take(), [], 'unchanged, to the precision sent');

      h.presence.transformEdit(paths, moveBy(4, 0));
      h.presence.transformEdit(paths, moveBy(5, 0));
      h.presence.endEdit(false);
      assert.deepEqual(
        h.take(),
        [
          { type: 'transform', matrix: [1, 0, 0, 1, 4, 0] },
          { type: 'transform', matrix: [1, 0, 0, 1, 5, 0] },
          { type: 'editEnd', cancelled: false },
        ],
        'what was pending, then its end',
      );
      h.fire(SEND_INTERVAL);
      assert.deepEqual(h.take(), []);
    });

    test('a cancelled transform drops what was pending', function (assert) {
      const paths: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [COPY],
        reshapes: [],
        follows: [],
      };
      h.presence.transformEdit(paths, moveBy(1, 1));
      h.presence.transformEdit(paths, moveBy(2, 2));
      h.presence.endEdit(true);
      h.fire(SEND_INTERVAL);

      assert.deepEqual(h.take(), [
        { type: 'edit', ids: [STROKE.id], copies: [COPY] },
        { type: 'transform', matrix: [1, 0, 0, 1, 1, 1] },
        { type: 'editEnd', cancelled: true },
      ]);
      h.presence.endEdit(true);
      assert.deepEqual(h.take(), [], 'once');
    });

    test('a transform out of range, or already going, is not sent again', function (assert) {
      const paths: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [],
        follows: [],
      };
      h.presence.transformEdit(paths, moveBy(1, 0));
      h.presence.transformEdit(paths, moveBy(2, 0));
      h.presence.transformEdit(paths, moveBy(2.001, 0));
      h.presence.transformEdit(paths, moveBy(1e8, 0));
      h.fire(SEND_INTERVAL);

      assert.deepEqual(h.take(), [
        { type: 'edit', ids: [STROKE.id], copies: [] },
        { type: 'transform', matrix: [1, 0, 0, 1, 1, 0] },
        { type: 'transform', matrix: [1, 0, 0, 1, 2, 0] },
      ]);
    });

    test('a transform the socket did not take is not counted as sent', function (assert) {
      const paths: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [],
        follows: [],
      };
      h.presence.transformEdit(paths, moveBy(1, 0));
      h.presence.transformEdit(paths, moveBy(2, 0));
      h.isOpen = false;
      h.fire(SEND_INTERVAL);
      h.isOpen = true;
      h.presence.transformEdit(paths, moveBy(1, 0));
      h.fire(SEND_INTERVAL);

      assert.deepEqual(
        h.take(),
        [
          { type: 'edit', ids: [STROKE.id], copies: [] },
          { type: 'transform', matrix: [1, 0, 0, 1, 1, 0] },
        ],
        'back where it was last sent',
      );
    });

    test('a long selection is named in several messages, and one too long not at all', function (assert) {
      const ids = uuids(MAX_EDIT_PATHS * 2 + 3);
      h.presence.transformEdit(
        { ids, copies: [], reshapes: [], follows: [] },
        moveBy(1, 1),
      );
      const named = h
        .take()
        .filter(
          (message): message is Extract<ClientMessage, { type: 'edit' }> =>
            message.type === 'edit',
        );
      assert.deepEqual(
        named.map((message) => message.ids.length),
        [MAX_EDIT_PATHS, MAX_EDIT_PATHS, 3],
      );
      assert.deepEqual(
        named.flatMap((message) => message.ids),
        ids,
      );
      h.presence.endEdit(false);
      h.take();

      const tooMany = {
        ids: uuids(MAX_LIVE_EDIT_PATHS + 1),
        copies: [],
        reshapes: [],
        follows: [],
      };
      h.presence.transformEdit(tooMany, moveBy(1, 1));
      h.fire(SEND_INTERVAL);
      h.presence.transformEdit(tooMany, moveBy(2, 2));
      h.presence.endEdit(false);
      assert.deepEqual(h.take(), [], 'only its result is seen');
    });

    test('the arrows that follow are named after the paths, before the transform', function (assert) {
      const ids = uuids(MAX_EDIT_PATHS + 2);
      const paths: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [],
        follows: ids.map((id, index) => ({
          id,
          ends: index % 2 ? 'start' : 'end',
        })),
      };
      h.presence.transformEdit(paths, moveBy(1, 1));

      const sent = h.take();
      assert.deepEqual(
        sent.map(({ type }) => type),
        ['edit', 'follow', 'follow', 'transform'],
      );
      assert.deepEqual(sent[2], {
        type: 'follow',
        ids: ids.slice(MAX_EDIT_PATHS),
        ends: ['end', 'start'],
      });
      assert.deepEqual(
        sent.flatMap((message) =>
          message.type === 'follow' ? message.ids : [],
        ),
        ids,
        'each named once, in order',
      );
    });

    test('a path only some of whose points move is named by them, after those moved whole', function (assert) {
      const paths: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [
          { id: OTHER_STROKE, anchors: [1, 2], handle: null },
          { id: COPY, anchors: [4], handle: 'in' },
        ],
        follows: [{ id: uuids(1)[0] ?? '', ends: 'end' }],
      };
      h.presence.transformEdit(paths, moveBy(1, 1));

      const sent = h.take();
      assert.deepEqual(
        sent.map(({ type }) => type),
        ['edit', 'reshape', 'reshape', 'follow', 'transform'],
      );
      assert.deepEqual(sent.slice(1, 3), [
        { type: 'reshape', id: OTHER_STROKE, anchors: [1, 2], handle: null },
        { type: 'reshape', id: COPY, anchors: [4], handle: 'in' },
      ]);
    });

    test('many points are named in several messages, and too many not at all', function (assert) {
      /**
       * @param count - how many points
       * @returns a path with that many moving, and nothing else
       */
      const reshaping = (count: number): LiveEditPaths => ({
        ids: [],
        copies: [],
        reshapes: [
          {
            id: STROKE.id,
            anchors: Array.from({ length: count }, (_, index) => index),
            handle: null,
          },
        ],
        follows: [],
      });
      const most = MAX_RESHAPES * MAX_RESHAPE_POINTS;
      h.presence.transformEdit(reshaping(most), moveBy(1, 1));
      const sent = h
        .take()
        .flatMap((message) =>
          message.type === 'reshape' ? [message.anchors] : [],
        );
      assert.strictEqual(sent.length, MAX_RESHAPES);
      assert.strictEqual(new Set(sent.flat()).size, most, 'each named once');
      h.presence.endEdit(false);
      h.take();

      h.presence.transformEdit(reshaping(most + 1), moveBy(1, 1));
      h.presence.endEdit(false);
      assert.deepEqual(h.take(), [], 'only its result is seen');
    });

    test('a gesture whose paths and arrows are too many to show is not sent', function (assert) {
      const follows = uuids(MAX_LIVE_EDIT_PATHS).map((id) => ({
        id,
        ends: 'end' as const,
      }));
      h.presence.transformEdit(
        { ids: [STROKE.id], copies: [], reshapes: [], follows },
        moveBy(1, 1),
      );
      h.presence.endEdit(false);

      assert.deepEqual(h.take(), [], 'only its result is seen');

      h.presence.transformEdit(
        {
          ids: [STROKE.id],
          copies: [],
          reshapes: [],
          follows: follows.slice(1),
        },
        moveBy(1, 1),
      );
      assert.strictEqual(
        h.take().filter(({ type }) => type === 'follow').length,
        10,
        'but one fewer is',
      );
    });

    test('a gesture whose arrows could not all be named is not shown, but is ended', function (assert) {
      const paths: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [],
        follows: [{ id: COPY, ends: 'both' }],
      };
      h.refused.add('follow');
      h.presence.transformEdit(paths, moveBy(1, 1));
      h.presence.transformEdit(paths, moveBy(2, 2));
      h.fire(SEND_INTERVAL);
      h.presence.endEdit(false);

      assert.deepEqual(
        h.take().map(({ type }) => type),
        ['edit', 'editEnd'],
      );
    });

    test('another gesture cancels one left unended', function (assert) {
      const first: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [],
        follows: [],
      };
      const second: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [],
        follows: [],
      };
      h.presence.transformEdit(first, moveBy(1, 1));
      h.presence.transformEdit(second, moveBy(1, 1));

      assert.deepEqual(
        h.take().map(({ type }) => type),
        ['edit', 'transform', 'editEnd', 'edit'],
      );
      h.fire(SEND_INTERVAL);
      assert.deepEqual(
        h.take().map(({ type }) => type),
        ['transform'],
      );
    });

    test('an erase sends its sweep’s new points, batched, with its scale', function (assert) {
      h.presence.eraseEdit({ x: 1, y: 1 }, 0.5);
      h.presence.eraseEdit({ x: 2, y: 2.005 }, 0.5);
      h.presence.eraseEdit({ x: 3, y: 3 }, 0.5);
      assert.deepEqual(h.take(), [
        { type: 'erase', scale: 0.5, points: [1, 1] },
      ]);

      h.fire(SEND_INTERVAL);
      assert.deepEqual(h.take(), [
        { type: 'erase', scale: 0.5, points: [2, 2.01, 3, 3] },
      ]);

      h.presence.eraseEdit({ x: 4, y: 4 }, 0.5);
      h.presence.endEdit(false);
      assert.deepEqual(h.take(), [
        { type: 'erase', scale: 0.5, points: [4, 4] },
        { type: 'editEnd', cancelled: false },
      ]);

      h.presence.eraseEdit({ x: 1, y: 1 }, 0);
      h.presence.eraseEdit({ x: 1e8, y: 1 }, 0.5);
      h.presence.endEdit(true);
      assert.deepEqual(h.take(), [], 'nothing out of range');
    });

    test('an erase cancels a transform left unended', function (assert) {
      h.presence.transformEdit(
        { ids: [STROKE.id], copies: [], reshapes: [], follows: [] },
        moveBy(1, 1),
      );
      h.presence.eraseEdit({ x: 1, y: 1 }, 0.5);
      h.fire(SEND_INTERVAL);

      assert.deepEqual(h.take().slice(2), [
        { type: 'editEnd', cancelled: true },
        { type: 'erase', scale: 0.5, points: [1, 1] },
      ]);
    });

    test('a full batch of an erase goes at once', function (assert) {
      for (let index = 0; index <= MAX_STROKE_POINTS; index++) {
        h.presence.eraseEdit({ x: index, y: index }, 1);
      }

      assert.deepEqual(
        h
          .take()
          .map((message) => (message.type === 'erase' ? message.points : [])),
        [
          [0, 0],
          Array.from({ length: MAX_STROKE_POINTS }, (_, index) => [
            index + 1,
            index + 1,
          ]).flat(),
        ],
      );
    });

    test('nothing of an edit is queued while the socket is closed', function (assert) {
      h.isOpen = false;
      const paths: LiveEditPaths = {
        ids: [STROKE.id],
        copies: [],
        reshapes: [],
        follows: [],
      };
      h.presence.transformEdit(paths, moveBy(1, 1));
      h.isOpen = true;
      h.presence.transformEdit(paths, moveBy(2, 2));
      h.fire(SEND_INTERVAL);
      h.presence.endEdit(false);
      assert.deepEqual(h.take(), [], 'its paths were never named');

      h.isOpen = false;
      h.presence.eraseEdit({ x: 1, y: 1 }, 1);
      h.isOpen = true;
      h.fire(SEND_INTERVAL);
      h.presence.endEdit(false);
      assert.deepEqual(h.take(), []);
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

    test('a peer leaving takes only what it showed', function (assert) {
      const { strokeColor, strokeWidth } = STROKE;
      h.receive({ type: 'welcome', peers: [ALICE, BOB] });
      for (const [from, pathId] of [
        [ALICE.id, STROKE.id],
        [BOB.id, OTHER_STROKE],
      ] as const) {
        h.receive({
          type: 'stroke',
          from,
          pathId,
          strokeColor,
          strokeWidth,
          points: [1, 1],
        });
      }
      h.receive({ type: 'edit', from: BOB.id, ids: [COPY], copies: [] });
      h.receive({ type: 'transform', from: BOB.id, matrix: moveBy(1, 1) });
      h.receive({ type: 'erase', from: ALICE.id, scale: 1, points: [1, 1] });
      h.receive({ type: 'bye', from: ALICE.id });

      assert.deepEqual(
        h.presence.previews.map(({ id }) => id),
        [OTHER_STROKE],
      );
      assert.deepEqual(
        h.presence.edits.map(({ kind }) => kind),
        ['transform'],
      );
    });

    test('the cursor of a peer that never showed one cannot go', function (assert) {
      h.receive({ type: 'welcome', peers: [ALICE] });
      const { cursors } = h.presence;
      h.receive({ type: 'cursorGone', from: ALICE.id });

      assert.strictEqual(h.presence.cursors, cursors, 'unchanged');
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

  module('showing others’ edits', function (hooks) {
    hooks.beforeEach(function () {
      h.receive({ type: 'welcome', peers: [ALICE, BOB] });
    });

    test('a transform shows once it has one, with every path named before it', function (assert) {
      h.receive({ type: 'edit', from: ALICE.id, ids: [STROKE.id], copies: [] });
      h.receive({
        type: 'edit',
        from: ALICE.id,
        ids: [OTHER_STROKE],
        copies: [],
      });
      assert.deepEqual(h.presence.edits, [], 'not yet');

      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });
      const [edit] = h.presence.edits;
      if (edit?.kind !== 'transform') throw new Error('Expected a transform');
      assert.deepEqual(edit.ids, [STROKE.id, OTHER_STROKE]);
      assert.deepEqual(edit.matrix, moveBy(5, 6));

      h.receive({ type: 'transform', from: BOB.id, matrix: moveBy(1, 1) });
      assert.strictEqual(h.presence.edits.length, 1, 'not without its paths');
    });

    test('a transform shows the arrows named to follow it before it', function (assert) {
      h.receive({ type: 'edit', from: ALICE.id, ids: [STROKE.id], copies: [] });
      h.receive({
        type: 'follow',
        from: ALICE.id,
        ids: [OTHER_STROKE],
        ends: ['end'],
      });
      h.receive({
        type: 'follow',
        from: ALICE.id,
        ids: [COPY],
        ends: ['both'],
      });
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });
      h.receive({
        type: 'follow',
        from: ALICE.id,
        ids: [uuids(1)[0] ?? ''],
        ends: ['start'],
      });

      const [edit] = h.presence.edits;
      if (edit?.kind !== 'transform') throw new Error('Expected a transform');
      assert.deepEqual(edit.follows, [
        { id: OTHER_STROKE, ends: 'end' },
        { id: COPY, ends: 'both' },
      ]);

      h.presence.landed(COPY);
      assert.deepEqual(
        [...(h.presence.edits[0]?.landed ?? [])],
        [COPY],
        'an arrow that follows lands as its paths do',
      );
    });

    test('a transform shows the points named of a path, in however many messages', function (assert) {
      /**
       * @param id - a path's
       * @param anchors - which of its points
       */
      const names = (id: string, ...anchors: number[]) => {
        h.receive({
          type: 'reshape',
          from: ALICE.id,
          id,
          anchors,
          handle: null,
        });
      };
      names(STROKE.id, 1, 2);
      names(STROKE.id, 3);
      names(COPY, 0);
      h.receive({
        type: 'edit',
        from: ALICE.id,
        ids: [OTHER_STROKE],
        copies: [],
      });
      assert.deepEqual(h.presence.edits, [], 'not before its transform');
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });

      const [edit] = h.presence.edits;
      if (edit?.kind !== 'transform') throw new Error('Expected a transform');
      assert.deepEqual(edit.reshapes, [
        { id: STROKE.id, anchors: [1, 2, 3], handle: null },
        { id: COPY, anchors: [0], handle: null },
      ]);
      assert.deepEqual(edit.ids, [OTHER_STROKE]);

      h.presence.landed(COPY);
      assert.deepEqual([...(h.presence.edits[0]?.landed ?? [])], [COPY]);

      names(COPY, 1);
      assert.deepEqual(h.presence.edits, [], 'one after it starts another');
    });

    test('a follow with no transform named before it is ignored', function (assert) {
      h.receive({ type: 'follow', from: ALICE.id, ids: [COPY], ends: ['end'] });
      h.receive({ type: 'erase', from: BOB.id, scale: 1, points: [1, 1] });
      h.receive({ type: 'follow', from: BOB.id, ids: [COPY], ends: ['end'] });

      assert.deepEqual(
        h.presence.edits.map(({ kind }) => kind),
        ['erase'],
      );
    });

    test('an edit goes as it is cancelled, or its sender leaves, and stays once saved', function (assert) {
      h.receive({ type: 'edit', from: ALICE.id, ids: [STROKE.id], copies: [] });
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });
      h.receive({ type: 'editEnd', from: ALICE.id, cancelled: true });
      assert.deepEqual(h.presence.edits, [], 'cancelled');

      h.receive({ type: 'erase', from: BOB.id, scale: 0.5, points: [1, 1] });
      h.receive({ type: 'erase', from: BOB.id, scale: 0.5, points: [2, 2] });
      h.receive({ type: 'editEnd', from: BOB.id, cancelled: false });
      assert.deepEqual(
        h.presence.edits.map((edit) => edit.kind === 'erase' && edit.points),
        [[1, 1, 2, 2]],
        'saved',
      );

      h.receive({ type: 'erase', from: BOB.id, scale: 0.5, points: [9, 9] });
      assert.strictEqual(h.presence.edits.length, 2, 'and another after it');

      h.receive({ type: 'bye', from: BOB.id });
      assert.deepEqual(h.presence.edits, [], 'left');
    });

    test('an edit left unended gives way to its sender’s next', function (assert) {
      h.receive({ type: 'edit', from: ALICE.id, ids: [STROKE.id], copies: [] });
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });
      h.receive({ type: 'erase', from: ALICE.id, scale: 1, points: [1, 1] });

      assert.deepEqual(
        h.presence.edits.map(({ kind }) => kind),
        ['erase'],
      );
    });

    test('its paths, as each is drawn as stored, are no longer previewed', function (assert) {
      h.receive({
        type: 'edit',
        from: ALICE.id,
        ids: [STROKE.id, OTHER_STROKE],
        copies: [],
      });
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });
      h.presence.landed(STROKE.id);
      h.presence.landed(COPY);

      assert.deepEqual([...(h.presence.edits[0]?.landed ?? [])], [STROKE.id]);
    });

    test('the end of an edit never begun is ignored', function (assert) {
      h.receive({ type: 'editEnd', from: ALICE.id, cancelled: false });

      assert.deepEqual(h.presence.edits, []);
    });

    test('a path that lands twice lands once', function (assert) {
      h.receive({ type: 'edit', from: ALICE.id, ids: [STROKE.id], copies: [] });
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });
      h.presence.landed(STROKE.id);
      const { edits } = h.presence;
      h.presence.landed(STROKE.id);

      assert.strictEqual(h.presence.edits, edits, 'unchanged');
      assert.deepEqual([...(edits[0]?.landed ?? [])], [STROKE.id]);
    });

    test('a quiet edit is swept, but not its sender’s next', function (assert) {
      h.receive({ type: 'edit', from: ALICE.id, ids: [STROKE.id], copies: [] });
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });
      h.receive({ type: 'editEnd', from: ALICE.id, cancelled: false });
      h.fire(SWEEP_INTERVAL);
      h.receive({
        type: 'edit',
        from: ALICE.id,
        ids: [OTHER_STROKE],
        copies: [],
      });
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(1, 1) });
      h.fire(SWEEP_INTERVAL);
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(2, 2) });

      const [edit, ...rest] = h.presence.edits;
      if (edit?.kind !== 'transform') throw new Error('Expected a transform');
      assert.deepEqual(rest, []);
      assert.deepEqual(edit.ids, [OTHER_STROKE]);
      assert.deepEqual(edit.matrix, moveBy(2, 2), 'still live');
    });

    test('edits are swept once quiet, and forgotten as the socket closes', function (assert) {
      h.receive({ type: 'edit', from: ALICE.id, ids: [STROKE.id], copies: [] });
      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(5, 6) });
      h.fire(SWEEP_INTERVAL);
      assert.strictEqual(h.presence.edits.length, 1);
      h.fire(SWEEP_INTERVAL);
      assert.deepEqual(h.presence.edits, [], 'quiet');

      h.receive({ type: 'transform', from: ALICE.id, matrix: moveBy(1, 1) });
      assert.deepEqual(h.presence.edits, [], 'and done with');

      h.receive({ type: 'erase', from: ALICE.id, scale: 1, points: [1, 1] });
      h.presence.reset();
      assert.deepEqual(h.presence.edits, []);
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
      { type: 'edit', from: 'a', ids: [pathId], copies: [] },
      { type: 'edit', from: 'a', ids: [pathId], copies: [COPY] },
      { type: 'reshape', from: 'a', id: pathId, anchors: [0, 9], handle: null },
      { type: 'reshape', from: 'a', id: pathId, anchors: [1], handle: 'in' },
      { type: 'reshape', from: 'a', id: pathId, anchors: [1], handle: 'out' },
      { type: 'follow', from: 'a', ids: [pathId], ends: ['end'] },
      {
        type: 'follow',
        from: 'a',
        ids: [pathId, COPY, OTHER_STROKE],
        ends: ['start', 'end', 'both'],
      },
      { type: 'transform', from: 'a', matrix: [1, 0, 0, 1, 2, 3] },
      { type: 'erase', from: 'a', scale: 0.5, points: [1, 2] },
      { type: 'editEnd', from: 'a', cancelled: true },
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
      { type: 'welcome', peers: [null] },
      { type: 'welcome', peers: ['a'] },
      { type: 'later', from: 'a', pathId },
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
      { type: 'edit', from: 'a', ids: [], copies: [] },
      { type: 'edit', from: 'a', ids: ['x'], copies: [] },
      { type: 'edit', from: 'a', ids: [pathId, pathId], copies: [] },
      { type: 'edit', from: 'a', ids: [pathId], copies: [COPY, pathId] },
      { type: 'edit', from: 'a', ids: uuids(MAX_EDIT_PATHS + 1), copies: [] },
      { type: 'reshape', from: 'a', id: 'x', anchors: [0], handle: null },
      { type: 'reshape', from: 'a', id: 1, anchors: [0], handle: null },
      { type: 'reshape', from: 'a', id: pathId, anchors: [], handle: null },
      { type: 'reshape', from: 'a', id: pathId, anchors: 0, handle: null },
      { type: 'reshape', from: 'a', id: pathId, anchors: [-1], handle: null },
      { type: 'reshape', from: 'a', id: pathId, anchors: [0.5], handle: null },
      {
        type: 'reshape',
        from: 'a',
        id: pathId,
        anchors: Array.from({ length: MAX_RESHAPE_POINTS + 1 }, () => 0),
        handle: null,
      },
      { type: 'reshape', from: 'a', id: pathId, anchors: [0], handle: 'both' },
      { type: 'follow', from: 'a', ids: [], ends: [] },
      {
        type: 'follow',
        from: 'a',
        ids: [pathId, pathId],
        ends: ['end', 'end'],
      },
      { type: 'follow', from: 'a', ids: [pathId], ends: [] },
      { type: 'follow', from: 'a', ids: [pathId], ends: ['end', 'end'] },
      { type: 'follow', from: 'a', ids: [pathId], ends: ['tip'] },
      { type: 'follow', from: 'a', ids: [pathId], ends: 'end' },
      { type: 'follow', from: 'a', ids: [pathId] },
      {
        type: 'follow',
        from: 'a',
        ids: uuids(MAX_EDIT_PATHS + 1),
        ends: uuids(MAX_EDIT_PATHS + 1).map(() => 'end'),
      },
      { type: 'transform', from: 'a', matrix: [1, 0, 0, 1, 2] },
      { type: 'transform', from: 'a', matrix: [1, 0, 0, 1, 2, 1e8] },
      { type: 'erase', from: 'a', scale: 0, points: [1, 2] },
      { type: 'erase', from: 'a', scale: 0.5, points: [1] },
      { type: 'editEnd', from: 'a' },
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
