import { module, test } from 'qunit';
import {
  NUDGE,
  SHIFT_NUDGE,
  editCommand,
  isPanKey,
  nudgeOf,
  toolShortcut,
} from 'whiteboard-frontend/components/whiteboard-editor';

/**
 * @param key - the key
 * @param modifiers - the modifiers held
 * @returns a keydown's keys
 */
function keys(
  key: string,
  modifiers: Partial<
    Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>
  > = {},
) {
  return {
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

module('Unit | Component | whiteboard-editor | editCommand', function () {
  test('⌘ is the modifier on Apple platforms, and Ctrl elsewhere', function (assert) {
    assert.strictEqual(
      editCommand(keys('d', { metaKey: true }), true),
      'duplicate',
    );
    assert.strictEqual(
      editCommand(keys('a', { metaKey: true }), true),
      'selectAll',
    );
    assert.strictEqual(
      editCommand(keys('d', { ctrlKey: true }), false),
      'duplicate',
    );
    assert.strictEqual(
      editCommand(keys('a', { ctrlKey: true }), false),
      'selectAll',
    );
    assert.strictEqual(
      editCommand(keys('d', { ctrlKey: true }), true),
      undefined,
    );
    assert.strictEqual(
      editCommand(keys('a', { metaKey: true }), false),
      undefined,
    );
  });

  test('case doesn’t matter, but any other modifier makes another shortcut', function (assert) {
    assert.strictEqual(
      editCommand(keys('D', { metaKey: true }), true),
      'duplicate',
    );
    for (const modifiers of [
      {},
      { metaKey: true, shiftKey: true },
      { metaKey: true, altKey: true },
      { metaKey: true, ctrlKey: true },
    ]) {
      assert.strictEqual(
        editCommand(keys('d', modifiers), true),
        undefined,
        JSON.stringify(modifiers),
      );
    }
    assert.strictEqual(
      editCommand(keys('s', { metaKey: true }), true),
      undefined,
    );
  });
});

module('Unit | Component | whiteboard-editor | nudgeOf', function () {
  test('each arrow nudges its way, further with Shift', function (assert) {
    assert.deepEqual(nudgeOf(keys('ArrowLeft')), { x: -NUDGE, y: 0 });
    assert.deepEqual(nudgeOf(keys('ArrowRight')), { x: NUDGE, y: 0 });
    assert.deepEqual(nudgeOf(keys('ArrowUp')), { x: 0, y: -NUDGE });
    assert.deepEqual(nudgeOf(keys('ArrowDown')), { x: 0, y: NUDGE });
    assert.deepEqual(nudgeOf(keys('ArrowDown', { shiftKey: true })), {
      x: 0,
      y: SHIFT_NUDGE,
    });
  });

  test('other keys, or other modifiers, are no nudge', function (assert) {
    assert.strictEqual(nudgeOf(keys('a')), undefined);
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey'] as const) {
      assert.strictEqual(
        nudgeOf(keys('ArrowLeft', { [modifier]: true })),
        undefined,
        modifier,
      );
    }
  });
});

module('Unit | Component | whiteboard-editor | toolShortcut', function () {
  test('V, H, M and E choose tools, in either case', function (assert) {
    assert.strictEqual(toolShortcut(keys('v')), 'select');
    assert.strictEqual(toolShortcut(keys('h')), 'pan');
    assert.strictEqual(toolShortcut(keys('m')), 'marker');
    assert.strictEqual(toolShortcut(keys('e')), 'eraser');
    assert.strictEqual(toolShortcut(keys('M')), 'marker', 'Caps Lock');
    assert.strictEqual(toolShortcut(keys('E')), 'eraser', 'Caps Lock');
    assert.strictEqual(toolShortcut(keys('x')), undefined);
  });

  test('any modifier makes another shortcut', function (assert) {
    for (const modifier of [
      'altKey',
      'ctrlKey',
      'metaKey',
      'shiftKey',
    ] as const) {
      assert.strictEqual(
        toolShortcut(keys('V', { [modifier]: true })),
        undefined,
        modifier,
      );
    }
  });
});

module('Unit | Component | whiteboard-editor | isPanKey', function () {
  test('Space, with or without Shift, but no other modifier', function (assert) {
    assert.true(isPanKey(keys(' ')));
    assert.true(isPanKey(keys(' ', { shiftKey: true })));
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey'] as const) {
      assert.false(isPanKey(keys(' ', { [modifier]: true })), modifier);
    }
    assert.false(isPanKey(keys('Enter')));
  });
});
