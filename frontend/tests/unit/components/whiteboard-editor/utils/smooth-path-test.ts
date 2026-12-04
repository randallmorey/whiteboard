import { module, test } from 'qunit';
import { distanceToSegment } from 'whiteboard-frontend/utils/geometry';
import {
  formatPath,
  type PathCommand,
  type Point,
} from 'whiteboard-frontend/utils/path-data';
import {
  CORNER_ANGLE,
  smoothPath,
  turningAngle,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/smooth-path';

// The editor's fitting tolerance, in screen pixels; the strokes below are
// drawn at one drawing unit to the pixel.
const TOLERANCE = 6;

/**
 * @param pairs - each x and y
 * @returns the points
 */
function points(...pairs: [number, number][]): Point[] {
  return pairs.map(([x, y]) => ({ x, y }));
}

/**
 * @param radians - the angle
 * @returns it, in degrees
 */
function degrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

/**
 * A hand-drawn L:  dense points along (0,0)→(100,0)→(100,100) that wobble by
 * up to half a unit off the line, as a hand does.
 *
 * @returns the points
 */
function handDrawnL(): Point[] {
  /**
   * @param i - the point's index
   * @returns how far off it is
   */
  const wobble = (i: number) => (((i * 7) % 5) - 2) / 4;
  const stroke: Point[] = [{ x: 0, y: 0 }];
  for (let i = 2; i < 100; i += 2) stroke.push({ x: i, y: wobble(i) });
  stroke.push({ x: 100, y: 0 });
  for (let i = 2; i < 100; i += 2) stroke.push({ x: 100 + wobble(i), y: i });
  stroke.push({ x: 100, y: 100 });
  return stroke;
}

/**
 * A hand-drawn arc:  dense points along a half circle of radius 100,
 * from (0,0) up and over to (200,0), that wobble by up to 1.5
 * units in and out.
 *
 * @returns the points
 */
function handDrawnArc(): Point[] {
  /**
   * @param i - the point's index
   * @returns how far off it is
   */
  const wobble = (i: number) => (((i * 7) % 5) - 2) * 0.75;
  const stroke: Point[] = [];
  for (let i = 0; i <= 180; i++) {
    const angle = (i * Math.PI) / 180;
    const radius = 100 + wobble(i);
    stroke.push({
      x: 100 - radius * Math.cos(angle),
      y: -radius * Math.sin(angle),
    });
  }
  return stroke;
}

/**
 * A deterministic hand's wobble:  up to half a unit either way, varying from
 * point to point.
 *
 * @param i - the point's index
 * @returns the offset
 */
function wobble(i: number): number {
  return (((i * 7) % 5) - 2) / 4;
}

/**
 * A hand-drawn line from `a` to `b` (but not including it, so lines can be
 * chained into a stroke), with points `step` apart that wobble sideways
 * off it.  The first point is exact, so a corner where two lines meet is too.
 *
 * @param a - the start
 * @param b - the end
 * @param step - how far apart the points are
 * @returns the points
 */
function drawnLine(a: Point, b: Point, step = 1.5): Point[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const count = Math.round(length / step);
  const normal = { x: (a.y - b.y) / length, y: (b.x - a.x) / length };
  const stroke: Point[] = [];
  for (let i = 0; i < count; i++) {
    const off = i ? wobble(i) : 0;
    stroke.push({
      x: a.x + ((b.x - a.x) * i) / count + normal.x * off,
      y: a.y + ((b.y - a.y) * i) / count + normal.y * off,
    });
  }
  return stroke;
}

/**
 * A hand-drawn arc of a circle about `center`, from angle `from` to `to`
 * (in radians), with points about `step` apart that wobble in and out.
 *
 * @param center - the fixed point
 * @param radius - the radius
 * @param from - the first angle
 * @param to - the last angle
 * @param step - how far apart the points are
 * @returns the points
 */
function drawnArc(
  center: Point,
  radius: number,
  from: number,
  to: number,
  step = 1.5,
): Point[] {
  const count = Math.round((Math.abs(to - from) * radius) / step);
  const stroke: Point[] = [];
  for (let i = 0; i <= count; i++) {
    const angle = from + ((to - from) * i) / count;
    const r = radius + wobble(i);
    stroke.push({
      x: center.x + r * Math.cos(angle),
      y: center.y + r * Math.sin(angle),
    });
  }
  return stroke;
}

/**
 * A wavy stroke:  a sine wave 30 units high and about 125 long, three halves
 * over, with a slow wobble 1.5 units high and the hand's jitter on top.
 *
 * @returns the points
 */
function drawnWave(): Point[] {
  const stroke: Point[] = [];
  for (let i = 0; i <= 240; i++) {
    const x = i * 1.5;
    stroke.push({
      x,
      y: 30 * Math.sin(x / 20) + 1.5 * Math.sin(x / 7) + wobble(i),
    });
  }
  return stroke;
}

/**
 * The commands' letters, after the opening `M`.
 *
 * @param stroke - the drawn points
 * @param tolerance - in drawing units
 * @returns the letters
 */
function segmentTypes(stroke: Point[], tolerance = TOLERANCE): string[] {
  const [move, ...segments] = smoothPath(stroke, tolerance, 1).map(
    ({ type }) => type,
  );
  return move === 'M' ? segments : ['no M'];
}

/**
 * Points along a path's lines and curves, close enough together to measure
 * distances to it by.
 *
 * @param commands - the path
 * @returns the points
 */
function samplePath(commands: PathCommand[]): Point[] {
  const samples: Point[] = [];
  let at: Point = { x: 0, y: 0 };
  for (const { type, values } of commands) {
    const [x1 = NaN, y1 = NaN, x2 = NaN, y2 = NaN, x = NaN, y = NaN] = values;
    if (type === 'C') {
      for (let i = 1; i <= 100; i++) {
        const t = i / 100;
        const s = 1 - t;
        samples.push({
          x:
            s ** 3 * at.x +
            3 * s * s * t * x1 +
            3 * s * t * t * x2 +
            t ** 3 * x,
          y:
            s ** 3 * at.y +
            3 * s * s * t * y1 +
            3 * s * t * t * y2 +
            t ** 3 * y,
        });
      }
      at = { x, y };
    } else {
      at = { x: x1, y: y1 };
      samples.push(at);
    }
  }
  return samples;
}

/**
 * How far a point is from a polyline.
 *
 * @param point - the point
 * @param line - the polyline's points
 * @returns the distance
 */
function distanceToPolyline(point: Point, line: Point[]): number {
  return Math.min(
    ...line.map((end, index) =>
      distanceToSegment(point, line[index - 1] ?? end, end),
    ),
  );
}

/**
 * How far the stroke's farthest point is from the path.
 *
 * @param stroke - the drawn points
 * @param commands - the path
 * @returns the distance
 */
function deviation(stroke: Point[], commands: PathCommand[]): number {
  const samples = samplePath(commands);
  return Math.max(...stroke.map((point) => distanceToPolyline(point, samples)));
}

/**
 * Whether the path is all curves, each pair meeting without a kink:
 * the handles on either side of their join point straight away
 * from each other.
 *
 * @param commands - the path
 * @returns whether it is
 */
function smoothJoins(commands: PathCommand[]): boolean {
  return commands.slice(1).every((command, index) => {
    const next = commands[index + 2];
    if (command.type !== 'C') return false;
    if (!next) return true;
    const [, , inX = NaN, inY = NaN, x = NaN, y = NaN] = command.values;
    const [outX = NaN, outY = NaN] = next.values;
    const into = { x: x - inX, y: y - inY };
    const out = { x: outX - x, y: outY - y };
    const cross = into.x * out.y - into.y * out.x;
    const dot = into.x * out.x + into.y * out.y;
    const lengths = Math.hypot(into.x, into.y) * Math.hypot(out.x, out.y);
    return Math.abs(cross) <= 1e-9 * lengths && dot > 0;
  });
}

module('Unit | Utility | smooth-path', function () {
  module('turningAngle', function () {
    test('it measures the turn at a point', function (assert) {
      const origin = { x: 0, y: 0 };
      assert.strictEqual(
        turningAngle({ x: -1, y: 0 }, origin, { x: 1, y: 0 }),
        0,
        'straight on',
      );
      assert.strictEqual(
        degrees(turningAngle({ x: -1, y: 0 }, origin, { x: 0, y: 1 })),
        90,
        'a right turn',
      );
      assert.strictEqual(
        degrees(turningAngle({ x: -1, y: 0 }, origin, { x: 0, y: -1 })),
        90,
        'a left turn is alike',
      );
      assert.strictEqual(
        turningAngle({ x: -1, y: 0 }, origin, { x: -2, y: 0 }),
        Math.PI,
        'doubling back',
      );
    });

    test('a neighbour at the point is no turn, not NaN', function (assert) {
      const origin = { x: 0, y: 0 };
      assert.strictEqual(turningAngle(origin, origin, { x: 1, y: 1 }), 0);
      assert.strictEqual(turningAngle({ x: 1, y: 1 }, origin, origin), 0);
    });
  });

  module('smoothPath', function () {
    /**
     * Smooths a stroke at the editor's tolerance, and checks it came out as
     * curves that meet without a kink (so it has no corners),
     * within the tolerance of the stroke.  With `joins` false, the curves may
     * meet at a corner.
     *
     * @param assert - QUnit's
     * @param stroke - the drawn points
     * @param name - what it's called
     * @param joins - whether every join must be smooth
     */
    function assertSmooth(
      assert: Assert,
      stroke: Point[],
      name: string,
      joins = true,
    ) {
      const commands = smoothPath(stroke, TOLERANCE, 1);
      const [, ...segments] = commands;
      assert.true(
        segments.length > 0 && segments.every(({ type }) => type === 'C'),
        `${name} is curves`,
      );
      if (joins) assert.true(smoothJoins(commands), `${name} has no corners`);
      assert.true(
        deviation(stroke, commands) <= TOLERANCE,
        `${name} follows the stroke`,
      );
    }

    test('an empty stroke has no path', function (assert) {
      assert.deepEqual(smoothPath([], 1, 1), []);
    });

    test('a stroke that never moved is a dot', function (assert) {
      assert.strictEqual(
        formatPath(smoothPath(points([5, 6], [5, 6]), 1, 1)),
        'M5 6L5 6',
      );
    });

    test('two points are a line', function (assert) {
      assert.strictEqual(
        formatPath(smoothPath(points([0, 0], [10, 10]), 1, 1)),
        'M0 0L10 10',
      );
    });

    test('a 90° corner stays sharp', function (assert) {
      const commands = smoothPath(
        points([0, 20], [50, 0], [100, 0], [100, 100]),
        0.01,
        0.0025,
      );
      assert.deepEqual(
        commands.map(({ type }) => type),
        ['M', 'C', 'C', 'L'],
        'curves into the corner, then a line out of it',
      );
      // The curve arrives at the corner along its own side, (50,0)→(100,0),
      // so its last handle is level with the corner rather than rounding it.
      assert.strictEqual(commands[2]?.values[3], 0, 'the handle is level');
      assert.deepEqual(commands[3], { type: 'L', values: [100, 100] });
      assert.true(
        smoothJoins(commands.slice(0, 3)),
        'the curves into it meet smoothly',
      );
    });

    test('curves meet without a kink', function (assert) {
      // Each turn here is about 23°, well under CORNER_ANGLE.
      const wave = points([0, 0], [50, 10], [100, 0], [150, 10], [200, 0]);
      const commands = smoothPath(wave, 0.01, 0.0025);
      const [, ...segments] = commands;
      assert.true(segments.length > 1, 'it takes more than one curve');
      assert.true(segments.every(({ type }) => type === 'C'));
      assert.true(smoothJoins(commands));
    });

    test('only turns of CORNER_ANGLE or more are corners', function (assert) {
      /**
       * @param angle - the turn, in degrees
       * @returns how the stroke comes out
       */
      const turn = (angle: number) => {
        const next = { x: 10 + 10 * Math.cos(angle), y: 10 * Math.sin(angle) };
        return smoothPath(
          [{ x: 0, y: 0 }, { x: 10, y: 0 }, next],
          0.01,
          0.0025,
        ).map(({ type }) => type);
      };
      assert.deepEqual(turn(CORNER_ANGLE - 0.01), ['M', 'C', 'C'], 'smooth');
      assert.deepEqual(turn(CORNER_ANGLE + 0.01), ['M', 'L', 'L'], 'a corner');
    });

    test('a hand-drawn L comes out square', function (assert) {
      assert.strictEqual(
        formatPath(smoothPath(handDrawnL(), TOLERANCE, 1)),
        'M0 0L100 0L100 100',
      );
    });

    test('a hand-drawn curve comes out smooth, in few curves', function (assert) {
      const stroke = handDrawnArc();
      assertSmooth(assert, stroke, 'the half circle');
      assert.true(
        smoothPath(stroke, TOLERANCE, 1).length - 1 <= 2,
        'it takes no more than two curves, despite the wobble',
      );
    });

    test('a hand-drawn circle comes out smooth, in few curves', function (assert) {
      const stroke = drawnArc({ x: 0, y: 0 }, 60, 0, 2 * Math.PI);
      assertSmooth(assert, stroke, 'the circle');
      assert.true(
        smoothPath(stroke, TOLERANCE, 1).length - 1 <= 3,
        'it takes no more than three curves',
      );
    });

    test('a wavy stroke takes about a curve per bend', function (assert) {
      // The wave bends about six times.
      const stroke = drawnWave();
      assertSmooth(assert, stroke, 'the wave');
      assert.true(
        smoothPath(stroke, TOLERANCE, 1).length - 1 <= 6,
        'it takes no more than six curves',
      );
    });

    test('the path strays no farther than the tolerance', function (assert) {
      for (const [name, stroke] of [
        ['a wave', drawnWave()],
        ['a half circle', handDrawnArc()],
      ] as const) {
        const counts = [2, 4, 6, 12].map((tolerance) => {
          const commands = smoothPath(stroke, tolerance, 1);
          assert.true(
            deviation(stroke, commands) <= tolerance,
            `${name} stays within ${tolerance}`,
          );
          return commands.length;
        });
        assert.true(
          (counts.at(-1) ?? Infinity) < (counts[0] ?? 0),
          `${name} takes fewer curves at a looser tolerance`,
        );
      }
    });

    test('a stroke starts and ends where it was drawn', function (assert) {
      const stroke = drawnWave();
      const commands = smoothPath(stroke, TOLERANCE, 1);
      const [first] = stroke;
      const last = stroke.at(-1);
      assert.deepEqual(commands[0]?.values, [first?.x, first?.y]);
      assert.deepEqual(commands.at(-1)?.values.slice(-2), [last?.x, last?.y]);
    });

    test('a small stroke is fitted more closely', function (assert) {
      // A half circle 10 units across would lose its shape within the whole
      // tolerance; fitted to a fraction of its size, it keeps it.
      const stroke = drawnArc({ x: 0, y: 0 }, 5, 0, Math.PI);
      const commands = smoothPath(stroke, TOLERANCE, 1);
      assert.true(deviation(stroke, commands) < 2);
      assert.true(smoothJoins(commands), 'with no corners');
    });

    test('a small hand-drawn arc comes out smooth', function (assert) {
      const origin = { x: 0, y: 0 };
      assertSmooth(
        assert,
        drawnArc(origin, 12, 0, Math.PI / 2),
        'a quarter circle',
      );
      assertSmooth(assert, drawnArc(origin, 12, 0, Math.PI), 'a half circle');
    });

    test('a small hand-drawn loop comes out smooth', function (assert) {
      assertSmooth(
        assert,
        drawnArc({ x: 0, y: 0 }, 10, 0, 2 * Math.PI),
        'the loop',
      );
    });

    test('a small hand-drawn S comes out smooth', function (assert) {
      const s = [
        ...drawnArc({ x: 0, y: 0 }, 12, Math.PI, 0),
        ...drawnArc({ x: 24, y: 0 }, 12, Math.PI, 2 * Math.PI).slice(1),
      ];
      assertSmooth(assert, s, 'the S');
    });

    test('a hand-drawn curve of radius 5 or 6 comes out smooth', function (assert) {
      // Across the short corner window such a curve turns by under
      // CORNER_ANGLE, even with the hand's wobble, so it's drawn with curves
      // rather than lines. A loop of 5 is as tight as a corner gets, though,
      // and the wobble can make one turn sharply enough to meet at one.
      const origin = { x: 0, y: 0 };
      for (const radius of [5, 6]) {
        assertSmooth(
          assert,
          drawnArc(origin, radius, 0, Math.PI),
          `a half circle of ${radius}`,
        );
        assertSmooth(
          assert,
          drawnArc(origin, radius, 0, 2 * Math.PI),
          `a loop of ${radius}`,
          radius > 5,
        );
      }
    });

    test('a gradual bend is not a corner', function (assert) {
      // A curve of radius 8 turns by about 86° across the long corner window,
      // but only about 29° across the short one.
      assertSmooth(assert, drawnArc({ x: 0, y: 0 }, 8, 0, Math.PI), 'the bend');
    });

    test('a sharp kink in a straight stroke is not a corner', function (assert) {
      // The kink swings 1.5 units either side of the line within a single
      // unit, so it turns by more than CORNER_ANGLE across the short corner
      // window, but it's small beside the long one, across which the stroke
      // barely turns.
      const stroke = [
        ...points(
          ...Array.from({ length: 21 }, (_, i): [number, number] => [i, 0]),
        ),
        ...points([20.25, 1.5], [20.75, -1.5], [21, 0]),
        ...points(
          ...Array.from({ length: 20 }, (_, i): [number, number] => [
            22 + i,
            0,
          ]),
        ),
      ];
      assert.strictEqual(
        formatPath(smoothPath(stroke, TOLERANCE, 1)),
        'M0 0L41 0',
      );
    });

    // However densely the hand's points come, each corner lands exactly
    // where the lines meet.
    const STEPS = [1, 1.5, 2];

    test('a densely drawn L comes out square', function (assert) {
      for (const step of STEPS) {
        const l = [
          ...drawnLine({ x: 0, y: 0 }, { x: 100, y: 0 }, step),
          ...drawnLine({ x: 100, y: 0 }, { x: 100, y: 100 }, step),
          { x: 100, y: 100 },
        ];
        assert.strictEqual(
          formatPath(smoothPath(l, TOLERANCE, 1)),
          'M0 0L100 0L100 100',
          `points ${step} apart`,
        );
      }
    });

    test('a sharp V has one corner, at its tip', function (assert) {
      // Every point within a window of the tip turns sharply too, but only
      // the tip is the corner.
      const end = { x: 25, y: 50 * Math.sin(Math.PI / 3) };
      for (const step of STEPS) {
        const v = [
          ...drawnLine({ x: 0, y: 0 }, { x: 50, y: 0 }, step),
          ...drawnLine({ x: 50, y: 0 }, end, step),
          end,
        ];
        assert.strictEqual(
          formatPath(smoothPath(v, TOLERANCE, 1)),
          'M0 0L50 0L25 43.3',
          `points ${step} apart`,
        );
      }
    });

    test('a zig-zag keeps both its corners', function (assert) {
      for (const step of STEPS) {
        const z = [
          ...drawnLine({ x: 0, y: 0 }, { x: 40, y: 0 }, step),
          ...drawnLine({ x: 40, y: 0 }, { x: 0, y: 40 }, step),
          ...drawnLine({ x: 0, y: 40 }, { x: 40, y: 40 }, step),
          { x: 40, y: 40 },
        ];
        assert.strictEqual(
          formatPath(smoothPath(z, TOLERANCE, 1)),
          'M0 0L40 0L0 40L40 40',
          `points ${step} apart`,
        );
      }
    });

    test('corners are measured on screen, whatever the tolerance', function (assert) {
      // The corner windows are screen pixels, not multiples of the
      // tolerance, so loosening the fit neither loses a corner nor makes a
      // tight curve one.
      for (const tolerance of [1, 6, 20, 40]) {
        assert.strictEqual(
          formatPath(smoothPath(handDrawnL(), tolerance, 1)),
          'M0 0L100 0L100 100',
          `an L at ${tolerance}`,
        );
        assert.true(
          smoothJoins(
            smoothPath(drawnArc({ x: 0, y: 0 }, 8, 0, Math.PI), tolerance, 1),
          ),
          `a bend at ${tolerance}`,
        );
      }
    });

    test('a sharp turn too near an end is not a corner', function (assert) {
      /**
       * The turn is within the long corner window of the stroke's start
       * (or end), even when it's beyond the short one, so it can't be told
       * from a flick of the pen.
       *
       * @param arm - each arm's length
       * @returns the stroke
       */
      const tick = (arm: number) => [
        ...drawnLine({ x: 0, y: 0 }, { x: arm, y: 0 }, 1),
        ...drawnLine({ x: arm, y: 0 }, { x: arm, y: 60 }),
        { x: arm, y: 60 },
      ];
      for (const arm of [4.5, 8]) {
        assert.deepEqual(
          segmentTypes(tick(arm)),
          ['C'],
          `${arm} from the start`,
        );
        assert.deepEqual(
          segmentTypes(tick(arm).reverse()),
          ['C'],
          `${arm} from the end`,
        );
      }
      assert.deepEqual(
        segmentTypes(tick(30)),
        ['L', 'L'],
        'the same turn further in is',
      );
      // Zoomed out to a quarter, the arm is under 12 screen pixels long.
      assert.deepEqual(
        smoothPath(tick(30), TOLERANCE * 4, 4).map(({ type }) => type),
        ['M', 'C'],
        'but not zoomed out',
      );
    });

    test('a stroke shorter than the long corner window has no corners', function (assert) {
      const hook = smoothPath(points([0, 0], [3, 0], [3, 3]), 4, 1);
      assert.true(smoothJoins(hook), 'a short hook');
      // The stroke doubles back exactly onto itself, too briefly to be a
      // corner, but there it has no direction to pass through in, so it
      // turns on the spot.
      assert.strictEqual(
        formatPath(smoothPath(points([0, 0], [1.5, 0], [0, 0]), 1, 1)),
        'M0 0C0.5 0 1 0 1.5 0C1 0 0.5 0 0 0',
        'a short flick back',
      );
    });
  });
});
