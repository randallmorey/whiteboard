import { module, test } from 'qunit';
import {
  distanceToSegment,
  type AffineMatrix,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
import {
  formatShape,
  parseShape,
  segments,
  type Point,
  type Segment,
  type Span,
} from 'whiteboard-frontend/utils/path-data';
import {
  cubicIntersectsRect,
  distanceToShape,
  eraseShape,
  erasedSpans,
  nearestOnShape,
  pathBounds,
  pointAt,
  pointOnSegment,
  shapeIntersectsRect,
  spotOnShape,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';

/**
 * @param d - path data
 * @param index - which segment
 * @returns the segment
 */
function segmentOf(d: string, index = 0): Segment {
  const segment = segments(parseShape(d)).at(index);
  if (!segment) throw new Error(`${d} draws no segment at ${index}`);
  return segment;
}

const IDENTITY: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/**
 * @param k - the factor
 * @returns a matrix scaling by `k` about the origin
 */
function scaling(k: number): AffineMatrix {
  return { a: k, b: 0, c: 0, d: k, e: 0, f: 0 };
}

/**
 * @param center - the circle's center
 * @param radius - its radius
 * @returns whether a point is in it
 */
function near(center: Point, radius: number): (point: Point) => boolean {
  return (point) => distanceToSegment(point, center, center) <= radius;
}

/**
 * @param spans - spans, as found
 * @returns them rounded to 4 places, off the bisection's last fraction
 */
function roundSpans(spans: Span[][]): number[][][] {
  return spans.map((list) =>
    list.map((span) => span.map((t) => Math.round(t * 10000) / 10000)),
  );
}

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

  module('spotOnShape', function () {
    /**
     * @param d - path data
     * @param x - where it's looked for from
     * @param y - where it's looked for from
     * @returns the nearest place on it
     */
    const spotOf = (d: string, x: number, y: number) =>
      spotOnShape({ x, y }, parseShape(d), 0.01);

    test('it is an anchor where that’s nearest, else along a segment', function (assert) {
      const d = 'M0 0L10 0L10 10M50 0L60 0';

      assert.deepEqual(spotOf(d, 13, -4), { spot: { anchor: 1 }, distance: 5 });
      assert.deepEqual(spotOf(d, 13, 2.5), {
        spot: { segment: 1, t: 0.25 },
        distance: 3,
      });
      assert.deepEqual(spotOf(d, 55, 1), {
        spot: { segment: 2, t: 0.5 },
        distance: 1,
      });
      assert.deepEqual(spotOf('M0 0', 3, 4), {
        spot: { anchor: 0 },
        distance: 5,
      });
    });

    test('on a curve, it is the same point as the nearest, wherever its handles are', function (assert) {
      for (const d of [
        'M0 0C0 100 100 100 100 0',
        // Straight, but far from even along its length.
        'M0 0C0 0 0 0 100 0',
        'M100 0C100 -100 200 0 100 0',
      ]) {
        const shape = parseShape(d);
        for (const point of [
          { x: 20, y: 60 },
          { x: 70, y: 40 },
          { x: 130, y: -50 },
        ]) {
          const { point: expected } = nearestOnShape(point, shape, 0.01);
          const at = pointAt(shape, spotOnShape(point, shape, 0.01).spot);
          assert.true(
            Math.hypot(at.x - expected.x, at.y - expected.y) < 0.05,
            `(${at.x}, ${at.y}) on ${d}`,
          );
        }
      }
    });

    test('it stays on the shape as its points move', function (assert) {
      const { spot } = spotOf('M0 0L10 0', 5, 1);

      assert.deepEqual(pointAt(parseShape('M0 0L30 20'), spot), {
        x: 15,
        y: 10,
      });
      assert.deepEqual(pointAt(parseShape('M7 8L9 9'), { anchor: 0 }), {
        x: 7,
        y: 8,
      });
    });
  });

  module('nearestOnShape', function () {
    /**
     * The nearest of many points along the shape, for checking against.
     *
     * @param point - where it's looked for from
     * @param d - path data
     * @returns the distance to the nearest sample
     */
    function sampled(point: Point, d: string): number {
      let nearest = Infinity;
      for (const segment of segments(parseShape(d))) {
        for (let index = 0; index <= 4000; index++) {
          const at = pointOnSegment(segment, index / 4000);
          nearest = Math.min(
            nearest,
            Math.hypot(at.x - point.x, at.y - point.y),
          );
        }
      }
      return nearest;
    }

    test('a line is measured exactly, to its nearest point', function (assert) {
      const shape = parseShape('M0 0L10 0L10 10');

      assert.deepEqual(nearestOnShape({ x: 5, y: 3 }, shape, 0.01), {
        point: { x: 5, y: 0 },
        distance: 3,
      });
      assert.deepEqual(nearestOnShape({ x: 13, y: 6 }, shape, 0.01), {
        point: { x: 10, y: 6 },
        distance: 3,
      });
      assert.strictEqual(
        distanceToShape({ x: -3, y: -4 }, shape, 0.01),
        5,
        'past its start',
      );
    });

    test('a curve is measured to within its tolerance, as dense sampling finds', function (assert) {
      const d = 'M0 0C0 100 100 100 100 0M200 0C300 0 200 100 300 100';
      const shape = parseShape(d);
      for (const point of [
        { x: 50, y: 40 },
        { x: 50, y: 120 },
        { x: -20, y: 30 },
        { x: 150, y: 50 },
        { x: 260, y: 20 },
        { x: 250, y: 50 },
      ]) {
        const found = nearestOnShape(point, shape, 0.01);
        const expected = sampled(point, d);
        assert.true(
          Math.abs(found.distance - expected) < 0.02,
          `${found.distance} near ${expected} from (${point.x}, ${point.y})`,
        );
        assert.true(
          Math.abs(
            Math.hypot(found.point.x - point.x, found.point.y - point.y) -
              found.distance,
          ) < 1e-9,
          'the distance is to the point found',
        );
      }
    });

    test('a point on a curve is on it', function (assert) {
      const shape = parseShape('M0 0C0 100 100 100 100 0');
      const on = pointOnSegment(segmentOf('M0 0C0 100 100 100 100 0'), 0.3);

      assert.true(distanceToShape(on, shape, 0.01) < 0.01);
    });

    test('a curve is measured to its chord once halving can go no further', function (assert) {
      const shape = parseShape('M0 0C0 100 100 100 100 0');

      assert.true(
        Math.abs(
          distanceToShape({ x: 50, y: 120 }, shape, Number.MIN_VALUE) - 45,
        ) < 1e-6,
        'its top, at y = 75',
      );
    });

    test('every anchor counts, so a lone move does, and a dot', function (assert) {
      assert.deepEqual(
        nearestOnShape({ x: 3, y: 4 }, parseShape('M0 0'), 0.01),
        { point: { x: 0, y: 0 }, distance: 5 },
      );
      assert.deepEqual(
        nearestOnShape({ x: 8, y: 9 }, parseShape('M0 0M5 5'), 0.01),
        { point: { x: 5, y: 5 }, distance: 5 },
        'the nearer move',
      );
      assert.strictEqual(
        distanceToShape({ x: 3, y: 4 }, parseShape('M0 0L0 0'), 0.01),
        5,
        'a dot',
      );
    });

    test('a closed shape is measured to its outline, not its inside', function (assert) {
      const square = parseShape('M0 0L100 0L100 100L0 100Z');

      assert.strictEqual(distanceToShape({ x: 50, y: 40 }, square, 0.01), 40);
      assert.strictEqual(
        distanceToShape({ x: 5, y: 50 }, square, 0.01),
        5,
        'its closing side too',
      );
    });

    test('a shape needs an anchor', function (assert) {
      assert.throws(
        () => nearestOnShape({ x: 0, y: 0 }, [], 0.01),
        /has an anchor/,
      );
    });
  });

  module('pointOnSegment', function () {
    test('it is linear along a line', function (assert) {
      assert.deepEqual(pointOnSegment(segmentOf('M0 0L10 20'), 0.25), {
        x: 2.5,
        y: 5,
      });
    });

    test('it follows a curve', function (assert) {
      assert.deepEqual(pointOnSegment(segmentOf('M0 0C0 10 10 10 10 0'), 0.5), {
        x: 5,
        y: 7.5,
      });
    });
  });

  module('erasedSpans', function () {
    const LINE = parseShape('M0 0L10 0');

    test('it finds where each segment is in the region, refined between samples', function (assert) {
      assert.deepEqual(
        roundSpans(erasedSpans(LINE, IDENTITY, near({ x: 5, y: 0 }, 2))),
        [[[0.3, 0.7]]],
      );
      assert.deepEqual(
        roundSpans(
          erasedSpans(
            parseShape('M0 0C0 10 10 10 10 0'),
            IDENTITY,
            ({ y }) => y >= 7,
          ),
        ),
        [[[0.3709, 0.6291]]],
        'along a curve',
      );
    });

    test('a span may reach either end, or be all of it', function (assert) {
      assert.deepEqual(
        roundSpans(erasedSpans(LINE, IDENTITY, ({ x }) => x <= 3)),
        [[[0, 0.3]]],
      );
      assert.deepEqual(
        roundSpans(erasedSpans(LINE, IDENTITY, ({ x }) => x >= 7)),
        [[[0.7, 1]]],
      );
      assert.deepEqual(
        erasedSpans(LINE, IDENTITY, () => true),
        [[[0, 1]]],
      );
      assert.deepEqual(
        erasedSpans(LINE, IDENTITY, () => false),
        [[]],
      );
    });

    test('a segment may have several spans, and each its own', function (assert) {
      assert.deepEqual(
        roundSpans(
          erasedSpans(
            parseShape('M0 0L10 0L20 0'),
            IDENTITY,
            ({ x }) => x <= 3 || (x >= 6 && x <= 8) || x >= 15,
          ),
        ),
        [
          [
            [0, 0.3],
            [0.6, 0.8],
          ],
          [[0.5, 1]],
        ],
      );
    });

    test('it samples densely on screen, whatever the scale', function (assert) {
      const short = parseShape('M0 0L1 0');

      assert.deepEqual(
        roundSpans(erasedSpans(short, scaling(100), near({ x: 50, y: 0 }, 1))),
        [[[0.49, 0.51]]],
      );
      assert.deepEqual(
        erasedSpans(short, IDENTITY, near({ x: 0.5, y: 0 }, 0.01)),
        [[]],
        'a region far under a pixel can be missed',
      );
    });

    // A line from 0 to 10, a curve bulging up to 15 from 10 to 20, and a line
    // on to 100, all along y = 0.
    const ROW = parseShape('M0 0L10 0C10 20 20 20 20 0L100 0');

    /**
     * @param hit - whether a point is in the region
     * @returns `hit`, noting each point it's given in `tested`
     */
    function spy(hit: (point: Point) => boolean): {
      tested: Point[];
      hit: (point: Point) => boolean;
    } {
      const tested: Point[] = [];
      return {
        tested,
        /**
         * @param point - a point, on screen
         * @returns whether `hit` takes it
         */
        hit: (point) => {
          tested.push(point);
          return hit(point);
        },
      };
    }

    test('a segment whose control polygon misses the region is not sampled', function (assert) {
      const hit = near({ x: 50, y: 0 }, 2);
      const { tested, hit: spied } = spy(hit);

      const spans = erasedSpans(ROW, IDENTITY, spied, {
        x: 48,
        y: -2,
        width: 4,
        height: 4,
      });

      assert.deepEqual(spans, erasedSpans(ROW, IDENTITY, hit), 'as unculled');
      assert.deepEqual(roundSpans(spans), [[], [], [[0.35, 0.4]]]);
      assert.true(tested.length > 0, 'the segment in it is sampled');
      assert.true(
        tested.every(({ x }) => x >= 20),
        'and only that one',
      );
    });

    test('a curve is sampled where only its handles reach the region', function (assert) {
      // The curve's top, which neither of its ends is near.
      const hit = near({ x: 15, y: 15 }, 1);
      const { tested, hit: spied } = spy(hit);

      const spans = erasedSpans(ROW, IDENTITY, spied, {
        x: 14,
        y: 14,
        width: 2,
        height: 2,
      });

      assert.deepEqual(spans, erasedSpans(ROW, IDENTITY, hit), 'as unculled');
      assert.strictEqual(spans[1]?.length, 1, 'erased there');
      assert.true(
        tested.every(({ x }) => x >= 10 && x <= 20),
        'and only the curve is sampled',
      );
    });

    test('the region is on screen, and its edges count', function (assert) {
      const { tested, hit } = spy(() => true);

      // Scaled, so the row is from 0 to 200 on screen, and the region is
      // below its first line there.
      const spans = erasedSpans(ROW, scaling(2), hit, {
        x: -5,
        y: 20,
        width: 5,
        height: 5,
      });

      assert.deepEqual(spans, [[], [], []], 'below every segment');
      assert.strictEqual(tested.length, 0, 'nothing is sampled');
      assert.deepEqual(
        erasedSpans(ROW, scaling(2), hit, { x: 20, y: 0, width: 0, height: 0 }),
        [[[0, 1]], [[0, 1]], []],
        'where two segments meet, both are',
      );
    });
  });

  module('eraseShape', function () {
    /**
     * @param d - path data
     * @param hit - whether a point, on screen, is erased
     * @param matrix - from the path's coordinates to the screen's
     * @returns `d`, erased where `hit`, as formatted
     */
    function erased(
      d: string,
      hit: (point: Point) => boolean,
      matrix: AffineMatrix = IDENTITY,
    ): string {
      return formatShape(eraseShape(parseShape(d), matrix, hit));
    }

    test('it cuts precisely, leaving canonical data', function (assert) {
      assert.strictEqual(
        erased('M0 0L10 0', ({ x }) => x >= 2),
        'M0 0L2 0',
      );
      assert.strictEqual(
        erased('M0 0L10 0L10 10L0 10Z', near({ x: 10, y: 5 }, 1)),
        'M10 6L10 10L0 10L0 0L10 0L10 4',
      );

      const d = erased('M0 0C0 10 10 10 10 0', near({ x: 5, y: 7.5 }, 2));
      assert.strictEqual(formatShape(parseShape(d)), d);
      assert.strictEqual(parseShape(d).length, 2, 'in two pieces');
    });

    test('pieces under a pixel on screen are dropped', function (assert) {
      assert.strictEqual(
        erased('M0 0L10 0', ({ x }) => x >= 0.5),
        '',
      );
      assert.strictEqual(
        erased('M0 0L10 0', ({ x }) => x >= 5, scaling(10)),
        'M0 0L0.5 0',
        'but not if they are bigger there',
      );
    });

    test('a dot under it goes', function (assert) {
      assert.strictEqual(erased('M5 5L5 5', near({ x: 6, y: 5 }, 2)), '');
    });

    test('a shape it misses is given back', function (assert) {
      const shape = parseShape('M0 0L10 0');

      assert.strictEqual(
        eraseShape(shape, IDENTITY, () => false),
        shape,
      );
    });

    test('it samples only segments that reach the region', function (assert) {
      const shape = parseShape('M0 0L10 0L20 0');

      assert.strictEqual(
        formatShape(
          eraseShape(shape, IDENTITY, () => true, {
            x: 12,
            y: -1,
            width: 2,
            height: 2,
          }),
        ),
        'M0 0L10 0',
        'what `hit` takes outside it is left',
      );
    });
  });
});
