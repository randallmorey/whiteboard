import { module, test } from 'qunit';
import { present } from 'whiteboard-frontend/tests/helpers';
import {
  applyMatrix,
  multiplyMatrices,
  rotationAbout,
  scalingAbout,
  translation,
  type AffineMatrix,
} from 'whiteboard-frontend/utils/geometry';
import {
  formatShape,
  mapNodes,
  parseShape,
  type Point,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';
import { pathBounds } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import { endDirection } from 'whiteboard-frontend/components/whiteboard-editor/utils/recognize-arrow';
import {
  ATTACH_GAP,
  arrowParts,
  attachedEnds,
  findAttachments,
  followArrow,
  followReshape,
  reheaded,
  type ArrowParts,
  type Ends,
  type Target,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/sticky-arrows';

// An arrow from (0, 0) to (100, 0), its head's barbs 10 back and 10 off.
const ARROW = 'M0 0L100 0M90 -10L100 0L90 10';

// An arrow whose tail is a loop, starting where it points.
const LOOP = 'M100 0C100 -100 200 0 100 0M110 -10L100 0L110 10';

/**
 * @param d - an arrow's data
 * @returns its parts
 */
function partsOf(d: string): ArrowParts {
  return present(arrowParts(parseShape(d)), `${d} as an arrow`);
}

/**
 * @param d - a path's data
 * @param width - its stroke's width
 * @returns it, as a target
 */
function target(d: string, width = 4): Target {
  const shape = parseShape(d);
  return { shape, width, bounds: pathBounds(shape) };
}

/**
 * @param x - where it is
 * @returns a long vertical line there, as a target
 */
function wall(x: number): Target {
  return target(`M${x} -50L${x} 50`);
}

/**
 * @param shape - an arrow's shape
 * @returns its head's barbs' lengths
 */
function barbLengths(shape: Shape): number[] {
  const { head, tip } = present(arrowParts(shape), 'still an arrow');
  return [head.nodes[0], head.nodes[2]].map((node) => {
    const { x, y } = present(node, 'a barb').point;
    return Math.round(Math.hypot(x - tip.x, y - tip.y) * 1e6) / 1e6;
  });
}

/**
 * @param shape - an arrow's shape
 * @returns how far its head turns from its tail's end, in radians, so 0 where
 *          it's in line
 */
function headSkew(shape: Shape): number {
  const { head, tail, tip } = present(arrowParts(shape), 'still an arrow');
  const line = present(tail.at(-1), 'its line');
  const direction = present(endDirection(line), 'its direction');
  // The head's own axis, forward from between its barbs' ends.
  const [a, , b] = head.nodes.map(({ point }) => point);
  const axis = {
    x: 2 * tip.x - present(a, 'a barb').x - present(b, 'a barb').x,
    y: 2 * tip.y - present(a, 'a barb').y - present(b, 'a barb').y,
  };
  return Math.abs(
    Math.atan2(
      direction.x * axis.y - direction.y * axis.x,
      direction.x * axis.x + direction.y * axis.y,
    ),
  );
}

/**
 * @param a - a point
 * @param b - another
 * @returns whether they're the same, to within float error
 */
function near(a: Point | undefined, b: Point): boolean {
  return !!a && Math.hypot(a.x - b.x, a.y - b.y) < 1e-9;
}

module('Unit | Utility | sticky-arrows', function () {
  module('arrowParts', function () {
    test('an arrow is its tail, then its head, pointing where the tail ends', function (assert) {
      const shape = parseShape(ARROW);
      const parts = present(arrowParts(shape), 'the parts');

      assert.deepEqual(parts.tail, shape.slice(0, 1));
      assert.strictEqual(parts.head, shape[1]);
      assert.deepEqual(parts.start, { x: 0, y: 0 });
      assert.deepEqual(parts.tip, { x: 100, y: 0 });
    });

    test('an erased arrow’s tail is every piece before its head, and it starts where the first does', function (assert) {
      const parts = partsOf('M0 0L40 0M60 0L100 0M90 -10L100 0L90 10');

      assert.strictEqual(parts.tail.length, 2);
      assert.deepEqual(parts.start, { x: 0, y: 0 });
    });

    test('a curved tail is read by its last handle, and a skewed head still counts', function (assert) {
      assert.deepEqual(
        partsOf('M0 100C0 0 100 50 100 0M80 15L100 0L120 15').tip,
        { x: 100, y: 0 },
        'heading up at its end',
      );
      assert.deepEqual(
        partsOf('M0 0L100 0M95 -30L100 0L60 5').tip,
        { x: 100, y: 0 },
        'barbs unlike',
      );
    });

    for (const [name, d] of [
      ['nothing', ''],
      ['a stroke', 'M0 0L50 0L100 10'],
      ['a head on its own', 'M90 -10L100 0L90 10'],
      ['a head of two anchors', 'M0 0L100 0M90 -10L100 0'],
      ['a head of four anchors', 'M0 0L100 0M90 -10L100 0L90 10L80 10'],
      ['a closed head', 'M0 0L100 0M90 -10L100 0L90 10Z'],
      ['a head with handles', 'M0 0L100 0M90 -10C95 -5 100 0 100 0L90 10'],
      ['a head off the tail’s end', 'M0 0L100 0M90 -10L100.01 0L90 10'],
      ['a closed tail', 'M0 0L50 50L100 0ZM90 -10L100 0L90 10'],
      ['a tail ending with no length', 'M100 0L100 0M90 -10L100 0L90 10'],
      ['barbs pointing forward', 'M0 0L100 0M110 -10L100 0L110 10'],
      ['one barb pointing forward', 'M0 0L100 0M90 -10L100 0L110 10'],
      ['barbs square to the tail', 'M0 0L100 0M100 -10L100 0L100 10'],
      ['barbs on one side', 'M0 0L100 0M90 -10L100 0L80 -5'],
      ['a barb along the tail', 'M0 0L100 0M90 0L100 0L90 10'],
    ] as const) {
      test(`${name} is not an arrow`, function (assert) {
        assert.strictEqual(arrowParts(parseShape(d)), undefined);
      });
    }
  });

  module('attachedEnds', function () {
    const parts = partsOf(ARROW);
    // Both 4 wide, so their inks touch 4 apart, and a gap is let pass.
    const reach = 4 + ATTACH_GAP;

    test('an end is attached where its ink is close to a path’s', function (assert) {
      assert.strictEqual(attachedEnds(parts, 4, [wall(100 + reach)]), 'end');
      assert.strictEqual(
        attachedEnds(parts, 4, [wall(100 + reach + 0.01)]),
        undefined,
        'just past it',
      );
      assert.strictEqual(
        attachedEnds(parts, 4, [wall(-reach)]),
        'start',
        'the start',
      );
      assert.strictEqual(
        attachedEnds(parts, 4, [wall(-reach), wall(100)]),
        'both',
      );
      assert.strictEqual(
        attachedEnds(parts, 12, [
          target(`M${107 + ATTACH_GAP} -50L${107 + ATTACH_GAP} 50`, 2),
        ]),
        'end',
        'by both widths',
      );
    });

    test('only a shape’s outline counts, not its inside', function (assert) {
      const box = target('M60 -40L140 -40L140 40L60 40Z');

      assert.strictEqual(attachedEnds(parts, 4, [box]), undefined);
      assert.strictEqual(
        attachedEnds(parts, 4, [target('M60 -40L140 -40L140 40L100 40Z')]),
        undefined,
        'though its bounds reach it',
      );
      assert.strictEqual(
        attachedEnds(parts, 4, [target('M100 -40L140 -40L140 40L100 40Z')]),
        'end',
        'on its side',
      );
    });

    test('a path out of reach, or none, attaches nothing', function (assert) {
      assert.strictEqual(
        attachedEnds(parts, 4, [target('M500 500L600 600')]),
        undefined,
      );
      assert.strictEqual(attachedEnds(parts, 4, []), undefined);
    });
  });

  module('followArrow', function () {
    const parts = partsOf(ARROW);

    /**
     * @param ends - which are attached
     * @param matrix - what they're attached to moves by
     * @param from - the arrow's data
     * @returns the arrow's new data
     */
    function follow(
      ends: 'start' | 'end' | 'both',
      matrix: AffineMatrix,
      from = ARROW,
    ): string {
      return formatShape(followArrow(partsOf(from), ends, matrix));
    }

    test('with both ends attached to a move or turn, it moves or turns with them', function (assert) {
      const curved = 'M0 100C0 0 100 50 100 0M80 15L100 0L120 15';
      for (const matrix of [
        translation(30, -40),
        rotationAbout({ x: 300, y: 200 }, 1.1),
        multiplyMatrices(
          translation(7, 8),
          rotationAbout({ x: 0, y: 0 }, -2.5),
        ),
      ]) {
        for (const d of [ARROW, curved]) {
          assert.strictEqual(
            follow('both', matrix, d),
            formatShape(mapNodes(parseShape(d), matrix)),
          );
        }
      }
    });

    test('with both ends attached to a scale, its ends go with them, and its head keeps its size', function (assert) {
      for (const matrix of [
        scalingAbout({ x: 50, y: 50 }, 0, 2, 2),
        scalingAbout({ x: 50, y: 50 }, 0.3, 0.5, 3),
        scalingAbout({ x: 50, y: 50 }, 0, -1, 1),
      ]) {
        const shape = followArrow(parts, 'both', matrix);
        const { start, tip } = present(arrowParts(shape), 'still an arrow');
        assert.true(near(start, applyMatrix(matrix, parts.start)), 'start');
        assert.true(near(tip, applyMatrix(matrix, parts.tip)), 'tip');
        assert.deepEqual(barbLengths(shape), [
          Math.round(Math.hypot(10, 10) * 1e6) / 1e6,
          Math.round(Math.hypot(10, 10) * 1e6) / 1e6,
        ]);
        assert.true(headSkew(shape) < 1e-9, 'in line with its tail');
      }
    });

    test('with one end attached, that end goes with it, the other stays, and its curve is kept', function (assert) {
      const curved = 'M0 0C50 -50 100 -50 100 0M90 -10L100 0L110 -10';
      const move = translation(40, 30);

      const tipMoved = followArrow(partsOf(curved), 'end', move);
      const moved = present(arrowParts(tipMoved), 'still an arrow');
      assert.deepEqual(moved.start, { x: 0, y: 0 }, 'the start stays');
      assert.true(near(moved.tip, { x: 140, y: 30 }), 'the tip goes');
      assert.deepEqual(barbLengths(tipMoved), [
        Math.round(Math.hypot(10, 10) * 1e6) / 1e6,
        Math.round(Math.hypot(10, 10) * 1e6) / 1e6,
      ]);
      assert.true(headSkew(tipMoved) < 1e-9, 'its head re-aimed');
      assert.true(
        !!moved.tail[0]?.nodes[0]?.out,
        'its tail still curves, handles and all',
      );

      const startMoved = present(
        arrowParts(followArrow(partsOf(curved), 'start', move)),
        'still an arrow',
      );
      assert.true(near(startMoved.start, { x: 40, y: 30 }), 'the start goes');
      assert.deepEqual(startMoved.tip, { x: 100, y: 0 }, 'the tip stays');
    });

    test('if neither end moves, nothing does', function (assert) {
      const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      const d =
        'M0.01 0.07C50.33 -50 100 -50.13 99.99 0.03M90.07 -10L99.99 0.03L110.11 -9.97';

      assert.strictEqual(follow('both', identity, d), d);
      assert.strictEqual(follow('end', identity, d), d);
      assert.strictEqual(
        follow('start', translation(0, 0), ARROW),
        ARROW,
        'a move of nothing',
      );
    });

    test('a tail that ends where it starts is moved or mapped whole', function (assert) {
      const turn = rotationAbout({ x: 0, y: 0 }, 0.5);
      const double = scalingAbout({ x: 0, y: 0 }, 0, 2, 2);

      assert.strictEqual(
        follow('both', turn, LOOP),
        formatShape(mapNodes(parseShape(LOOP), turn)),
        'both ends:  mapped',
      );
      for (const ends of ['start', 'end'] as const) {
        assert.strictEqual(
          follow(ends, double, LOOP),
          formatShape(mapNodes(parseShape(LOOP), translation(100, 0))),
          `${ends}:  moved as that end moves`,
        );
      }
    });
  });

  module('followReshape', function () {
    // An arrow to the middle of a wall's top half, 5 short of it.
    const WALL = 'M105 -50L105 50L105 150';

    /**
     * @param ends - which of the arrow's ends are attached
     * @param d - the arrow's data
     * @param paths - each path it may be attached to, before and after
     * @returns the arrow's data, as it follows
     */
    function followed(
      ends: Ends,
      d: string,
      ...paths: [before: string, after: string][]
    ): string {
      const targets = paths.map(([before, after]) => ({
        shape: parseShape(before),
        after: parseShape(after),
      }));
      const parts = partsOf(d);
      return formatShape(
        followReshape(
          parts,
          findAttachments(parts, ends, targets),
          ({ after }) => after,
        ),
      );
    }

    test('its end shifts as far as the place it’s attached at', function (assert) {
      // The top moves 40 right, so halfway down to the next point, 20.
      assert.strictEqual(
        followed('end', ARROW, [WALL, 'M145 -50L105 50L105 150']),
        formatShape(followArrow(partsOf(ARROW), 'end', translation(20, 0))),
      );
      assert.strictEqual(
        followed('end', ARROW, [WALL, 'M105 -50L105 50L145 150']),
        ARROW,
        'and not at all where that stays put',
      );
    });

    test('at a path moved whole, it goes as it would with that', function (assert) {
      const move = translation(30, -10);
      assert.strictEqual(
        followed('end', ARROW, [WALL, 'M135 -60L135 40L135 140']),
        formatShape(followArrow(partsOf(ARROW), 'end', move)),
      );
    });

    test('each end goes with the path nearest it', function (assert) {
      const arrow = present(
        arrowParts(
          parseShape(
            followed(
              'both',
              ARROW,
              [WALL, 'M105 -30L105 70L105 170'],
              ['M-5 -50L-5 50', 'M-15 -50L-15 50'],
            ),
          ),
        ),
        'still an arrow',
      );

      assert.deepEqual(arrow.start, { x: -10, y: 0 });
      assert.deepEqual(arrow.tip, { x: 100, y: 20 });
    });

    test('an arrow that ends where it starts is moved whole, by either end', function (assert) {
      for (const ends of ['start', 'end', 'both'] as const) {
        assert.strictEqual(
          followed(ends, LOOP, [WALL, 'M115 -50L115 50L105 150']),
          formatShape(mapNodes(parseShape(LOOP), translation(10, 0))),
          ends,
        );
      }
    });
  });

  test('reheaded puts the head on the tail’s new end, turned with it', function (assert) {
    assert.strictEqual(
      formatShape(reheaded(partsOf(ARROW), parseShape('M0 0L0 100'))),
      'M0 0L0 100M10 90L0 100L-10 90',
    );
    assert.strictEqual(
      formatShape(reheaded(partsOf(ARROW), parseShape('M50 5L50 5'))),
      'M50 5L50 5M40 -5L50 5L40 15',
      'with no direction left, it keeps its own',
    );
  });
});
