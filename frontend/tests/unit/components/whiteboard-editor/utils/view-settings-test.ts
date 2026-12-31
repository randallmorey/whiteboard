import { module, test } from 'qunit';
import {
  forgetViews,
  replaceProperty,
} from 'whiteboard-frontend/tests/helpers';
import {
  VIEW_KEY_PREFIX,
  loadView,
  saveView,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/view-settings';
import {
  DEFAULT_VIEW_BOX,
  MAX_ZOOM,
  MIN_ZOOM,
  type ViewBox,
} from 'whiteboard-frontend/utils/drawing';

const KEY = `${VIEW_KEY_PREFIX}a`;

// Zoomed in twofold.
const VIEW: ViewBox = { x: -200, y: 100.5, width: 800, height: 450 };

module(
  'Unit | Component | whiteboard-editor | Utility | view-settings',
  function (hooks) {
    hooks.beforeEach(forgetViews);
    hooks.afterEach(forgetViews);

    test('with none kept, it is the default', function (assert) {
      assert.deepEqual(loadView('a'), DEFAULT_VIEW_BOX);
    });

    test('it reads back what it keeps, for that whiteboard only', function (assert) {
      const other: ViewBox = { x: 5, y: 6, width: 3200, height: 1800 };
      saveView('a', VIEW);
      assert.deepEqual(loadView('a'), VIEW);
      assert.deepEqual(loadView('b'), DEFAULT_VIEW_BOX);

      saveView('b', other);
      assert.deepEqual(loadView('a'), VIEW);
      assert.deepEqual(loadView('b'), other);
    });

    test('the default is not kept, and forgets what was', function (assert) {
      saveView('a', VIEW);
      saveView('a', DEFAULT_VIEW_BOX);

      assert.strictEqual(window.localStorage.getItem(KEY), null);
      assert.deepEqual(loadView('a'), DEFAULT_VIEW_BOX);
    });

    test('anything else kept is the default', function (assert) {
      for (const kept of [
        'nope',
        'null',
        '1',
        '[]',
        '{}',
        '{"x":1,"y":2}',
        '{"x":"1","y":2,"zoom":1}',
        '{"x":1,"y":1e999,"zoom":1}',
        '{"x":1,"y":2,"zoom":0}',
        '{"x":1,"y":2,"zoom":-1}',
      ]) {
        window.localStorage.setItem(KEY, kept);

        assert.deepEqual(loadView('a'), DEFAULT_VIEW_BOX, kept);
      }
    });

    test('a zoom out of range is brought within it', function (assert) {
      for (const [zoom, limit] of [
        [MIN_ZOOM / 2, MIN_ZOOM],
        [MAX_ZOOM * 2, MAX_ZOOM],
      ] as const) {
        window.localStorage.setItem(KEY, JSON.stringify({ x: 1, y: 2, zoom }));

        assert.deepEqual(loadView('a'), {
          x: 1,
          y: 2,
          width: 1600 / limit,
          height: 900 / limit,
        });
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
        saveView('a', VIEW);
        assert.deepEqual(loadView('a'), DEFAULT_VIEW_BOX);
      } finally {
        restore();
      }
    });
  },
);
