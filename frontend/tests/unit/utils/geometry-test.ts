import { module, test } from 'qunit';
import { present } from 'whiteboard-frontend/tests/helpers';
import {
  angleOf,
  applyMatrix,
  boundsOfPoints,
  centroid,
  distanceToPolyline,
  distanceToSegment,
  inflateRect,
  MIN_CHORD,
  multiplyMatrices,
  nearestAlongSegment,
  nearestOnSegment,
  nearestPoint,
  pointsOf,
  rectContains,
  rectFromPoints,
  rectsIntersect,
  rotationAbout,
  scalingAbout,
  segmentIntersectsRect,
  similarityBetween,
  translation,
  unionRects,
  type AffineMatrix,
} from 'whiteboard-frontend/utils/geometry';

// A 10×10 square from (10, 10) to (20, 20).
const RECT = { x: 10, y: 10, width: 10, height: 10 };

/**
 * @param ax - the start's x
 * @param ay - the start's y
 * @param bx - the end's x
 * @param by - the end's y
 * @returns whether the segment intersects `RECT`
 */
function hits(ax: number, ay: number, bx: number, by: number): boolean {
  return segmentIntersectsRect({ x: ax, y: ay }, { x: bx, y: by }, RECT);
}

module('Unit | Utility | geometry', function () {
  module('rectContains', function () {
    /**
     * @param x - a point's x
     * @param y - its y
     * @returns whether `RECT` contains it
     */
    const contains = (x: number, y: number) => rectContains(RECT, { x, y });

    test('a point inside, or on an edge or corner, is contained', function (assert) {
      assert.true(contains(15, 15), 'inside');
      assert.true(contains(10, 15), 'on the left edge');
      assert.true(contains(20, 20), 'on the bottom-right corner');
    });

    test('a point outside is not', function (assert) {
      assert.false(contains(9, 15), 'to the left');
      assert.false(contains(21, 15), 'to the right');
      assert.false(contains(15, 9), 'above');
      assert.false(contains(15, 21), 'below');
    });
  });

  module('nearestPoint', function () {
    const POINTS = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
    ];

    test('it finds the nearest within reach, inclusive', function (assert) {
      assert.strictEqual(nearestPoint(POINTS, { x: 9, y: 1 }, 5), 1);
      assert.strictEqual(nearestPoint(POINTS, { x: 3, y: 4 }, 5), 0);
      assert.strictEqual(nearestPoint(POINTS, { x: 5, y: 6 }, 5), undefined);
      assert.strictEqual(nearestPoint([], { x: 0, y: 0 }, 5), undefined);
    });

    test('of points equally near, the last wins', function (assert) {
      assert.strictEqual(nearestPoint(POINTS, { x: 5, y: 0 }, 5), 1);
    });
  });

  test('nearestAlongSegment is how far along the nearest point is, ends included', function (assert) {
    const a = { x: 0, y: 0 };
    const b = { x: 10, y: 0 };

    assert.strictEqual(nearestAlongSegment({ x: 2.5, y: 7 }, a, b), 0.25);
    assert.strictEqual(nearestAlongSegment({ x: -5, y: 0 }, a, b), 0);
    assert.strictEqual(nearestAlongSegment({ x: 15, y: 0 }, a, b), 1);
    assert.strictEqual(nearestAlongSegment({ x: 5, y: 0 }, a, a), 0);
  });

  module('rectFromPoints', function () {
    test('it gives the same rectangle whichever way it is dragged', function (assert) {
      const expected = { x: 10, y: 20, width: 30, height: 40 };
      const [topLeft, topRight, bottomLeft, bottomRight] = [
        { x: 10, y: 20 },
        { x: 40, y: 20 },
        { x: 10, y: 60 },
        { x: 40, y: 60 },
      ] as const;

      assert.deepEqual(rectFromPoints(topLeft, bottomRight), expected);
      assert.deepEqual(rectFromPoints(bottomRight, topLeft), expected);
      assert.deepEqual(rectFromPoints(topRight, bottomLeft), expected);
      assert.deepEqual(rectFromPoints(bottomLeft, topRight), expected);
    });

    test('it gives an empty rectangle for one point', function (assert) {
      assert.deepEqual(rectFromPoints({ x: 5, y: 6 }, { x: 5, y: 6 }), {
        x: 5,
        y: 6,
        width: 0,
        height: 0,
      });
    });
  });

  module('segmentIntersectsRect', function () {
    test('a segment inside, or with one end inside, intersects', function (assert) {
      assert.true(hits(12, 12, 18, 18), 'both ends inside');
      assert.true(hits(15, 15, 30, 30), 'one end inside');
      assert.true(hits(30, 15, 15, 15), 'the other end inside');
    });

    test('a segment crossing through with both ends outside intersects', function (assert) {
      assert.true(hits(0, 15, 30, 15), 'horizontally');
      assert.true(hits(15, 30, 15, 0), 'vertically');
      assert.true(hits(5, 25, 25, 5), 'diagonally');
      assert.true(hits(25, 25, 5, 5), 'through opposite corners');
    });

    test('a segment touching an edge or corner intersects', function (assert) {
      assert.true(hits(0, 15, 10, 15), 'ending on the left edge');
      assert.true(hits(10, 0, 10, 30), 'lying along the left edge');
      assert.true(
        hits(15, 25, 25, 15),
        'crossing just the bottom-right corner',
      );
      assert.true(hits(20, 20, 30, 30), 'starting on a corner');
    });

    test('a segment wholly outside does not intersect', function (assert) {
      assert.false(hits(0, 0, 5, 30), 'to the left');
      assert.false(hits(25, 0, 30, 30), 'to the right');
      assert.false(hits(0, 0, 30, 5), 'above');
      assert.false(hits(0, 25, 30, 30), 'below');
      assert.false(hits(0, 15, 5, 15), 'in line, short of it');
      assert.false(hits(0, 5, 30, 5), 'parallel, above');
      assert.false(hits(25, 0, 25, 30), 'parallel, to the right');
      assert.false(hits(0, 15, 15, 30), 'diagonally past the bottom-left');
      assert.false(hits(5, 0, 30, 9), 'diagonally past the top');
      assert.false(hits(20, 25, 25, 20), 'diagonally past the bottom-right');
    });

    test('a segment that is a single point intersects only inside', function (assert) {
      assert.true(hits(15, 15, 15, 15), 'inside');
      assert.true(hits(10, 20, 10, 20), 'on a corner');
      assert.false(hits(5, 15, 5, 15), 'to the left');
      assert.false(hits(25, 15, 25, 15), 'to the right');
      assert.false(hits(15, 5, 15, 5), 'above');
      assert.false(hits(15, 25, 15, 25), 'below');
    });
  });

  module('rectsIntersect', function () {
    test('overlapping or nested rectangles intersect', function (assert) {
      assert.true(
        rectsIntersect(RECT, { x: 15, y: 15, width: 10, height: 10 }),
      );
      assert.true(rectsIntersect(RECT, { x: 12, y: 12, width: 2, height: 2 }));
      assert.true(rectsIntersect({ x: 0, y: 0, width: 30, height: 30 }, RECT));
    });

    test('rectangles touching at an edge or corner intersect', function (assert) {
      assert.true(rectsIntersect(RECT, { x: 20, y: 12, width: 5, height: 5 }));
      assert.true(rectsIntersect(RECT, { x: 0, y: 0, width: 10, height: 10 }));
    });

    test('a rectangle with no area intersects only where it touches', function (assert) {
      assert.true(rectsIntersect(RECT, { x: 15, y: 15, width: 0, height: 0 }));
      assert.true(rectsIntersect(RECT, { x: 15, y: 0, width: 0, height: 30 }));
      assert.false(rectsIntersect(RECT, { x: 5, y: 15, width: 0, height: 0 }));
    });

    test('rectangles apart along either axis do not intersect', function (assert) {
      assert.false(rectsIntersect(RECT, { x: 21, y: 10, width: 5, height: 5 }));
      assert.false(rectsIntersect(RECT, { x: 10, y: 0, width: 5, height: 9 }));
      assert.false(rectsIntersect({ x: 0, y: 0, width: 9, height: 30 }, RECT));
    });
  });

  module('inflateRect', function () {
    test('it grows a rectangle by as much on every side', function (assert) {
      assert.deepEqual(inflateRect(RECT, 2), {
        x: 8,
        y: 8,
        width: 14,
        height: 14,
      });
      assert.deepEqual(
        inflateRect({ x: 5, y: 5, width: 0, height: 0 }, 1),
        { x: 4, y: 4, width: 2, height: 2 },
        'even a point',
      );
    });
  });

  module('distanceToSegment', function () {
    const a = { x: 0, y: 0 };
    const b = { x: 10, y: 0 };

    test('it measures to the nearest point along the segment', function (assert) {
      assert.strictEqual(distanceToSegment({ x: 5, y: 3 }, a, b), 3);
      assert.strictEqual(distanceToSegment({ x: 5, y: 0 }, a, b), 0, 'on it');
    });

    test('beyond an end, it measures to that end', function (assert) {
      assert.strictEqual(distanceToSegment({ x: -3, y: 4 }, a, b), 5);
      assert.strictEqual(distanceToSegment({ x: 13, y: -4 }, a, b), 5);
    });

    test('a segment that is a single point measures to that point', function (assert) {
      assert.strictEqual(distanceToSegment({ x: 3, y: 4 }, a, a), 5);
    });
  });

  module('nearestOnSegment', function () {
    const a = { x: 0, y: 0 };
    const b = { x: 10, y: 0 };

    test('it finds the point along the segment, or its nearer end', function (assert) {
      assert.deepEqual(nearestOnSegment({ x: 5, y: 3 }, a, b), { x: 5, y: 0 });
      assert.deepEqual(nearestOnSegment({ x: -3, y: 4 }, a, b), a);
      assert.deepEqual(nearestOnSegment({ x: 13, y: -4 }, a, b), b);
      assert.deepEqual(nearestOnSegment({ x: 3, y: 4 }, a, a), a, 'a point');
    });
  });

  module('distanceToPolyline', function () {
    test('it measures to the nearest of its segments', function (assert) {
      const line = [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ];
      assert.strictEqual(distanceToPolyline({ x: 5, y: 3 }, line), 3);
      assert.strictEqual(distanceToPolyline({ x: 13, y: 6 }, line), 3);
      assert.strictEqual(distanceToPolyline({ x: 13, y: -4 }, line), 5);
    });

    test('a lone point counts, and no points are infinitely far', function (assert) {
      assert.strictEqual(
        distanceToPolyline({ x: 3, y: 4 }, [{ x: 0, y: 0 }]),
        5,
      );
      assert.strictEqual(distanceToPolyline({ x: 3, y: 4 }, []), Infinity);
    });
  });

  module('affine matrices', function () {
    /**
     * A point mapped by a matrix, rounded off float error.
     *
     * @param matrix - the matrix
     * @param x - the x coordinate
     * @param y - the y coordinate
     * @returns the mapped point
     */
    function mapped(matrix: AffineMatrix, x: number, y: number) {
      const { x: px, y: py } = applyMatrix(matrix, { x, y });
      return { x: Math.round(px * 1e9) / 1e9, y: Math.round(py * 1e9) / 1e9 };
    }

    test('applyMatrix maps a point as DOMMatrix does', function (assert) {
      const matrix = new DOMMatrix(
        'translate(7px, 8px) rotate(30deg) scale(3, 0.5)',
      );
      const { x, y } = new DOMPoint(2, -5).matrixTransform(matrix);

      assert.deepEqual(applyMatrix(matrix, { x: 2, y: -5 }), { x, y });
    });

    test('multiplyMatrices applies the second first, as DOMMatrix does', function (assert) {
      const m = new DOMMatrix('translate(10px, 0) rotate(90deg)');
      const n = new DOMMatrix('scale(2, 3) translate(1px, 2px)');
      const product = m.multiply(n);
      const { a, b, c, d, e, f } = multiplyMatrices(m, n);

      for (const [name, actual, expected] of [
        ['a', a, product.a],
        ['b', b, product.b],
        ['c', c, product.c],
        ['d', d, product.d],
        ['e', e, product.e],
        ['f', f, product.f],
      ] as const) {
        assert.true(Math.abs(actual - expected) < 1e-12, name);
      }
    });

    test('translation moves every point by its offset', function (assert) {
      assert.deepEqual(mapped(translation(3, -4), 10, 20), { x: 13, y: 16 });
    });

    test('rotationAbout turns clockwise about its center, which stays put', function (assert) {
      const turn = rotationAbout({ x: 10, y: 20 }, Math.PI / 2);

      assert.deepEqual(mapped(turn, 10, 20), { x: 10, y: 20 });
      assert.deepEqual(
        mapped(turn, 20, 20),
        { x: 10, y: 30 },
        'right to below',
      );
      assert.deepEqual(mapped(turn, 10, 30), { x: 0, y: 20 }, 'below to left');
    });

    test('scalingAbout scales along its turned axes, from its origin', function (assert) {
      const origin = { x: 10, y: 20 };
      const straight = scalingAbout(origin, 0, 2, 3);

      assert.deepEqual(
        mapped(straight, 10, 20),
        origin,
        'the origin stays put',
      );
      assert.deepEqual(mapped(straight, 11, 21), { x: 12, y: 23 });

      // Turned 90°, its first axis runs along y, its second along -x.
      const turned = scalingAbout(origin, Math.PI / 2, 2, 3);
      assert.deepEqual(mapped(turned, 10, 20), origin);
      assert.deepEqual(mapped(turned, 10, 21), { x: 10, y: 22 });
      assert.deepEqual(mapped(turned, 11, 20), { x: 13, y: 20 });

      const mirror = scalingAbout(origin, 0, -1, 1);
      assert.deepEqual(mapped(mirror, 15, 25), { x: 5, y: 25 }, 'mirrored');
    });

    test('similarityBetween takes one chord to another, turning and scaling it uniformly', function (assert) {
      const turn = present(
        similarityBetween(
          { x: 10, y: 20 },
          { x: 20, y: 20 },
          { x: 0, y: 0 },
          { x: 0, y: 20 },
        ),
        'the similarity',
      );

      assert.deepEqual(mapped(turn, 10, 20), { x: 0, y: 0 }, 'start to start');
      assert.deepEqual(mapped(turn, 20, 20), { x: 0, y: 20 }, 'end to end');
      assert.deepEqual(
        mapped(turn, 10, 30),
        { x: -20, y: 0 },
        'turned 90° clockwise and doubled, not mirrored',
      );
      assert.strictEqual(angleOf(turn), Math.PI / 2);
    });

    test('similarityBetween gives back a move, turn or uniform scale that maps the chord', function (assert) {
      const [a0, a1] = [
        { x: 3, y: -4 },
        { x: 40, y: 17 },
      ];
      const matrix = multiplyMatrices(
        translation(5, 6),
        multiplyMatrices(
          rotationAbout({ x: 1, y: 2 }, 0.7),
          scalingAbout({ x: 0, y: 0 }, 0, 1.5, 1.5),
        ),
      );
      const found = present(
        similarityBetween(
          a0,
          a1,
          applyMatrix(matrix, a0),
          applyMatrix(matrix, a1),
        ),
        'the similarity',
      );

      for (const key of ['a', 'b', 'c', 'd', 'e', 'f'] as const) {
        assert.true(Math.abs(found[key] - matrix[key]) < 1e-9, key);
      }
      assert.true(Math.abs(angleOf(found) - 0.7) < 1e-12, 'its turn');
    });

    test('similarityBetween is exactly the identity for a chord that stays put', function (assert) {
      const a0 = { x: 0.1, y: 0.7 };
      const a1 = { x: 123.45, y: -6.78 };

      assert.deepEqual(similarityBetween(a0, a1, a0, a1), {
        a: 1,
        b: 0,
        c: -0,
        d: 1,
        e: 0,
        f: 0,
      });
    });

    test('similarityBetween needs a chord with a direction', function (assert) {
      const a0 = { x: 5, y: 5 };
      const b = { x: 9, y: 9 };

      assert.strictEqual(similarityBetween(a0, a0, b, b), undefined);
      const origin = { x: 0, y: 0 };
      assert.strictEqual(
        similarityBetween(origin, { x: MIN_CHORD / 2, y: 0 }, b, b),
        undefined,
        'shorter than a hundredth',
      );
      assert.notStrictEqual(
        similarityBetween(origin, { x: MIN_CHORD, y: 0 }, b, b),
        undefined,
        'a hundredth',
      );
    });
  });

  module('bounds', function () {
    test('boundsOfPoints holds every point', function (assert) {
      assert.deepEqual(
        boundsOfPoints([
          { x: 5, y: 1 },
          { x: -3, y: 4 },
          { x: 2, y: 9 },
        ]),
        { x: -3, y: 1, width: 8, height: 8 },
      );
      assert.deepEqual(boundsOfPoints([{ x: 5, y: 1 }]), {
        x: 5,
        y: 1,
        width: 0,
        height: 0,
      });
    });

    test('unionRects holds every rectangle', function (assert) {
      assert.deepEqual(
        unionRects([
          { x: 0, y: 0, width: 10, height: 5 },
          { x: 20, y: -5, width: 1, height: 1 },
        ]),
        { x: 0, y: -5, width: 21, height: 10 },
      );
    });

    test("centroid is the points' mean, not the middle of their bounds", function (assert) {
      assert.deepEqual(
        centroid([
          { x: 0, y: 0 },
          { x: 0, y: 0 },
          { x: 9, y: 3 },
        ]),
        { x: 3, y: 1 },
      );
    });

    test('they need something to hold', function (assert) {
      assert.throws(() => boundsOfPoints([]), /at least one point/);
      assert.throws(() => unionRects([]), /at least one rectangle/);
      assert.throws(() => centroid([]), /at least one point/);
    });
  });

  test('flat coordinates pair up as points', function (assert) {
    assert.deepEqual(pointsOf([1, 2, 3, 4]), [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
    assert.deepEqual(pointsOf([1, 2, 3]), [{ x: 1, y: 2 }], 'not a lone x');
    assert.deepEqual(pointsOf([]), []);
  });
});
