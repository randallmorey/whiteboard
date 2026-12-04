import { module, test } from 'qunit';
import type { Rect } from 'whiteboard-frontend/utils/geometry';
import { parseShape } from 'whiteboard-frontend/utils/path-data';
import { pathBounds } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';

module('Unit | Utility | path-geometry', function () {
  module('pathBounds', function () {
    /**
     * `d`'s bounds, rounded off float error.
     *
     * @param d - path data
     * @returns the bounds
     */
    function bounds(d: string): Rect {
      const { x, y, width, height } = pathBounds(parseShape(d));
      /**
       * @param n - the number
       * @returns it, rounded
       */
      const round = (n: number) => Math.round(n * 1e6) / 1e6;
      return {
        x: round(x),
        y: round(y),
        width: round(width),
        height: round(height),
      };
    }

    test('a line is bounded by its ends', function (assert) {
      assert.deepEqual(bounds('M10 20L30 5'), {
        x: 10,
        y: 5,
        width: 20,
        height: 15,
      });
    });

    test('a curve is bounded where it turns, not by its handles', function (assert) {
      assert.deepEqual(bounds('M0 0C0 10 10 10 10 0'), {
        x: 0,
        y: 0,
        width: 10,
        height: 7.5,
      });
      assert.deepEqual(
        bounds('M0 0L10 0C10 10 0 10 0 0Z'),
        { x: 0, y: 0, width: 10, height: 7.5 },
        'a closing curve too',
      );

      // Turns twice along x, at t = 1/6 and 5/6 of 0, 20, -10, 10.
      const { x, width } = bounds('M0 0C20 10 -10 10 10 0');
      assert.strictEqual(x, 0);
      assert.strictEqual(width, 10);
    });

    test('a curve that never turns is bounded by its ends', function (assert) {
      assert.deepEqual(
        bounds('M0 0C1 1 2 2 3 3'),
        { x: 0, y: 0, width: 3, height: 3 },
        'at a constant speed',
      );
      assert.deepEqual(
        bounds('M0 0C5 0 5 0 10 0'),
        { x: 0, y: 0, width: 10, height: 0 },
        'slowing and speeding up',
      );
    });

    test("every anchor counts, a lone move's too", function (assert) {
      assert.deepEqual(bounds('M5 5'), { x: 5, y: 5, width: 0, height: 0 });
      assert.deepEqual(bounds('M0 0L10 0M20 20'), {
        x: 0,
        y: 0,
        width: 20,
        height: 20,
      });
    });
  });
});
