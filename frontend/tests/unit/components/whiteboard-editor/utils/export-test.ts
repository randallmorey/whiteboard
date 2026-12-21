import { module, test } from 'qunit';
import { replaceProperty } from 'whiteboard-frontend/tests/helpers';
import { COLORS, type Path } from 'whiteboard-frontend/utils/drawing';
import {
  EXPORT_MARGIN,
  JPEG_QUALITY,
  RASTER_SCALE,
  exportBounds,
  exportSvg,
  lightColors,
  rasterize,
  type ExportColors,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/export';

/**
 * @param d - its data
 * @param fields - any others
 * @returns a path
 */
function pathOf(d: string, fields: Partial<Path> = {}): Path {
  return {
    id: 'p',
    strokeColor: 'text-foreground',
    strokeWidth: 4,
    d,
    ...fields,
  };
}

// Distinct and easy to spot, so a test sees which color went where.
const COLORS_BY_CLASS: ExportColors = {
  'text-foreground': '#000000',
  'text-danger-500': '#ff0000',
  'text-warning-500': '#ffff00',
  'text-success-500': '#00ff00',
  'text-primary-500': '#0000ff',
};

/**
 * @param markup - an exported document
 * @returns its root
 */
function parse(markup: string): Element {
  return new DOMParser().parseFromString(markup, 'image/svg+xml')
    .documentElement;
}

/**
 * @param hex - `#rrggbb`
 * @returns its channels' names, strongest first, e.g. `rbg` for a red
 */
function strength(hex: string): string {
  const channels = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return ['r', 'g', 'b']
    .map((name, index) => ({ name, value: channels[index] ?? 0 }))
    .sort((a, b) => b.value - a.value)
    .map(({ name }) => name)
    .join('');
}

module('Unit | Utility | export', function () {
  module('exportBounds', function () {
    test('a path is framed by its shape, its stroke, and the margin', function (assert) {
      assert.strictEqual(EXPORT_MARGIN, 32);
      assert.deepEqual(exportBounds([pathOf('M100 100L200 100')]), {
        x: 100 - 2 - 32,
        y: 100 - 2 - 32,
        width: 100 + 4 + 64,
        height: 4 + 64,
      });
    });

    test('several paths are framed together, each by its own stroke', function (assert) {
      assert.deepEqual(
        exportBounds([
          pathOf('M100 100L200 100', { strokeWidth: 16 }),
          pathOf('M150 300L300 300', { strokeWidth: 2 }),
        ]),
        { x: 92 - 32, y: 92 - 32, width: 209 + 64, height: 209 + 64 },
      );
    });

    test('a curve is framed where it turns, not by its handles', function (assert) {
      const { y, height } = exportBounds([
        pathOf('M0 0C0 40 100 40 100 0', { strokeWidth: 2 }),
      ]);
      assert.deepEqual([y, height], [-1 - 32, 30 + 2 + 64]);
    });

    test('a dot still has a size', function (assert) {
      assert.deepEqual(exportBounds([pathOf('M5 5L5 5', { strokeWidth: 2 })]), {
        x: 4 - 32,
        y: 4 - 32,
        width: 2 + 64,
        height: 2 + 64,
      });
    });
  });

  module('exportSvg', function () {
    test('it is a standalone document, sized and framed by the bounds', function (assert) {
      const { markup, width, height } = exportSvg(
        [pathOf('M100 100L200 100')],
        COLORS_BY_CLASS,
      );
      const svg = parse(markup);

      assert.true(markup.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
      assert.strictEqual(svg.namespaceURI, 'http://www.w3.org/2000/svg');
      assert.strictEqual(svg.getAttribute('viewBox'), '66 66 168 68');
      assert.strictEqual(svg.getAttribute('width'), '168');
      assert.strictEqual(svg.getAttribute('height'), '68');
      assert.deepEqual([width, height], [168, 68]);
    });

    test('each path has only what a stroke needs, its color explicit, in order', function (assert) {
      const { markup } = exportSvg(
        [
          pathOf('M100 100L200 100', {
            id: 'a',
            strokeColor: 'text-danger-500',
            strokeWidth: 8,
          }),
          pathOf('M100 300L200 300', { id: 'b' }),
        ],
        COLORS_BY_CLASS,
      );

      assert.false(/class=|data-|currentColor|style/.test(markup), markup);
      assert.deepEqual(
        [...parse(markup).children].map((element) => [
          element.localName,
          Object.fromEntries(
            [...element.attributes].map(({ name, value }) => [name, value]),
          ),
        ]),
        [
          [
            'path',
            {
              d: 'M100 100L200 100',
              fill: 'none',
              stroke: '#ff0000',
              'stroke-width': '8',
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
            },
          ],
          [
            'path',
            {
              d: 'M100 300L200 300',
              fill: 'none',
              stroke: '#000000',
              'stroke-width': '4',
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
            },
          ],
        ],
      );
    });

    test('it is pretty-printed, each tag on its own line', function (assert) {
      const { markup } = exportSvg(
        [
          pathOf('M100 100L200 100', { strokeColor: 'text-danger-500' }),
          pathOf('M100 300L200 300'),
        ],
        COLORS_BY_CLASS,
      );
      const rest =
        'stroke-width="4" stroke-linecap="round" stroke-linejoin="round"';
      assert.strictEqual(
        markup,
        [
          '<svg xmlns="http://www.w3.org/2000/svg" width="168" height="268" viewBox="66 66 168 268">',
          `  <path d="M100 100L200 100" fill="none" stroke="#ff0000" ${rest}/>`,
          `  <path d="M100 300L200 300" fill="none" stroke="#000000" ${rest}/>`,
          '</svg>',
          '',
        ].join('\n'),
      );
    });

    test('its numbers are written as path data is', function (assert) {
      const { markup } = exportSvg(
        [pathOf('M0.333 0L10 0', { strokeWidth: 2 })],
        COLORS_BY_CLASS,
      );
      assert.strictEqual(
        parse(markup).getAttribute('viewBox'),
        '-32.67 -33 75.67 66',
      );
    });
  });

  module('lightColors', function (hooks) {
    hooks.afterEach(function () {
      document.documentElement.classList.remove('dark');
    });

    test('every stroke color is an explicit, distinct sRGB hex', function (assert) {
      const colors = lightColors();
      const values = COLORS.map(({ stroke }) => colors[stroke]);

      assert.deepEqual(
        Object.keys(colors),
        COLORS.map(({ stroke }) => stroke),
      );
      for (const value of values) assert.true(/^#[0-9a-f]{6}$/.test(value));
      assert.strictEqual(new Set(values).size, values.length);
    });

    test('they are the colors their names say', function (assert) {
      const colors = lightColors();
      assert.strictEqual(strength(colors['text-danger-500'])[0], 'r', 'red');
      assert.strictEqual(
        strength(colors['text-warning-500'])[2],
        'b',
        'yellow',
      );
      assert.strictEqual(strength(colors['text-success-500'])[0], 'g', 'green');
      assert.strictEqual(strength(colors['text-primary-500'])[0], 'b', 'blue');
    });

    test('the default is black, and nothing changes, in dark mode', function (assert) {
      const light = lightColors();
      document.documentElement.classList.add('dark');
      const probe = document.createElement('span');
      probe.className = 'text-foreground';
      document.body.append(probe);
      const shown = getComputedStyle(probe).color;
      probe.remove();

      assert.strictEqual(shown, 'rgb(255, 255, 255)', 'the app shows white');
      assert.strictEqual(lightColors()['text-foreground'], '#000000');
      assert.deepEqual(lightColors(), light);
    });

    test('it leaves nothing behind in the document', function (assert) {
      const before = document.body.childElementCount;
      lightColors();
      assert.strictEqual(document.body.childElementCount, before);
    });
  });

  module('rasterize', function () {
    /**
     * @param image - a PNG or a JPEG
     * @returns its size, and each pixel's channels, by image px
     */
    async function pixels(image: Blob): Promise<{
      width: number;
      height: number;
      at: (x: number, y: number) => number[];
    }> {
      const bitmap = await createImageBitmap(image);
      const { width, height } = bitmap;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Expected a 2D context');
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, width, height);
      /**
       * @param x - in image px
       * @param y - in image px
       * @returns the pixel's channels
       */
      const at = (x: number, y: number) => {
        const start = (y * width + x) * 4;
        return [...data.subarray(start, start + 4)];
      };
      return { width, height, at };
    }

    test(`it draws the SVG at ${RASTER_SCALE}×, on white`, async function (assert) {
      const svg = exportSvg(
        [pathOf('M100 100L200 100', { strokeWidth: 8 })],
        COLORS_BY_CLASS,
      );
      const png = await rasterize(svg);
      const { width, height, at } = await pixels(png);
      // The image starts at the bounds' corner, (64, 64).
      /**
       * @param x - in drawing units
       * @param y - in drawing units
       * @returns the pixel there
       */
      const unit = (x: number, y: number) =>
        at((x - 64) * RASTER_SCALE, (y - 64) * RASTER_SCALE);

      assert.strictEqual(png.type, 'image/png');
      assert.deepEqual(
        [width, height],
        [svg.width * RASTER_SCALE, svg.height * RASTER_SCALE],
      );
      assert.deepEqual(
        unit(64, 64),
        [255, 255, 255, 255],
        'the margin is white',
      );
      assert.deepEqual(unit(150, 100), [0, 0, 0, 255], 'the stroke is black');
    });

    test(`a JPEG is the PNG's picture, at quality ${JPEG_QUALITY}`, async function (assert) {
      // Fine and medium strokes in every color, where the quality shows most.
      const svg = exportSvg(
        COLORS.map(({ stroke }, index) =>
          pathOf(`M100 ${100 + index * 20}L300 ${110 + index * 20}`, {
            strokeColor: stroke,
            strokeWidth: index % 2 ? 4 : 2,
          }),
        ),
        COLORS_BY_CLASS,
      );
      const jpeg = await rasterize(svg, 'image/jpeg');
      const png = await rasterize(svg);
      // The PNG is lossless, so encoding its pixels at `JPEG_QUALITY` is what
      // the JPEG should be, however the encoder treats them.
      const bitmap = await createImageBitmap(png);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
      const expected = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY),
      );
      const { width, height, at } = await pixels(jpeg);

      assert.strictEqual(jpeg.type, 'image/jpeg');
      assert.deepEqual([width, height], [bitmap.width, bitmap.height]);
      assert.deepEqual(at(0, 0), [255, 255, 255, 255], 'the margin is white');
      assert.deepEqual(
        new Uint8Array(await jpeg.arrayBuffer()),
        new Uint8Array((await expected?.arrayBuffer()) ?? new ArrayBuffer(0)),
        `it's encoded at quality ${JPEG_QUALITY}`,
      );
    });

    test('an image the browser cannot make in the type asked for is refused', async function (assert) {
      const svg = exportSvg([pathOf('M100 100L200 100')], COLORS_BY_CLASS);
      const restore = replaceProperty(HTMLCanvasElement.prototype, 'toBlob', {
        /**
         * Makes a PNG, whatever the type, as browsers do for one they
         * can't encode.
         *
         * @param callback - gets the image
         */
        value: (callback: BlobCallback) => {
          callback(new Blob([], { type: 'image/png' }));
        },
      });
      try {
        await assert.rejects(
          rasterize(svg, 'image/jpeg'),
          /The image\/jpeg image could not be made/,
        );
      } finally {
        restore();
      }
    });
  });
});
