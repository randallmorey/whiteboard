import { module, test } from 'qunit';
import {
  formatPath,
  formatShape,
  isPathData,
  MAX_PATH_DATA_LENGTH,
  mapNodes,
  parseShape,
  PRECISION,
  segments,
} from 'whiteboard-frontend/utils/path-data';
import { translation } from 'whiteboard-frontend/utils/geometry';

/**
 * `d` parsed and formatted again, in its canonical form.
 *
 * @param d - path data
 * @returns the canonical data
 */
function canonical(d: string): string {
  return formatShape(parseShape(d));
}

module('Unit | Utility | path-data', function () {
  module('parseShape', function () {
    test('it reads lines, curves and subpaths', function (assert) {
      assert.deepEqual(parseShape('M0.5 -1L3 4C5 6 7 8 9 10M1 2L3 4Z'), [
        {
          nodes: [
            { point: { x: 0.5, y: -1 } },
            { point: { x: 3, y: 4 }, out: { x: 5, y: 6 } },
            { point: { x: 9, y: 10 }, in: { x: 7, y: 8 } },
          ],
          closed: false,
        },
        {
          nodes: [{ point: { x: 1, y: 2 } }, { point: { x: 3, y: 4 } }],
          closed: true,
        },
      ]);
    });

    test('a closed subpath stores its start once', function (assert) {
      assert.strictEqual(canonical('M0 0L10 0L10 10L0 0Z'), 'M0 0L10 0L10 10Z');
      assert.strictEqual(canonical('M5 5L5 5Z'), 'M5 5Z');
      assert.strictEqual(
        canonical('M0 0L10 0L0 0'),
        'M0 0L10 0L0 0',
        "an open subpath whose ends meet isn't joined",
      );
      assert.deepEqual(parseShape('M0 0L10 0C10 10 0 10 0 0Z'), [
        {
          nodes: [
            { point: { x: 0, y: 0 }, in: { x: 0, y: 10 } },
            { point: { x: 10, y: 0 }, out: { x: 10, y: 10 } },
          ],
          closed: true,
        },
      ]);
    });

    test('canonical data comes back exactly as it was', function (assert) {
      for (const d of [
        'M10.5 -3.25C1.5 2 3 4 5 6L7 8',
        'M5 6L5 6',
        'M1 1C1 1 3 3 3 3',
        'M0 0L10 0L10 10Z',
        'M0 0L10 0C10 10 0 10 0 0Z',
        'M0 0C10 0 10 10 0 0Z',
        'M5 5ZM0 0L10 0ZM0 0L5 5',
      ]) {
        assert.strictEqual(canonical(d), d);
      }
    });
  });

  module('formatPath', function () {
    test(`it rounds to ${PRECISION} decimal places, never writing -0`, function (assert) {
      assert.strictEqual(
        formatPath([
          { type: 'M', values: [1.23456, -9.876] },
          { type: 'L', values: [-0.001, -0] },
          { type: 'L', values: [0.1 + 0.2, 2.006] },
          { type: 'Z', values: [] },
        ]),
        'M1.23 -9.88L0 0L0.3 2.01Z',
      );
      assert.strictEqual(formatPath([]), '');
    });
  });

  module('formatShape', function () {
    test('a segment with a handle on either side is a curve', function (assert) {
      /**
       * @param x - the x
       * @param y - the y
       * @returns the point
       */
      const at = (x: number, y: number) => ({ x, y });

      assert.strictEqual(
        formatShape([
          {
            nodes: [{ point: at(0, 0), out: at(1, 1) }, { point: at(10, 0) }],
            closed: false,
          },
        ]),
        'M0 0C1 1 10 0 10 0',
      );
      assert.strictEqual(
        formatShape([
          {
            nodes: [{ point: at(0, 0), in: at(5, 5) }, { point: at(10, 0) }],
            closed: true,
          },
        ]),
        'M0 0L10 0C10 0 5 5 0 0Z',
        'a closing curve is drawn to the start before Z',
      );
      assert.strictEqual(formatShape([]), '');
    });
  });

  module('segments', function () {
    test('each joins two anchors, a closed subpath back to its start', function (assert) {
      /**
       * @param d - path data
       * @returns each segment's ends' x
       */
      const ends = (d: string) =>
        segments(parseShape(d)).map(({ start, end }) => [start.x, end.x]);

      assert.deepEqual(ends('M0 0L10 0L20 10ZM30 20L40 30'), [
        [0, 10],
        [10, 20],
        [20, 0],
        [30, 40],
      ]);
      assert.deepEqual(ends('M5 5Z'), [[5, 5]], 'a closed lone anchor');
      assert.deepEqual(segments(parseShape('M0 0C1 2 3 4 5 6')), [
        {
          start: { x: 0, y: 0 },
          end: { x: 5, y: 6 },
          controls: [
            { x: 1, y: 2 },
            { x: 3, y: 4 },
          ],
        },
      ]);
    });
  });

  module('mapNodes', function () {
    test('it maps every anchor and handle', function (assert) {
      assert.strictEqual(
        formatShape(
          mapNodes(parseShape('M0 0C10 0 20 10 20 20L0 20Z'), {
            ...translation(1, 2),
            a: 2,
            d: 3,
          }),
        ),
        'M1 2C21 2 41 32 41 62L1 62Z',
      );
    });
  });

  test('mapNodes leaves the given shape alone', function (assert) {
    const shape = parseShape('M0 0C0 10 10 10 10 0L20 0Z');
    const before = structuredClone(shape);

    mapNodes(shape, translation(1, 1));

    assert.deepEqual(shape, before);
  });

  module('isPathData', function () {
    test('it takes what the API documents as valid', function (assert) {
      for (const d of [
        'M10 20L10 20',
        'M-5 -3L4.25 8',
        'M0 0L9 0L9 9Z',
        'M0 0L1 1M5 5L6 6',
        'M10 20C1.5 2 3 4 5 6L7 8',
        'M1 1Z',
      ]) {
        assert.true(isPathData(d), d);
      }
    });

    test('it rejects what the API documents as invalid, and what isn’t text', function (assert) {
      for (const d of [
        '',
        'M1 1',
        'm1 1l2 2',
        'M1,1L2 2',
        'M1 1L2 2.123',
        'M1 1L1e21 2',
        'M1 1L12345678 2',
        ' M1 1L2 2',
        null,
        42,
      ]) {
        assert.false(isPathData(d), String(d));
      }
    });

    test(`it takes at most ${MAX_PATH_DATA_LENGTH} characters`, function (assert) {
      const longest = `M0 0${'L1 1'.repeat((MAX_PATH_DATA_LENGTH - 4) / 4)}`;
      assert.strictEqual(longest.length, MAX_PATH_DATA_LENGTH);
      assert.true(isPathData(longest));
      assert.false(isPathData(`${longest}Z`));
    });
  });
});
