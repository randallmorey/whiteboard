import { module, test } from 'qunit';
import { randomUuid } from 'whiteboard-frontend/utils/uuid';

/**
 * A lowercase version 4 UUID, which the API accepts as an ID.
 */
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

module('Unit | Utility | uuid', function () {
  test('it makes lowercase version 4 UUIDs, each different', function (assert) {
    const ids = Array.from({ length: 1000 }, randomUuid);
    const invalid = ids.filter((id) => !UUID_V4.test(id));
    assert.deepEqual(invalid, [], 'every one is a lowercase v4 UUID');
    assert.strictEqual(new Set(ids).size, ids.length, 'none repeat');
  });
});
