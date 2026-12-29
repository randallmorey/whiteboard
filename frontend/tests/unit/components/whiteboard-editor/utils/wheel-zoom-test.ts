import { module, test } from 'qunit';
import { wheelZoom } from 'whiteboard-frontend/components/whiteboard-editor/utils/wheel-zoom';

/**
 * @param deltaY - how far it scrolls
 * @param more - its mode or Ctrl
 * @returns a wheel's fields
 */
function wheel(
  deltaY: number,
  more: Partial<{ deltaMode: number; ctrlKey: boolean }> = {},
) {
  return { deltaY, deltaMode: 0, ctrlKey: false, ...more };
}

/**
 * @param value - a factor
 * @returns it to 4 places
 */
function round(value: number): number {
  return Math.round(value * 1e4) / 1e4;
}

module('Unit | Component | whiteboard-editor | wheelZoom', function () {
  test('scrolling up zooms in, and down zooms out, by as much', function (assert) {
    const zoomIn = wheelZoom(wheel(-50));
    const zoomOut = wheelZoom(wheel(50));

    assert.true(zoomIn > 1);
    assert.true(zoomOut < 1);
    assert.strictEqual(round(zoomIn * zoomOut), 1);
    assert.strictEqual(wheelZoom(wheel(0)), 1, 'a sideways scroll does not');
  });

  test('a mouse notch zooms about a fifth, and nothing more', function (assert) {
    assert.strictEqual(round(wheelZoom(wheel(-100))), round(Math.exp(0.2)));
    assert.strictEqual(
      wheelZoom(wheel(-1000)),
      wheelZoom(wheel(-100)),
      'a burst is capped',
    );
    assert.strictEqual(
      wheelZoom(wheel(-3, { deltaMode: 1 })),
      wheelZoom(wheel(-48)),
      'lines count as 16px',
    );
    assert.strictEqual(
      wheelZoom(wheel(-48, { deltaMode: 9 })),
      wheelZoom(wheel(-48)),
      'an unknown mode counts as pixels',
    );
  });

  test('with Ctrl, as a trackpad pinches, it zooms faster', function (assert) {
    assert.strictEqual(
      round(wheelZoom(wheel(-10, { ctrlKey: true }))),
      round(Math.exp(0.1)),
    );
    assert.strictEqual(
      wheelZoom(wheel(-100, { ctrlKey: true })),
      wheelZoom(wheel(-100)),
      'up to the same cap',
    );
  });
});
