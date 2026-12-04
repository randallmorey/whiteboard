import { module, test } from 'qunit';
import { samePaths } from 'whiteboard-frontend/components/whiteboard-editor/utils/selection';

/**
 * @param paths - stand-ins for the selected paths
 * @returns them, selected
 */
function select(...paths: string[]) {
  return paths.map((path) => ({ path }));
}

module('Unit | Utility | selection', function () {
  test('samePaths compares the paths, in any order', function (assert) {
    const a = select('a', 'b');

    assert.true(samePaths(a, select('b', 'a')));
    assert.true(samePaths([], []));
    assert.false(samePaths(a, select('a')), 'one fewer');
    assert.false(samePaths(select('a'), a), 'one more');
    assert.false(samePaths(a, select('a', 'c')));
  });
});
