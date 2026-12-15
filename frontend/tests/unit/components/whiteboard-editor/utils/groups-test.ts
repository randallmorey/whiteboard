import { module, test } from 'qunit';
import {
  MAX_GROUP_DEPTH,
  copyGroups,
  itemOf,
  withGroups,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import { UUID } from 'whiteboard-frontend/tests/helpers/api';

/**
 * A stand-in for a path.
 */
interface Item {
  id: string;
  d?: string;
  groupIds?: readonly string[];
}

/**
 * Makes up IDs in order, so a test can tell which is which.
 *
 * @returns `new0`, `new1` and so on, one per call
 */
function counter(): () => string {
  let next = 0;
  return () => `new${next++}`;
}

module('Unit | Utility | groups', function () {
  test('MAX_GROUP_DEPTH is the API’s', function (assert) {
    assert.strictEqual(MAX_GROUP_DEPTH, 100);
  });

  module('itemOf', function () {
    test('a path in no group is its own item', function (assert) {
      assert.strictEqual(itemOf({ id: 'p' }), 'p');
      assert.strictEqual(itemOf({ id: 'p', groupIds: [] }), 'p');
    });

    test("a grouped path's item is its outermost group", function (assert) {
      assert.strictEqual(itemOf({ id: 'p', groupIds: ['outer'] }), 'outer');
      assert.strictEqual(
        itemOf({ id: 'p', groupIds: ['outer', 'inner'] }),
        'outer',
      );
    });
  });

  module('withGroups', function () {
    test('it sets the groups, leaving the rest and the original be', function (assert) {
      const path: Item = { id: 'p', d: 'M0 0L1 1', groupIds: ['a'] };

      assert.deepEqual(withGroups(path, ['b', 'a']), {
        id: 'p',
        d: 'M0 0L1 1',
        groupIds: ['b', 'a'],
      });
      assert.deepEqual(path.groupIds, ['a']);
    });

    test('no groups leaves the field out, as for a path in none', function (assert) {
      const regrouped = withGroups<Item>({ id: 'p', groupIds: ['a'] }, []);

      assert.deepEqual(regrouped, { id: 'p' });
      assert.false('groupIds' in regrouped);
      assert.deepEqual(withGroups<Item>({ id: 'p' }, []), { id: 'p' });
    });
  });

  module('copyGroups', function () {
    test('each group gets one new ID, so copies are grouped as their originals', function (assert) {
      const copies = copyGroups<Item>(
        [
          { id: 'a', groupIds: ['outer'] },
          { id: 'b', groupIds: ['outer', 'inner'] },
          { id: 'c' },
          { id: 'd', groupIds: ['outer', 'inner'] },
          { id: 'e', groupIds: ['other'] },
        ],
        counter(),
      );

      assert.deepEqual(copies, [
        { id: 'a', groupIds: ['new0'] },
        { id: 'b', groupIds: ['new0', 'new1'] },
        { id: 'c' },
        { id: 'd', groupIds: ['new0', 'new1'] },
        { id: 'e', groupIds: ['new2'] },
      ]);
    });

    test('by default, the new IDs are UUIDs, new on every call', function (assert) {
      const paths = [{ groupIds: ['g'] }, { groupIds: ['g'] }];
      const [first, second] = copyGroups(paths);
      const [again] = copyGroups(paths);
      const id = first?.groupIds?.[0] ?? '';

      assert.true(UUID.test(id), id);
      assert.deepEqual(second?.groupIds, [id]);
      assert.notStrictEqual(again?.groupIds?.[0], id);
      assert.deepEqual(paths[0]?.groupIds, ['g'], 'the originals are left be');
    });
  });
});
