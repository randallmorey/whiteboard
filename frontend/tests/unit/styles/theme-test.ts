import { module, test } from 'qunit';
import { COLORS } from 'whiteboard-frontend/utils/drawing';

// Tailwind only compiles classes it finds written out, so a `text-` class
// that isn't compiled would take its parent's color, as would a swatch.
module('Unit | Styles | theme', function (hooks) {
  let root: HTMLElement;

  hooks.beforeEach(function () {
    root = document.createElement('div');
    root.style.color = 'rgb(1, 2, 3)';
    document.body.append(root);
  });

  hooks.afterEach(function () {
    root.remove();
  });

  /**
   * @param className - an element's class
   * @param scheme - the color scheme it's shown in
   * @returns its color and background
   */
  function shown(className: string, scheme: 'light' | 'dark'): string[] {
    const element = document.createElement('span');
    element.className = className;
    root.style.colorScheme = scheme;
    root.replaceChildren(element);
    const { backgroundColor, color } = getComputedStyle(element);
    return [color, backgroundColor];
  }

  for (const scheme of ['light', 'dark'] as const) {
    test(`every stroke color compiles, in ${scheme} mode, as does its swatch`, function (assert) {
      const colors = COLORS.map(({ stroke }) => shown(stroke, scheme)[0]);
      const swatches = COLORS.map(({ swatch }) => shown(swatch, scheme)[1]);

      assert.strictEqual(new Set(colors).size, COLORS.length, colors.join());
      assert.false(colors.includes('rgb(1, 2, 3)'));
      assert.deepEqual(swatches, colors);
    });
  }

  test('the default color, and the theme’s shades, differ in light and dark', function (assert) {
    assert.deepEqual(shown('text-foreground', 'light')[0], 'rgb(0, 0, 0)');
    assert.deepEqual(shown('text-foreground', 'dark')[0], 'rgb(255, 255, 255)');
    assert.deepEqual(shown('bg-background', 'light')[1], 'rgb(255, 255, 255)');
    assert.deepEqual(shown('bg-background', 'dark')[1], 'rgb(0, 0, 0)');
    for (const token of ['primary-50', 'danger-100', 'warning-100']) {
      assert.notStrictEqual(
        shown(`bg-${token}`, 'light')[1],
        shown(`bg-${token}`, 'dark')[1],
        token,
      );
    }
  });

  test('the page follows the system’s color scheme', function (assert) {
    assert.strictEqual(
      getComputedStyle(document.documentElement).colorScheme,
      'light dark',
    );
  });
});
