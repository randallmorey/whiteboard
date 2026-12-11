import { module, test } from 'qunit';
import type { Rect } from 'whiteboard-frontend/utils/geometry';
import { parseShape, type Point } from 'whiteboard-frontend/utils/path-data';
import {
  cubicIntersectsRect,
  pathBounds,
  shapeIntersectsRect,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';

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

  // A 10×10 square from (10, 10) to (20, 20).
  const RECT = { x: 10, y: 10, width: 10, height: 10 };

  module('cubicIntersectsRect', function () {
    /**
     * An arch from (0, 30) to (30, 30), turning at x = 15, ¾ of the way up to
     * its handles' height.
     *
     * @param top - the handles' y
     * @param tolerance - how far off the answer may be
     * @returns whether the arch meets `RECT`
     */
    function arch(top: number, tolerance = 0.01): boolean {
      return cubicIntersectsRect(
        { x: 0, y: 30 },
        [
          { x: 0, y: top },
          { x: 30, y: top },
        ],
        { x: 30, y: 30 },
        RECT,
        tolerance,
      );
    }

    test('a curve reaching into the rectangle intersects, though its ends are outside', function (assert) {
      assert.true(arch(10), 'turning inside it');
      assert.true(
        cubicIntersectsRect(
          { x: 0, y: 15 },
          [
            { x: 10, y: 0 },
            { x: 20, y: 30 },
          ],
          { x: 30, y: 15 },
          RECT,
          0.01,
        ),
        'crossing it',
      );
    });

    test('a curve whose handles reach the rectangle, but which does not, is rejected', function (assert) {
      // It turns at y = 20.5, just below the square.
      assert.false(arch(17.333), 'from below');
      assert.false(
        cubicIntersectsRect(
          { x: 0, y: 0 },
          [
            { x: 12, y: 15 },
            { x: 12, y: 15 },
          ],
          { x: 0, y: 30 },
          RECT,
          0.01,
        ),
        // It turns at x = 9, just beside the square.
        'from beside',
      );
    });

    test('a curve near an edge is right to within its tolerance', function (assert) {
      assert.true(arch(16.653333, 0.001), 'a hundredth inside');
      assert.false(arch(16.68, 0.001), 'a hundredth outside');
    });

    test('a curve wholly inside intersects', function (assert) {
      assert.true(
        cubicIntersectsRect(
          { x: 12, y: 12 },
          [
            { x: 18, y: 12 },
            { x: 12, y: 18 },
          ],
          { x: 18, y: 18 },
          RECT,
          0.01,
        ),
      );
    });

    test('a curve that is a single point intersects only inside', function (assert) {
      /**
       * @param point - the point
       * @returns whether a curve that's only `point` meets `RECT`
       */
      const at = (point: Point) =>
        cubicIntersectsRect(point, [point, point], point, RECT, 0.01);
      assert.true(at({ x: 15, y: 15 }));
      assert.false(at({ x: 5, y: 15 }));
    });
  });

  module('shapeIntersectsRect', function () {
    /**
     * @param d - path data
     * @returns whether it meets `RECT`
     */
    function hits(d: string): boolean {
      return shapeIntersectsRect(parseShape(d), RECT, 0.01);
    }

    test('a line intersects by its stroke, wherever its anchors are', function (assert) {
      assert.true(hits('M15 15L50 50'), 'one end inside');
      assert.true(hits('M0 15L30 15'), 'crossing it');
      assert.true(hits('M0 20L30 20'), 'along an edge');
      assert.false(hits('M0 0L30 0'), 'above it');
    });

    test('a shape intersects if any segment does', function (assert) {
      // A U around the square's left, bottom and right.
      const around = 'M5 5L5 25L25 25L25 5';
      assert.false(hits(around), 'around it');
      assert.true(hits(`${around}L15 15`), 'with a last segment crossing it');
      assert.true(hits(`${around}M0 15L30 15`), 'in another subpath');
      assert.true(hits('M5 15L5 25L25 25L25 15Z'), 'closed across it');
    });

    test('a curve intersects by its stroke, not its bounds', function (assert) {
      // A semicircle about the square, bulging up to y = 0.
      assert.false(
        hits('M0 15C0 6.72 6.72 0 15 0C23.28 0 30 6.72 30 15'),
        'inside its curve, within its bounds',
      );
      assert.true(hits('M0 30C10 5 20 5 30 30'), 'across it');
    });

    test('a dot intersects only inside', function (assert) {
      assert.true(hits('M15 15'), 'a lone move');
      assert.true(hits('M15 15L15 15'), 'a zero-length line');
      assert.false(hits('M5 15'));
      assert.false(hits('M5 15L5 15'));
    });
  });
});
