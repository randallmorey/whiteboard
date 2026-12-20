import { module, test } from 'qunit';
import { find, render, rerender, triggerEvent } from '@ember/test-helpers';
import { tracked } from '@glimmer/tracking';
import { present, setupRenderingTest } from 'whiteboard-frontend/tests/helpers';
import pointerDrag from 'whiteboard-frontend/modifiers/pointer-drag';

const TARGET = '[data-test-target]';

/**
 * pointerId 1 is Chrome's always-present mouse pointer,
 * so `setPointerCapture` accepts it (same convention as note-row-test).
 *
 * @param x - the x coordinate
 * @param y - the y coordinate
 * @returns the event's properties
 */
function pointer(x: number, y = 50) {
  return { pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y };
}

/**
 * A second, non-primary pointer (e.g. another finger).
 *
 * @param x - the x coordinate
 * @param y - the y coordinate
 * @returns the event's properties
 */
function otherPointer(x: number, y = 50) {
  return { ...pointer(x, y), pointerId: 2, isPrimary: false };
}

/**
 * What the modifier is rendered with, so a test can change it.
 */
class Callbacks {
  /**
   * Passed as `onStart`.
   */
  @tracked onStart;
  /**
   * Passed as `onMove`.
   */
  @tracked onMove;
  /**
   * Passed as `onEnd`.
   */
  @tracked onEnd;

  /**
   * @param log - makes a callback that logs its name
   */
  constructor(log: (name: string) => (event: PointerEvent) => void) {
    this.onStart = log('start');
    this.onMove = log('move');
    this.onEnd = log('end');
  }
}

module('Integration | Modifier | pointer-drag', function (hooks) {
  setupRenderingTest(hooks);

  let calls: string[];
  let events: Event[];
  let callbacks: Callbacks;

  /**
   * Each callback logs `<name> <event type> <clientX>`, so tests can check
   * order, the event passed through, and which callbacks were used.
   *
   * @param name - what it's called
   * @returns the callback
   */
  const log = (name: string) => (event: PointerEvent) => {
    events.push(event);
    calls.push(`${name} ${event.type} ${event.clientX}`);
  };

  hooks.beforeEach(async function () {
    calls = [];
    events = [];
    callbacks = new Callbacks(log);
    const state = callbacks;

    await render(
      <template>
        <div
          data-test-target
          {{pointerDrag
            onStart=state.onStart
            onMove=state.onMove
            onEnd=state.onEnd
          }}
        >
          Drag me
        </div>
      </template>,
    );
  });

  test('a drag calls onStart, onMove and onEnd in order with its events', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'pointermove', pointer(20));
    await triggerEvent(TARGET, 'pointermove', pointer(30));
    await triggerEvent(TARGET, 'pointerup', pointer(30));

    assert.deepEqual(calls, [
      'start pointerdown 10',
      'move pointermove 20',
      'move pointermove 30',
      'end pointerup 30',
    ]);
    assert.strictEqual(events.length, 4);
  });

  test('moves before a drag starts are ignored', async function (assert) {
    await triggerEvent(TARGET, 'pointermove', pointer(20));
    await triggerEvent(TARGET, 'pointerup', pointer(20));

    assert.deepEqual(calls, []);
  });

  test('other pointers are ignored during a drag', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'pointerdown', otherPointer(100));
    await triggerEvent(TARGET, 'pointermove', otherPointer(110));
    await triggerEvent(TARGET, 'pointerup', otherPointer(110));
    await triggerEvent(TARGET, 'pointermove', pointer(20));

    assert.deepEqual(calls, ['start pointerdown 10', 'move pointermove 20']);
  });

  test('a second pointerdown of the same pointer does not restart the drag', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'pointerdown', pointer(15));

    assert.deepEqual(calls, ['start pointerdown 10']);
  });

  test('non-primary buttons are ignored', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', { ...pointer(10), button: 2 });
    await triggerEvent(TARGET, 'pointermove', pointer(20));
    await triggerEvent(TARGET, 'pointerdown', { ...pointer(10), button: 1 });
    await triggerEvent(TARGET, 'pointermove', pointer(20));

    assert.deepEqual(calls, [], 'the middle one too, by default');
  });

  test('without `middle`, a middle press keeps its defaults', function (assert) {
    const target = present(find(TARGET), 'the target');
    for (const type of ['mousedown', 'auxclick']) {
      const event = new MouseEvent(type, {
        button: 1,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      assert.false(event.defaultPrevented, type);
    }
  });

  test('pointercancel ends the drag', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'pointercancel', pointer(10));

    assert.deepEqual(calls, ['start pointerdown 10', 'end pointercancel 10']);
  });

  test('lostpointercapture ends the drag', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'lostpointercapture', pointer(10));

    assert.deepEqual(calls, [
      'start pointerdown 10',
      'end lostpointercapture 10',
    ]);
  });

  test('events after the drag ends are ignored until the next drag', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'pointerup', pointer(10));
    await triggerEvent(TARGET, 'pointermove', pointer(20));
    await triggerEvent(TARGET, 'lostpointercapture', pointer(20));
    await triggerEvent(TARGET, 'pointerdown', pointer(30));

    assert.deepEqual(calls, [
      'start pointerdown 10',
      'end pointerup 10',
      'start pointerdown 30',
    ]);
  });

  test('new callbacks take over a drag in progress', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    callbacks.onMove = log('new move');
    callbacks.onEnd = log('new end');
    await rerender();
    await triggerEvent(TARGET, 'pointermove', pointer(20));
    await triggerEvent(TARGET, 'pointerup', pointer(20));

    assert.deepEqual(calls, [
      'start pointerdown 10',
      'new move pointermove 20',
      'new end pointerup 20',
    ]);
  });

  test('pointerdown is default-prevented', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));

    assert.true(events[0]?.defaultPrevented);
  });

  test('the drag captures the pointer and releases it at the end', async function (assert) {
    const target = present(find(TARGET), 'the target');
    // Synthetic pointer events don't make the pointer active, so real
    // capture never sticks: fake it.
    let captured: number | null = null;
    let released = 0;

    /**
     * Pretends to capture.
     *
     * @param pointerId - the pointer
     */
    target.setPointerCapture = (pointerId) => {
      captured = pointerId;
    };
    /**
     * @param pointerId - a pointer
     * @returns whether it's captured
     */
    target.hasPointerCapture = (pointerId) => captured === pointerId;
    /**
     * Ends the pretend capture.
     */
    target.releasePointerCapture = () => {
      captured = null;
      released++;
    };

    await triggerEvent(target, 'pointerdown', pointer(10));
    assert.strictEqual(captured, 1, 'captured on start');

    await triggerEvent(target, 'pointerup', pointer(10));
    assert.strictEqual(captured, null, 'released at the end');
    assert.strictEqual(released, 1);
  });
});

module('Integration | Modifier | pointer-drag | onHover', function (hooks) {
  setupRenderingTest(hooks);

  let calls: string[];

  hooks.beforeEach(async function () {
    calls = [];
    /**
     * @param name - what to log
     * @returns a callback that logs it
     */
    const log = (name: string) => (event: PointerEvent) => {
      calls.push(`${name} ${event.type} ${event.clientX}`);
    };
    const onStart = log('start');
    const onMove = log('move');
    const onEnd = log('end');
    const onHover = log('hover');

    await render(
      <template>
        <div
          data-test-target
          {{pointerDrag
            onStart=onStart
            onMove=onMove
            onEnd=onEnd
            onHover=onHover
          }}
        >
          Hover over me
        </div>
      </template>,
    );
  });

  test('moves with no drag in progress are hovers', async function (assert) {
    await triggerEvent(TARGET, 'pointermove', pointer(5));
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'pointermove', pointer(20));
    await triggerEvent(TARGET, 'pointermove', otherPointer(25));
    await triggerEvent(TARGET, 'pointerup', pointer(20));
    await triggerEvent(TARGET, 'pointermove', {
      ...pointer(30),
      pointerType: 'pen',
    });

    assert.deepEqual(calls, [
      'hover pointermove 5',
      'start pointerdown 10',
      'move pointermove 20',
      'end pointerup 20',
      'hover pointermove 30',
    ]);
  });

  test('a touch never hovers', async function (assert) {
    await triggerEvent(TARGET, 'pointermove', {
      ...pointer(5),
      pointerType: 'touch',
    });

    assert.deepEqual(calls, []);
  });
});

module('Integration | Modifier | pointer-drag | middle', function (hooks) {
  setupRenderingTest(hooks);

  let calls: string[];
  let events: Event[];

  hooks.beforeEach(async function () {
    calls = [];
    events = [];
    /**
     * @param name - what to log
     * @returns a callback that logs it, with its button
     */
    const log = (name: string) => (event: PointerEvent) => {
      events.push(event);
      calls.push(`${name} ${event.type} ${event.button}`);
    };
    const onStart = log('start');
    const onMove = log('move');
    const onEnd = log('end');

    await render(
      <template>
        <div
          data-test-target
          {{pointerDrag onStart=onStart onMove=onMove onEnd=onEnd middle=true}}
        >
          Drag me with the middle button
        </div>
      </template>,
    );
  });

  test('a middle press drags too, default-prevented', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', { ...pointer(10), button: 1 });
    await triggerEvent(TARGET, 'pointermove', pointer(20));
    await triggerEvent(TARGET, 'pointerup', { ...pointer(20), button: 1 });

    assert.deepEqual(calls, [
      'start pointerdown 1',
      'move pointermove 0',
      'end pointerup 1',
    ]);
    assert.true(events[0]?.defaultPrevented);
  });

  test('the primary button drags as before, and others are still ignored', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', { ...pointer(10), button: 2 });
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'pointerdown', { ...pointer(10), button: 1 });
    await triggerEvent(TARGET, 'pointerup', pointer(10));

    assert.deepEqual(calls, ['start pointerdown 0', 'end pointerup 0']);
  });

  test('a middle press’s autoscroll and paste are prevented, but no other button’s', function (assert) {
    const target = present(find(TARGET), 'the target');
    for (const [type, button, prevented] of [
      ['mousedown', 1, true],
      ['auxclick', 1, true],
      ['mousedown', 0, false],
      ['mousedown', 2, false],
      ['auxclick', 2, false],
    ] as const) {
      const event = new MouseEvent(type, {
        button,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      assert.strictEqual(
        event.defaultPrevented,
        prevented,
        `${type} ${button}`,
      );
    }
  });
});

module('Integration | Modifier | pointer-drag | pinch', function (hooks) {
  setupRenderingTest(hooks);

  let calls: string[];
  let captured: Set<number>;

  /**
   * @param x - the x coordinate
   * @param pointerId - which finger
   * @returns a finger's event properties
   */
  const finger = (x: number, pointerId = 1) => ({
    ...pointer(x),
    pointerId,
    isPrimary: pointerId === 1,
    pointerType: 'touch',
  });

  hooks.beforeEach(async function () {
    calls = [];
    captured = new Set();
    /**
     * @param name - what to log
     * @returns a callback that logs it
     */
    const log = (name: string) => (event: PointerEvent) => {
      calls.push(`${name} ${event.type} ${event.clientX}`);
    };
    /**
     * @param name - what to log
     * @returns a callback that logs it, with both fingers
     */
    const logPinch =
      (name: string) =>
      ([a, b]: readonly [PointerEvent, PointerEvent]) => {
        calls.push(
          `${name} ${a.pointerId}:${a.clientX} ${b.pointerId}:${b.clientX}`,
        );
      };
    const onStart = log('start');
    const onMove = log('move');
    const onEnd = log('end');
    const onPinchStart = logPinch('pinch');
    const onPinchMove = logPinch('pinch-move');
    /**
     * Logs it.
     */
    const onPinchEnd = () => {
      calls.push('pinch-end');
    };

    await render(
      <template>
        <div
          data-test-target
          {{pointerDrag
            onStart=onStart
            onMove=onMove
            onEnd=onEnd
            onPinchStart=onPinchStart
            onPinchMove=onPinchMove
            onPinchEnd=onPinchEnd
          }}
        >
          Pinch me
        </div>
      </template>,
    );
    const target = present(find(TARGET), 'the target');
    // Only pointer 1 exists for real capture:  fake it for every finger.
    /**
     * @param pointerId - the pointer
     */
    target.setPointerCapture = (pointerId) => {
      captured.add(pointerId);
    };
    /**
     * @param pointerId - a pointer
     * @returns whether it's captured
     */
    target.hasPointerCapture = (pointerId) => captured.has(pointerId);
    /**
     * @param pointerId - a pointer
     */
    target.releasePointerCapture = (pointerId) => {
      captured.delete(pointerId);
    };
  });

  test('a second finger makes a touch drag a pinch, without ending it', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', finger(10));
    await triggerEvent(TARGET, 'pointermove', finger(20));
    await triggerEvent(TARGET, 'pointerdown', finger(100, 2));
    assert.deepEqual([...captured], [1, 2], 'both fingers are captured');
    await triggerEvent(TARGET, 'pointermove', finger(15));
    await triggerEvent(TARGET, 'pointermove', finger(110, 2));
    await triggerEvent(TARGET, 'pointerdown', finger(200, 3));
    await triggerEvent(TARGET, 'pointerup', finger(110, 2));
    await triggerEvent(TARGET, 'pointermove', finger(5));
    await triggerEvent(TARGET, 'pointerup', finger(5));

    assert.deepEqual(calls, [
      'start pointerdown 10',
      'move pointermove 20',
      'pinch 1:20 2:100',
      'pinch-move 1:15 2:100',
      'pinch-move 1:15 2:110',
      'pinch-end',
    ]);
    assert.deepEqual([...captured], [], 'and released once they lift');
  });

  test('a finger left down by a pinch pinches again with another, but drags with none', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', finger(10));
    await triggerEvent(TARGET, 'pointerdown', finger(100, 2));
    await triggerEvent(TARGET, 'pointerup', finger(100, 2));
    await triggerEvent(TARGET, 'pointermove', finger(30));
    await triggerEvent(TARGET, 'pointerdown', finger(50, 3));
    await triggerEvent(TARGET, 'pointermove', finger(60, 3));
    await triggerEvent(TARGET, 'pointercancel', finger(30));
    await triggerEvent(TARGET, 'pointerup', finger(60, 3));
    await triggerEvent(TARGET, 'pointerdown', finger(70));

    assert.deepEqual(calls, [
      'start pointerdown 10',
      'pinch 1:10 2:100',
      'pinch-end',
      'pinch 1:30 3:50',
      'pinch-move 1:30 3:60',
      'pinch-end',
      'start pointerdown 70',
    ]);
  });

  test('a finger on a mouse drag, or a mouse on a touch drag, is ignored', async function (assert) {
    await triggerEvent(TARGET, 'pointerdown', pointer(10));
    await triggerEvent(TARGET, 'pointerdown', finger(100, 2));
    await triggerEvent(TARGET, 'pointerup', pointer(10));
    await triggerEvent(TARGET, 'pointerdown', finger(20));
    await triggerEvent(TARGET, 'pointerdown', otherPointer(100));
    await triggerEvent(TARGET, 'pointerup', finger(20));

    assert.deepEqual(calls, [
      'start pointerdown 10',
      'end pointerup 10',
      'start pointerdown 20',
      'end pointerup 20',
    ]);
  });
});

module(
  'Integration | Modifier | pointer-drag | without pinching',
  function (hooks) {
    setupRenderingTest(hooks);

    test('a second finger is ignored, as other pointers are', async function (assert) {
      const calls: string[] = [];
      /**
       * @param name - what to log
       * @returns a callback that logs it
       */
      const log = (name: string) => (event: PointerEvent) => {
        calls.push(`${name} ${event.type} ${event.clientX}`);
      };
      const onStart = log('start');
      const onMove = log('move');
      const onEnd = log('end');
      await render(
        <template>
          <div
            data-test-target
            {{pointerDrag onStart=onStart onMove=onMove onEnd=onEnd}}
          >
            Drag me
          </div>
        </template>,
      );
      const touch = { pointerType: 'touch' };
      await triggerEvent(TARGET, 'pointerdown', { ...pointer(10), ...touch });
      await triggerEvent(TARGET, 'pointerdown', {
        ...otherPointer(100),
        ...touch,
      });
      await triggerEvent(TARGET, 'pointermove', { ...pointer(20), ...touch });
      await triggerEvent(TARGET, 'pointerup', { ...pointer(20), ...touch });

      assert.deepEqual(calls, [
        'start pointerdown 10',
        'move pointermove 20',
        'end pointerup 20',
      ]);
    });
  },
);
