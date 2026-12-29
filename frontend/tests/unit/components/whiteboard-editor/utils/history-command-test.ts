import { module, test } from 'qunit';
import {
  historyCommand,
  historyShortcuts,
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

module('Unit | Component | whiteboard-editor | historyCommand', function () {
  test('⌘ is the modifier on Apple platforms', function (assert) {
    assert.strictEqual(
      historyCommand(keys('z', { metaKey: true }), true),
      'undo',
    );
    assert.strictEqual(
      historyCommand(keys('Z', { metaKey: true, shiftKey: true }), true),
      'redo',
    );
    assert.strictEqual(
      historyCommand(keys('y', { metaKey: true }), true),
      'redo',
    );
    assert.strictEqual(
      historyCommand(keys('z', { ctrlKey: true }), true),
      undefined,
    );
  });

  test('Ctrl is the modifier elsewhere', function (assert) {
    assert.strictEqual(
      historyCommand(keys('z', { ctrlKey: true }), false),
      'undo',
    );
    assert.strictEqual(
      historyCommand(keys('Z', { ctrlKey: true, shiftKey: true }), false),
      'redo',
    );
    assert.strictEqual(
      historyCommand(keys('y', { ctrlKey: true }), false),
      'redo',
    );
    assert.strictEqual(
      historyCommand(keys('z', { metaKey: true }), false),
      undefined,
    );
  });

  test('other keys and modifiers are other shortcuts', function (assert) {
    for (const apple of [true, false]) {
      const mod = apple ? { metaKey: true } : { ctrlKey: true };
      for (const event of [
        keys('z'),
        keys('x', mod),
        keys('z', { ...mod, altKey: true }),
        keys('z', { metaKey: true, ctrlKey: true }),
        keys('Y', { ...mod, shiftKey: true }),
      ]) {
        assert.strictEqual(
          historyCommand(event, apple),
          undefined,
          JSON.stringify({ apple, event }),
        );
      }
    }
  });
});

module('Unit | Component | whiteboard-editor | historyShortcuts', function () {
  test('they name ⌘ on Apple platforms, and Ctrl elsewhere', function (assert) {
    assert.deepEqual(historyShortcuts(true), {
      undo: 'Meta+Z',
      redo: 'Meta+Shift+Z Meta+Y',
    });
    assert.deepEqual(historyShortcuts(false), {
      undo: 'Control+Z',
      redo: 'Control+Shift+Z Control+Y',
    });
  });
});
