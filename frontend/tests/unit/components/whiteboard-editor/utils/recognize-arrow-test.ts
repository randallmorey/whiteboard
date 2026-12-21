import { module, test } from 'qunit';
import { present } from 'whiteboard-frontend/tests/helpers';
import {
  arc,
  barbEnds,
  curve,
  polyline,
  sCurve,
  separateHead,
  withHead,
  type HeadStyle,
  type XY,
} from 'whiteboard-frontend/tests/helpers/drawing';
import {
  arrowHead,
  attachHead,
  eitherSide,
  endDirection,
  endingAt,
  HEAD_MAX_ANGLE,
  HEAD_MIN_ANGLE,
  recognizeArrow,
  recognizeArrowHead,
  reversed,
  startingAt,
  subpathOf,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-arrow';
import {
  formatShape,
  isPathData,
  parseShape,
  type Point,
  type Shape,
  type Subpath,
} from 'whiteboard-frontend/utils/path-data';
import { smoothPath } from 'whiteboard-frontend/components/whiteboard-editor/utils/smooth-path';

// Strokes here are drawn on screen, so their units are screen pixels.

const DEGREE = Math.PI / 180;

// The editor's smoothing tolerance, in screen px.
const TOLERANCE = 6;

/**
 * @param stroke - points as the pointer helpers take them
 * @returns them as points
 */
function points(stroke: readonly XY[]): Point[] {
  return stroke.map(([x, y]) => ({ x, y }));
}

/**
 * @param stroke - points
 * @param degrees - how far to turn them, clockwise on screen
 * @returns them turned about (300, 300)
 */
function turned(stroke: readonly XY[], degrees: number): XY[] {
  const cos = Math.cos(degrees * DEGREE);
  const sin = Math.sin(degrees * DEGREE);
  return stroke.map(([x, y]) => [
    300 + (x - 300) * cos - (y - 300) * sin,
    300 + (x - 300) * sin + (y - 300) * cos,
  ]);
}

/**
 * @param stroke - a stroke
 * @returns the arrow it's recognized as, if any
 */
function recognize(stroke: readonly XY[]): Shape | undefined {
  return recognizeArrow(points(stroke), TOLERANCE);
}

/**
 * @param stroke - a tail
 * @returns it smoothed as the editor smooths it, as a subpath
 */
function smoothedTail(stroke: readonly XY[]): Subpath {
  return subpathOf(smoothPath(points(stroke), TOLERANCE, 1));
}

/**
 * @param a - one vector
 * @param b - another
 * @returns the angle between them, from 0 to 180°, in degrees
 */
function degreesBetween(a: Point, b: Point): number {
  const cos =
    (a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y));
  return Math.acos(Math.min(1, Math.max(-1, cos))) / DEGREE;
}

/**
 * Asserts a head is a clean, open `V` at the tip, symmetrical about
 * the direction it points in.
 *
 * @param assert - QUnit's
 * @param head - the head
 * @param tip - where it should point
 * @param direction - the way it should point
 */
function assertCleanHead(
  assert: Assert,
  head: Subpath | undefined,
  tip: Point,
  direction: Point,
) {
  const [a, at, b] = head?.nodes ?? [];
  assert.false(head?.closed, 'an open head');
  assert.strictEqual(head?.nodes.length, 3, 'a V of three anchors');
  assert.true(!!head?.nodes.every((node) => !node.in && !node.out), 'of lines');
  if (!a || !at || !b) return;
  assert.deepEqual(at.point, tip, 'at the tip');
  const back = { x: -direction.x, y: -direction.y };
  const toA = { x: a.point.x - tip.x, y: a.point.y - tip.y };
  const toB = { x: b.point.x - tip.x, y: b.point.y - tip.y };
  assert.true(
    Math.abs(Math.hypot(toA.x, toA.y) - Math.hypot(toB.x, toB.y)) < 1e-9,
    'barbs alike in length',
  );
  const angleA = degreesBetween(toA, back);
  const angleB = degreesBetween(toB, back);
  assert.true(
    Math.abs(angleA - angleB) < 1e-6,
    `barbs alike in angle: ${angleA} ≈ ${angleB}`,
  );
  assert.true(
    angleA >= HEAD_MIN_ANGLE / DEGREE - 1e-6 &&
      angleA <= HEAD_MAX_ANGLE / DEGREE + 1e-6,
    `a half-angle within the clamp: ${angleA}`,
  );
  const sides =
    (back.x * toA.y - back.y * toA.x) * (back.x * toB.y - back.y * toB.x);
  assert.true(sides < 0, 'barbs either side');
}

/**
 * Asserts a stroke is recognized as an arrow:  its smoothed tail, ending at
 * the tip, then a clean head in line with the tail's last segment.
 *
 * @param assert - QUnit's
 * @param arrow - what it's recognized as
 * @param tip - where it should point, near enough
 * @param direction - the way it should point, near enough, if checked
 * @returns the tail's direction at the tip
 */
function assertArrow(
  assert: Assert,
  arrow: Shape | undefined,
  tip: Point,
  direction?: Point,
): Point | undefined {
  assert.strictEqual(arrow?.length, 2, 'a tail and a head');
  const [tail, head] = arrow ?? [];
  if (!tail || !head) return undefined;
  assert.false(tail.closed, 'an open tail');
  assert.true(isPathData(formatShape(arrow ?? [])), 'data the API takes');
  const end = tail.nodes.at(-1)?.point ?? { x: NaN, y: NaN };
  assert.true(
    Math.hypot(end.x - tip.x, end.y - tip.y) <= 4,
    `the tail ends at the tip: (${end.x}, ${end.y})`,
  );
  const along = endDirection(tail);
  if (!along) return undefined;
  assertCleanHead(assert, head, end, along);
  if (direction) {
    const off = degreesBetween(along, direction);
    assert.true(off <= 10, `pointing the right way: ${off}° off`);
  }
  return along;
}

/**
 * @param degrees - a direction, clockwise from the right
 * @returns its unit vector
 */
function heading(degrees: number): Point {
  return { x: Math.cos(degrees * DEGREE), y: Math.sin(degrees * DEGREE) };
}

/**
 * Tails pointing right, ending at (400, 300), as a hand might draw them.
 */
const TAILS: Record<string, { stroke: XY[]; direction: Point }> = {
  straight: {
    stroke: polyline([
      [220, 300],
      [400, 300],
    ]),
    direction: heading(0),
  },
  arc: { stroke: arc(400, 420, 120, 180, 270), direction: heading(0) },
  's-curve': {
    stroke: sCurve([240, 300], [400, 300], 12),
    // The end's tangent, from the curve's derivative:  along it, plus
    // the wave's turn.
    direction: heading(Math.atan((12 * 2 * Math.PI) / 160) / DEGREE),
  },
  elbow: {
    stroke: polyline([
      [260, 420],
      [260, 300],
      [400, 300],
    ]),
    direction: heading(0),
  },
};

const STYLES: HeadStyle[] = ['retraced', 'closed'];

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
 * @param stroke - points
 * @param by - the most each may move, either way along each axis
 * @param seed - for the jitter
 * @returns them, each moved at random, as a shaky hand draws them
 */
function jittered(stroke: readonly XY[], by: number, seed: number): XY[] {
  const next = random(seed);
  return stroke.map(([x, y]) => [
    x + by * (next() * 2 - 1),
    y + by * (next() * 2 - 1),
  ]);
}

module('Unit | Utility | recognize-arrow | recognizeArrow', function () {
  for (const [name, { stroke, direction }] of Object.entries(TAILS)) {
    for (const style of STYLES) {
      for (const degrees of [0, 90, 180, 270, 30]) {
        test(`a ${name} tail with a ${style} head, turned ${degrees}°`, function (assert) {
          const tip = present(stroke.at(-1), 'it');
          const arrow = recognize(turned(withHead(stroke, style, 28), degrees));
          const [x, y] = present(turned([tip], degrees)[0], 'it');
          const turnedDirection = heading(
            Math.atan2(direction.y, direction.x) / DEGREE + degrees,
          );
          assertArrow(assert, arrow, { x, y }, turnedDirection);
        });
      }
    }
  }

  for (const [name, { stroke, direction }] of Object.entries(TAILS)) {
    for (const style of STYLES) {
      test(`a ${name} tail with a ${style} head, drawn by a shaky hand`, function (assert) {
        for (let seed = 1; seed <= 5; seed++) {
          const arrow = recognize(
            jittered(withHead(stroke, style, 28), 1, seed),
          );
          const [x, y] = present(stroke.at(-1), 'the tip');
          assertArrow(assert, arrow, { x, y }, direction);
        }
      });
    }
  }

  test('the head lines up with a curved tail’s last segment, not its chord', function (assert) {
    // A quarter circle, from its left to its top:  its chord points up
    // and right, but it ends heading right.
    const tail = arc(400, 420, 120, 180, 270);
    const arrow = recognize(withHead(tail, 'retraced', 28));
    const along = assertArrow(assert, arrow, { x: 400, y: 300 }, heading(0));
    assert.true(
      degreesBetween(present(along, 'it'), heading(-45)) > 30,
      'not along the chord',
    );
    assert.deepEqual(
      along,
      endDirection(present(arrow?.[0], 'it')),
      'the tail’s own end direction',
    );
  });

  test('the tail is kept as drawn, smoothed, with its curves', function (assert) {
    const arrow = recognize(
      withHead(arc(400, 420, 120, 180, 270), 'closed', 28),
    );
    const [tail] = arrow ?? [];
    assert.true(
      !!tail?.nodes.slice(1).some((node) => node.in),
      'a curve, not straightened',
    );
    const start = present(tail?.nodes[0], 'its start').point;
    assert.true(
      Math.hypot(start.x - 280, start.y - 420) < 2,
      'from where it was drawn',
    );
  });

  test('a head is the drawn barbs’ length, at most half the tail', function (assert) {
    const long = recognize(
      withHead(
        polyline([
          [220, 300],
          [400, 300],
        ]),
        'retraced',
        40,
      ),
    );
    const [, head] = long ?? [];
    const [a, tip] = head?.nodes ?? [];
    const length = Math.hypot(
      (a?.point.x ?? 0) - (tip?.point.x ?? 0),
      (a?.point.y ?? 0) - (tip?.point.y ?? 0),
    );
    assert.true(Math.abs(length - 40) < 4, `the drawn length: ${length}`);
  });

  test('a wide or narrow head is clamped to 20°–45°', function (assert) {
    const tail = polyline([
      [220, 300],
      [400, 300],
    ]);
    // A retraced head much wider than 55° turns back at its tip by less than
    // `CORNER_ANGLE`, so it isn't found.
    for (const [drawn, expected] of [
      [55, 45],
      [12, 20],
    ] as const) {
      const [line, head] =
        recognize(withHead(tail, 'retraced', 28, drawn)) ?? [];
      const [a, tip] = head?.nodes ?? [];
      const along = present(line && endDirection(line), 'its direction');
      const angle = degreesBetween(
        {
          x: (a?.point.x ?? 0) - (tip?.point.x ?? 0),
          y: (a?.point.y ?? 0) - (tip?.point.y ?? 0),
        },
        { x: -along.x, y: -along.y },
      );
      assert.true(
        Math.abs(angle - expected) < 1e-6,
        `drawn at ${drawn}°, ${angle}°`,
      );
    }
  });

  const NOT_ARROWS: Record<string, XY[]> = {
    'a check mark': polyline([
      [100, 200],
      [130, 240],
      [220, 120],
    ]),
    'a Z': polyline([
      [100, 100],
      [220, 100],
      [100, 220],
      [220, 220],
    ]),
    'an N': polyline([
      [100, 220],
      [100, 100],
      [200, 220],
      [200, 100],
    ]),
    'a W': polyline([
      [100, 100],
      [140, 220],
      [180, 130],
      [220, 220],
      [260, 100],
    ]),
    'a narrow W': polyline([
      [100, 100],
      [120, 220],
      [140, 130],
      [160, 220],
      [180, 100],
    ]),
    'an M': polyline([
      [100, 220],
      [100, 100],
      [160, 180],
      [220, 100],
      [220, 220],
    ]),
    'a narrow M': polyline([
      [100, 220],
      [100, 100],
      [125, 180],
      [150, 100],
      [150, 220],
    ]),
    'a lone <': polyline([
      [200, 100],
      [120, 150],
      [200, 200],
    ]),
    'a Y': polyline([
      [100, 100],
      [160, 160],
      [220, 100],
      [160, 160],
      [160, 260],
    ]),
    'an open star': polyline(
      [0, 2, 4, 1, 3, 0].map((i): XY => {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / 5;
        return [200 + 100 * Math.cos(angle), 200 + 100 * Math.sin(angle)];
      }),
    ),
    'a straight line': polyline([
      [100, 100],
      [300, 100],
    ]),
  };

  for (const [name, stroke] of Object.entries(NOT_ARROWS)) {
    test(`${name} is not an arrow`, function (assert) {
      assert.strictEqual(recognize(stroke), undefined, 'drawn steadily');
      for (let seed = 1; seed <= 5; seed++) {
        assert.strictEqual(
          recognize(jittered(stroke, 1, seed)),
          undefined,
          `drawn by a shaky hand, ${seed}`,
        );
      }
    });
  }

  test('barbs on the same side are not a head', function (assert) {
    const tip: XY = [400, 300];
    const [a] = barbEnds(tip, [1, 0], 28, 30);
    const [b] = barbEnds(tip, [1, 0], 28, 65);
    const stroke = [
      ...polyline([[220, 300], tip]).slice(0, -1),
      ...polyline([tip, a, tip, b]),
    ];
    assert.strictEqual(recognize(stroke), undefined);
  });

  test('one barb far longer than the other is not a head', function (assert) {
    const tip: XY = [400, 300];
    const [a] = barbEnds(tip, [1, 0], 18);
    const [, b] = barbEnds(tip, [1, 0], 70);
    const stroke = [
      ...polyline([[100, 300], tip]).slice(0, -1),
      ...polyline([tip, a, tip, b]),
    ];
    assert.strictEqual(recognize(stroke), undefined);
  });

  test('a barb pointing forward is not a head', function (assert) {
    const tip: XY = [400, 300];
    const [a, b] = barbEnds(tip, [-1, 0], 28);
    const stroke = [
      ...polyline([[220, 300], tip]).slice(0, -1),
      ...polyline([tip, a, tip, b]),
    ];
    assert.strictEqual(recognize(stroke), undefined);
  });

  test('a tail too short is not an arrow', function (assert) {
    assert.strictEqual(
      recognize(
        withHead(
          polyline([
            [370, 300],
            [400, 300],
          ]),
          'retraced',
          20,
        ),
      ),
      undefined,
      'shorter than MIN_ARROW_PX',
    );
    assert.strictEqual(
      recognize(
        withHead(
          polyline([
            [340, 300],
            [400, 300],
          ]),
          'retraced',
          50,
        ),
      ),
      undefined,
      'shorter than its barbs allow',
    );
  });
});

module('Unit | Utility | recognize-arrow | recognizeArrowHead', function () {
  test('a V is one head, its corner the tip', function (assert) {
    const heads = recognizeArrowHead(
      points(separateHead([400, 300], [1, 0], 28)),
    );
    assert.strictEqual(heads.length, 1);
    const tip = heads[0]?.tip ?? { x: NaN, y: NaN };
    assert.true(Math.hypot(tip.x - 400, tip.y - 300) < 2, 'at the corner');
  });

  test('a small closed triangle could point from any corner', function (assert) {
    const heads = recognizeArrowHead(
      points(separateHead([400, 300], [1, 0], 28, 30, true)),
    );
    assert.strictEqual(heads.length, 3);
  });

  test('a line, a zigzag or a curve is no head', function (assert) {
    assert.deepEqual(
      recognizeArrowHead(
        points(
          polyline([
            [100, 100],
            [200, 100],
          ]),
        ),
      ),
      [],
    );
    assert.deepEqual(
      recognizeArrowHead(
        points(
          polyline([
            [100, 100],
            [140, 140],
            [100, 180],
            [140, 220],
          ]),
        ),
      ),
      [],
    );
    assert.deepEqual(recognizeArrowHead(points(arc(200, 200, 60, 0, 120))), []);
  });

  test('a V with a bowed arm is no head', function (assert) {
    /**
     * Out to the tip, bowed well off the straight line there.
     *
     * @param t - how far along, from 0 to 1
     * @returns the point there
     */
    const bowed = (t: number): XY => [
      300 + 100 * t,
      250 + 50 * t - 35 * Math.sin(Math.PI * t),
    ];
    const stroke = [
      ...curve(bowed, 130, 4),
      ...polyline(
        [
          [400, 300],
          [300, 350],
        ],
        4,
      ).slice(1),
    ];

    assert.deepEqual(recognizeArrowHead(points(stroke)), []);
  });

  test('a small triangle with a bowed side is no head', function (assert) {
    const [a, b] = barbEnds([400, 300], [1, 0], 24, 30);
    const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
    /**
     * From one barb's end to the other, bowed out away from the tip by
     * a quarter of the way across.
     *
     * @param t - how far along, from 0 to 1
     * @returns the point there
     */
    const bowed = (t: number): XY => [
      a[0] - (span / 4) * Math.sin(Math.PI * t),
      a[1] + (b[1] - a[1]) * t,
    ];
    const stroke = [
      ...polyline([[400, 300], a], 4),
      ...curve(bowed, span * 1.5, 4).slice(1),
      ...polyline([b, [400, 300]], 4).slice(1),
    ];

    assert.deepEqual(recognizeArrowHead(points(stroke)), []);
  });
});

module('Unit | Utility | recognize-arrow | attachHead', function () {
  const LINE = polyline([
    [220, 300],
    [400, 300],
  ]);

  test('a V at the tail’s end joins it there, in line with it', function (assert) {
    const tail = smoothedTail(LINE);
    const joined = attachHead(
      tail,
      points(separateHead([404, 303], [1, 0], 28)),
    );
    assert.false(joined?.atStart, 'at the end');
    assertCleanHead(
      assert,
      joined?.head,
      present(tail.nodes.at(-1), 'it').point,
      present(endDirection(tail), 'it'),
    );
  });

  test('a V at the tail’s start joins it there, the tail reversed', function (assert) {
    const tail = smoothedTail(LINE);
    const joined = attachHead(
      tail,
      points(separateHead([216, 298], [-1, 0], 28)),
    );
    assert.true(joined?.atStart, 'at the start');
    const line = reversed(tail);
    assertCleanHead(
      assert,
      joined?.head,
      present(line.nodes.at(-1), 'it').point,
      present(endDirection(line), 'it'),
    );
  });

  test('a V at a curved tail’s end lines up with its last segment', function (assert) {
    const tail = smoothedTail(arc(400, 420, 120, 180, 270));
    const direction = present(endDirection(tail), 'it');
    const end = present(tail.nodes.at(-1), 'it').point;
    const joined = attachHead(
      tail,
      points(separateHead([end.x, end.y], [direction.x, direction.y], 28)),
    );
    assertCleanHead(assert, joined?.head, end, direction);
  });

  test('a small closed triangle at the tail’s end joins it', function (assert) {
    const tail = smoothedTail(LINE);
    const joined = attachHead(
      tail,
      points(separateHead([400, 300], [1, 0], 24, 30, true)),
    );
    assertCleanHead(
      assert,
      joined?.head,
      present(tail.nodes.at(-1), 'it').point,
      present(endDirection(tail), 'its direction'),
    );
  });

  test('a V far from either end, or pointing the wrong way, does not join', function (assert) {
    const tail = smoothedTail(LINE);
    assert.strictEqual(
      attachHead(tail, points(separateHead([450, 300], [1, 0], 28))),
      undefined,
      'too far',
    );
    assert.strictEqual(
      attachHead(tail, points(separateHead([310, 300], [1, 0], 28))),
      undefined,
      'mid-tail',
    );
    assert.strictEqual(
      attachHead(tail, points(separateHead([400, 300], [-1, 0], 28))),
      undefined,
      'backwards',
    );
    assert.strictEqual(
      attachHead(tail, points(separateHead([400, 300], [0, 1], 28))),
      undefined,
      'across',
    );
  });

  test('a closed tail, or one of a single anchor, takes no head', function (assert) {
    const head = points(separateHead([400, 300], [1, 0], 28));
    const tail = smoothedTail(LINE);

    assert.strictEqual(attachHead({ ...tail, closed: true }, head), undefined);
    assert.strictEqual(
      attachHead({ nodes: tail.nodes.slice(-1), closed: false }, head),
      undefined,
    );
  });

  test('a tail with no length takes no head', function (assert) {
    const end = { point: { x: 400, y: 300 } };
    const tail: Subpath = { nodes: [end, end], closed: false };

    assert.strictEqual(
      attachHead(tail, points(separateHead([400, 300], [1, 0], 28))),
      undefined,
    );
  });

  test('a tail too short for the V does not take it', function (assert) {
    const tail = smoothedTail(
      polyline([
        [370, 300],
        [400, 300],
      ]),
    );
    assert.strictEqual(
      attachHead(tail, points(separateHead([400, 300], [1, 0], 20))),
      undefined,
    );
  });

  test('arrowHead is symmetrical about its direction', function (assert) {
    const direction = heading(30);
    assertCleanHead(
      assert,
      arrowHead({ x: 10, y: 20 }, direction, 15, 30 * DEGREE),
      { x: 10, y: 20 },
      direction,
    );
  });
});

module('Unit | Utility | recognize-arrow | subpaths', function () {
  test('a cubic first has nothing before it to take its first handle', function (assert) {
    assert.deepEqual(subpathOf([{ type: 'C', values: [1, 2, 3, 4, 5, 6] }]), {
      nodes: [{ point: { x: 5, y: 6 }, in: { x: 3, y: 4 } }],
      closed: false,
    });
  });

  test('a number missing from a command reads as 0', function (assert) {
    assert.deepEqual(subpathOf([{ type: 'M', values: [] }]), {
      nodes: [{ point: { x: 0, y: 0 } }],
      closed: false,
    });
  });

  test('a subpath of one anchor, or one whose end has no length, has no direction', function (assert) {
    const end = { point: { x: 1, y: 2 } };

    assert.strictEqual(
      endDirection({ nodes: [end], closed: false }),
      undefined,
    );
    assert.strictEqual(
      endDirection({ nodes: [end, end], closed: false }),
      undefined,
    );
  });

  test('a subpath moved to end or start elsewhere keeps its handles there', function (assert) {
    const [curve] = parseShape('M0 0C0 10 10 20 20 20L30 20C40 20 50 10 50 0');
    const line = present(curve, 'the curve');

    assert.strictEqual(
      formatShape([endingAt(line, { x: 60, y: 5 })]),
      'M0 0C0 10 10 20 20 20L30 20C40 20 60 15 60 5',
      'its end, and the handle into it',
    );
    assert.strictEqual(
      formatShape([startingAt(line, { x: -5, y: 5 })]),
      'M-5 5C-5 15 10 20 20 20L30 20C40 20 50 10 50 0',
      'its start, and the handle out of it',
    );
    assert.strictEqual(
      formatShape([
        startingAt(present(parseShape('M0 0L10 0')[0], 'the line'), {
          x: 1,
          y: 1,
        }),
      ]),
      'M1 1L10 0',
      'a line has no handles to move',
    );
  });

  test('barbs are on either side of a tail only if neither is on it', function (assert) {
    const back = { x: -1, y: 0 };

    assert.true(eitherSide(back, { x: -1, y: -1 }, { x: -1, y: 1 }));
    assert.false(
      eitherSide(back, { x: -1, y: 1 }, { x: -2, y: 1 }),
      'one side',
    );
    assert.false(eitherSide(back, { x: -1, y: 0 }, { x: -1, y: 1 }), 'on it');
  });
});
