import { module, test } from 'qunit';
import {
  formatShape,
  mapNodes,
  parseShape,
} from 'whiteboard-frontend/utils/path-data';
import { translation } from 'whiteboard-frontend/utils/geometry';
import {
  deletePoints,
  reshape,
  withGlued,
  type PointsEdit,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/edit-points';

// An arrow from (0, 0) by (50, 0) to (100, 0), its head's barbs 10 back and 10
// off:  its tail's anchors are 0 to 2, and its head's 3 to 5.
const ARROW = 'M0 0L50 0L100 0M90 -10L100 0L90 10';

// Smooth at its middle anchor.
const S = 'M0 0C0 -10 10 -10 10 0C10 10 20 10 20 0';

/**
 * @param d - path data
 * @param edit - which of its points move
 * @param dx - how far
 * @param dy - how far
 * @returns it, with them moved
 */
function moved(
  d: string,
  edit: PointsEdit | number[],
  dx: number,
  dy: number,
): string {
  return formatShape(
    reshape(
      parseShape(d),
      Array.isArray(edit) ? { anchors: edit, handle: null } : edit,
      translation(dx, dy),
    ),
  );
}

module('Unit | Utility | edit-points', function () {
  test('withGlued keeps an arrow’s tip, and a dot, together', function (assert) {
    /**
     * @param d - path data
     * @param points - some of its anchors
     * @returns them, with any that go with them
     */
    const glued = (d: string, ...points: number[]) =>
      withGlued(parseShape(d), points);

    assert.deepEqual(glued(ARROW, 2), [2, 4], 'its tail’s end');
    assert.deepEqual(glued(ARROW, 4, 0), [0, 2, 4], 'its head’s middle');
    assert.deepEqual(glued(ARROW, 3), [3], 'a barb is on its own');
    assert.deepEqual(glued('M5 5L5 5', 1), [0, 1], 'a dot');
    assert.deepEqual(
      glued('M0 0L9 9M5 5L5 5L5 5', 3),
      [2, 3, 4],
      'after another subpath',
    );
    assert.deepEqual(glued('M0 0L9 9L0 0', 0), [0], 'ends that meet');
  });

  module('reshape', function () {
    test('it moves the points given, with their handles', function (assert) {
      assert.strictEqual(
        moved(S, [1], 5, 5),
        'M0 0C0 -10 15 -5 15 5C15 15 20 10 20 0',
      );
      assert.strictEqual(moved(S, [9], 5, 5), S, 'one it hasn’t got');
    });

    test('a handle turns the one opposite only at a smooth point', function (assert) {
      assert.strictEqual(
        moved(S, { anchors: [1], handle: 'out' }, 3, -6),
        'M0 0C0 -10 4 -8 10 0C13 4 20 10 20 0',
      );
      assert.strictEqual(
        moved(
          'M0 0C0 -10 5 -10 10 0C10 10 20 10 20 0',
          {
            anchors: [1],
            handle: 'out',
          },
          3,
          -6,
        ),
        'M0 0C0 -10 5 -10 10 0C13 4 20 10 20 0',
      );
    });

    test('a handle it hasn’t got moves nothing', function (assert) {
      assert.strictEqual(moved(S, { anchors: [0], handle: 'in' }, 5, 5), S);
      assert.strictEqual(moved(S, { anchors: [9], handle: 'in' }, 5, 5), S);
      assert.strictEqual(moved(S, { anchors: [], handle: 'in' }, 5, 5), S);
    });

    test('an arrow’s head stays on its tail’s end, turning with it', function (assert) {
      assert.strictEqual(
        moved(ARROW, [2, 4], -50, 50),
        'M0 0L50 0L50 50M60 40L50 50L40 40',
        'its tip',
      );
      assert.strictEqual(
        moved(ARROW, [1], 50, 50),
        'M0 0L100 50L100 0M90 10L100 0L110 10',
        'the point before',
      );
      assert.strictEqual(
        moved(ARROW, [0], 5, 5),
        'M5 5L50 0L100 0M90 -10L100 0L90 10',
        'its start, which its end doesn’t turn with',
      );
      assert.strictEqual(
        moved(
          'M0 0C0 -50 50 0 100 0M90 -10L100 0L90 10',
          { anchors: [1], handle: 'in' },
          50,
          -50,
        ),
        'M0 0C0 -50 100 -50 100 0M110 -10L100 0L90 -10',
        'its curve',
      );
    });

    test('a barb moves on its own, and with the tip, the head moves whole', function (assert) {
      assert.strictEqual(
        moved(ARROW, [3], -5, -5),
        'M0 0L50 0L100 0M85 -15L100 0L90 10',
      );
      const all = [0, 1, 2, 3, 4, 5];
      assert.strictEqual(
        moved(ARROW, all, 7, 8),
        formatShape(mapNodes(parseShape(ARROW), translation(7, 8))),
      );
    });
  });

  test('deletePoints heals a path, and keeps an arrow’s head on its tail', function (assert) {
    const cases: [string, number[], string, string][] = [
      ['M0 0L10 0L20 0', [1], 'M0 0L20 0', 'a stroke'],
      ['M0 0L10 0', [0], '', 'a line'],
      [ARROW, [2, 4], 'M0 0L50 0M40 -10L50 0L40 10', 'its tip'],
      [ARROW, [2, 3, 4], 'M0 0L50 0M40 -10L50 0L40 10', 'and a barb'],
      [
        'M0 0L100 100L100 0M110 10L100 0L90 10',
        [1],
        // Its head turns from up to right.
        'M0 0L100 0M90 10L100 0L90 -10',
        'the point before its tip',
      ],
      [ARROW, [2, 3, 4, 5], 'M0 0L50 0', 'its whole head'],
      [ARROW, [3], 'M0 0L50 0L100 0M100 0L90 10', 'only a barb'],
      [ARROW, [0, 1], '', 'all its tail but the tip'],
    ];
    for (const [d, points, expected, message] of cases) {
      assert.strictEqual(
        formatShape(deletePoints(parseShape(d), points)),
        expected,
        message,
      );
    }
  });
});
