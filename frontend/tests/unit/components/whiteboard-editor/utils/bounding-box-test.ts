import { module, test } from 'qunit';
import {
  BOX_HANDLE_HIT_PX,
  CORNERS,
  CORNER_SIGNS,
  ROTATE_ZONE_PX,
  boxContains,
  boxCorners,
  cursorAngle,
  hitBox,
  isStraight,
  isSmallBox,
  normalizeAngle,
  oppositeCorner,
  orientedBounds,
  rotationBetween,
  scaleFactors,
  scaleMatrix,
  snapAngle,
  type Corner,
  type OrientedBox,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/bounding-box';
import { applyMatrix } from 'whiteboard-frontend/utils/geometry';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * A point rounded off float error.
 *
 * @param point - the point
 * @param point.x - its x
 * @param point.y - its y
 * @returns the rounded number or point
 */
function round({ x, y }: Point): Point {
  return { x: Math.round(x * 1e9) / 1e9 + 0, y: Math.round(y * 1e9) / 1e9 + 0 };
}

// A 100×50 box centred on (100, 100), straight.
const BOX: OrientedBox = {
  center: { x: 100, y: 100 },
  width: 100,
  height: 50,
  angle: 0,
};

// The same box, turned a quarter turn clockwise.
const TURNED: OrientedBox = { ...BOX, angle: Math.PI / 2 };

/**
 * The direction of a corner from the box's center, in radians.
 *
 * @param box - the box
 * @param corner - the corner
 * @returns its direction from the center, in radians
 */
function cornerAngle(box: OrientedBox, corner: Corner): number {
  const { x, y } = CORNER_SIGNS[corner];
  return box.angle + Math.atan2(y * box.height, x * box.width);
}

module('Unit | Utility | bounding-box', function () {
  module('orientedBounds and boxCorners', function () {
    test("a straight box has the rectangle's corners, clockwise from top left", function (assert) {
      const box = orientedBounds({ x: 50, y: 75, width: 100, height: 50 }, 0);

      assert.deepEqual(box, BOX);
      assert.deepEqual(boxCorners(box).map(round), [
        { x: 50, y: 75 },
        { x: 150, y: 75 },
        { x: 150, y: 125 },
        { x: 50, y: 125 },
      ]);
    });

    test("a turned box's rectangle is in its own frame", function (assert) {
      // The frame's (100, -100) is the drawing's (100, 100), a quarter turn
      // clockwise.
      const box = orientedBounds(
        { x: 50, y: -125, width: 100, height: 50 },
        Math.PI / 2,
      );

      assert.deepEqual(round(box.center), { x: 100, y: 100 });
      assert.deepEqual(boxCorners(box).map(round), [
        { x: 125, y: 50 },
        { x: 125, y: 150 },
        { x: 75, y: 150 },
        { x: 75, y: 50 },
      ]);
    });

    test('each corner is opposite the one two on', function (assert) {
      assert.deepEqual(CORNERS.map(oppositeCorner), [2, 3, 0, 1]);
    });
  });

  test('boxContains is measured along the box’s sides, edges included', function (assert) {
    assert.true(boxContains(BOX, { x: 100, y: 100 }));
    assert.true(boxContains(BOX, { x: 150, y: 75 }), 'a corner');
    assert.false(boxContains(BOX, { x: 151, y: 100 }), 'beside it');
    assert.false(boxContains(BOX, { x: 100, y: 126 }), 'below it');

    assert.true(boxContains(TURNED, { x: 100, y: 145 }));
    assert.false(boxContains(TURNED, { x: 145, y: 100 }));
  });

  module('hitBox', function () {
    /**
     * The box's top right corner, (150, 75), offset by screen
     * pixels at a scale.
     *
     * @param dx - screen pixels right
     * @param dy - screen pixels down
     * @param scale - screen pixels per drawing unit
     * @returns the point, in drawing units
     */
    const nearCorner = (dx: number, dy: number, scale = 1) => ({
      x: 150 + dx / scale,
      y: 75 + dy / scale,
    });

    test('a handle is hit within its square, on screen', function (assert) {
      for (const scale of [1, 0.5, 2]) {
        /**
         * @param dx - screen pixels right of the corner
         * @param dy - screen pixels below it
         * @returns what's hit there
         */
        const hit = (dx: number, dy: number) =>
          hitBox(BOX, nearCorner(dx, dy, scale), scale);

        assert.deepEqual(hit(0, 0), { kind: 'scale', corner: 1 });
        assert.deepEqual(hit(-6, 6), { kind: 'scale', corner: 1 }, 'inside');
        assert.deepEqual(hit(6, -6), { kind: 'scale', corner: 1 }, 'outside');
        assert.deepEqual(hit(-7, 0)?.kind, undefined, `inside, at ${scale}`);
        assert.deepEqual(hit(0, 7)?.kind, undefined);
      }
    });

    test('just outside a corner turns it', function (assert) {
      /**
       * @param dx - screen pixels right of the corner
       * @param dy - screen pixels below it
       * @returns what's hit there
       */
      const hit = (dx: number, dy: number) =>
        hitBox(BOX, nearCorner(dx, dy), 1);
      const far = BOX_HANDLE_HIT_PX + ROTATE_ZONE_PX;

      assert.deepEqual(hit(7, -7), { kind: 'rotate', corner: 1 }, 'diagonally');
      assert.deepEqual(hit(far, -far), { kind: 'rotate', corner: 1 });
      assert.deepEqual(hit(10, 10), { kind: 'rotate', corner: 1 }, 'beside');
      assert.deepEqual(hit(-10, -10), { kind: 'rotate', corner: 1 }, 'above');
      assert.strictEqual(hit(far + 1, 0), undefined, 'too far');
      assert.strictEqual(hit(-10, 10), undefined, 'inside the box');
    });

    test("it is measured along a turned box's sides", function (assert) {
      // TURNED's top right corner is at (125, 150).
      assert.deepEqual(hitBox(TURNED, { x: 125, y: 150 }, 1), {
        kind: 'scale',
        corner: 1,
      });
      assert.deepEqual(hitBox(TURNED, { x: 135, y: 150 }, 1), {
        kind: 'rotate',
        corner: 1,
      });
      assert.strictEqual(hitBox(TURNED, { x: 150, y: 75 }, 1), undefined);
    });

    test('on a small box, the nearest handle wins, and handles over turning', function (assert) {
      const small = { ...BOX, width: 10, height: 10 };
      // Its corners are 10px apart on screen; (105, 95) is its top right.

      assert.deepEqual(hitBox(small, { x: 101, y: 96 }, 1), {
        kind: 'scale',
        corner: 1,
      });
      assert.deepEqual(hitBox(small, { x: 99, y: 96 }, 1), {
        kind: 'scale',
        corner: 0,
      });
      assert.deepEqual(
        hitBox(small, { x: 95, y: 92 }, 1),
        { kind: 'scale', corner: 0 },
        "over the top right's turning band",
      );
      assert.deepEqual(
        hitBox(small, { x: 105, y: 92 }, 1),
        { kind: 'scale', corner: 1 },
        "over the top left's turning band",
      );
      assert.deepEqual(
        hitBox(small, { x: 112, y: 85 }, 1),
        { kind: 'rotate', corner: 1 },
        'the nearest band',
      );
    });
  });

  test('isSmallBox measures the longer side on screen', function (assert) {
    const box = { ...BOX, width: 23, height: 5 };

    assert.true(isSmallBox(box, 1));
    assert.false(isSmallBox(box, 2));
    assert.false(isSmallBox({ ...box, height: 30 }, 1));
  });

  module('scaleFactors', function () {
    test('proportionally, both sides follow the corner along the diagonal', function (assert) {
      // The bottom right corner, dragged 50 right and 25 down, doubles it.
      assert.deepEqual(scaleFactors(BOX, 2, { x: 100, y: 50 }, false, 1), {
        kx: 2,
        ky: 2,
      });
      // Straight right, it goes 4/5 as far along the diagonal.
      assert.deepEqual(scaleFactors(BOX, 2, { x: 50, y: 0 }, false, 1), {
        kx: 1.4,
        ky: 1.4,
      });
      // The top left corner, dragged up and left, grows it too.
      assert.deepEqual(scaleFactors(BOX, 0, { x: -100, y: -50 }, false, 1), {
        kx: 2,
        ky: 2,
      });
    });

    test('freely, each side follows the corner along itself', function (assert) {
      assert.deepEqual(scaleFactors(BOX, 2, { x: 50, y: -25 }, true, 1), {
        kx: 1.5,
        ky: 0.5,
      });
      assert.deepEqual(scaleFactors(BOX, 3, { x: 50, y: -25 }, true, 1), {
        kx: 0.5,
        ky: 0.5,
      });
    });

    test('a turned box scales along its own sides', function (assert) {
      // TURNED's width runs down the drawing, so its bottom right corner,
      // (75, 150), dragged down by its width doubles it.
      const { kx, ky } = scaleFactors(TURNED, 2, { x: 0, y: 100 }, true, 1);

      assert.strictEqual(Math.round(kx * 1e9) / 1e9, 2);
      assert.strictEqual(Math.round(ky * 1e9) / 1e9, 1);
    });

    test('a side too short to scale is not', function (assert) {
      const line = { ...BOX, height: 0 };

      assert.deepEqual(scaleFactors(line, 2, { x: 50, y: 30 }, true, 1), {
        kx: 1.5,
        ky: 1,
      });
      assert.deepEqual(scaleFactors(line, 2, { x: 50, y: 30 }, false, 1), {
        kx: 1.5,
        ky: 1.5,
      });
      const dot = { ...BOX, width: 0.5, height: 0.5 };
      assert.deepEqual(scaleFactors(dot, 2, { x: 50, y: 30 }, false, 1), {
        kx: 1,
        ky: 1,
      });
    });

    test('past the opposite corner, it mirrors', function (assert) {
      assert.deepEqual(scaleFactors(BOX, 2, { x: -200, y: -100 }, false, 1), {
        kx: -1,
        ky: -1,
      });
      assert.deepEqual(scaleFactors(BOX, 2, { x: -150, y: 0 }, true, 1), {
        kx: -0.5,
        ky: 1,
      });
    });

    test('no side becomes shorter than the minimum', function (assert) {
      assert.deepEqual(
        scaleFactors(BOX, 2, { x: -100, y: -50 }, false, 10),
        { kx: 0.1, ky: 0.1 },
        'collapsed to nothing, it keeps the minimum, growing',
      );
      assert.deepEqual(
        scaleFactors(BOX, 2, { x: -101, y: -50.5 }, false, 10),
        { kx: -0.1, ky: -0.1 },
        'just past, mirrored',
      );
      assert.deepEqual(scaleFactors(BOX, 2, { x: -99, y: -49 }, true, 10), {
        kx: 0.1,
        ky: 0.2,
      });
    });
  });

  test('scaleMatrix holds the opposite corner, and takes the corner where the factors say', function (assert) {
    const matrix = scaleMatrix(BOX, 2, 2, 3);

    assert.deepEqual(round(applyMatrix(matrix, { x: 50, y: 75 })), {
      x: 50,
      y: 75,
    });
    assert.deepEqual(round(applyMatrix(matrix, { x: 150, y: 125 })), {
      x: 250,
      y: 225,
    });

    const turned = scaleMatrix(TURNED, 0, 2, 1);
    // TURNED's top left is (125, 50) and its bottom right (75, 150); its
    // width runs down.
    assert.deepEqual(round(applyMatrix(turned, { x: 75, y: 150 })), {
      x: 75,
      y: 150,
    });
    assert.deepEqual(round(applyMatrix(turned, { x: 125, y: 50 })), {
      x: 125,
      y: -50,
    });
  });

  test('normalizeAngle wraps into a half-open turn', function (assert) {
    assert.strictEqual(normalizeAngle(0), 0);
    assert.strictEqual(normalizeAngle(Math.PI), Math.PI);
    assert.strictEqual(normalizeAngle(-Math.PI), Math.PI);
    assert.strictEqual(
      Math.round(normalizeAngle((5 * Math.PI) / 2) * 1e9) / 1e9,
      Math.round((Math.PI / 2) * 1e9) / 1e9,
    );
    assert.strictEqual(normalizeAngle(-Math.PI / 2), -Math.PI / 2);
    assert.strictEqual(
      Math.round(normalizeAngle(-3 * Math.PI) * 1e9) / 1e9,
      Math.round(Math.PI * 1e9) / 1e9,
    );
  });

  test('rotationBetween measures the turn about the center', function (assert) {
    const center = { x: 0, y: 0 };

    assert.strictEqual(
      rotationBetween(center, { x: 10, y: 0 }, { x: 0, y: 5 }),
      Math.PI / 2,
      'clockwise, as y points down',
    );
    assert.strictEqual(
      rotationBetween(center, { x: 0, y: 5 }, { x: 10, y: 0 }),
      -Math.PI / 2,
    );
    assert.strictEqual(
      rotationBetween(center, { x: 10, y: 0 }, center),
      undefined,
      'none on the center',
    );
    assert.strictEqual(
      rotationBetween(center, { x: 10, y: 0 }, { x: 0.5, y: 0.5 }, 1),
      undefined,
      'or near enough',
    );
    assert.strictEqual(
      rotationBetween(center, { x: 10, y: 0 }, { x: 0, y: 2 }, 1),
      Math.PI / 2,
    );
  });

  test('snapAngle rounds a turn to the nearest eighth turn', function (assert) {
    /**
     * @param d - degrees
     * @returns radians
     */
    const degrees = (d: number) => (d * Math.PI) / 180;

    assert.strictEqual(snapAngle(degrees(30)), Math.PI / 4);
    assert.strictEqual(snapAngle(degrees(70)), Math.PI / 2);
    assert.strictEqual(snapAngle(degrees(-100)), -Math.PI / 2);
    assert.strictEqual(Math.abs(snapAngle(degrees(10))), 0, 'or none');
  });

  module('cursorAngle', function () {
    /**
     * An angle in whole degrees, from 0 up to 360.
     *
     * @param radians - the angle
     * @returns the angle in degrees
     */
    const degrees = (radians: number) =>
      (((Math.round((radians * 180) / Math.PI) % 360) + 360) % 360) + 0;
    /**
     * @param d - degrees
     * @returns `BOX`, turned
     */
    const turnedBy = (d: number) => ({ ...BOX, angle: (d * Math.PI) / 180 });

    test('on a straight box, it is at 45° into the corner, however wide the box', function (assert) {
      const expected: Record<number, number[]> = {
        0: [225, 315, 45, 135],
        90: [315, 45, 135, 225],
        180: [45, 135, 225, 315],
        [-90]: [135, 225, 315, 45],
      };
      for (const [turn, corners] of Object.entries(expected)) {
        assert.deepEqual(
          CORNERS.map((corner) =>
            degrees(cursorAngle(turnedBy(Number(turn)), corner)),
          ),
          corners,
          `turned ${turn}°`,
        );
      }
      assert.notStrictEqual(
        degrees(cornerAngle(BOX, 2)),
        45,
        'not along its diagonal',
      );
    });

    test('a box within rounding of straight counts as straight', function (assert) {
      const almost = { ...BOX, angle: Math.PI / 2 + 1e-9 };

      assert.true(isStraight(almost.angle));
      assert.true(isStraight(4 * (Math.PI / 4)), 'a snapped half turn');
      assert.strictEqual(degrees(cursorAngle(almost, 2)), 135);
      assert.false(isStraight(1e-5));
    });

    test('on a turned box, it runs along the diagonal', function (assert) {
      const box = turnedBy(1);

      assert.false(isStraight(box.angle));
      assert.strictEqual(cursorAngle(box, 2), cornerAngle(box, 2));
      assert.strictEqual(degrees(cursorAngle(box, 2)), 28, '1° on from 27°');
    });

    test('it follows a mirrored corner', function (assert) {
      assert.strictEqual(degrees(cursorAngle(BOX, 2, -1, 1)), 135);
      assert.strictEqual(degrees(cursorAngle(BOX, 2, 1, -0.5)), 315);
      assert.strictEqual(degrees(cursorAngle(BOX, 2, -2, -2)), 225);

      // Turned, along the scaled box's diagonal: twice as wide, mirrored.
      const box = turnedBy(10);
      assert.strictEqual(
        cursorAngle(box, 2, -2, 1),
        box.angle + Math.atan2(50, -200),
      );
    });
  });
});
