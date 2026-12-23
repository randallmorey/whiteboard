import { module, test } from 'qunit';
import {
  addPoints,
  isSelected,
  removePoints,
  samePaths,
  sortPoints,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selection';

/**
 * @param paths - stand-ins for the selected paths
 * @returns them, selected
 */
function select(...paths: string[]) {
  return paths.map((path) => ({ path }));
}

/**
 * @param path - a stand-in for a path
 * @param points - its selected anchors
 * @returns it, selected, with a field of its own
 */
function points(path: string, ...points: number[]) {
  return { path, points, d: `d of ${path}` };
}

module('Unit | Utility | selection', function () {
  test('sortPoints sorts, without repeats', function (assert) {
    assert.deepEqual(sortPoints([10, 2, 10, 1]), [1, 2, 10]);
  });

  test('isSelected is whether every point is', function (assert) {
    const selections = [points('a', 0, 2), points('b', 1)];

    assert.true(isSelected(selections, 'a', [0, 2]));
    assert.true(isSelected(selections, 'a', [2]));
    assert.false(isSelected(selections, 'a', [0, 1]), 'a point missing');
    assert.false(isSelected(selections, 'c', [0]), 'a path missing');
  });

  test('addPoints adds to a path in place, or at the end', function (assert) {
    const selections = [points('a', 3), points('b', 1)];

    assert.deepEqual(addPoints(selections, [points('a', 0), points('c', 2)]), [
      points('a', 0, 3),
      points('b', 1),
      points('c', 2),
    ]);
    assert.deepEqual(selections, [points('a', 3), points('b', 1)], 'unchanged');
    assert.deepEqual(
      addPoints([{ path: 'a' }], [{ path: 'a', points: [1] }]),
      [{ path: 'a', points: [1] }],
      'a path with none',
    );
  });

  test('removePoints takes them out, and a path left with none', function (assert) {
    const selections = [points('a', 0, 1, 2), points('b', 1)];

    assert.deepEqual(removePoints(selections, 'a', [0, 2]), [
      points('a', 1),
      points('b', 1),
    ]);
    assert.deepEqual(removePoints(selections, 'b', [1]), [
      points('a', 0, 1, 2),
    ]);
    assert.deepEqual(removePoints([{ path: 'a' }], 'a', [1]), []);
  });

  test('samePaths compares the paths, in any order', function (assert) {
    const a = select('a', 'b');

    assert.true(samePaths(a, select('b', 'a')));
    assert.true(samePaths([], []));
    assert.false(samePaths(a, select('a')), 'one fewer');
    assert.false(samePaths(select('a'), a), 'one more');
    assert.false(samePaths(a, select('a', 'c')));
  });
});
