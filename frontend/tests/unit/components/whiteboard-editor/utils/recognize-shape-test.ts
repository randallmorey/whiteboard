import { module, test } from 'qunit';
import {
  formatShape,
  isPathData,
  type Point,
} from 'whiteboard-frontend/utils/path-data';
import {
  outlineOf,
  recognizeShape,
  type RecognizedShape,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-shape';

// Strokes here are drawn on screen, so their units are screen pixels.

const DEGREE = Math.PI / 180;

/**
 * A deterministic stand-in for `Math.random` (mulberry32).
 *
 * @param seed - where it starts
 * @returns a function giving the next number, from 0 up to 1
 */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * How a hand strays:  a slow `wobble` (px, either way) in `waves` swells per
 * lap, plus `jitter` (px, either way) from point to point.  A stroke runs
 * from `from` to `to` laps of its path, with points about `step` px apart.
 */
interface Hand {
  wobble?: number;
  waves?: number;
  jitter?: number;
  seed?: number;
  from?: number;
  to?: number;
  step?: number;
}

/**
 * Draws along a path as a hand would, straying off it sideways.
 *
 * @param path - a lap of it as `t` goes from 0 to 1
 * @param length - how long a lap is, in px
 * @param hand - how the hand strays
 * @returns the stroke
 */
function drawn(
  path: (t: number) => Point,
  length: number,
  hand: Hand = {},
): Point[] {
  const {
    wobble = 2,
    waves = 3,
    jitter = 0.8,
    seed = 1,
    from = 0,
    to = 1,
    step = 3,
  } = hand;
  const next = random(seed);
  const phase = next() * 2 * Math.PI;
  const count = Math.max(2, Math.round(((to - from) * length) / step));
  const stroke: Point[] = [];
  for (let i = 0; i <= count; i++) {
    const t = from + ((to - from) * i) / count;
    const point = path(t);
    const before = path(t - 1e-4);
    const after = path(t + 1e-4);
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    const length = Math.hypot(dx, dy) || 1;
    const off =
      wobble * Math.sin(2 * Math.PI * waves * t + phase) +
      jitter * (next() * 2 - 1);
    stroke.push({
      x: point.x - (dy / length) * off,
      y: point.y + (dx / length) * off,
    });
  }
  return stroke;
}

/**
 * An ellipse about (200, 200), drawn from its right.
 *
 * @param rx - its first radius
 * @param ry - its second
 * @param angle - how far it's turned, in radians
 * @param hand - how the hand strays
 * @returns the stroke
 */
function ellipse(rx: number, ry: number, angle = 0, hand: Hand = {}) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  /**
   * @param t - how far round, from 0 to 1
   * @returns the point there
   */
  const path = (t: number) => {
    const u = rx * Math.cos(2 * Math.PI * t);
    const v = ry * Math.sin(2 * Math.PI * t);
    return { x: 200 + u * cos - v * sin, y: 200 + u * sin + v * cos };
  };
  return drawn(path, Math.PI * (rx + ry), hand);
}

/**
 * A polygon through the corners.
 *
 * @param corners - in order round it
 * @param hand - how the hand strays
 * @param start - where it's drawn from, as a share of the way round it
 * @returns the stroke
 */
function polygon(corners: Point[], hand: Hand = {}, start = 0) {
  const sides = corners.map((a, i) => {
    const b = corners[(i + 1) % corners.length] ?? a;
    return { a, b, length: Math.hypot(b.x - a.x, b.y - a.y) };
  });
  const perimeter = sides.reduce((sum, { length }) => sum + length, 0);
  /**
   * @param t - how far round, from 0 to 1
   * @returns the point there
   */
  const path = (t: number) => {
    let along = ((((t + start) % 1) + 1) % 1) * perimeter;
    for (const { a, b, length } of sides) {
      if (along <= length) {
        return {
          x: a.x + ((b.x - a.x) * along) / length,
          y: a.y + ((b.y - a.y) * along) / length,
        };
      }
      along -= length;
    }
    return corners[0] ?? { x: 0, y: 0 };
  };
  return drawn(path, perimeter, hand);
}

/**
 * @param width - its width
 * @param height - its height
 * @param angle - how far it's turned, in radians
 * @returns a rectangle's corners about (200, 200)
 */
function rectangle(width: number, height: number, angle = 0): Point[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([u = 0, v = 0]) => {
    const x = (u * width) / 2;
    const y = (v * height) / 2;
    return { x: 200 + x * cos - y * sin, y: 200 + x * sin + y * cos };
  });
}

/**
 * @param count - how many points
 * @param radii - their radii, taking turns
 * @returns points evenly round a circle about (200, 200),
 *          the first at the top
 */
function star(count: number, ...radii: number[]): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const r = radii[i % radii.length] ?? 0;
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / count;
    return { x: 200 + r * Math.cos(angle), y: 200 + r * Math.sin(angle) };
  });
}

/**
 * A spiral about (200, 200).
 *
 * @param from - its first radius
 * @param to - its last
 * @param turns - how many laps it takes between them
 * @returns the stroke
 */
function spiral(from: number, to: number, turns: number): Point[] {
  /**
   * @param t - how far along, from 0 to 1
   * @returns the point there
   */
  const path = (t: number) => {
    const r = from + (to - from) * t;
    const angle = 2 * Math.PI * turns * t;
    return { x: 200 + r * Math.cos(angle), y: 200 + r * Math.sin(angle) };
  };
  return drawn(path, Math.PI * (from + to) * turns);
}

const TRIANGLE: [Point, Point, Point] = [
  { x: 100, y: 300 },
  { x: 200, y: 100 },
  { x: 320, y: 290 },
];

/**
 * Asserts two numbers are near each other.
 *
 * @param assert - QUnit's
 * @param actual - the number
 * @param expected - what it should be near
 * @param within - how near
 * @param message - what it is
 */
function near(
  assert: Assert,
  actual: number,
  expected: number,
  within: number,
  message: string,
) {
  assert.true(
    Math.abs(actual - expected) <= within,
    `${message}: ${actual} ≈ ${expected}`,
  );
}

/**
 * Asserts two points are near each other, along each axis.
 *
 * @param assert - QUnit's
 * @param actual - the point
 * @param expected - what it should be near
 * @param within - how near
 * @param message - what it is
 */
function nearPoint(
  assert: Assert,
  actual: Point,
  expected: Point,
  within: number,
  message: string,
) {
  near(assert, actual.x, expected.x, within, `${message} x`);
  near(assert, actual.y, expected.y, within, `${message} y`);
}

/**
 * Asserts the stroke is recognized as an ellipse.
 *
 * @param assert - QUnit's
 * @param shape - what it's recognized as
 * @returns the ellipse
 */
function asEllipse(assert: Assert, shape: RecognizedShape | undefined) {
  if (shape?.kind !== 'ellipse') {
    assert.pushResult({
      result: false,
      actual: shape?.kind,
      expected: 'ellipse',
      message: 'an ellipse',
    });
    return { center: { x: NaN, y: NaN }, rx: NaN, ry: NaN, angle: NaN };
  }
  return shape;
}

/**
 * Asserts the stroke is recognized as a rectangle.
 *
 * @param assert - QUnit's
 * @param shape - what it's recognized as
 * @returns the rectangle
 */
function asRectangle(assert: Assert, shape: RecognizedShape | undefined) {
  if (shape?.kind !== 'rectangle') {
    assert.pushResult({
      result: false,
      actual: shape?.kind,
      expected: 'rectangle',
      message: 'a rectangle',
    });
    return { center: { x: NaN, y: NaN }, width: NaN, height: NaN, angle: NaN };
  }
  return shape;
}

/**
 * Asserts the stroke is recognized as a triangle.
 *
 * @param assert - QUnit's
 * @param shape - what it's recognized as
 * @returns its corners
 */
function asTriangle(
  assert: Assert,
  shape: RecognizedShape | undefined,
): Point[] {
  if (shape?.kind !== 'triangle') {
    assert.pushResult({
      result: false,
      actual: shape?.kind,
      expected: 'triangle',
      message: 'a triangle',
    });
    return [];
  }
  return shape.corners;
}

module('Unit | Utility | recognize-shape', function () {
  module('ellipses', function () {
    test('a circle, closing past its start', function (assert) {
      for (const seed of [1, 2, 3]) {
        const shape = asEllipse(
          assert,
          recognizeShape(ellipse(100, 100, 0, { seed, to: 1.05 })),
        );
        assert.strictEqual(shape.rx, shape.ry, 'round');
        assert.strictEqual(shape.angle, 0);
        near(assert, shape.rx, 100, 2, 'radius');
        nearPoint(assert, shape.center, { x: 200, y: 200 }, 2, 'center');
      }
    });

    test('a circle stopping short of its start', function (assert) {
      const shape = asEllipse(
        assert,
        recognizeShape(ellipse(100, 100, 0, { to: 0.95 })),
      );
      assert.strictEqual(shape.rx, shape.ry, 'round');
    });

    test('an ellipse with axes within 10% of each other is a circle', function (assert) {
      const shape = asEllipse(
        assert,
        recognizeShape(ellipse(104, 96, 30 * DEGREE)),
      );
      assert.strictEqual(shape.rx, shape.ry, 'round');
      near(assert, shape.rx, 100, 2, 'radius');
    });

    test('a level ellipse', function (assert) {
      const shape = asEllipse(assert, recognizeShape(ellipse(150, 80)));
      near(assert, shape.rx, 150, 2, 'rx');
      near(assert, shape.ry, 80, 2, 'ry');
      assert.strictEqual(shape.angle, 0);
    });

    test('a turned ellipse keeps its turn, the nearest level', function (assert) {
      const turned = asEllipse(
        assert,
        recognizeShape(ellipse(150, 70, 30 * DEGREE)),
      );
      near(assert, turned.rx, 150, 2, 'rx');
      near(assert, turned.ry, 70, 2, 'ry');
      near(assert, turned.angle / DEGREE, 30, 1, 'angle');

      const steep = asEllipse(
        assert,
        recognizeShape(ellipse(150, 70, -60 * DEGREE)),
      );
      near(assert, steep.rx, 70, 2, 'rx, a quarter turn round');
      near(assert, steep.ry, 150, 2, 'ry, a quarter turn round');
      near(assert, steep.angle / DEGREE, 30, 1, 'angle');
    });

    test('an ellipse near level is straightened', function (assert) {
      const shape = asEllipse(
        assert,
        recognizeShape(ellipse(150, 80, 6 * DEGREE)),
      );
      assert.strictEqual(shape.angle, 0);
      near(assert, shape.rx, 150, 3, 'rx');
      near(assert, shape.ry, 80, 3, 'ry');
    });

    test('a circle drawn twice round', function (assert) {
      const shape = asEllipse(
        assert,
        recognizeShape(ellipse(100, 100, 0, { to: 2 })),
      );
      assert.strictEqual(shape.rx, shape.ry, 'round');
    });
  });

  module('rectangles', function () {
    test('a rectangle, from any corner', function (assert) {
      for (const seed of [1, 2, 3]) {
        const shape = asRectangle(
          assert,
          recognizeShape(polygon(rectangle(240, 140), { seed })),
        );
        near(assert, shape.width, 240, 2, 'width');
        near(assert, shape.height, 140, 2, 'height');
        assert.strictEqual(shape.angle, 0);
        nearPoint(assert, shape.center, { x: 200, y: 200 }, 2, 'center');
      }
    });

    test('a rectangle started mid-side, closing past its start', function (assert) {
      const shape = asRectangle(
        assert,
        recognizeShape(polygon(rectangle(240, 140), { to: 1.08 }, 0.1)),
      );
      near(assert, shape.width, 240, 2, 'width');
      near(assert, shape.height, 140, 2, 'height');
    });

    test('a square', function (assert) {
      const shape = asRectangle(
        assert,
        recognizeShape(polygon(rectangle(160, 150))),
      );
      assert.strictEqual(shape.width, shape.height, 'square');
      near(assert, shape.width, 155, 2, 'side');
    });

    test('a turned rectangle keeps its turn', function (assert) {
      const shape = asRectangle(
        assert,
        recognizeShape(polygon(rectangle(240, 140, 30 * DEGREE))),
      );
      near(assert, shape.width, 240, 2, 'width');
      near(assert, shape.height, 140, 2, 'height');
      near(assert, shape.angle / DEGREE, 30, 1, 'angle');
    });

    test('a turned square, on its corner', function (assert) {
      const shape = asRectangle(
        assert,
        recognizeShape(polygon(rectangle(170, 170, 45 * DEGREE))),
      );
      assert.strictEqual(shape.width, shape.height, 'square');
      near(assert, Math.abs(shape.angle) / DEGREE, 45, 1, 'angle');
    });

    test('a rectangle near level is straightened', function (assert) {
      const shape = asRectangle(
        assert,
        recognizeShape(polygon(rectangle(240, 140, 5 * DEGREE))),
      );
      assert.strictEqual(shape.angle, 0);
      near(assert, shape.width, 240, 3, 'width');
      near(assert, shape.height, 140, 3, 'height');
    });

    // Straightened, its corners would stray too far from the stroke's.
    test("a large rectangle near level isn't straightened if it then wouldn't fit", function (assert) {
      const shape = asRectangle(
        assert,
        recognizeShape(polygon(rectangle(240, 140, 9 * DEGREE))),
      );
      near(assert, shape.angle / DEGREE, 9, 1, 'angle');
    });

    test('a thin rectangle', function (assert) {
      const shape = asRectangle(
        assert,
        recognizeShape(polygon(rectangle(300, 40))),
      );
      near(assert, shape.width, 300, 2, 'width');
      near(assert, shape.height, 40, 2, 'height');
    });
  });

  test('a triangle, from any corner or side', function (assert) {
    for (const [hand, start] of [
      [{}, 0],
      [{ seed: 2, to: 1.05 }, 0.2],
      [{ seed: 3, wobble: 4 }, 0.5],
    ] as const) {
      const corners = asTriangle(
        assert,
        recognizeShape(polygon(TRIANGLE, hand, start)),
      );
      // Its corners, in some order and from any of them.
      for (const corner of TRIANGLE) {
        assert.true(
          corners.some(
            ({ x, y }) => Math.hypot(x - corner.x, y - corner.y) < 6,
          ),
          `has a corner near (${corner.x}, ${corner.y})`,
        );
      }
    }
  });

  module('strokes left as drawn', function () {
    test('an open stroke', function (assert) {
      assert.strictEqual(
        recognizeShape(ellipse(100, 100, 0, { to: 0.75 })),
        undefined,
        'a C',
      );
      assert.strictEqual(
        recognizeShape(ellipse(100, 100, 0, { to: 0.85 })),
        undefined,
        'a narrow C, whose gap is still too wide',
      );
      assert.strictEqual(
        recognizeShape(polygon(rectangle(200, 200), { to: 0.75 }, 0.25)),
        undefined,
        'a U',
      );
    });

    test('a straight line', function (assert) {
      const line = [
        { x: 100, y: 100 },
        { x: 400, y: 150 },
      ];
      assert.strictEqual(
        recognizeShape(polygon(line, { to: 0.5 })),
        undefined,
        'drawn once',
      );
      assert.strictEqual(
        recognizeShape(polygon(line)),
        undefined,
        'drawn there and back',
      );
    });

    test('a scribble back to its start', function (assert) {
      const next = random(7);
      const scribble = [{ x: 200, y: 200 }];
      for (let i = 0; i < 40; i++) {
        scribble.push({ x: 120 + next() * 160, y: 120 + next() * 160 });
      }
      assert.strictEqual(recognizeShape(polygon(scribble)), undefined);
    });

    test('a spiral', function (assert) {
      assert.strictEqual(recognizeShape(spiral(100, 20, 3)), undefined, 'in');
      assert.strictEqual(recognizeShape(spiral(20, 100, 3)), undefined, 'out');
      assert.strictEqual(
        recognizeShape(spiral(100, 70, 1.1)),
        undefined,
        'a little over one lap',
      );
    });

    test('a figure eight', function (assert) {
      /**
       * @param t - how far along, from 0 to 1
       * @returns the point there
       */
      const path = (t: number) => ({
        x: 200 + 150 * Math.sin(2 * Math.PI * t),
        y: 200 + 80 * Math.sin(4 * Math.PI * t),
      });
      assert.strictEqual(recognizeShape(drawn(path, 900)), undefined);
    });

    test('a dumbbell, which an ellipse would fit only far too large', function (assert) {
      /**
       * Wide where it's farthest out, narrow in the middle.
       *
       * @param t - how far round, from 0 to 1
       * @returns the point there
       */
      const path = (t: number) => {
        const angle = 2 * Math.PI * t;
        const cos = Math.cos(angle);
        return {
          x: 250 + 150 * cos,
          y: 250 + 60 * Math.sin(angle) * (0.2 + 0.8 * cos ** 4),
        };
      };
      assert.strictEqual(
        recognizeShape(drawn(path, 800, { wobble: 0, jitter: 0 })),
        undefined,
      );
    });

    test('other polygons', function (assert) {
      assert.strictEqual(
        recognizeShape(polygon(star(5, 100))),
        undefined,
        'a pentagon',
      );
      assert.strictEqual(
        recognizeShape(polygon(star(10, 100, 40))),
        undefined,
        'a star',
      );
      assert.strictEqual(
        recognizeShape(
          polygon([
            { x: 200, y: 80 },
            { x: 300, y: 180 },
            { x: 200, y: 330 },
            { x: 100, y: 180 },
          ]),
        ),
        undefined,
        'a kite, whose corners are far from square',
      );
    });

    test('a half disc', function (assert) {
      /**
       * @param t - how far round, from 0 to 1
       * @returns the point there
       */
      const path = (t: number) => {
        const angle = 2 * Math.PI * t;
        return {
          x: 200 + 100 * Math.max(0, Math.cos(angle)),
          y: 200 + 100 * Math.sin(angle),
        };
      };
      assert.strictEqual(recognizeShape(drawn(path, 520)), undefined);
    });

    test('a too wobbly rectangle', function (assert) {
      assert.strictEqual(
        recognizeShape(polygon(rectangle(240, 140), { wobble: 15, waves: 5 })),
        undefined,
      );
    });

    test('a rounded square', function (assert) {
      /**
       * @param t - how far round, from 0 to 1
       * @returns the point there
       */
      const path = (t: number) => {
        const cos = Math.cos(2 * Math.PI * t);
        const sin = Math.sin(2 * Math.PI * t);
        return {
          x: 200 + 100 * Math.sign(cos) * Math.abs(cos) ** (1 / 3),
          y: 200 + 100 * Math.sign(sin) * Math.abs(sin) ** (1 / 3),
        };
      };
      assert.strictEqual(recognizeShape(drawn(path, 800)), undefined);
    });

    test('a loop too small to tell from a letter', function (assert) {
      assert.strictEqual(
        recognizeShape(ellipse(12, 12, 0, { wobble: 0.5, step: 1 })),
        undefined,
      );
    });

    test('a dot', function (assert) {
      assert.strictEqual(recognizeShape([{ x: 10, y: 10 }]), undefined);
    });
  });

  module('outlineOf', function () {
    test('an ellipse is four quarter cubics, closed', function (assert) {
      assert.strictEqual(
        formatShape(
          outlineOf({
            kind: 'ellipse',
            center: { x: 0, y: 0 },
            rx: 20,
            ry: 10,
            angle: 0,
          }),
        ),
        'M20 0C20 5.52 11.05 10 0 10C-11.05 10 -20 5.52 -20 0' +
          'C-20 -5.52 -11.05 -10 0 -10C11.05 -10 20 -5.52 20 0Z',
      );
    });

    test('a turned ellipse turns about its center', function (assert) {
      assert.strictEqual(
        formatShape(
          outlineOf({
            kind: 'ellipse',
            center: { x: 100, y: 50 },
            rx: 20,
            ry: 10,
            angle: Math.PI / 2,
          }),
        ),
        'M100 70C94.48 70 90 61.05 90 50C90 38.95 94.48 30 100 30' +
          'C105.52 30 110 38.95 110 50C110 61.05 105.52 70 100 70Z',
      );
    });

    test('a rectangle is four lines, closed', function (assert) {
      assert.strictEqual(
        formatShape(
          outlineOf({
            kind: 'rectangle',
            center: { x: 100, y: 50 },
            width: 40,
            height: 20,
            angle: 0,
          }),
        ),
        'M80 40L120 40L120 60L80 60Z',
      );
      assert.strictEqual(
        formatShape(
          outlineOf({
            kind: 'rectangle',
            center: { x: 0, y: 0 },
            width: 40,
            height: 20,
            angle: Math.PI / 2,
          }),
        ),
        'M10 -20L10 20L-10 20L-10 -20Z',
        'turned about its center',
      );
    });

    test('a triangle is three lines, closed', function (assert) {
      assert.strictEqual(
        formatShape(outlineOf({ kind: 'triangle', corners: TRIANGLE })),
        'M100 300L200 100L320 290Z',
      );
    });

    test('every outline is data the API takes', function (assert) {
      const shapes = [
        recognizeShape(ellipse(150, 70, 30 * DEGREE)),
        recognizeShape(polygon(rectangle(240, 140, 30 * DEGREE))),
        recognizeShape(polygon(TRIANGLE)),
      ];
      for (const shape of shapes) {
        assert.true(!!shape, shape?.kind ?? 'a shape');
        if (!shape) continue;
        const d = formatShape(outlineOf(shape));
        assert.true(isPathData(d), d);
      }
    });
  });
});
