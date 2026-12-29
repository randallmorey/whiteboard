import { module, test } from 'qunit';
import {
  NUDGE,
  SHIFT_NUDGE,
  editCommand,
  isPanKey,
  nudgeOf,
  toolShortcut,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/shortcuts';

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

  test('Mod-g groups and Shift-Mod-g ungroups', function (assert) {
    for (const [apple, mod] of [
      [true, { metaKey: true }],
      [false, { ctrlKey: true }],
    ] as const) {
      assert.strictEqual(editCommand(keys('g', mod), apple), 'group');
      assert.strictEqual(
        editCommand(keys('G', { ...mod, shiftKey: true }), apple),
        'ungroup',
      );
      assert.strictEqual(
        editCommand(keys('g', { ...mod, shiftKey: true }), apple),
        'ungroup',
        'whatever the case',
      );
    }
  });

  test('without the modifier, with Alt or the other platform’s, g is no group shortcut', function (assert) {
    for (const modifiers of [
      {},
      { shiftKey: true },
      { ctrlKey: true },
      { metaKey: true, ctrlKey: true },
      { metaKey: true, altKey: true },
      { metaKey: true, shiftKey: true, altKey: true },
    ]) {
      assert.strictEqual(
        editCommand(keys('g', modifiers), true),
        undefined,
        JSON.stringify(modifiers),
      );
    }
    assert.strictEqual(
      editCommand(keys('g', { metaKey: true }), false),
      undefined,
      'the Windows key',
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
  test('V, A, H, M and E choose tools, in either case', function (assert) {
    assert.strictEqual(toolShortcut(keys('v')), 'select');
    assert.strictEqual(toolShortcut(keys('a')), 'direct');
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
