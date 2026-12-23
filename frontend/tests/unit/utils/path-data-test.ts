import { module, test } from 'qunit';
import {
  eraseSpans,
  formatPath,
  deleteAnchors,
  formatShape,
  isPathData,
  isSmooth,
  MAX_PATH_DATA_LENGTH,
  mapNodes,
  moveHandle,
  parseShape,
  PRECISION,
  segmentEnds,
  segments,
  SMOOTH_ANGLE,
  splitSegment,
  type HandleSide,
  type Segment,
  type Span,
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

  test('mapNodes maps only the anchors given, each with its handles', function (assert) {
    /**
     * @param d - path data
     * @param selected - the anchors to map
     * @returns it, with those moved by (5, 5)
     */
    const moved = (d: string, selected: number[]) =>
      formatShape(mapNodes(parseShape(d), translation(5, 5), selected));
    const curve = 'M0 0C10 0 20 10 20 20L40 20';

    assert.strictEqual(moved(curve, [0]), 'M5 5C15 5 20 10 20 20L40 20');
    assert.strictEqual(moved(curve, [1]), 'M0 0C10 0 25 15 25 25L40 20');
    assert.strictEqual(moved(curve, []), curve);
    assert.strictEqual(
      moved('M0 0L10 0L10 10ZM20 20L30 30', [0, 3]),
      'M5 5L10 0L10 10ZM25 25L30 30',
      'counted across subpaths',
    );
  });

  test('segmentEnds gives each segment’s anchors, counted across subpaths', function (assert) {
    assert.deepEqual(segmentEnds(parseShape('M0 0L10 0L10 10ZM20 20L30 30')), [
      [0, 1],
      [1, 2],
      [2, 0],
      [3, 4],
    ]);
    assert.deepEqual(segmentEnds(parseShape('M5 5Z')), [[0, 0]]);
  });

  module('moveHandle', function () {
    // Anchor 1 is smooth:  its handles are straight up and down from it.
    const S = 'M0 0C0 -10 10 -10 10 0C10 10 20 10 20 0';

    /**
     * @param anchor - which anchor's
     * @param side - which handle
     * @param x - where it goes
     * @param y - where it goes
     * @param smooth - whether the other turns too
     * @returns `S`, with the handle there
     */
    const moved = (
      anchor: number,
      side: HandleSide,
      x: number,
      y: number,
      smooth: boolean,
    ) => formatShape(moveHandle(parseShape(S), anchor, side, { x, y }, smooth));

    test('at a corner it moves alone', function (assert) {
      assert.strictEqual(
        moved(1, 'out', 20, 0, false),
        'M0 0C0 -10 10 -10 10 0C20 0 20 10 20 0',
      );
    });

    test('at a smooth anchor the other turns, keeping its length', function (assert) {
      assert.strictEqual(
        moved(1, 'out', 13, 4, true),
        'M0 0C0 -10 4 -8 10 0C13 4 20 10 20 0',
      );
      assert.strictEqual(
        moved(1, 'in', 13, -4, true),
        'M0 0C0 -10 13 -4 10 0C4 8 20 10 20 0',
      );
    });

    test('dropped on its anchor, or with no other, it moves alone', function (assert) {
      assert.strictEqual(
        moved(1, 'out', 10, 0, true),
        'M0 0C0 -10 10 -10 10 0C10 0 20 10 20 0',
      );
      assert.strictEqual(
        moved(0, 'out', 5, 5, true),
        'M0 0C5 5 10 -10 10 0C10 10 20 10 20 0',
      );
    });
  });

  test('isSmooth is whether the handles are opposite, to within a degree', function (assert) {
    /**
     * @param x - a point's x
     * @param y - its y
     * @returns the point
     */
    const at = (x: number, y: number) => ({ x, y });
    const point = at(0, 0);
    /**
     * @param angle - how far off opposite
     * @returns a handle that far off
     */
    const tilted = (angle: number) => at(5, 5 * Math.tan(angle));

    assert.true(isSmooth({ point, in: at(-10, 0), out: at(5, 0) }));
    assert.true(
      isSmooth({ point, in: at(-10, 0), out: tilted(SMOOTH_ANGLE / 2) }),
    );
    for (const node of [
      { point, in: at(-10, 0), out: tilted(SMOOTH_ANGLE * 2) },
      { point, in: at(-10, 0), out: at(0, 5) },
      { point, in: at(5, 0), out: at(10, 0) },
      { point, in: point, out: at(10, 0) },
      { point, in: at(-10, 0), out: point },
      { point, out: at(10, 0) },
      { point, in: at(-10, 0) },
    ]) {
      assert.false(isSmooth(node), JSON.stringify(node));
    }
  });

  test('deleteAnchors heals each gap, and drops what draws nothing', function (assert) {
    const cases: [string, number[], string][] = [
      ['M0 0L10 0L20 0', [1], 'M0 0L20 0'],
      ['M0 0C0 10 10 10 10 0C10 -10 20 -10 20 0', [1], 'M0 0C0 10 20 -10 20 0'],
      ['M0 0L10 0L20 0L30 0', [1, 2], 'M0 0L30 0'],
      ['M0 0C0 10 10 10 10 0L20 0', [0], 'M10 0L20 0'],
      ['M0 0L10 0C10 10 20 10 20 0', [2], 'M0 0L10 0'],
      ['M0 0L10 0L10 10L0 10Z', [2], 'M0 0L10 0L0 10Z'],
      ['M0 0L10 0L10 10C5 10 0 5 0 0Z', [0], 'M10 0L10 10C5 10 10 0 10 0Z'],
      ['M0 0L10 0', [0], ''],
      ['M0 0L10 0M20 0L30 0', [1], 'M20 0L30 0'],
      ['M0 0L10 0ZM20 0L30 0L40 0', [3], 'M0 0L10 0ZM20 0L40 0'],
      ['M0 0L10 0', [], 'M0 0L10 0'],
      ['M0 0L10 0', [9], 'M0 0L10 0'],
    ];
    for (const [d, indices, expected] of cases) {
      assert.strictEqual(
        formatShape(deleteAnchors(parseShape(d), indices)),
        expected,
        `${d} without ${indices.join()}`,
      );
    }
  });

  test('edits leave the given shape alone', function (assert) {
    const shape = parseShape('M0 0C0 10 10 10 10 0L20 0Z');
    const before = structuredClone(shape);

    mapNodes(shape, translation(1, 1));
    moveHandle(shape, 1, 'in', { x: 5, y: 5 }, true);
    deleteAnchors(shape, [1]);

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

  module('splitSegment', function () {
    const CUBIC: Segment = {
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
      controls: [
        { x: 0, y: 10 },
        { x: 10, y: 10 },
      ],
    };

    test('a line splits into lines', function (assert) {
      const line: Segment = {
        start: { x: 0, y: 0 },
        end: { x: 10, y: 20 },
        controls: undefined,
      };

      assert.deepEqual(splitSegment(line, 0.25), [
        { start: { x: 0, y: 0 }, end: { x: 2.5, y: 5 }, controls: undefined },
        {
          start: { x: 2.5, y: 5 },
          end: { x: 10, y: 20 },
          controls: undefined,
        },
      ]);
    });

    test("a cubic splits into cubics, by de Casteljau's algorithm", function (assert) {
      assert.deepEqual(splitSegment(CUBIC, 0.5), [
        {
          start: { x: 0, y: 0 },
          end: { x: 5, y: 7.5 },
          controls: [
            { x: 0, y: 5 },
            { x: 2.5, y: 7.5 },
          ],
        },
        {
          start: { x: 5, y: 7.5 },
          end: { x: 10, y: 0 },
          controls: [
            { x: 7.5, y: 7.5 },
            { x: 10, y: 5 },
          ],
        },
      ]);
    });

    test('splitting at either end leaves the segment exactly as it was', function (assert) {
      const curve: Segment = {
        start: { x: 0.1, y: 0.2 },
        end: { x: 0.7, y: 0.3 },
        controls: [
          { x: 0.3, y: 0.9 },
          { x: 1.1, y: 0.7 },
        ],
      };

      assert.deepEqual(splitSegment(curve, 1)[0], curve);
      assert.deepEqual(splitSegment(curve, 0)[1], curve);
    });
  });

  module('eraseSpans', function () {
    /**
     * @param d - path data
     * @param spans - for each segment, the spans to erase
     * @returns `d` without the spans, formatted
     */
    function erased(d: string, spans: Span[][]): string {
      return formatShape(eraseSpans(parseShape(d), spans));
    }

    test('an open subpath splits where it is cut', function (assert) {
      const cases: [string, Span[][], string][] = [
        ['M0 0L10 0', [[[0.2, 0.5]]], 'M0 0L2 0M5 0L10 0'],
        ['M0 0L10 0', [[[0, 0.3]]], 'M3 0L10 0'],
        ['M0 0L10 0', [[[0.7, 1]]], 'M0 0L7 0'],
        [
          'M0 0L10 0',
          [
            [
              [0.1, 0.2],
              [0.5, 0.6],
            ],
          ],
          'M0 0L1 0M2 0L5 0M6 0L10 0',
        ],
        ['M0 0C0 10 10 10 10 0', [[[0.5, 1]]], 'M0 0C0 5 2.5 7.5 5 7.5'],
        ['M0 0C0 10 10 10 10 0', [[[0, 0.5]]], 'M5 7.5C7.5 7.5 10 5 10 0'],
        [
          'M0 0C0 10 10 10 10 0',
          [[[0.25, 0.75]]],
          'M0 0C0 2.5 0.63 4.38 1.56 5.63M8.44 5.63C9.38 4.38 10 2.5 10 0',
        ],
      ];
      for (const [d, spans, expected] of cases) {
        assert.strictEqual(erased(d, spans), expected, JSON.stringify(spans));
      }
    });

    test('the anchors and segments between cuts are kept', function (assert) {
      const cases: [string, Span[][], string][] = [
        ['M0 0L10 0L20 0L30 0', [[], [], [[0.5, 1]]], 'M0 0L10 0L20 0L25 0'],
        ['M0 0L10 0L20 0', [[[0.5, 1]], [[0, 0.5]]], 'M0 0L5 0M15 0L20 0'],
        [
          'M0 0L10 0C10 10 20 10 20 0L30 0',
          [[[0, 0.5]], [], [[0.5, 1]]],
          'M5 0L10 0C10 10 20 10 20 0L25 0',
        ],
      ];
      for (const [d, spans, expected] of cases) {
        assert.strictEqual(erased(d, spans), expected, d);
      }
    });

    test('a closed subpath opens where it is cut, in one piece across its start', function (assert) {
      const SQUARE = 'M0 0L10 0L10 10L0 10Z';
      const cases: [string, Span[][], string][] = [
        [SQUARE, [[], [[0.4, 0.6]], [], []], 'M10 6L10 10L0 10L0 0L10 0L10 4'],
        [
          SQUARE,
          [[[0.4, 0.6]], [], [[0.4, 0.6]], []],
          'M6 0L10 0L10 10L6 10M4 10L0 10L0 0L4 0',
        ],
        [SQUARE, [[[0, 0.5]], [], [], []], 'M5 0L10 0L10 10L0 10L0 0'],
        [SQUARE, [[[0, 0.5]], [], [], [[0.5, 1]]], 'M5 0L10 0L10 10L0 10L0 5'],
        [
          'M0 0L10 0C10 10 0 10 0 0Z',
          [[[0.4, 0.6]], []],
          'M6 0L10 0C10 10 0 10 0 0L4 0',
        ],
      ];
      for (const [d, spans, expected] of cases) {
        assert.strictEqual(erased(d, spans), expected, JSON.stringify(spans));
      }
    });

    test('a subpath erased whole goes', function (assert) {
      assert.strictEqual(erased('M0 0L10 0', [[[0, 1]]]), '');
      assert.strictEqual(erased('M5 5L5 5', [[[0, 1]]]), '', 'even a dot');
      assert.strictEqual(
        erased('M0 0L10 0L10 10Z', [[[0, 1]], [[0, 1]], [[0, 1]]]),
        '',
      );
      assert.strictEqual(
        erased('M0 0L10 0M20 0L30 0', [[[0, 1]], []]),
        'M20 0L30 0',
      );
    });

    test('untouched subpaths are kept as they were', function (assert) {
      assert.strictEqual(
        erased('M0 0L10 0ZM20 0L30 0', [[], [], [[0, 0.5]]]),
        'M0 0L10 0ZM25 0L30 0',
      );

      const shape = parseShape('M0 0L10 0');
      assert.strictEqual(eraseSpans(shape, [[]]), shape, 'no spans, no copy');
    });

    test('pieces may be dropped', function (assert) {
      assert.strictEqual(
        formatShape(
          eraseSpans(
            parseShape('M0 0L10 0'),
            [[[0.1, 0.5]]],
            ({ nodes }) => nodes[0]?.point.x !== 0,
          ),
        ),
        'M5 0L10 0',
      );
    });

    test('what is left is path data the API takes', function (assert) {
      for (const d of [
        erased('M0 0L10 0', [[[0.2, 0.5]]]),
        erased('M0 0C0 10 10 10 10 0', [[[0.25, 0.75]]]),
        erased('M0 0L10 0L10 10L0 10Z', [[], [[0.4, 0.6]], [], []]),
      ]) {
        assert.true(isPathData(d), d);
      }
    });
  });
});
