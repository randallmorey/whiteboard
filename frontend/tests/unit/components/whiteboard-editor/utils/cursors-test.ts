import { module, test } from 'qunit';
import {
  CURSOR_SIZE,
  ROTATE_GLYPH,
  SCALE_GLYPH,
  fallbackCursor,
  transformCursor,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/cursors';

const DEGREE = Math.PI / 180;

/**
 * The SVG image a cursor shows, decoded.
 *
 * @param cursor - a CSS cursor
 * @returns the SVG
 */
function image(cursor: string): string {
  const match = /^url\("data:image\/svg\+xml,([^"]*)"\)/.exec(cursor);
  if (!match?.[1]) throw new Error(`${cursor} has no SVG image`);
  return decodeURIComponent(match[1]);
}

module('Unit | Utility | cursors', function () {
  test('a scale cursor is its glyph, turned, centred on its hotspot', function (assert) {
    const cursor = transformCursor('scale', 30 * DEGREE);
    const svg = image(cursor);

    assert.strictEqual(CURSOR_SIZE, 20);
    assert.true(
      cursor.endsWith('") 10 10, nwse-resize'),
      `its hotspot is its centre: ${cursor}`,
    );
    assert.true(svg.includes("width='20' height='20'"), 'it is 20px square');
    assert.true(
      svg.includes("viewBox='0 0 32 32'"),
      'its glyph scaled down to fit',
    );
    assert.true(svg.includes("stroke-width='3.2'"), 'outlined about 1px');
    assert.true(svg.includes('rotate(30 16 16)'), 'turned to the angle');
    assert.strictEqual(svg.split(SCALE_GLYPH).length - 1, 2, 'outlined');
    assert.true(svg.includes("fill='#000'"), 'black');
    assert.true(svg.includes("stroke='#fff'"), 'with a white outline');
  });

  test('a rotate cursor is its own glyph, falling back to a grab', function (assert) {
    const cursor = transformCursor('rotate', 30 * DEGREE);

    assert.true(cursor.endsWith('") 10 10, grab'), cursor);
    assert.true(image(cursor).includes(ROTATE_GLYPH));
    assert.true(image(cursor).includes('rotate(30 16 16)'));
  });

  test('it turns to whole degrees, from 0 to 359', function (assert) {
    assert.true(
      image(transformCursor('scale', 29.6 * DEGREE)).includes('rotate(30 '),
    );
    assert.true(
      image(transformCursor('scale', -90 * DEGREE)).includes('rotate(270 '),
    );
    assert.true(
      image(transformCursor('scale', 450 * DEGREE)).includes('rotate(90 '),
    );
    assert.true(
      image(transformCursor('scale', -0.1 * DEGREE)).includes('rotate(0 '),
      'never -0',
    );
  });

  test('each is made once, then reused', function (assert) {
    const cursor = transformCursor('rotate', 12 * DEGREE);

    assert.strictEqual(transformCursor('rotate', 12.2 * DEGREE), cursor);
    assert.notStrictEqual(transformCursor('scale', 12 * DEGREE), cursor);
  });

  test('a scale falls back to the resize keyword nearest its diagonal', function (assert) {
    /**
     * @param degrees - the angle
     * @returns the fallback
     */
    const keyword = (degrees: number) =>
      fallbackCursor('scale', degrees * DEGREE);

    assert.strictEqual(keyword(0), 'ew-resize');
    assert.strictEqual(keyword(22), 'ew-resize');
    assert.strictEqual(keyword(45), 'nwse-resize');
    assert.strictEqual(keyword(90), 'ns-resize');
    assert.strictEqual(keyword(135), 'nesw-resize');
    assert.strictEqual(keyword(180), 'ew-resize');
    assert.strictEqual(keyword(225), 'nwse-resize');
    assert.strictEqual(keyword(-45), 'nesw-resize');
    assert.strictEqual(keyword(350), 'ew-resize');
    assert.strictEqual(fallbackCursor('rotate', 0), 'grab');
  });
});
