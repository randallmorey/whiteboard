import { module, test } from 'qunit';
import {
  clipboardMarkup,
  parseClipboard,
  type CopiedPath,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/clipboard';
import { MAX_GROUP_DEPTH } from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import { UUID } from 'whiteboard-frontend/tests/helpers/api';
import { present } from 'whiteboard-frontend/tests/helpers';

/**
 * @param d - its data
 * @param groupIds - its groups, outermost first
 * @returns a path as copied, in those groups
 */
function copied(d: string, ...groupIds: string[]): CopiedPath {
  return {
    strokeColor: 'text-foreground',
    strokeWidth: 4,
    d,
    ...(groupIds.length > 0 && { groupIds }),
  };
}

/**
 * @param markup - an SVG document
 * @returns its elements, as nested arrays of their names:  a path as its data,
 *          a group as an array
 */
function tree(markup: string): unknown[] {
  const svg = present(
    new DOMParser()
      .parseFromString(markup, 'image/svg+xml')
      .querySelector('svg'),
    'the SVG',
  );
  /**
   * @param element - the SVG, or a group in it
   * @returns its children
   */
  const read = (element: Element): unknown[] =>
    [...element.children].map((child) =>
      child.localName === 'g' ? read(child) : child.getAttribute('d'),
    );
  return read(svg);
}

module('Unit | Utility | clipboard', function () {
  test('groups are written as plain, nested `g`s, each where its first path is', function (assert) {
    const markup = clipboardMarkup([
      copied('M0 0L1 1', 'outer'),
      copied('M1 1L2 2'),
      copied('M2 2L3 3', 'outer', 'inner'),
      copied('M3 3L4 4', 'outer', 'inner'),
      copied('M4 4L5 5', 'other'),
    ]);

    assert.deepEqual(tree(markup), [
      ['M0 0L1 1', ['M2 2L3 3', 'M3 3L4 4']],
      'M1 1L2 2',
      ['M4 4L5 5'],
    ]);
    assert.false(markup.includes('outer'), 'without their IDs');
    assert.false(/<g [^>]/.test(markup), 'without attributes');
  });

  test('groups are read back nested as they were, each with a new ID', function (assert) {
    const paths = present(
      parseClipboard(
        clipboardMarkup([
          copied('M0 0L1 1', 'outer'),
          copied('M2 2L3 3', 'outer', 'inner'),
          copied('M1 1L2 2'),
          copied('M4 4L5 5', 'other'),
        ]),
      ),
      'the paths',
    );

    const [outer, inner] = present(paths[1]?.groupIds, 'nested groups');
    const [other] = present(paths[3]?.groupIds, 'a group');
    for (const id of [outer, inner, other]) {
      assert.true(UUID.test(id ?? ''), `${id} is a new ID`);
    }
    assert.deepEqual(paths, [
      copied('M0 0L1 1', present(outer, 'outer')),
      copied('M2 2L3 3', present(outer, 'outer'), present(inner, 'inner')),
      copied('M1 1L2 2'),
      copied('M4 4L5 5', present(other, 'other')),
    ]);
    assert.strictEqual(new Set([outer, inner, other]).size, 3);
  });

  test(`groups may be nested ${MAX_GROUP_DEPTH} deep, but no deeper, nor empty`, function (assert) {
    const deepest = Array.from({ length: MAX_GROUP_DEPTH }, (_, index) =>
      String(index),
    );
    const markup = clipboardMarkup([copied('M0 0L1 1', ...deepest)]);

    assert.strictEqual(
      parseClipboard(markup)?.[0]?.groupIds?.length,
      MAX_GROUP_DEPTH,
    );
    assert.strictEqual(
      parseClipboard(markup.replace('<path', '<g><path')),
      undefined,
      'one too deep',
    );
    assert.strictEqual(
      parseClipboard(markup.replace('<path', '<g/><path')),
      undefined,
      'an empty group',
    );
  });
});
