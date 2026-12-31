import { module, test } from 'qunit';
import { replaceProperty } from 'whiteboard-frontend/tests/helpers';
import {
  DEFAULT_CHOICES,
  TOOLBAR_KEY,
  loadChoices,
  saveChoices,
  type ToolbarChoices,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/toolbar-choices';

const CHOICES: ToolbarChoices = {
  tool: 'eraser',
  color: 'text-danger-500',
  size: 16,
};

module(
  'Unit | Component | whiteboard-editor | Utility | toolbar-choices',
  function (hooks) {
    hooks.beforeEach(() => window.localStorage.removeItem(TOOLBAR_KEY));
    hooks.afterEach(() => window.localStorage.removeItem(TOOLBAR_KEY));

    test('with none kept, they are the defaults', function (assert) {
      assert.deepEqual(loadChoices(), DEFAULT_CHOICES);
    });

    test('it reads back what it keeps', function (assert) {
      saveChoices(CHOICES);

      assert.deepEqual(loadChoices(), CHOICES);
    });

    test('anything else kept is the defaults', function (assert) {
      for (const kept of ['nope', 'null', '1', '[]', '{}']) {
        window.localStorage.setItem(TOOLBAR_KEY, kept);

        assert.deepEqual(loadChoices(), DEFAULT_CHOICES, kept);
      }
    });

    test('a choice the toolbar does not have is its default, and the rest are kept', function (assert) {
      for (const [name, value] of [
        ['tool', 'lasso'],
        ['color', 'red'],
        ['size', '16'],
      ] as const) {
        window.localStorage.setItem(
          TOOLBAR_KEY,
          JSON.stringify({ ...CHOICES, [name]: value }),
        );

        assert.deepEqual(
          loadChoices(),
          { ...CHOICES, [name]: DEFAULT_CHOICES[name] },
          name,
        );
      }
    });

    test('storage that cannot be reached is no error', function (assert) {
      const restore = replaceProperty(window, 'localStorage', {
        /**
         * Fails, as with cookies blocked.
         */
        get: () => {
          throw new DOMException('Blocked', 'SecurityError');
        },
      });
      try {
        saveChoices(CHOICES);
        assert.deepEqual(loadChoices(), DEFAULT_CHOICES);
      } finally {
        restore();
      }
    });
  },
);
