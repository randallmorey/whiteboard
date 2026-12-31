import { module, test } from 'qunit';
import {
  clearRender,
  click,
  find,
  findAll,
  focus,
  render,
  select,
  settled,
  triggerEvent,
  triggerKeyEvent,
  waitUntil,
} from '@ember/test-helpers';
import { tracked } from '@glimmer/tracking';
import { present, setupRenderingTest } from 'whiteboard-frontend/tests/helpers';
import {
  arc,
  circle,
  client,
  clipboardEvent,
  copyAndPaste,
  drag,
  dragNow,
  hover,
  JITTER,
  lShape,
  pointer,
  polyline,
  press,
  pressAndMove,
  pressKey,
  SECOND_TOUCH,
  SHIFT,
  TOUCH,
  separateHead,
  wheel,
  wheelClient,
  withHead,
  type XY,
} from 'whiteboard-frontend/tests/helpers/drawing';
import { D, UUID } from 'whiteboard-frontend/tests/helpers/api';
import {
  allNodes,
  formatPath,
  formatShape,
  isPathData,
  mapNodes,
  parseShape,
  type Node,
  type Point,
  type Subpath,
} from 'whiteboard-frontend/utils/path-data';
import { smoothPath } from 'whiteboard-frontend/components/whiteboard-editor/utils/smooth-path';
import WhiteboardEditor from 'whiteboard-frontend/components/whiteboard-editor';
import { HISTORY_DEPTH } from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import { PASTE_OFFSET } from 'whiteboard-frontend/components/whiteboard-editor/editor-clipboard';
import { POINT_REACH_PX } from 'whiteboard-frontend/components/whiteboard-editor/gestures/press-direct';
import type { RemotePaths } from 'whiteboard-frontend/components/whiteboard-editor/remote-paths';
import { ERASER_RADIUS_PX } from 'whiteboard-frontend/components/whiteboard-editor/utils/eraser';
import { DRAG_THRESHOLD_PX } from 'whiteboard-frontend/components/whiteboard-editor/gestures/gesture';
import {
  IS_APPLE,
  NUDGE,
  SHIFT_NUDGE,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/shortcuts';
import {
  COLORS,
  MAX_ZOOM,
  MIN_ZOOM,
  SIZES,
  type Path,
  type PathChanges,
} from 'whiteboard-frontend/utils/drawing';
import {
  RASTER_SCALE,
  lightColors,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/export';
import DownloadsService from 'whiteboard-frontend/services/downloads';
import { MAX_GROUP_DEPTH } from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import type {
  EditPreview,
  LiveEditPaths,
  LiveStroke,
  RemoteCursor,
  StrokePreview,
} from 'whiteboard-frontend/utils/presence';
import {
  rotationAbout,
  translation,
  type AffineMatrix,
} from 'whiteboard-frontend/utils/geometry';
import {
  arrowParts,
  followArrow,
  type ArrowParts,
  type Ends,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/sticky-arrows';
import {
  clipboardMarkup,
  parseClipboard,
  type CopiedPath,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/clipboard';

const DRAWING = 'svg[data-drawing]';
const OVERLAY = 'svg[data-overlay]';
const PRESENCE_SVG = 'svg[data-presence]';

// The overlay's outlines of the selected paths, and their anchors' markers.
const SELECTED = `${OVERLAY} > g[data-selection]`;
const OUTLINE = `${SELECTED} > path[data-outline]`;
const JOINT = `${SELECTED} > path[data-anchor]`;

// The bounding box, its dashed outline, and its corner handles.
const BOX = `${OVERLAY} > g[data-bounding-box]`;
const BOX_OUTLINE = `${BOX} > path:not([data-box-handle])`;
const BOX_HANDLE = `${BOX} > path[data-box-handle]`;

// The eraser's outline, which is its cursor.
const ERASER = `${OVERLAY} > circle[data-eraser]`;

// The overlay's marquee, its dashed outline, and its corner markers.
const MARQUEE = `${OVERLAY} g[data-marquee]`;
const MARQUEE_RECT = `${MARQUEE} > rect`;
const MARQUEE_CORNER = `${MARQUEE} > path`;

// ⌘ and Ctrl held without Shift, which act as a plain click or marquee: only
// Shift builds on the selection. Both are held, so this covers every
// platform's usual modifier at once.
const MOD_NOT_SHIFT = { shiftKey: false, metaKey: true, ctrlKey: true };

const CURVE = 'M100 300C150 250 250 250 300 300';

/**
 * @returns the live drawing
 */
function drawing(): SVGSVGElement {
  return present(find(DRAWING), 'the drawing') as SVGSVGElement;
}

/**
 * @returns the element the drag modifier is on, which carries
 *          the cursor class
 */
function canvas(): HTMLElement {
  return present(drawing().parentElement, 'the drawing canvas');
}

/**
 * @returns the drawn paths, bottom to top
 */
function paths(): SVGPathElement[] {
  return [...drawing().querySelectorAll('path')];
}

/**
 * @returns the drawn paths' data, bottom to top
 */
function pathData(): string[] {
  return paths().map((element) => element.getAttribute('d') ?? '');
}

/**
 * @param index - which one, from the bottom
 * @returns a drawn path
 */
function path(index: number): SVGPathElement {
  return present(paths()[index], `path ${index}`);
}

/**
 * @returns the outlined paths' data, in order
 */
function outlined(): (string | null)[] {
  return findAll(OUTLINE).map((outline) => outline.getAttribute('d'));
}

/**
 * @returns the bounding box's outline's data
 */
function boxOutline(): string | null | undefined {
  return find(BOX_OUTLINE)?.getAttribute('d');
}

/**
 * @returns the box's handles' markers' data, in corner order (top left first,
 *          then clockwise, in the box's own frame)
 */
function handleData(): (string | null)[] {
  return findAll(BOX_HANDLE).map((handle) => handle.getAttribute('d'));
}

/**
 * @returns where the box's handles are, in drawing units, in corner order
 */
function boxHandles(): Point[] {
  return handleData().map((d) => {
    const match = /^M(\S+) (\S+)h0$/.exec(d ?? '');
    if (!match) throw new Error(`${d} is not a handle's marker`);
    return { x: Number(match[1]), y: Number(match[2]) };
  });
}

/**
 * @returns which way the box's top side runs, from its top left handle to its
 *          top right, in degrees clockwise from +x, rounded to a tenth
 */
function boxDirection(): number {
  const [tl, tr] = boxHandles();
  if (!tl || !tr) throw new Error('the box has no handles');
  return (
    Math.round((Math.atan2(tr.y - tl.y, tr.x - tl.x) * 1800) / Math.PI) / 10
  );
}

/**
 * @returns the length of the box's top side and its right side, in drawing
 *          units, rounded to a tenth
 */
function boxSides(): [number, number] {
  const [tl, tr, br] = boxHandles();
  if (!tl || !tr || !br) throw new Error('the box has no handles');
  /**
   * @param a - one corner
   * @param b - the next
   * @returns how far apart they are
   */
  const length = (a: Point, b: Point) =>
    Math.round(Math.hypot(b.x - a.x, b.y - a.y) * 10) / 10;
  return [length(tl, tr), length(tr, br)];
}

/**
 * @param element - where the pointer would be
 * @returns the cursor shown over it, as computed
 */
function cursorOver(element: Element = canvas()): string {
  return getComputedStyle(element).cursor;
}

/**
 * @returns the cursor over the canvas, decoded, so its image's
 *          SVG can be read
 */
function decodedCursor(): string {
  return decodeURIComponent(cursorOver());
}

/**
 * @param element - a rect
 * @param name - an attribute of it
 * @returns its value, rounded off the float error of mapping to
 *          the screen and back
 */
function rounded(element: Element, name: string): number {
  return Math.round(Number(element.getAttribute(name)) * 100) / 100;
}

/**
 * @returns how many client pixels a drawing unit spans
 */
function pxPerUnit(): number {
  const { a, b } = present(drawing().getScreenCTM(), 'the screen matrix');
  return Math.hypot(a, b);
}

/**
 * @param clientX - a client x
 * @param clientY - a client y
 * @returns what's there, in drawing units, rounded off the float error of
 *          mapping to the screen and back
 */
function toDrawingAt(clientX: number, clientY: number): Point {
  const matrix = present(drawing().getScreenCTM(), 'the screen matrix');
  const { x, y } = new DOMPoint(clientX, clientY).matrixTransform(
    DOMMatrix.fromMatrix(matrix).inverse(),
  );
  return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
}

// Client pixel offsets that cross the drag threshold.
const PAST_THRESHOLD: [number, number][] = [
  [DRAG_THRESHOLD_PX - 1, 0],
  [DRAG_THRESHOLD_PX + 1, 0],
];

/**
 * @param from - the x of the first anchor of `path(0)`'s data, before a move
 * @returns how far it has moved, in client pixels, rounded off the float
 *          error of mapping to the screen and back
 */
function movedPx(from: number): number {
  const x = Number(/^M(\S+)/.exec(path(0).getAttribute('d') ?? '')?.[1]);
  return Math.round((x - from) * pxPerUnit() * 10) / 10;
}

/**
 * @param specs - each path's data, or any of its fields
 * @returns the paths, with IDs `p0`, `p1` and so on
 */
function drawingOf(...specs: (string | Partial<Path>)[]): Path[] {
  return specs.map((spec, index) => ({
    id: `p${index}`,
    strokeColor: 'text-foreground',
    strokeWidth: 4,
    d: 'M0 0L1 1',
    ...(typeof spec === 'string' ? { d: spec } : spec),
  }));
}

// Two paths to select: a horizontal line at the top, and one lower down.
const TWO_PATHS = drawingOf(
  { d: 'M100 100L200 100', strokeColor: 'text-success-500', strokeWidth: 8 },
  'M100 300L200 300',
);

// Three horizontal lines, 100 units long, at y = 100, 200, and 300: the top
// two red, the bottom one green; the top one bold, the others fine.
const THREE_PATHS = drawingOf(
  { d: 'M100 100L200 100', strokeColor: 'text-danger-500', strokeWidth: 8 },
  { d: 'M100 200L200 200', strokeColor: 'text-danger-500', strokeWidth: 2 },
  { d: 'M100 300L200 300', strokeColor: 'text-success-500', strokeWidth: 2 },
);

/**
 * What the rendered editor reports.
 */
type Edit =
  ['create', Path] | ['update', string, PathChanges] | ['delete', string];

/**
 * Every edit reported, in order.
 */
let edits: Edit[];

/**
 * Every drag start and end reported, in order, with how many edits there
 * were by then.
 */
let drags: [boolean, number][];

/**
 * @param created - the path drawn
 * @returns how many edits that makes
 */
const onCreate = (created: Path) => edits.push(['create', created]);
/**
 * @param id - the path edited
 * @param changes - what changed
 * @returns how many edits that makes
 */
const onUpdate = (id: string, changes: PathChanges) =>
  edits.push(['update', id, changes]);
/**
 * @param id - the path deleted
 * @returns how many edits that makes
 */
const onDelete = (id: string) => edits.push(['delete', id]);
/**
 * @param dragging - whether a drag started
 * @returns how many times this was called
 */
const onDragChange = (dragging: boolean) =>
  drags.push([dragging, edits.length]);

/**
 * What the editor is rendered from, so a test can pass it other paths.
 */
class State {
  /**
   * Passed as `@paths`.
   */
  @tracked paths: readonly Path[] = [];
}

/**
 * Whether the editor is shown, so a test can take it away.
 */
class Shown {
  /**
   * Whether it's shown.
   */
  @tracked value = true;
}

/**
 * Renders the editor with the paths, then chooses the tool, if given.
 * It's 1600px wide, which the test container halves, so a drawing unit is
 * 0.5px:  exactly, unlike most scales, so no press is a rounding
 * error off a path.
 *
 * @param given - the paths
 * @param tool - the tool's label
 * @returns what it's rendered from
 */
async function setupState(
  given: readonly Path[] = [],
  tool?: 'Select' | 'Direct selection' | 'Pan' | 'Marker' | 'Eraser',
): Promise<State> {
  const state = new State();
  state.paths = given;
  await render(
    <template>
      <WhiteboardEditor
        class="h-250 w-400"
        @paths={{state.paths}}
        @onCreate={{onCreate}}
        @onUpdate={{onUpdate}}
        @onDelete={{onDelete}}
        @onDragChange={{onDragChange}}
      />
    </template>,
  );
  if (tool) await click(`[aria-label="${tool}"]`);
  return state;
}

/**
 * As `setupState`, for tests that never pass other paths.
 *
 * @param given - the paths
 * @param tool - the tool's label
 */
async function setup(
  given: readonly Path[] = [],
  tool?: 'Select' | 'Direct selection' | 'Pan' | 'Marker' | 'Eraser',
): Promise<void> {
  await setupState(given, tool);
}

// The platform's shortcut modifier, and the other platforms'.
const MOD = IS_APPLE ? { metaKey: true } : { ctrlKey: true };
const NOT_MOD = IS_APPLE ? { ctrlKey: true } : { metaKey: true };

/**
 * Presses a key with modifiers, and resolves to whether the keydown was
 * default-prevented, as seen once it has bubbled all the way up.
 *
 * @param key - the key, as `KeyboardEvent.key` has it
 * @param modifiers - the modifiers held
 * @param target - where it's pressed
 * @returns whether it was default-prevented
 */
async function pressShortcut(
  key: string,
  modifiers: Partial<KeyboardEventInit>,
  target: Element | Document = document.body,
): Promise<boolean> {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  target.dispatchEvent(event);
  await settled();
  return event.defaultPrevented;
}

/**
 * Undoes with the platform's shortcut.
 *
 * @returns whether it was default-prevented
 */
const undoKey = () => pressShortcut('z', MOD);

/**
 * Redoes with the platform's shortcut.
 *
 * @returns whether it was default-prevented
 */
const redoKey = () => pressShortcut('Z', { ...MOD, shiftKey: true });

/**
 * Lets everything settle, then asserts the editor reported no edit.
 *
 * @param assert - QUnit's
 * @param message - what it shows
 */
async function settledWithNoEdits(
  assert: Assert,
  message?: string,
): Promise<void> {
  await settled();
  assert.deepEqual(edits, [], message);
}

module('Integration | Component | whiteboard-editor', function (hooks) {
  setupRenderingTest(hooks);

  hooks.beforeEach(function () {
    edits = [];
    drags = [];
  });

  test('it draws the given paths in order, with nothing selected', async function (assert) {
    await setup(THREE_PATHS);

    assert.dom(DRAWING).hasAttribute('viewBox', '0 0 1600 900');
    assert.dom(OVERLAY).hasAttribute('viewBox', '0 0 1600 900');
    assert.deepEqual(
      paths().map((element) =>
        Object.fromEntries(
          [...element.attributes].map(({ name, value }) => [name, value]),
        ),
      ),
      THREE_PATHS.map(({ id, d, strokeColor, strokeWidth }) => ({
        'data-id': id,
        d,
        class: strokeColor,
        stroke: 'currentColor',
        'stroke-width': String(strokeWidth),
        fill: 'none',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      })),
    );
    assert.strictEqual(path(0).namespaceURI, 'http://www.w3.org/2000/svg');
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.deepEqual(edits, []);
  });

  test('the overlay lines up with the drawing', async function (assert) {
    await setup(TWO_PATHS);
    const overlay = find(OVERLAY) as SVGSVGElement;

    assert.strictEqual(
      String(DOMMatrix.fromMatrix(overlay.getScreenCTM() ?? undefined)),
      String(DOMMatrix.fromMatrix(drawing().getScreenCTM() ?? undefined)),
    );
    assert.strictEqual(Math.round(pxPerUnit() * 1000), 500, 'as tests assume');
  });

  test('shrunk to nothing, then shown again, it measures itself afresh', async function (assert) {
    await setup();
    /**
     * Waits for the next frame, and so for the canvas's resize to be seen.
     *
     * @returns once it's come
     */
    const nextFrame = () =>
      new Promise((resolve) => requestAnimationFrame(resolve));
    const container = present(canvas().parentElement, 'the container');

    // Resized, so it measures, while scaled to nothing on screen.
    container.style.transform = 'scale(0)';
    container.style.width = '50%';
    await nextFrame();
    await nextFrame();
    container.style.transform = '';
    container.style.width = '';
    await nextFrame();
    await nextFrame();
    await drag(...lShape());

    assert.dom(path(0)).hasAttribute('d', 'M100 100L300 100L300 300');
  });

  test('it draws other paths it is passed, dropping the selection', async function (assert) {
    const state = await setupState(TWO_PATHS, 'Select');
    await drag(path(0), [150, 100]);

    state.paths = drawingOf('M0 0L5 5');
    await settled();

    assert.deepEqual(
      paths().map((element) => element.getAttribute('d')),
      ['M0 0L5 5'],
    );
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.deepEqual(edits, []);
  });

  test('other paths passed mid-stroke drop it', async function (assert) {
    const state = await setupState();
    const p = await press([100, 100]);
    await p.move(200, 200);

    state.paths = drawingOf('M0 0L5 5');
    await settled();
    await p.move(300, 200);
    await p.up();

    assert.strictEqual(paths().length, 1);
    assert.deepEqual(edits, []);
  });

  test('the marker draws a smoothed stroke and reports it once', async function (assert) {
    await setup();

    await drag(...lShape());

    assert.strictEqual(paths().length, 1);
    assert.dom(path(0)).hasAttribute('stroke', 'currentColor');
    assert.dom(path(0)).hasAttribute('fill', 'none');
    assert.dom(path(0)).hasAttribute('stroke-width', '4');
    assert.dom(path(0)).hasAttribute('stroke-linecap', 'round');
    assert.dom(path(0)).hasAttribute('stroke-linejoin', 'round');
    assert.dom(path(0)).hasClass('text-foreground');
    assert.dom(path(0)).hasAttribute('d', 'M100 100L300 100L300 300');
    const id = path(0).dataset['id'] ?? '';
    assert.true(UUID.test(id), id);
    assert.deepEqual(edits, [
      [
        'create',
        {
          id,
          strokeColor: 'text-foreground',
          strokeWidth: 4,
          d: 'M100 100L300 100L300 300',
        },
      ],
    ]);
  });

  test('a curved stroke is smoothed to 6px on screen, whatever the scale', async function (assert) {
    await setup();
    const wave: [number, number][] = Array.from({ length: 121 }, (_, i) => [
      100 + i * 4,
      300 + 60 * Math.sin(i / 10) + (((i * 7) % 5) - 2),
    ]);

    await drag(...wave);

    // Mapped to the screen and back, as the editor sees it.
    const screen = DOMMatrix.fromMatrix(drawing().getScreenCTM() ?? undefined);
    const points = wave.map(([x, y]) => {
      const { clientX, clientY } = client(drawing(), x, y);
      const at = new DOMPoint(clientX, clientY).matrixTransform(
        screen.inverse(),
      );
      return { x: at.x, y: at.y };
    });
    const expected = formatPath(smoothPath(points, 6 / 0.5, 1 / 0.5));
    assert.dom(path(0)).hasAttribute('d', expected);
    assert.true(/^M\S+ [^L]+$/.test(expected), 'all curves');
    assert.true(expected.split('C').length - 1 < 8, 'and few');
  });

  test('a stroke shows as drawn until it ends', async function (assert) {
    await setup();

    const p = await press([10, 20]);
    assert.dom(`${DRAWING} path`).hasAttribute('d', 'M10 20L10 20');

    await p.move(30, 20);
    assert.dom(`${DRAWING} path`).hasAttribute('d', 'M10 20L10 20L30 20');
    assert.deepEqual(edits, [], 'nothing is reported mid-stroke');

    await p.up();
    assert.dom(`${DRAWING} path`).hasAttribute('d', 'M10 20L30 20');
    assert.strictEqual(edits.length, 1);
  });

  test('a cancelled stroke is kept', async function (assert) {
    await setup();

    const p = await press([10, 20]);
    await p.move(30, 20);
    await p.cancel();

    assert.dom(`${DRAWING} path`).hasAttribute('d', 'M10 20L30 20');
    assert.strictEqual(edits.length, 1);
  });

  test('a stroke that never moves is a dot', async function (assert) {
    await setup();

    await drag([50, 60]);

    assert.dom(`${DRAWING} path`).hasAttribute('d', 'M50 60L50 60');
    assert.strictEqual(edits.length, 1);
  });

  test('strokes in quick succession are each reported at once', async function (assert) {
    await setup();

    dragNow(...lShape());
    assert.strictEqual(edits.length, 1);
    dragNow([500, 100], [600, 200]);
    assert.strictEqual(edits.length, 2);
    assert.strictEqual(new Set(paths().map((p) => p.dataset['id'])).size, 2);

    await settled();
    assert.strictEqual(edits.length, 2, 'nothing more is reported later');
  });

  test('a secondary button or a second pointer draws nothing', async function (assert) {
    await setup();

    await triggerEvent(drawing(), 'pointerdown', {
      ...pointer(client(drawing(), 10, 10)),
      button: 2,
    });
    assert.strictEqual(paths().length, 0);

    const p = await press([10, 10]);
    await triggerEvent(drawing(), 'pointerdown', {
      ...pointer(client(drawing(), 50, 50)),
      pointerId: 2,
      isPrimary: false,
    });
    await p.up();
    assert.strictEqual(paths().length, 1);
    assert.strictEqual(edits.length, 1);
  });

  test('it reports each drag, ending once its edits are reported', async function (assert) {
    await setup();

    const p = await press([10, 20]);
    assert.deepEqual(drags, [[true, 0]]);
    await p.up();
    assert.deepEqual(drags, [
      [true, 0],
      [false, 1],
    ]);
  });

  test('every edit’s data matches the grammar the API takes', async function (assert) {
    await setup([], 'Marker');
    await drag([10.123, 20.987]);
    await drag([-60, -40], [-3.333, 5.777], [40.1, -7.999]);
    const scribble: [number, number][] = Array.from({ length: 90 }, (_, i) => [
      400 + 200 * Math.sin(i / 3) + i,
      300 + 150 * Math.cos(i / 5),
    ]);
    await drag(...scribble);
    await drag(...lShape());

    await click('[aria-label="Select"]');
    // Every path, then moved by its first; a turn; and a mirroring scale.
    await drag([-300, -100], [1500, 800]);
    assert.strictEqual(outlined().length, 4);
    await drag(path(3), [200, 100], [-200.7, 55.3]);
    const turn = present(boxHandles()[1], 'the top right handle');
    await drag([turn.x + 30, turn.y - 30], [turn.x + 90, turn.y + 400]);
    const corner = present(boxHandles()[2], 'the bottom right handle');
    await drag([corner.x, corner.y], [corner.x - 2000, corner.y - 900, SHIFT]);

    const written = edits.map((edit) => {
      if (edit[0] === 'create') return edit[1].d;
      return edit[0] === 'update' ? edit[2].d : undefined;
    });
    assert.strictEqual(written.length, 16, 'four of each');
    for (const d of written) assert.true(D.test(d ?? ''), d);
  });

  test('stored data not written as the editor writes it is left until it moves', async function (assert) {
    // A square, drawn back to its start before it closes.
    const d = 'M100.50 100L200 100L200 200L100.50 100Z';
    await setup(drawingOf(d), 'Select');

    await drag(path(0), [150, 100]);
    assert.dom(path(0)).hasAttribute('d', d);
    await drag(path(0), [150, 100], [180, 130], [150, 100]);
    assert.deepEqual(edits, [], 'a move back to the start');

    await drag(path(0), [150, 100], [160, 110]);
    assert.deepEqual(edits, [
      ['update', 'p0', { d: 'M110.5 110L210 110L210 210Z' }],
    ]);
  });

  test('the toolbar is labelled, and its icons are hidden', async function (assert) {
    await setup();

    assert.dom('[role="toolbar"]').hasAria('label', 'Drawing tools');
    assert.deepEqual(
      findAll('[role="toolbar"] [aria-label]').map((control) => [
        control.getAttribute('aria-label'),
        control.getAttribute('title'),
      ]),
      [
        ['Select', 'Select (V)'],
        ['Direct selection', 'Direct selection (A)'],
        ['Pan', 'Pan (H)'],
        ['Marker', 'Marker (M)'],
        ['Eraser', 'Eraser (E)'],
        ...['Color', 'Size', 'Delete selected paths', 'Undo', 'Redo'].map(
          (label) => [label, label],
        ),
      ],
      'the tools’ tooltips show their keys',
    );
    for (const icon of findAll('[role="toolbar"] svg')) {
      assert.dom(icon).hasAria('hidden', 'true');
    }
    assert.deepEqual(
      findAll('[aria-label="Color"] option').map((option) => [
        (option as HTMLOptionElement).value,
        option.textContent.trim(),
      ]),
      COLORS.map(({ stroke, label }) => [stroke, label]),
    );
    assert.deepEqual(
      findAll('[aria-label="Size"] option').map((option) => [
        Number((option as HTMLOptionElement).value),
        option.textContent.trim(),
      ]),
      SIZES.map(({ width, label }) => [width, label]),
    );
  });

  /**
   * @returns the toolbar's groups, each with its controls, as laid out
   */
  function toolbarGroups(): { group: Element; controls: DOMRect[] }[] {
    const row = present(find('[role="toolbar"]')?.firstElementChild, 'a row');
    return [...row.children].map((group) => ({
      group,
      controls: [
        ...group.querySelectorAll(':scope > button, :scope > select'),
      ].map((control) => control.getBoundingClientRect()),
    }));
  }

  test('the toolbar fits on one line on a wide screen', async function (assert) {
    await setup();

    const groups = toolbarGroups();
    assert.strictEqual(groups.length, 5);
    assert.strictEqual(
      new Set(groups.map(({ group }) => group.getBoundingClientRect().top))
        .size,
      1,
      'its groups share a line',
    );
  });

  test('the toolbar wraps to two lines on a phone, each flush and without a leading divider', async function (assert) {
    const paths: readonly Path[] = [];
    // An iPhone 15's width.
    const size = 'width: 393px; height: 800px';
    await render(
      <template>
        <WhiteboardEditor
          style={{size}}
          @paths={{paths}}
          @onCreate={{onCreate}}
          @onUpdate={{onUpdate}}
          @onDelete={{onDelete}}
          @onDragChange={{onDragChange}}
        />
      </template>,
    );
    const toolbar = find('[role="toolbar"]') as HTMLElement;
    const box = toolbar.getBoundingClientRect();
    // The test container scales what it renders.
    const scale = box.width / toolbar.offsetWidth;
    const padding = parseFloat(getComputedStyle(toolbar).paddingLeft) * scale;
    const groups = toolbarGroups();

    for (const rect of groups.flatMap(({ controls }) => controls)) {
      assert.true(
        rect.left >= box.left + padding - 0.01,
        'every control is within the toolbar, on the left',
      );
      assert.true(rect.right <= box.right - padding + 0.01, 'and on the right');
    }
    const tops = groups.map(({ group }) => group.getBoundingClientRect().top);
    assert.strictEqual(new Set(tops).size, 2, 'it wraps to two lines');

    const starts = groups.filter((_, i) => i === 0 || tops[i] !== tops[i - 1]);
    for (const { group, controls } of starts) {
      const border =
        parseFloat(getComputedStyle(group).borderInlineStartWidth) * scale;
      assert.true(
        group.getBoundingClientRect().left + border <= box.left + 0.01,
        'the line hides its leading divider',
      );
      assert.strictEqual(
        Math.round((controls[0]?.left ?? NaN) * 100),
        Math.round((box.left + padding) * 100),
        'the line starts at the toolbar’s padding',
      );
    }
    assert.strictEqual(
      Math.round((groups.at(-1)?.controls[0]?.right ?? NaN) * 100),
      Math.round((box.right - padding) * 100),
      'the export button ends at the toolbar’s padding',
    );
  });

  test('the tool buttons choose the tool and cursor', async function (assert) {
    await setup();

    assert.dom('[aria-label="Marker"]').hasAria('pressed', 'true');
    assert.dom('[aria-label="Select"]').hasAria('pressed', 'false');
    assert.dom(canvas()).hasClass('cursor-crosshair');

    await click('[aria-label="Select"]');
    assert.dom('[aria-label="Select"]').hasAria('pressed', 'true');
    assert.dom('[aria-label="Marker"]').hasAria('pressed', 'false');
    assert.dom(canvas()).hasClass('cursor-default');

    await click('[aria-label="Pan"]');
    assert.dom('[aria-label="Pan"]').hasAria('pressed', 'true');
    assert.dom('[aria-label="Select"]').hasAria('pressed', 'false');
    assert.dom(canvas()).hasClass('cursor-grab');

    const p = await press([10, 10]);
    assert.dom(canvas()).hasClass('cursor-grabbing');
    assert.dom(canvas()).doesNotHaveClass('cursor-grab');
    await p.up();
    assert.dom(canvas()).hasClass('cursor-grab');

    await click('[aria-label="Marker"]');
    assert.dom(canvas()).hasClass('cursor-crosshair');
  });

  test('the color and size selects style the next stroke', async function (assert) {
    await setup();

    await select('[aria-label="Color"]', 'text-danger-500');
    await select('[aria-label="Size"]', '16');

    assert
      .dom('[aria-label="Color"] selectedcontent .bg-danger-500')
      .exists('the select shows the chosen swatch');
    assert
      .dom('[aria-label="Size"] selectedcontent .rounded-full.size-6')
      .exists('the select shows the chosen dot');
    assert.deepEqual(edits, [], 'with nothing selected, nothing is edited');

    await drag([10, 10], [50, 50]);

    assert.dom(`${DRAWING} path`).hasAttribute('class', 'text-danger-500');
    assert.dom(`${DRAWING} path`).hasAttribute('stroke-width', '16');
    assert.deepEqual(
      edits.map(([, created]) => ({ ...(created as Path), id: '' })),
      [
        {
          id: '',
          strokeColor: 'text-danger-500',
          strokeWidth: 16,
          d: 'M10 10L50 50',
        },
      ],
    );
  });

  test('each color is drawn in its own color', async function (assert) {
    await setup();

    for (const [index, color] of COLORS.entries()) {
      await select('[aria-label="Color"]', color.stroke);
      await drag([10, 10 + index * 20], [100, 10 + index * 20]);
    }

    assert.deepEqual(
      paths().map((element) => element.getAttribute('class')),
      COLORS.map((color) => color.stroke),
    );
    const computed = new Set(
      paths().map((element) => getComputedStyle(element).stroke),
    );
    assert.strictEqual(computed.size, COLORS.length);
  });

  test('restyling selected paths sends nothing for those that already match', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([50, 50], [250, 350]);
    assert.strictEqual(outlined().length, 3);

    await select('[aria-label="Color"]', 'text-danger-500');
    await select('[aria-label="Size"]', '2');

    assert.deepEqual(edits, [
      ['update', 'p2', { strokeColor: 'text-danger-500' }],
      ['update', 'p0', { strokeWidth: 2 }],
    ]);
  });

  test('restyling a selection also styles the next stroke', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await select('[aria-label="Color"]', 'text-primary-500');
    await select('[aria-label="Size"]', '2');
    await click('[aria-label="Marker"]');
    await drag([500, 500], [600, 600]);

    assert.dom(path(2)).hasAttribute('class', 'text-primary-500');
    assert.dom(path(2)).hasAttribute('stroke-width', '2');
  });

  test('selecting a path shows its color and size in the selects', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [150, 100]);

    assert.dom('[aria-label="Color"]').hasValue('text-success-500');
    assert.dom('[aria-label="Size"]').hasValue('8');

    await drag(path(1), [150, 300]);
    assert.dom('[aria-label="Color"]').hasValue('text-foreground');
    assert.dom('[aria-label="Size"]').hasValue('4');
    assert.deepEqual(edits, [], 'selecting reports no edit');
  });

  test('choosing a tool mid-drag keeps what the drag showed, and ends it', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    const p = await press(path(0), [150, 100]);
    await p.move(160, 110);
    await click('[aria-label="Marker"]');

    assert.deepEqual(edits, [['update', 'p0', { d: 'M110 110L210 110' }]]);
    await p.move(300, 300);
    await p.up();
    assert.dom(path(0)).hasAttribute('d', 'M110 110L210 110');
    assert.strictEqual(edits.length, 1);
  });

  test('deleting mid-drag deletes for good', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    const p = await press(path(0), [150, 100]);
    await p.move(160, 110);
    await pressKey(canvas(), 'Delete');
    await p.move(300, 300);
    await p.up();

    assert.deepEqual(edits, [
      ['update', 'p0', { d: 'M110 110L210 110' }],
      ['delete', 'p0'],
    ]);
    assert.strictEqual(paths().length, 1);
    assert.dom(`${OVERLAY} g`).doesNotExist();
  });

  test('the selects show their defaults from the first render', async function (assert) {
    await setup();

    assert.dom('[aria-label="Color"]').hasValue('text-foreground');
    assert
      .dom('[aria-label="Color"] option:checked')
      .hasValue('text-foreground');
    assert
      .dom('[aria-label="Color"] selectedcontent .bg-foreground')
      .exists('the color select shows the default swatch');
    assert.dom('[aria-label="Size"]').hasValue('4');
    assert.dom('[aria-label="Size"] option:checked').hasValue('4');
    assert
      .dom('[aria-label="Size"] selectedcontent .size-3')
      .exists('the size select shows the Medium dot');
  });

  test('the tool, color and size are kept for the next editor', async function (assert) {
    await setup([], 'Eraser');
    await select('[aria-label="Color"]', 'text-danger-500');
    await select('[aria-label="Size"]', '16');
    await clearRender();

    await setup();
    assert.dom('[aria-label="Eraser"]').hasAria('pressed', 'true');
    assert.dom('[aria-label="Marker"]').hasAria('pressed', 'false');
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert
      .dom('[aria-label="Color"] selectedcontent .bg-danger-500')
      .exists('the color select shows the kept swatch');
    assert.dom('[aria-label="Size"]').hasValue('16');

    await click('[aria-label="Marker"]');
    await drag([10, 10]);
    assert.strictEqual(path(0).getAttribute('class'), 'text-danger-500');
    assert.strictEqual(path(0).getAttribute('stroke-width'), '16');
  });

  test('without a board slug, the view is not kept', async function (assert) {
    await setup([], 'Pan');
    await drag([600, 350], [800, 450]);
    assert.dom(DRAWING).hasAttribute('viewBox', '-200 -100 1600 900');
    await clearRender();

    await setup();
    assert.dom(DRAWING).hasAttribute('viewBox', '0 0 1600 900');
  });

  test('what selecting a path shows in the toolbar is kept too', async function (assert) {
    await setup(TWO_PATHS);
    await pressShortcut('a', MOD);
    const kept = ['Color', 'Size'].map(
      (label) => (find(`[aria-label="${label}"]`) as HTMLSelectElement).value,
    );
    await clearRender();

    await setup();
    assert.dom('[aria-label="Select"]').hasAria('pressed', 'true');
    assert.deepEqual(
      ['Color', 'Size'].map(
        (label) => (find(`[aria-label="${label}"]`) as HTMLSelectElement).value,
      ),
      kept,
    );
  });

  test("the selects show a selected path's style", async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);

    assert
      .dom('[aria-label="Color"] selectedcontent .bg-danger-500')
      .exists("the color select shows the path's swatch");
    assert
      .dom('[aria-label="Color"] selectedcontent .bg-foreground')
      .doesNotExist();
    assert
      .dom('[aria-label="Size"] selectedcontent .size-4\\.5')
      .exists("the size select shows the path's dot");
    assert.dom('[aria-label="Size"] selectedcontent .size-3').doesNotExist();
  });

  test('the delete button is disabled until a path is selected', async function (assert) {
    await setup();

    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    assert.strictEqual(findAll('[role="toolbar"] select').length, 2);
  });

  test('clicking a path with the select tool outlines it and its joints', async function (assert) {
    const d = 'M100 100L150 100L150 150C160 150 170 160 170 170L180 180Z';
    await setup(drawingOf(d));

    await click('[aria-label="Select"]');
    assert.dom(OUTLINE).doesNotExist('nothing is selected yet');
    await drag(path(0), [100, 100]);

    assert.dom(OUTLINE).hasAttribute('d', d);
    assert.dom(OUTLINE).hasAttribute('vector-effect', 'non-scaling-stroke');
    assert.dom(`${OVERLAY} g`).hasClass('stroke-primary-500');
    assert.deepEqual(
      findAll(JOINT).map((joint) => joint.getAttribute('d')),
      ['M100 100h0', 'M150 100h0', 'M150 150h0', 'M170 170h0', 'M180 180h0'],
    );
    assert.strictEqual(path(0).getAttribute('d'), d, 'the path is unchanged');
    assert.deepEqual(edits, [], 'selecting reports no edit');
  });

  test('a blue path is outlined in white, as it shares the overlay color', async function (assert) {
    await setup(
      drawingOf({ d: 'M100 100L200 100', strokeColor: 'text-primary-500' }),
      'Select',
    );
    await drag(path(0), [150, 100]);

    assert.dom(`${OVERLAY} g`).hasClass('stroke-white');
    assert.dom(`${OVERLAY} g`).doesNotHaveClass('stroke-primary-500');

    await select('[aria-label="Color"]', 'text-danger-500');
    assert
      .dom(`${OVERLAY} g`)
      .hasClass('stroke-primary-500', 'recoloring it follows');
    assert.dom(`${OVERLAY} g`).doesNotHaveClass('stroke-white');

    await undoKey();
    assert.dom(path(0)).hasClass('text-primary-500');
    assert.dom(`${OVERLAY} g`).hasClass('stroke-white', 'and so does undo');
  });

  test('dragging a path with the select tool moves it', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [150, 100], [160, 120], [180, 140]);

    assert.dom(path(0)).hasAttribute('d', 'M130 140L230 140');
    assert.dom(path(0)).doesNotHaveAttribute('transform');
    assert.dom(path(1)).hasAttribute('d', 'M100 300L200 300');
    assert.dom(OUTLINE).hasAttribute('d', 'M130 140L230 140');
    assert.deepEqual(
      findAll(JOINT).map((joint) => joint.getAttribute('d')),
      ['M130 140h0', 'M230 140h0'],
    );
    assert.deepEqual(edits, [['update', 'p0', { d: 'M130 140L230 140' }]]);
  });

  test('clicking empty canvas deselects, and another path selects it', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    assert.dom(OUTLINE).hasAttribute('d', 'M100 100L200 100');

    await drag(path(1), [150, 300]);
    assert.dom(OUTLINE).exists({ count: 1 });
    assert.dom(OUTLINE).hasAttribute('d', 'M100 300L200 300');

    await drag([600, 200]);
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    assert.deepEqual(edits, []);
  });

  test('the color and size selects restyle the selected path', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await select('[aria-label="Color"]', 'text-danger-500');

    assert.dom(path(0)).hasClass('text-danger-500');
    assert.dom(path(0)).doesNotHaveClass('text-success-500');
    assert.dom(path(0)).hasAttribute('stroke', 'currentColor');
    assert.deepEqual(edits, [
      ['update', 'p0', { strokeColor: 'text-danger-500' }],
    ]);

    await select('[aria-label="Size"]', '16');

    assert.dom(path(0)).hasAttribute('stroke-width', '16');
    assert.dom(path(1)).hasAttribute('stroke-width', '4');
    assert.dom(path(1)).hasClass('text-foreground');
    assert.deepEqual(edits.slice(1), [['update', 'p0', { strokeWidth: 16 }]]);
  });

  test('the delete button deletes the selected path', async function (assert) {
    await setup(TWO_PATHS);

    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    await click('[aria-label="Select"]');
    await drag(path(1), [150, 300]);
    assert.dom('[aria-label="Delete selected paths"]').isEnabled();

    const kept = path(0);
    await click('[aria-label="Delete selected paths"]');

    assert.deepEqual(paths(), [kept]);
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    assert.deepEqual(edits, [['delete', 'p1']]);
  });

  test('choosing another tool drops the selection', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await click('[aria-label="Select"]');
    assert.dom(OUTLINE).exists('choosing the select tool again keeps it');

    await click('[aria-label="Marker"]');
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();

    await click('[aria-label="Select"]');
    await drag(path(0), [150, 100]);
    await click('[aria-label="Pan"]');
    assert.dom(`${OVERLAY} g`).doesNotExist('nor does the pan tool keep it');
    assert.deepEqual(edits, []);
  });

  test('a move that ends where it started is not an edit', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [150, 100], [150, 100]);
    assert.deepEqual(edits, [], 'a move that goes nowhere');

    await drag(path(0), [150, 100], [200, 150], [150, 100]);
    assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
    assert.deepEqual(edits, [], 'a move back to the start');
  });

  test('dragging empty canvas with the select tool draws a marquee', async function (assert) {
    await setup(THREE_PATHS, 'Select');

    const p = await press([300, 50]);
    assert.dom(MARQUEE).doesNotExist('a press alone draws no marquee');

    await p.move(500, 150);
    const rect = present(find(MARQUEE_RECT), 'the marquee outline');
    assert.deepEqual(
      ['x', 'y', 'width', 'height'].map((name) => rounded(rect, name)),
      [300, 50, 200, 100],
    );
    assert.dom(rect).hasAttribute('fill', 'none');
    assert.dom(MARQUEE).hasClass('stroke-primary-500');
    assert.dom(rect).hasAttribute('stroke-dasharray');
    assert.dom(rect).hasAttribute('stroke-width', '1');
    assert.dom(rect).hasAttribute('vector-effect', 'non-scaling-stroke');
    assert.deepEqual(
      findAll(MARQUEE_CORNER).map((corner) => corner.getAttribute('d')),
      ['M300 50h0', 'M500 50h0', 'M500 150h0', 'M300 150h0'],
    );
    assert.dom(MARQUEE_CORNER).hasAttribute('stroke-linecap', 'square');
    assert.dom(OUTLINE).doesNotExist('it touches no path');

    await p.up();
    assert.dom(MARQUEE).doesNotExist();
    await settledWithNoEdits(assert, 'a marquee reports no edit');
  });

  test('a marquee selects the paths it touches as it grows', async function (assert) {
    await setup(THREE_PATHS, 'Select');

    const p = await press([50, 50]);
    await p.move(250, 90);
    assert.deepEqual(outlined(), [], 'short of the first path');

    await p.move(250, 150);
    assert.deepEqual(outlined(), ['M100 100L200 100']);

    await p.move(150, 250);
    assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 200L200 200']);
    assert.strictEqual(findAll(JOINT).length, 4, 'two joints each');

    await p.move(150, 150);
    assert.deepEqual(outlined(), ['M100 100L200 100'], 'and as it shrinks');

    await p.move(150, 250);
    await p.up();
    assert.deepEqual(
      outlined(),
      ['M100 100L200 100', 'M100 200L200 200'],
      'the selection stays once it ends',
    );
    assert.dom('[aria-label="Delete selected paths"]').isEnabled();
    await settledWithNoEdits(assert);
  });

  test('a marquee works dragged up and to the left', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([250, 250], [180, 150]);

    assert.deepEqual(outlined(), ['M100 200L200 200']);
    assert.deepEqual(edits, []);
  });

  test('a marquee selects a curve by its stroke, not its bounds', async function (assert) {
    // A semicircle over (250, 300), radius 150, bulging up to y = 150.
    await setup(
      drawingOf(
        'M100 300C100 217.16 167.16 150 250 150C332.84 150 400 217.16 400 300',
      ),
      'Select',
    );
    await drag([200, 250], [300, 290]);
    assert.deepEqual(outlined(), [], 'inside its curve, within its bounds');

    await drag([240, 140], [260, 160]);
    assert.strictEqual(outlined().length, 1, 'across its stroke');
  });

  test('a marquee selects a dot', async function (assert) {
    await setup(drawingOf('M150 150L150 150'), 'Select');
    await drag([140, 140], [160, 160]);

    assert.deepEqual(outlined(), ['M150 150L150 150']);
  });

  test('clicking empty canvas drops a selection of several paths', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([50, 50], [250, 250]);
    assert.strictEqual(outlined().length, 2);

    await drag([600, 380]);
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
  });

  test('clicking an unselected path selects only it', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([50, 50], [250, 250]);
    await drag(path(2), [150, 300]);

    assert.deepEqual(outlined(), ['M100 300L200 300']);
    assert.dom('[aria-label="Color"]').hasValue('text-success-500');
  });

  test('dragging one of several selected paths moves them all', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([50, 50], [250, 250]);
    await drag(path(1), [150, 200]);
    assert.strictEqual(outlined().length, 2, 'clicking one keeps them all');
    assert.deepEqual(edits, []);

    await drag(path(1), [150, 200], [160, 210], [170, 230]);

    assert.dom(path(0)).hasAttribute('d', 'M120 130L220 130');
    assert.dom(path(1)).hasAttribute('d', 'M120 230L220 230');
    assert.dom(path(2)).hasAttribute('d', 'M100 300L200 300');
    assert.deepEqual(outlined(), ['M120 130L220 130', 'M120 230L220 230']);
    assert.deepEqual(edits, [
      ['update', 'p0', { d: 'M120 130L220 130' }],
      ['update', 'p1', { d: 'M120 230L220 230' }],
    ]);
  });

  test('the color and size selects restyle every selected path', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([50, 150], [250, 350]);
    await select('[aria-label="Color"]', 'text-primary-500');

    assert.dom(path(0)).hasClass('text-danger-500');
    assert.dom(path(1)).hasClass('text-primary-500');
    assert.dom(path(1)).doesNotHaveClass('text-danger-500');
    assert.dom(path(2)).hasClass('text-primary-500');
    assert.dom(path(2)).doesNotHaveClass('text-success-500');
    assert.dom(path(2)).hasAttribute('stroke', 'currentColor');
    assert.deepEqual(edits, [
      ['update', 'p1', { strokeColor: 'text-primary-500' }],
      ['update', 'p2', { strokeColor: 'text-primary-500' }],
    ]);

    await select('[aria-label="Size"]', '16');

    assert.dom(path(0)).hasAttribute('stroke-width', '8');
    assert.dom(path(1)).hasAttribute('stroke-width', '16');
    assert.dom(path(2)).hasAttribute('stroke-width', '16');
    assert.deepEqual(edits.slice(2), [
      ['update', 'p1', { strokeWidth: 16 }],
      ['update', 'p2', { strokeWidth: 16 }],
    ]);
  });

  test('after a marquee, the selects show a style the paths share', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    // The bottom two: mixed colors, both fine.
    await drag([50, 150], [250, 350]);
    assert.dom('[aria-label="Color"]').hasValue('text-foreground');
    assert.dom('[aria-label="Size"]').hasValue('2');

    // The top two: both red, mixed sizes.
    await drag([50, 50], [250, 250]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('2');

    // Nothing.
    await drag([500, 50], [600, 350]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('2');
    assert.deepEqual(edits, []);
  });

  test('the delete button deletes every selected path', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([50, 150], [250, 350]);
    const kept = path(0);
    await click('[aria-label="Delete selected paths"]');

    assert.deepEqual(paths(), [kept]);
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    assert.deepEqual(edits, [
      ['delete', 'p1'],
      ['delete', 'p2'],
    ]);
  });

  test('the canvas is a focusable, labelled application', async function (assert) {
    await setup();

    assert.dom(canvas()).hasAttribute('tabindex', '0');
    assert.dom(canvas()).hasAttribute('role', 'application');
    assert.dom(canvas()).hasAttribute('aria-label', 'Drawing canvas');
  });

  test('pressing on a path with the select tool focuses the canvas', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    assert.dom(canvas()).isNotFocused();
    await drag(path(1), [150, 300]);

    assert.dom(canvas()).isFocused();
  });

  for (const key of ['Delete', 'Backspace']) {
    test(`${key} deletes every selected path`, async function (assert) {
      await setup(THREE_PATHS, 'Select');
      await drag([50, 150], [250, 350]);
      assert.strictEqual(outlined().length, 2);
      assert.dom(canvas()).isFocused();
      const kept = path(0);

      const prevented = await pressKey(canvas(), key);

      assert.true(prevented, 'the key is default-prevented');
      assert.deepEqual(paths(), [kept]);
      assert.dom(`${OVERLAY} g`).doesNotExist();
      assert.dom('[aria-label="Delete selected paths"]').isDisabled();
      assert.deepEqual(edits, [
        ['delete', 'p1'],
        ['delete', 'p2'],
      ]);
    });
  }

  test('Delete with nothing selected does nothing', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    const prevented = await pressKey(canvas(), 'Delete');
    await settled();

    assert.false(prevented, 'the key is not default-prevented');
    assert.strictEqual(paths().length, 3);
    assert.deepEqual(edits, []);
  });

  test("Delete and Backspace in the toolbar's controls do not delete paths", async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await triggerKeyEvent('[aria-label="Size"]', 'keydown', 'Delete');
    await triggerKeyEvent('[aria-label="Color"]', 'keydown', 'Backspace');
    await triggerKeyEvent('[aria-label="Select"]', 'keydown', 'Delete');

    assert.strictEqual(paths().length, 3);
    assert.strictEqual(outlined().length, 1);
    assert.deepEqual(edits, []);
  });

  test('other keys on the canvas do nothing', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    assert.false(await pressKey(canvas(), 'Enter'));
    assert.false(await pressKey(canvas(), 'X'));
    await settled();

    assert.strictEqual(paths().length, 3);
    assert.strictEqual(outlined().length, 1);
    assert.deepEqual(edits, []);
  });

  test('choosing another tool drops a selection of several paths', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([50, 50], [250, 350]);
    assert.strictEqual(outlined().length, 3);

    await click('[aria-label="Marker"]');
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
  });

  test('other paths passed mid-marquee drop it', async function (assert) {
    const state = await setupState(THREE_PATHS, 'Select');
    const svg = drawing();

    const p = await press([50, 50]);
    await p.move(250, 150);
    assert.dom(MARQUEE).exists();

    state.paths = drawingOf('M0 0L5 5');
    await settled();
    assert.dom(`${OVERLAY} g`).doesNotExist();

    await triggerEvent(drawing(), 'pointerup', pointer(client(svg, 250, 150)));
    assert.dom(`${OVERLAY} g`).doesNotExist();
  });

  test('Shift-clicking another path adds it to the selection', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await drag(path(2), SHIFT, [150, 300]);

    assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);
    assert.dom('[aria-label="Delete selected paths"]').isEnabled();
    assert.deepEqual(edits, []);
  });

  test('a Shift-press is default-prevented, so it never extends a text selection', async function (assert) {
    await setup(THREE_PATHS);
    const presses: PointerEvent[] = [];
    drawing().addEventListener('pointerdown', (event) => presses.push(event));

    await click('[aria-label="Select"]');
    await drag(path(0), SHIFT, [150, 100]);
    await drag(SHIFT, [600, 380]);

    assert.deepEqual(
      presses.map((event) => [event.shiftKey, event.defaultPrevented]),
      [
        [true, true],
        [true, true],
      ],
      'on a path and on empty canvas',
    );
  });

  test('Shift-clicking a selected path takes it out, and its drag moves nothing', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag([50, 50], [250, 250]);
    assert.strictEqual(outlined().length, 2);

    await drag(path(0), SHIFT, [150, 100], [160, 120], [170, 130]);

    assert.deepEqual(outlined(), ['M100 200L200 200']);
    assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
    assert.dom(path(1)).hasAttribute('d', 'M100 200L200 200');
    assert.deepEqual(edits, []);
  });

  test('Shift-clicking the only selected path empties the selection', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await drag(path(0), SHIFT, [150, 100]);

    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    assert.deepEqual(edits, []);
  });

  test('Shift-dragging an unselected path moves it with the selection', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await drag(path(2), SHIFT, [150, 300], [160, 310], [170, 330]);

    assert.dom(path(0)).hasAttribute('d', 'M120 130L220 130');
    assert.dom(path(1)).hasAttribute('d', 'M100 200L200 200');
    assert.dom(path(2)).hasAttribute('d', 'M120 330L220 330');
    assert.deepEqual(outlined(), ['M120 130L220 130', 'M120 330L220 330']);
    assert.deepEqual(edits, [
      ['update', 'p0', { d: 'M120 130L220 130' }],
      ['update', 'p2', { d: 'M120 330L220 330' }],
    ]);
  });

  test('⌘ or Ctrl without Shift does not toggle', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await drag(path(2), MOD_NOT_SHIFT, [150, 300]);
    assert.deepEqual(outlined(), ['M100 300L200 300'], 'it selects only it');

    await drag(path(2), MOD_NOT_SHIFT, [150, 300]);
    assert.deepEqual(outlined(), ['M100 300L200 300'], 'it stays selected');
  });

  test('Shift-clicking empty canvas keeps the selection, unlike a plain click', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    canvas().blur();
    await drag(SHIFT, [600, 380]);
    assert.deepEqual(outlined(), ['M100 100L200 100']);
    assert.dom('[aria-label="Delete selected paths"]').isEnabled();
    assert.dom(canvas()).isFocused();

    await drag([600, 380]);
    assert.dom(`${OVERLAY} g`).doesNotExist();
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    assert.deepEqual(edits, []);
  });

  test('a Shift-marquee adds the paths it touches to the selection', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await drag(SHIFT, [50, 250], [250, 350]);

    assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);
    assert.strictEqual(findAll(JOINT).length, 4, 'two joints each');
    assert.dom('[aria-label="Delete selected paths"]').isEnabled();
    assert.deepEqual(edits, [], 'a Shift-marquee reports no edit');
  });

  test('a Shift-marquee over a selected path selects it once', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    // Far enough from the selected path's box not to turn it.
    await drag(SHIFT, [40, 40], [250, 250]);

    assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 200L200 200']);
    assert.strictEqual(findAll(JOINT).length, 4, 'two joints each');
  });

  test('a Shift-marquee that touches nothing keeps the selection', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await drag(path(2), SHIFT, [150, 300]);
    await drag(SHIFT, [500, 50], [600, 350]);

    assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);
    assert.deepEqual(edits, []);
  });

  test('a Shift-marquee adds what it touches as it goes, and keeps what was selected', async function (assert) {
    await setup(THREE_PATHS, 'Select');

    await drag(path(0), [150, 100]);
    const p = await press(SHIFT, [50, 250]);
    assert.deepEqual(outlined(), ['M100 100L200 100'], 'a press keeps it');

    await p.move(250, 350);
    assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);
    const rect = present(find(MARQUEE_RECT), 'the marquee outline');
    assert.deepEqual(
      ['x', 'y', 'width', 'height'].map((name) => rounded(rect, name)),
      [50, 250, 200, 100],
    );
    assert.dom(rect).hasAttribute('stroke-dasharray');
    assert.strictEqual(findAll(MARQUEE_CORNER).length, 4);

    await p.move(250, 260);
    assert.deepEqual(
      outlined(),
      ['M100 100L200 100'],
      'it drops what it no longer touches, but not what was selected',
    );

    await p.move(250, 350);
    await p.up();
    assert.dom(MARQUEE).doesNotExist();
    assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);
    await settledWithNoEdits(assert);
  });

  test('a plain marquee replaces a selection', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await drag(path(2), SHIFT, [150, 300]);
    // Far enough from the selected paths' box not to turn it.
    await drag([40, 150], [250, 250]);

    assert.deepEqual(outlined(), ['M100 200L200 200']);
  });

  test('a marquee with ⌘ or Ctrl but not Shift replaces a selection', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), [150, 100]);
    await drag(MOD_NOT_SHIFT, [50, 250], [250, 350]);
    assert.deepEqual(outlined(), ['M100 300L200 300'], 'it selects only it');

    await drag(MOD_NOT_SHIFT, [600, 380]);
    assert.dom(`${OVERLAY} g`).doesNotExist('a click deselects');
  });

  test('Delete deletes every path selected with a Shift-marquee', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    const kept = path(1);
    await drag(path(0), [150, 100]);
    await drag(SHIFT, [50, 250], [250, 350]);
    const prevented = await pressKey(canvas(), 'Delete');

    assert.true(prevented);
    assert.deepEqual(paths(), [kept]);
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    assert.deepEqual(edits, [
      ['delete', 'p0'],
      ['delete', 'p2'],
    ]);
  });

  test('a Shift-marquee shows the style the whole selection shares', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    // The top one: red, bold.
    await drag(path(0), [150, 100]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('8');

    // The middle one too: both red, mixed sizes, so the size stays, though
    // the middle one alone is fine.
    // Far enough from the selected path's box not to turn it.
    await drag(SHIFT, [40, 150], [250, 250]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('8');

    // Taking the top one out leaves the middle one: red, fine.
    await drag(path(0), SHIFT, [150, 100]);
    assert.dom('[aria-label="Size"]').hasValue('2');

    // The bottom one too: mixed colors, both fine, though the bottom one
    // alone is green.
    await drag(SHIFT, [40, 250], [250, 350]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('2');

    // Resizing restyles both.
    await select('[aria-label="Size"]', '16');
    assert.dom(path(0)).hasAttribute('stroke-width', '8');
    assert.dom(path(1)).hasAttribute('stroke-width', '16');
    assert.dom(path(2)).hasAttribute('stroke-width', '16');
    assert.deepEqual(edits, [
      ['update', 'p1', { strokeWidth: 16 }],
      ['update', 'p2', { strokeWidth: 16 }],
    ]);
  });

  test('Shift-clicking a path focuses the canvas, even to deselect it', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    await drag(path(0), SHIFT, [150, 100]);
    assert.dom(canvas()).isFocused();
    assert.deepEqual(outlined(), ['M100 100L200 100']);

    canvas().blur();
    await drag(path(0), SHIFT, [150, 100]);
    assert.dom(canvas()).isFocused();
    assert.dom(`${OVERLAY} g`).doesNotExist();
  });

  test('Delete deletes every path selected with Shift-clicks', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    const kept = path(1);
    await drag(path(0), [150, 100]);
    await drag(path(2), SHIFT, [150, 300]);
    const prevented = await pressKey(canvas(), 'Delete');

    assert.true(prevented);
    assert.deepEqual(paths(), [kept]);
    assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    assert.deepEqual(edits, [
      ['delete', 'p0'],
      ['delete', 'p2'],
    ]);
  });

  test('Shift-clicks show the style the whole selection shares', async function (assert) {
    await setup(THREE_PATHS, 'Select');
    // The middle one: red, fine.
    await drag(path(1), [150, 200]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('2');

    // The top one too: both red, mixed sizes, so the size stays.
    await drag(path(0), SHIFT, [150, 100]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('2');

    // Taking the middle one out leaves the top one: red, bold.
    await drag(path(1), SHIFT, [150, 200]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('8');

    // The bottom one too: mixed colors and sizes, so both stay.
    await drag(path(2), SHIFT, [150, 300]);
    assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
    assert.dom('[aria-label="Size"]').hasValue('8');

    // Taking the top one out leaves the bottom one: green, fine.
    await drag(path(0), SHIFT, [150, 100]);
    assert.dom('[aria-label="Color"]').hasValue('text-success-500');
    assert.dom('[aria-label="Size"]').hasValue('2');

    // Recoloring restyles just what's still selected.
    await select('[aria-label="Color"]', 'text-primary-500');
    assert.dom(path(0)).hasClass('text-danger-500');
    assert.dom(path(1)).hasClass('text-danger-500');
    assert.dom(path(2)).hasClass('text-primary-500');
    assert.strictEqual(edits.length, 1);
  });

  test('a jittery click on a path with the select tool only selects it', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    const before = drawing().outerHTML;

    await pressAndMove(path(0), [150, 100]);

    assert.deepEqual(outlined(), ['M100 100L200 100']);
    assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
    assert.strictEqual(drawing().outerHTML, before, 'the drawing is as it was');
    await settledWithNoEdits(assert, 'selecting reports no edit');
  });

  test('a select tool drag past the threshold moves by the whole drag', async function (assert) {
    await setup(TWO_PATHS, 'Select');

    await pressAndMove(path(0), [150, 100], ...PAST_THRESHOLD);

    assert.strictEqual(movedPx(100), DRAG_THRESHOLD_PX + 1);
    assert.dom(path(0)).hasAttribute('d', /^M\S+ 100L\S+ 100$/);
    await settled();
    assert.strictEqual(edits.length, 1);
  });

  test('a jittery click on empty canvas draws no marquee, and deselects', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [100, 100]);
    assert.strictEqual(outlined().length, 1);

    const p = await press([600, 200]);
    assert.dom(MARQUEE).doesNotExist('a press draws no marquee');
    for (const [dx, dy] of JITTER) {
      await p.nudge(dx, dy);
      assert.dom(MARQUEE).doesNotExist(`nor a move of ${dx}, ${dy}`);
    }
    await p.up(p.start);

    assert.dom(MARQUEE).doesNotExist();
    assert.dom(SELECTED).doesNotExist('it deselects');
    await settledWithNoEdits(assert);
  });

  test('a jittery Shift-click on empty canvas keeps the selection', async function (assert) {
    await setup(TWO_PATHS, 'Select');
    await drag(path(0), [100, 100]);
    const selected = outlined();

    await pressAndMove(SHIFT, [600, 200]);

    assert.dom(MARQUEE).doesNotExist();
    assert.deepEqual(outlined(), selected);
    await settledWithNoEdits(assert);
  });

  test('a marquee starts past the threshold, from the press', async function (assert) {
    await setup(THREE_PATHS, 'Select');

    const p = await press([50, 50]);
    await p.nudge(2, 0);
    assert.dom(MARQUEE).doesNotExist('short of the threshold');

    await p.move(250, 150);
    const rect = present(find(MARQUEE_RECT), 'the marquee outline');
    assert.deepEqual(
      ['x', 'y', 'width', 'height'].map((name) => rounded(rect, name)),
      [50, 50, 200, 100],
    );
    assert.deepEqual(outlined(), ['M100 100L200 100']);
    await p.up();

    assert.deepEqual(outlined(), ['M100 100L200 100']);
    await settledWithNoEdits(assert);
  });

  module('panning', function () {
    test('dragging with the pan tool moves the view, which is no edit', async function (assert) {
      await setup(TWO_PATHS, 'Pan');
      await drag([800, 450], [700, 400], [600, 350]);

      assert.dom(DRAWING).hasAttribute('viewBox', '200 100 1600 900');
      assert.dom(OVERLAY).hasAttribute('viewBox', '200 100 1600 900');
      assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
      await settledWithNoEdits(assert, 'panning reports no edit');
      assert.dom('[aria-label="Undo"]').isDisabled('nor is it an undo step');
      assert.deepEqual(drags, [
        [true, 0],
        [false, 0],
      ]);
    });

    test('a pan keeps the grabbed point under the pointer', async function (assert) {
      await setup([], 'Pan');
      const start = client(drawing(), 800, 450);
      const p = await press([800, 450]);
      await p.nudge(-100, -50);
      await p.nudge(-200, -100);

      // At 0.5px a unit, 200px is 400 units.
      assert.dom(DRAWING).hasAttribute('viewBox', '400 200 1600 900');
      const under = toDrawingAt(start.clientX - 200, start.clientY - 100);
      assert.deepEqual(under, { x: 800, y: 450 });
      await p.up();
    });

    test('the overlay lines up with the drawing once panned', async function (assert) {
      await setup(TWO_PATHS, 'Pan');
      await drag([600, 350], [800, 450]);
      const overlay = find(OVERLAY) as SVGSVGElement;

      assert.strictEqual(
        String(DOMMatrix.fromMatrix(overlay.getScreenCTM() ?? undefined)),
        String(DOMMatrix.fromMatrix(drawing().getScreenCTM() ?? undefined)),
      );
    });

    test('a stroke lands where it is drawn once panned', async function (assert) {
      await setup([], 'Pan');
      await drag([600, 350], [800, 450]);
      await click('[aria-label="Marker"]');
      await drag(...lShape());

      assert.dom(path(0)).hasAttribute('d', 'M100 100L300 100L300 300');
      assert.dom(DRAWING).hasAttribute('viewBox', '-200 -100 1600 900');
    });

    test('moving and marquees work once panned', async function (assert) {
      await setup(TWO_PATHS, 'Pan');
      await drag([600, 350], [800, 450]);
      await click('[aria-label="Select"]');

      await drag(path(0), [150, 100], [160, 110]);
      assert.deepEqual(edits, [['update', 'p0', { d: 'M110 110L210 110' }]]);

      await drag([50, 250], [250, 350]);
      assert.deepEqual(outlined(), ['M100 300L200 300']);
    });

    test('other paths passed keep the view', async function (assert) {
      const state = await setupState(TWO_PATHS, 'Pan');
      await drag([600, 350], [800, 450]);

      state.paths = drawingOf('M0 0L5 5');
      await settled();

      assert.dom(DRAWING).hasAttribute('viewBox', '-200 -100 1600 900');
      assert.dom(OVERLAY).hasAttribute('viewBox', '-200 -100 1600 900');
    });

    test('other paths passed mid-pan stop it when the pointer lifts', async function (assert) {
      const state = await setupState(TWO_PATHS, 'Pan');
      const end = client(drawing(), 600, 350);
      const p = await press([800, 450]);
      assert.dom(canvas()).hasClass('cursor-grabbing');

      state.paths = drawingOf('M0 0L5 5');
      await settled();
      await triggerEvent(drawing(), 'pointermove', pointer(end));
      assert
        .dom(DRAWING)
        .hasAttribute('viewBox', '0 0 1600 900', 'the pan stops moving it');

      await p.up();
      assert.dom(canvas()).hasClass('cursor-grab');
      assert.dom(canvas()).doesNotHaveClass('cursor-grabbing');
      assert.deepEqual(edits, []);
    });

    test('undo and redo leave the view be', async function (assert) {
      await setup();
      await drag(...lShape());
      await click('[aria-label="Pan"]');
      await drag([600, 350], [800, 450]);

      await click('[aria-label="Undo"]');
      assert.strictEqual(paths().length, 0, 'the stroke is undone');
      assert.dom(DRAWING).hasAttribute('viewBox', '-200 -100 1600 900');

      await click('[aria-label="Redo"]');
      assert.strictEqual(paths().length, 1, 'the stroke is redone');
      assert.dom(DRAWING).hasAttribute('viewBox', '-200 -100 1600 900');
    });
  });

  module('zooming', function () {
    /**
     * @param selector - one of the editor's SVGs
     * @returns its viewBox's numbers, rounded off the float error of mapping
     *          to the screen and back
     */
    function viewOf(selector = DRAWING): number[] {
      return (find(selector)?.getAttribute('viewBox') ?? '')
        .split(' ')
        .map((value) => Math.round(Number(value) * 100) / 100);
    }

    /**
     * Where a wheel at a point is (see `wheelClient`), and the drawing point
     * there, as it is, unrounded.
     *
     * @param x - the point's x
     * @param y - the point's y
     * @returns the pointer, and what's under it
     */
    function wheelAt(x: number, y: number) {
      const at = wheelClient(drawing(), x, y);
      const matrix = present(drawing().getScreenCTM(), 'the screen matrix');
      const under = new DOMPoint(at.clientX, at.clientY).matrixTransform(
        DOMMatrix.fromMatrix(matrix).inverse(),
      );
      return { at, under: { x: under.x, y: under.y } };
    }

    /**
     * Asserts a drawing point is on screen where the pointer is,
     * to a hundredth of a pixel.
     *
     * @param assert - QUnit's
     * @param at - the pointer, in client coordinates
     * @param point - in drawing units
     * @param message - what it shows
     */
    function assertUnder(
      assert: Assert,
      at: Pick<MouseEvent, 'clientX' | 'clientY'>,
      point: Point,
      message = 'the point stays under the pointer',
    ): void {
      const { clientX, clientY } = client(drawing(), point.x, point.y);
      const off = Math.hypot(clientX - at.clientX, clientY - at.clientY);
      assert.true(off < 0.01, `${message}, ${off}px off`);
    }

    /**
     * Pinches with two fingers from 200 units either side of a point to twice
     * as far apart, zooming twice as far in about it, and lifts them.
     *
     * @param x - the point's x
     * @param y - the point's y
     */
    async function pinchIn(x: number, y: number): Promise<void> {
      const first = await press(TOUCH, [x - 100, y]);
      const second = await press(SECOND_TOUCH, [x + 100, y]);
      // 200 units apart is 100px, at 0.5px a unit.
      await first.nudge(-50, 0);
      await second.nudge(50, 0);
      await second.up();
      await first.up();
    }

    test('a wheel zooms about the pointer, which is no edit', async function (assert) {
      await setup(TWO_PATHS);
      const { at, under } = wheelAt(400, 300);

      assert.true(
        await wheel([400, 300], { deltaY: -100 }),
        'default-prevented, so the page neither scrolls nor zooms',
      );
      const [, , width = 0, height = 0] = viewOf();
      assert.true(width < 1600, 'up zooms in');
      assert.strictEqual(
        Math.round(width * Math.exp(0.2)),
        1600,
        'a notch, by about a fifth',
      );
      assert.strictEqual(
        Math.round((width / height) * 9),
        16,
        'keeping its proportions',
      );
      assertUnder(assert, at, under);
      assert.deepEqual(viewOf(OVERLAY), viewOf(), 'the overlay follows');
      assert.deepEqual(viewOf(PRESENCE_SVG), viewOf(), 'and so do others');

      await wheel([400, 300], { deltaY: 100 });
      assert.deepEqual(viewOf(), [0, 0, 1600, 900], 'down zooms back out');
      await settledWithNoEdits(assert, 'zooming reports no edit');
      assert.dom('[aria-label="Undo"]').isDisabled('nor is it an undo step');
    });

    test('Ctrl with the wheel, as a trackpad sends a pinch, zooms too', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      const { at, under } = wheelAt(1200, 700);

      assert.true(
        await wheel([1200, 700], { deltaY: -10, ctrlKey: true }),
        'default-prevented, so the page does not zoom instead',
      );
      assert.strictEqual(
        Math.round((viewOf()[2] ?? 0) * Math.exp(0.1)),
        1600,
        'a pinch zooms faster for its pixels',
      );
      assertUnder(assert, at, under);
    });

    test('zooming stops at its limits, still about the pointer', async function (assert) {
      await setup();
      const { at, under } = wheelAt(400, 300);

      for (let notch = 0; notch < 20; notch++) {
        await wheel(at, { deltaY: -100 });
      }
      assert.deepEqual(
        viewOf().slice(2),
        [1600 / MAX_ZOOM, 900 / MAX_ZOOM],
        'in to MAX_ZOOM',
      );
      assertUnder(assert, at, under);

      for (let notch = 0; notch < 40; notch++) {
        await wheel(at, { deltaY: 100 });
      }
      assert.deepEqual(
        viewOf().slice(2),
        [1600 / MIN_ZOOM, 900 / MIN_ZOOM],
        'out to MIN_ZOOM',
      );
      assertUnder(assert, at, under);
    });

    test('zooming works with every tool, but not mid-drag', async function (assert) {
      await setup(TWO_PATHS);

      // A stroke.
      let p = await press([500, 500]);
      await p.move(600, 500);
      assert.true(
        await wheel([600, 500], { deltaY: -100 }),
        'still default-prevented',
      );
      await wheel([600, 500], { deltaY: -10, ctrlKey: true });
      assert.deepEqual(viewOf(), [0, 0, 1600, 900], 'not mid-stroke');
      await p.move(700, 500);
      await p.up();
      assert.dom(path(2)).hasAttribute('d', 'M500 500L700 500');

      // A move, and a press not yet a drag.
      await click('[aria-label="Select"]');
      p = await press(path(0), [150, 100]);
      await wheel([150, 100], { deltaY: -100 });
      assert.deepEqual(viewOf(), [0, 0, 1600, 900], 'not mid-press');
      await p.move(160, 110);
      await wheel([160, 110], { deltaY: -100 });
      assert.deepEqual(viewOf(), [0, 0, 1600, 900], 'not mid-move');
      await p.up();
      assert.dom(path(0)).hasAttribute('d', 'M110 110L210 110');

      // A marquee.
      p = await press([1000, 700]);
      await p.move(1200, 800);
      await wheel([1200, 800], { deltaY: -100 });
      assert.deepEqual(viewOf(), [0, 0, 1600, 900], 'not mid-marquee');
      await p.up();

      // An erase.
      await click('[aria-label="Eraser"]');
      p = await press([1000, 100]);
      await p.move(1100, 100);
      await wheel([1100, 100], { deltaY: -100 });
      assert.deepEqual(viewOf(), [0, 0, 1600, 900], 'not mid-erase');
      await p.up();

      // A pan, even once Escape has ended it.
      await click('[aria-label="Pan"]');
      p = await press([800, 450]);
      await p.nudge(-10, 0);
      await wheel([800, 450], { deltaY: -100 });
      assert.deepEqual(viewOf(), [20, 0, 1600, 900], 'not mid-pan');
      await pressKey(canvas(), 'Escape');
      await wheel([800, 450], { deltaY: -100 });
      assert.deepEqual(viewOf(), [0, 0, 1600, 900], 'nor till it lifts');
      await p.up();

      for (const tool of ['Pan', 'Eraser', 'Select', 'Marker'] as const) {
        await click(`[aria-label="${tool}"]`);
        const before = viewOf()[2] ?? 0;
        await wheel([800, 450], { deltaY: -50 });
        assert.true((viewOf()[2] ?? 0) < before, `the ${tool} tool zooms`);
      }
    });

    test('two fingers pinch, zooming about their midpoint and panning with it', async function (assert) {
      await setup(TWO_PATHS);
      const first = await press(TOUCH, [700, 450]);
      const second = await press(SECOND_TOUCH, [900, 450]);
      const middle = {
        clientX: (first.start.clientX + second.start.clientX) / 2,
        clientY: (first.start.clientY + second.start.clientY) / 2,
      };

      // From 100px apart to 200px, about the same middle.
      await first.nudge(-50, 0);
      await second.nudge(50, 0);
      assert.deepEqual(viewOf(), [400, 225, 800, 450], 'twice as far in');
      assert.deepEqual(toDrawingAt(middle.clientX, middle.clientY), {
        x: 800,
        y: 450,
      });

      // Both 100px right and 40px down, as far apart as they were.
      await first.nudge(50, 40);
      await second.nudge(150, 40);
      assert.deepEqual(viewOf(), [300, 185, 800, 450], 'it pans');
      assert.deepEqual(
        toDrawingAt(middle.clientX + 100, middle.clientY + 40),
        { x: 800, y: 450 },
        'the point stays under the fingers',
      );

      await second.up();
      await first.nudge(0, 0);
      assert.deepEqual(
        viewOf(),
        [300, 185, 800, 450],
        'a finger left down does nothing',
      );
      await first.up();
      assert.strictEqual(paths().length, 2, 'nothing is drawn');
      await settledWithNoEdits(assert, 'pinching reports no edit');
      assert.dom('[aria-label="Undo"]').isDisabled('nor is it an undo step');
      assert.deepEqual(drags, [
        [true, 0],
        [false, 0],
      ]);
    });

    test('a finger left down by a pinch pinches again with another', async function (assert) {
      await setup();
      const first = await press(TOUCH, [700, 450]);
      const second = await press(SECOND_TOUCH, [900, 450]);
      await second.nudge(100, 0);
      await second.up();
      assert.deepEqual(viewOf(), [350, 225, 800, 450], 'twice as far in');

      const third = await press(SECOND_TOUCH, [800, 300]);
      await third.nudge(0, -100);
      await third.up();
      await first.up();
      assert.true((viewOf()[2] ?? 0) < 800, 'and further in again');
      await settledWithNoEdits(assert);
    });

    test('a second finger cancels the stroke the first began', async function (assert) {
      await setup(TWO_PATHS);
      const first = await press(TOUCH, [100, 500]);
      await first.move(300, 500);
      assert.strictEqual(paths().length, 3, 'the stroke shows');

      const second = await press(SECOND_TOUCH, [500, 500]);
      assert.strictEqual(paths().length, 2, 'and is taken off');
      await first.nudge(-20, 0);
      await second.up();
      await first.up();

      assert.strictEqual(paths().length, 2, 'nothing is drawn');
      await settledWithNoEdits(assert, 'no stroke is reported');
      assert.dom('[aria-label="Undo"]').isDisabled('nor is it an undo step');
      assert.deepEqual(drags, [
        [true, 0],
        [false, 0],
      ]);
    });

    test('a second finger after Escape only pinches', async function (assert) {
      await setup(TWO_PATHS);
      const first = await press(TOUCH, [100, 500]);
      await first.move(300, 500);
      await triggerKeyEvent(document.body, 'keydown', 'Escape');
      assert.strictEqual(paths().length, 2, 'Escape takes the stroke off');

      const second = await press(SECOND_TOUCH, [500, 500]);
      await second.up();
      await first.up();

      assert.strictEqual(paths().length, 2, 'nothing is drawn');
      await settledWithNoEdits(assert, 'no stroke is reported');
      assert.deepEqual(drags, [
        [true, 0],
        [false, 0],
      ]);
    });

    test('a second finger puts back a move the first began', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      const first = await press(path(0), TOUCH, [150, 100]);
      await first.move(250, 200);
      assert.dom(path(0)).hasAttribute('d', 'M200 200L300 200');

      const second = await press(SECOND_TOUCH, [500, 500]);
      assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
      await second.up();
      await first.up();

      await settledWithNoEdits(assert);
      assert.dom('[aria-label="Undo"]').isDisabled();
    });

    test('a second finger keeps a pan the first began, and pinches on from it', async function (assert) {
      await setup([], 'Pan');
      const first = await press(TOUCH, [700, 450]);
      await first.nudge(-50, 0);
      assert.deepEqual(viewOf(), [100, 0, 1600, 900]);

      const second = await press(SECOND_TOUCH, [1000, 450]);
      assert.deepEqual(viewOf(), [100, 0, 1600, 900], 'the pan is kept');
      await second.up();
      await first.up();
      assert.dom(canvas()).doesNotHaveClass('cursor-grabbing');
    });

    /**
     * As Safari sends a trackpad pinch, an event TypeScript has no type for.
     *
     * @param type - `gesturestart`, `gesturechange` or `gestureend`
     * @param scale - how far it has spread since it started
     * @param at - where it is, in client coordinates, if it says
     * @returns whether it was default-prevented
     */
    async function gesture(
      type: string,
      scale: number,
      at?: Pick<MouseEvent, 'clientX' | 'clientY'>,
    ): Promise<boolean> {
      const event = new UIEvent(type, { bubbles: true, cancelable: true });
      Object.assign(event, { scale, ...at });
      canvas().dispatchEvent(event);
      await settled();
      return event.defaultPrevented;
    }

    test('Safari’s trackpad pinch zooms about where it is, which is no edit', async function (assert) {
      await setup(TWO_PATHS);
      const { at, under } = wheelAt(400, 300);

      assert.true(
        await gesture('gesturestart', 1, at),
        'default-prevented, so the page does not zoom instead',
      );
      await gesture('gesturechange', 2, at);
      assert.deepEqual(viewOf().slice(2), [800, 450], 'twice as far in');
      assertUnder(assert, at, under);

      await gesture('gesturechange', 0, at);
      await gesture('gesturechange', Number.NaN, at);
      assert.deepEqual(viewOf().slice(2), [800, 450], 'never to nothing');

      await gesture('gestureend', 2, at);
      await gesture('gesturechange', 4, at);
      assert.deepEqual(viewOf().slice(2), [800, 450], 'nor once it ends');
      await settledWithNoEdits(assert);
    });

    test('Safari’s trackpad pinch zooms about the middle if it does not say where it is', async function (assert) {
      await setup(TWO_PATHS);
      const rect = canvas().getBoundingClientRect();
      const middle = {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      };
      const under = toDrawingAt(middle.clientX, middle.clientY);

      await gesture('gesturestart', 1);
      await gesture('gesturechange', 2);
      await gesture('gestureend', 2);

      assert.deepEqual(viewOf().slice(2), [800, 450], 'twice as far in');
      assert.deepEqual(toDrawingAt(middle.clientX, middle.clientY), under);
    });

    test('Safari’s trackpad pinch does not zoom mid-drag', async function (assert) {
      await setup();
      const { at } = wheelAt(600, 500);
      const p = await press([500, 500]);
      await p.move(600, 500);

      assert.true(await gesture('gesturestart', 1, at), 'still prevented');
      await gesture('gesturechange', 2, at);
      await gesture('gestureend', 2, at);
      assert.deepEqual(viewOf(), [0, 0, 1600, 900]);
      await p.up();
    });

    test('two fingers that start on one spot only pan', async function (assert) {
      await setup();
      const first = await press(TOUCH, [800, 450]);
      const second = await press(SECOND_TOUCH, [800, 450]);
      await first.nudge(50, 0);
      await second.nudge(50, 0);
      await second.up();
      await first.up();

      assert.deepEqual(viewOf(), [-100, 0, 1600, 900]);
      await settledWithNoEdits(assert);
    });

    test('a stroke or an erase lands where it is drawn once zoomed', async function (assert) {
      await setup(drawingOf('M100 200L700 200'), 'Eraser');
      await pinchIn(400, 200);
      assert.deepEqual(viewOf(), [200, 100, 800, 450], 'twice as far in');
      assert.strictEqual(
        Math.round(pxPerUnit() * 1000) / 1000,
        1,
        'a unit is 1px',
      );

      // The eraser reaches 8px, now 8 units, past the stroke's 2.
      await drag([400, 150], [400, 250]);
      assert.deepEqual(edits, [
        ['update', 'p0', { d: 'M100 200L390 200M410 200L700 200' }],
      ]);

      await click('[aria-label="Marker"]');
      await drag(...lShape());
      assert.dom(path(1)).hasAttribute('d', 'M100 100L300 100L300 300');
    });

    test('the eraser’s outline keeps its size on screen as it zooms', async function (assert) {
      await setup([], 'Eraser');
      await hover([400, 300]);
      assert.strictEqual(rounded(present(find(ERASER), 'it'), 'r'), 16);

      await wheel([400, 300], { deltaY: -100 });
      const r = rounded(present(find(ERASER), 'it'), 'r');
      assert.strictEqual(
        Math.round(r * pxPerUnit() * 100) / 100,
        ERASER_RADIUS_PX,
        'its radius is still 8px',
      );
      assert.strictEqual(rounded(present(find(ERASER), 'it'), 'cx'), 400);
    });

    test('selecting, moving and scaling work once zoomed', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await pinchIn(150, 300);
      assert.strictEqual(
        Math.round(pxPerUnit() * 1000) / 1000,
        1,
        'a unit is 1px',
      );

      // A marquee, by its stroke.
      await drag([50, 250], [250, 350]);
      assert.deepEqual(outlined(), ['M100 300L200 300']);

      // 10px is now 10 units.
      await pressAndMove(path(1), [150, 300], [10, 0]);
      assert.deepEqual(edits, [['update', 'p1', { d: 'M110 300L210 300' }]]);
    });
  });

  module('shapes', function () {
    /**
     * A hand-drawn polygon:  through the corners and back to the first,
     * every `step` units, wobbling a unit off each side,
     * alternately either way.
     *
     * @param corners - in order round it
     * @param step - how far apart the points are
     * @returns the points
     */
    function polygon(corners: Point[], step = 10): [number, number][] {
      const points: [number, number][] = [];
      corners.forEach((a, index) => {
        const b = present(corners[(index + 1) % corners.length], 'a corner');
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        const count = Math.round(length / step);
        for (let i = 0; i < count; i++) {
          const off = i % 2 ? 1 : -1;
          points.push([
            a.x + ((b.x - a.x) * i) / count + (off * (a.y - b.y)) / length,
            a.y + ((b.y - a.y) * i) / count + (off * (b.x - a.x)) / length,
          ]);
        }
      });
      const first = present(corners[0], 'a corner');
      return [...points, [first.x, first.y]];
    }

    // A rectangle from (100, 100) to (400, 260).
    const RECTANGLE = polygon([
      { x: 100, y: 100 },
      { x: 400, y: 100 },
      { x: 400, y: 260 },
      { x: 100, y: 260 },
    ]);

    /**
     * @returns the only path's anchors
     */
    function nodes(): Node[] {
      return allNodes(parseShape(path(0).getAttribute('d') ?? ''));
    }

    /**
     * Asserts the only path is a circle:  four anchors, each with handles,
     * in one closed subpath, its data as the API takes it.
     *
     * @param assert - QUnit's
     * @param center - where it should be
     * @param r - its radius
     * @param within - how far off an anchor may be
     */
    function assertCircle(
      assert: Assert,
      center: Point,
      r: number,
      within: number,
    ) {
      const d = path(0).getAttribute('d') ?? '';
      const shape = parseShape(d);
      assert.strictEqual(shape.length, 1, 'one subpath');
      assert.true(shape[0]?.closed, 'closed');
      assert.true(D.test(d), `data the API takes: ${d}`);
      assert.strictEqual(formatShape(shape), d, 'canonical');
      const anchors = nodes();
      assert.strictEqual(anchors.length, 4, 'four anchors');
      assert.true(
        anchors.every((node) => node.in && node.out),
        'each with handles',
      );
      for (const { point } of anchors) {
        const distance = Math.hypot(point.x - center.x, point.y - center.y);
        assert.true(
          Math.abs(distance - r) <= within,
          `an anchor on the circle: ${distance} ≈ ${r}`,
        );
      }
    }

    test('a drawn circle is replaced with one, which is what is reported', async function (assert) {
      await setup();

      await drag(...circle(400, 300, 120));

      assert.strictEqual(paths().length, 1);
      assertCircle(assert, { x: 400, y: 300 }, 120, 3);
      assert.dom(path(0)).hasAttribute('fill', 'none');
      assert.dom(path(0)).hasAttribute('stroke', 'currentColor');
      assert.dom(path(0)).hasAttribute('stroke-width', '4');
      assert.dom(path(0)).hasClass('text-foreground');
      const id = path(0).dataset['id'] ?? '';
      assert.deepEqual(edits, [
        [
          'create',
          {
            id,
            strokeColor: 'text-foreground',
            strokeWidth: 4,
            d: path(0).getAttribute('d') ?? '',
          },
        ],
      ]);
    });

    test('a drawn rectangle is replaced with a level one', async function (assert) {
      await setup();

      await drag(...RECTANGLE);

      const d = path(0).getAttribute('d') ?? '';
      assert.true(/^M[^A-Z]+(L[^A-Z]+){3}Z$/.test(d), `lines, closed: ${d}`);
      assert.true(D.test(d), 'data the API takes');
      const [a, b, c, e] = nodes().map(({ point }) => point);
      assert.true(!!(a && b && c && e), 'four anchors');
      assert.strictEqual(a?.y, b?.y, 'a level top');
      assert.strictEqual(c?.y, e?.y, 'a level bottom');
      assert.strictEqual(b?.x, c?.x, 'an upright side');
      assert.strictEqual(e?.x, a?.x, 'and another');
      const xs = nodes().map(({ point }) => point.x);
      const ys = nodes().map(({ point }) => point.y);
      assert.true(Math.abs(Math.min(...xs) - 100) < 3, 'its left');
      assert.true(Math.abs(Math.max(...xs) - 400) < 3, 'its right');
      assert.true(Math.abs(Math.min(...ys) - 100) < 3, 'its top');
      assert.true(Math.abs(Math.max(...ys) - 260) < 3, 'its bottom');
      assert.strictEqual(edits.length, 1, 'reported once');
    });

    test('a drawn triangle is replaced with one', async function (assert) {
      await setup();
      const corners = [
        { x: 200, y: 500 },
        { x: 400, y: 100 },
        { x: 640, y: 480 },
      ];

      await drag(...polygon(corners));

      const d = path(0).getAttribute('d') ?? '';
      assert.true(/^M[^A-Z]+(L[^A-Z]+){2}Z$/.test(d), `lines, closed: ${d}`);
      for (const corner of corners) {
        assert.true(
          nodes().some(
            ({ point }) =>
              Math.hypot(point.x - corner.x, point.y - corner.y) < 6,
          ),
          `a corner near (${corner.x}, ${corner.y})`,
        );
      }
      assert.strictEqual(edits.length, 1, 'reported once');
    });

    /**
     * @param points - a stroke, in drawing units
     * @returns its data, smoothed as the editor smooths it:  mapped to
     *          the screen and back, as the editor sees it, at the test
     *          container's scale
     */
    function smoothed(points: [number, number][]): string {
      const screen = DOMMatrix.fromMatrix(
        drawing().getScreenCTM() ?? undefined,
      );
      const mapped = points.map(([x, y]) => {
        const { clientX, clientY } = client(drawing(), x, y);
        const at = new DOMPoint(clientX, clientY).matrixTransform(
          screen.inverse(),
        );
        return { x: at.x, y: at.y };
      });
      return formatPath(smoothPath(mapped, 6 / 0.5, 1 / 0.5));
    }

    test('one undo turns a shape back into the smoothed stroke, and a second takes it away', async function (assert) {
      await setup();
      const stroke = circle(400, 300, 120);
      await drag(...stroke);
      const [, created] = present(edits[0], 'the create') as ['create', Path];
      const freehand = smoothed(stroke);
      assert.false(freehand.includes('Z'), `the stroke is open: ${freehand}`);
      assert.notStrictEqual(created.d, freehand, 'unlike the shape');
      await select('[aria-label="Color"]', 'text-danger-500');
      edits = [];

      await click('[aria-label="Undo"]');
      assert.strictEqual(paths().length, 1, 'still there');
      assert.dom(path(0)).hasAttribute('d', freehand);
      assert.dom(path(0)).hasAttribute('data-id', created.id);
      assert.dom(path(0)).hasClass('text-foreground', 'its own color');
      assert.dom(path(0)).hasAttribute('stroke-width', '4');
      assert.deepEqual(edits, [['update', created.id, { d: freehand }]]);
      assert.dom('[aria-label="Undo"]').isEnabled('one more step');

      edits = [];
      await click('[aria-label="Undo"]');
      assert.strictEqual(paths().length, 0, 'gone');
      assert.deepEqual(edits, [['delete', created.id]]);
      assert.dom('[aria-label="Undo"]').isDisabled('in two steps');
    });

    test('redo draws the smoothed stroke again, then the shape', async function (assert) {
      await setup();
      const stroke = circle(400, 300, 120);
      await drag(...stroke);
      const [, created] = present(edits[0], 'the create') as ['create', Path];
      const freehand = smoothed(stroke);
      await undoKey();
      await undoKey();
      edits = [];

      assert.true(await redoKey());
      assert.dom(path(0)).hasAttribute('d', freehand);
      assert.deepEqual(edits, [['create', { ...created, d: freehand }]]);
      assert.dom('[aria-label="Redo"]').isEnabled('one more step');

      edits = [];
      assert.true(await redoKey());
      assert.strictEqual(paths().length, 1);
      assert.dom(path(0)).hasAttribute('d', created.d);
      assert.deepEqual(edits, [['update', created.id, { d: created.d }]]);
      assert.dom('[aria-label="Redo"]').isDisabled('in two steps');
    });

    test('a shape is reported once, as the shape, though it is two steps', async function (assert) {
      await setup();

      await drag(...circle(400, 300, 120));

      assert.strictEqual(edits.length, 1);
      const [kind, created] = present(edits[0], 'the create');
      assert.strictEqual(kind, 'create');
      assert.strictEqual((created as Path).d, path(0).getAttribute('d'));
      assert.true((created as Path).d.endsWith('Z'), 'closed');
    });

    test('an unrecognized stroke still takes one undo', async function (assert) {
      await setup();
      await drag(...lShape());
      edits = [];

      await click('[aria-label="Undo"]');
      assert.strictEqual(paths().length, 0);
      assert.strictEqual(edits.length, 1);
      assert.dom('[aria-label="Undo"]').isDisabled('in one step');
    });

    test('an open stroke is smoothed as ever', async function (assert) {
      await setup();

      // Three quarters of a circle:  a C.
      await drag(...circle(400, 300, 120).slice(0, 46));

      const d = path(0).getAttribute('d') ?? '';
      assert.false(d.includes('Z'), `open: ${d}`);
      assert.true(/^M\S+ [^L]+$/.test(d), 'smoothed into curves');
      assert.strictEqual(edits.length, 1);
    });

    // 20 units across is 10px in the test container, too small on screen to
    // tell from a letter's loop.
    test('a loop too small on screen is smoothed as ever', async function (assert) {
      await setup();

      await drag(...circle(400, 300, 20));

      assert.false(
        (path(0).getAttribute('d') ?? '').includes('Z'),
        'not a shape',
      );
      assert.strictEqual(edits.length, 1);
    });

    test('a shape is recognized where it was drawn once panned', async function (assert) {
      await setup([], 'Pan');
      await drag([800, 450], [600, 350]);
      assert.dom(DRAWING).hasAttribute('viewBox', '200 100 1600 900');
      await click('[aria-label="Marker"]');

      await drag(...circle(600, 400, 120));

      assertCircle(assert, { x: 600, y: 400 }, 120, 3);
    });

    module('arrows', function () {
      // A line 360 units, 180px, long, ending at (660, 400), heading right.
      const TAIL = polyline([
        [300, 400],
        [660, 400],
      ]);

      // A quarter circle ending at (660, 400), heading right.
      const ARC = arc(660, 640, 240, 180, 270);

      /**
       * Asserts data is an arrow:  a tail, then a clean, open `V` at the tip,
       * as the API takes it.
       *
       * @param assert - QUnit's
       * @param d - the data
       * @param tip - where the head should point, near enough
       * @param within - how near
       * @returns the tail's subpath
       */
      function assertArrow(
        assert: Assert,
        d: string,
        tip: Point,
        within = 4,
      ): Subpath | undefined {
        assert.true(D.test(d), `data the API takes: ${d}`);
        assert.strictEqual(formatShape(parseShape(d)), d, 'canonical');
        const [tail, head, ...rest] = parseShape(d);
        assert.strictEqual(rest.length, 0, 'two subpaths');
        assert.false(tail?.closed, 'an open tail');
        assert.true(
          /M[^A-Z]+L[^A-Z]+L[^A-Z]+$/.test(d),
          'ending in an open V of lines',
        );
        const at = present(head?.nodes[1], 'the head’s tip').point;
        assert.deepEqual(at, tail?.nodes.at(-1)?.point, 'where the tail ends');
        assert.true(
          Math.hypot(at.x - tip.x, at.y - tip.y) <= within,
          `the tip near (${tip.x}, ${tip.y}): (${at.x}, ${at.y})`,
        );
        return tail;
      }

      /**
       * @returns the only path's ID
       */
      function idOf(): string {
        return present(path(0).dataset['id'], 'its ID');
      }

      test('an arrow drawn in one stroke gets a clean head, which is what is reported', async function (assert) {
        await setup();

        await drag(...withHead(TAIL, 'retraced', 56));

        assert.strictEqual(paths().length, 1);
        const d = path(0).getAttribute('d') ?? '';
        assertArrow(assert, d, { x: 660, y: 400 });
        assert.deepEqual(edits, [
          [
            'create',
            {
              id: idOf(),
              strokeColor: 'text-foreground',
              strokeWidth: 4,
              d,
            },
          ],
        ]);
      });

      test('a curved arrow, its head drawn closed, keeps its curve and gets an open head', async function (assert) {
        await setup();

        await drag(...withHead(ARC, 'closed', 56));

        const tail = assertArrow(
          assert,
          path(0).getAttribute('d') ?? '',
          { x: 660, y: 400 },
          8,
        );
        assert.true(
          !!tail?.nodes.some((node) => node.in),
          'the tail still curves',
        );
        assert.strictEqual(edits.length, 1, 'reported once');
      });

      test('one undo turns an arrow back into the smoothed stroke, and a second takes it away; redo brings each back', async function (assert) {
        await setup();
        const stroke = withHead(TAIL, 'retraced', 56);
        await drag(...stroke);
        const [, created] = present(edits[0], 'the create') as ['create', Path];
        const freehand = smoothed(stroke);
        edits = [];

        await click('[aria-label="Undo"]');
        assert.dom(path(0)).hasAttribute('d', freehand);
        assert.deepEqual(edits, [['update', created.id, { d: freehand }]]);

        edits = [];
        await click('[aria-label="Undo"]');
        assert.strictEqual(paths().length, 0, 'gone');
        assert.deepEqual(edits, [['delete', created.id]]);
        assert.dom('[aria-label="Undo"]').isDisabled('in two steps');

        edits = [];
        await click('[aria-label="Redo"]');
        assert.dom(path(0)).hasAttribute('d', freehand);
        assert.deepEqual(edits, [['create', { ...created, d: freehand }]]);

        edits = [];
        await click('[aria-label="Redo"]');
        assert.dom(path(0)).hasAttribute('d', created.d);
        assert.deepEqual(edits, [['update', created.id, { d: created.d }]]);
      });

      test('a head drawn on its own at the end of the stroke before joins it, keeping its data', async function (assert) {
        await setup();
        await drag(...TAIL);
        const tail = path(0).getAttribute('d') ?? '';
        const id = idOf();
        edits = [];

        await drag(...separateHead([664, 404], [1, 0], 56));

        assert.strictEqual(paths().length, 1, 'the head’s stroke is dropped');
        const d = path(0).getAttribute('d') ?? '';
        assert.true(d.startsWith(`${tail}M`), `the tail as it was: ${d}`);
        assertArrow(assert, d, { x: 660, y: 400 });
        assert.deepEqual(edits, [['update', id, { d }]]);
      });

      test('a closed head drawn on its own joins too, as an open one', async function (assert) {
        await setup();
        await drag(...ARC);
        const tail = path(0).getAttribute('d') ?? '';

        await drag(...separateHead([660, 400], [1, 0], 56, 30, true));

        assert.strictEqual(paths().length, 1);
        const d = path(0).getAttribute('d') ?? '';
        assert.true(d.startsWith(`${tail}M`), 'the tail as it was');
        assertArrow(assert, d, { x: 660, y: 400 });
      });

      test('a head drawn at the stroke’s start joins it there, the stroke reversed', async function (assert) {
        await setup();
        await drag(...TAIL);

        await drag(...separateHead([296, 398], [-1, 0], 56));

        assert.strictEqual(paths().length, 1);
        const d = path(0).getAttribute('d') ?? '';
        const tail = assertArrow(assert, d, { x: 300, y: 400 });
        const start = present(tail?.nodes[0], 'its start').point;
        assert.true(
          Math.hypot(start.x - 660, start.y - 400) < 4,
          'from the stroke’s end',
        );
      });

      test('a joined head is two undo steps:  the stroke and the head’s back, then the head’s gone', async function (assert) {
        await setup();
        await drag(...TAIL);
        const [, tail] = present(edits[0], 'the create') as ['create', Path];
        const head = separateHead([664, 404], [1, 0], 56);
        await drag(...head);
        const arrow = path(0).getAttribute('d') ?? '';
        const freehand = smoothed(head);
        edits = [];

        await click('[aria-label="Undo"]');
        assert.strictEqual(paths().length, 2, 'the head’s stroke is back');
        assert.dom(path(0)).hasAttribute('d', tail.d);
        assert.dom(path(1)).hasAttribute('d', freehand);
        const headId = present(path(1).dataset['id'], 'its ID');
        const created: Path = {
          id: headId,
          strokeColor: 'text-foreground',
          strokeWidth: 4,
          d: freehand,
        };
        assert.deepEqual(edits, [
          ['update', tail.id, { d: tail.d }],
          ['create', created],
        ]);

        edits = [];
        await click('[aria-label="Undo"]');
        assert.strictEqual(paths().length, 1);
        assert.deepEqual(edits, [['delete', headId]]);

        edits = [];
        await click('[aria-label="Undo"]');
        assert.strictEqual(paths().length, 0, 'then the stroke');
        assert.deepEqual(edits, [['delete', tail.id]]);

        edits = [];
        await click('[aria-label="Redo"]');
        await click('[aria-label="Redo"]');
        assert.deepEqual(edits, [
          ['create', tail],
          ['create', created],
        ]);
        assert.strictEqual(paths().length, 2);

        edits = [];
        await click('[aria-label="Redo"]');
        assert.strictEqual(paths().length, 1);
        assert.dom(path(0)).hasAttribute('d', arrow);
        assert.deepEqual(edits, [
          ['update', tail.id, { d: arrow }],
          ['delete', headId],
        ]);
      });

      test('a head far from the stroke before is drawn as it is', async function (assert) {
        await setup();
        await drag(...TAIL);
        const tail = path(0).getAttribute('d') ?? '';

        await drag(...separateHead([760, 400], [1, 0], 56));

        assert.strictEqual(paths().length, 2);
        assert.dom(path(0)).hasAttribute('d', tail);
      });

      test('a head in another color or width is drawn as it is', async function (assert) {
        await setup();
        await drag(...TAIL);
        const tail = path(0).getAttribute('d') ?? '';
        await select('[aria-label="Color"]', 'text-danger-500');
        await drag(...separateHead([664, 404], [1, 0], 56));
        assert.strictEqual(paths().length, 2, 'another color');
        assert.dom(path(0)).hasAttribute('d', tail);

        await setup();
        await drag(...TAIL);
        await select('[aria-label="Size"]', '8');
        await drag(...separateHead([664, 404], [1, 0], 56));
        assert.strictEqual(paths().length, 2, 'another width');
      });

      test('a head after another edit is drawn as it is', async function (assert) {
        await setup();
        await drag(...TAIL);
        await click('[aria-label="Select"]');
        await drag(path(0), [480, 400], [500, 400]);
        const moved = path(0).getAttribute('d') ?? '';
        await click('[aria-label="Marker"]');

        await drag(...separateHead([684, 404], [1, 0], 56));

        assert.strictEqual(paths().length, 2);
        assert.dom(path(0)).hasAttribute('d', moved);
      });

      test('a head after the stroke was changed elsewhere is drawn as it is', async function (assert) {
        const none: readonly Path[] = [];
        let remote: RemotePaths | undefined;
        /**
         * @param handle - draws changes made elsewhere
         */
        const onReady = (handle: RemotePaths): void => {
          remote = handle;
        };
        await render(
          <template>
            <WhiteboardEditor
              class="h-250 w-400"
              @paths={{none}}
              @onCreate={{onCreate}}
              @onUpdate={{onUpdate}}
              @onDelete={{onDelete}}
              @onReady={{onReady}}
            />
          </template>,
        );
        await drag(...TAIL);
        const [, tail] = present(edits[0], 'the create') as ['create', Path];
        present(remote, 'the handle').put({ ...tail, d: 'M300 420L660 420' });
        await settled();

        await drag(...separateHead([660, 420], [1, 0], 56));

        assert.strictEqual(paths().length, 2);
        assert.dom(path(0)).hasAttribute('d', 'M300 420L660 420');
      });

      test('a head after a closed shape is drawn as it is', async function (assert) {
        await setup();
        await drag(...circle(400, 300, 120));
        const shape = path(0).getAttribute('d') ?? '';

        await drag(...separateHead([520, 300], [0, 1], 56));

        assert.strictEqual(paths().length, 2);
        assert.dom(path(0)).hasAttribute('d', shape);
      });

      /**
       * Zooms with the wheel about the middle of the view, as far as it goes.
       *
       * @param deltaY - which way:  negative in, positive out
       * @returns the view's middle and width, in drawing units
       */
      async function zoomAllTheWay(
        deltaY: number,
      ): Promise<{ x: number; y: number; width: number }> {
        for (let notch = 0; notch < 40; notch++) {
          await wheel([800, 450], { deltaY });
        }
        const [x = 0, y = 0, width = 0, height = 0] = (
          drawing().getAttribute('viewBox') ?? ''
        )
          .split(' ')
          .map(Number);
        return { x: x + width / 2, y: y + height / 2, width };
      }

      for (const [name, deltaY, zoom] of [
        ['MIN_ZOOM', 100, MIN_ZOOM],
        ['MAX_ZOOM', -100, MAX_ZOOM],
      ] as const) {
        test(`arrows are recognized at ${name}, the same size on screen`, async function (assert) {
          await setup();
          const view = await zoomAllTheWay(deltaY);
          assert.strictEqual(view.width, 1600 / zoom, `at ${name}`);
          // A unit at 1× is now this many.
          const unit = 1 / zoom;
          const step = 8 * unit;
          const tip: XY = [view.x + 180 * unit, view.y];
          const tail = polyline([[view.x - 180 * unit, view.y], tip], step);

          await drag(...withHead(tail, 'retraced', 56 * unit, 30, step));
          assert.strictEqual(paths().length, 1, 'one stroke');
          assertArrow(
            assert,
            path(0).getAttribute('d') ?? '',
            { x: tip[0], y: tip[1] },
            4 * unit,
          );

          const below = view.y + 100 * unit;
          await drag(
            ...polyline(
              [
                [view.x - 180 * unit, below],
                [tip[0], below],
              ],
              step,
            ),
          );
          await drag(
            ...separateHead(
              [tip[0], below],
              [1, 0],
              56 * unit,
              30,
              false,
              step,
            ),
          );
          assert.strictEqual(paths().length, 2, 'two strokes, joined');
          assertArrow(
            assert,
            path(1).getAttribute('d') ?? '',
            { x: tip[0], y: below },
            4 * unit,
          );
        });
      }
    });
  });

  module('undo and redo', function () {
    test('undo and redo are disabled until there is something to undo or redo', async function (assert) {
      await setup();
      assert.dom('[aria-label="Undo"]').isDisabled();
      assert.dom('[aria-label="Redo"]').isDisabled();
      assert
        .dom('[aria-label="Undo"]')
        .hasAria('keyshortcuts', IS_APPLE ? 'Meta+Z' : 'Control+Z');
      assert
        .dom('[aria-label="Redo"]')
        .hasAria(
          'keyshortcuts',
          IS_APPLE ? 'Meta+Shift+Z Meta+Y' : 'Control+Shift+Z Control+Y',
        );

      await drag(...lShape());
      assert.dom('[aria-label="Undo"]').isEnabled();
      assert.dom('[aria-label="Redo"]').isDisabled();

      await click('[aria-label="Undo"]');
      assert.dom('[aria-label="Undo"]').isDisabled();
      assert.dom('[aria-label="Redo"]').isEnabled();
    });

    test('undo takes back a stroke, and redo draws it again, on top', async function (assert) {
      await setup(TWO_PATHS);
      await drag(...lShape());
      const [, created] = present(edits[0], 'the create') as ['create', Path];
      edits = [];

      await click('[aria-label="Undo"]');
      assert.deepEqual(
        paths().map((element) => element.dataset['id']),
        ['p0', 'p1'],
      );
      assert.deepEqual(edits, [['delete', created.id]]);

      await select('[aria-label="Color"]', 'text-danger-500');
      edits = [];
      await click('[aria-label="Redo"]');
      assert.deepEqual(
        paths().map((element) => element.dataset['id']),
        ['p0', 'p1', created.id],
      );
      assert.dom(path(2)).hasAttribute('d', created.d);
      assert.dom(path(2)).hasClass('text-foreground', 'its own color');
      assert.deepEqual(edits, [['create', created]]);
    });

    test('a restyle of several paths is one step, and only changes what it changed', async function (assert) {
      await setup(THREE_PATHS, 'Select');
      await drag([50, 50], [250, 350]);
      await select('[aria-label="Color"]', 'text-success-500');
      edits = [];

      await click('[aria-label="Undo"]');
      assert.deepEqual(
        paths().map((element) => element.getAttribute('class')),
        ['text-danger-500', 'text-danger-500', 'text-success-500'],
      );
      assert.deepEqual(edits, [
        ['update', 'p0', { strokeColor: 'text-danger-500' }],
        ['update', 'p1', { strokeColor: 'text-danger-500' }],
      ]);
      assert.dom('[aria-label="Undo"]').isDisabled('one step');

      edits = [];
      await click('[aria-label="Redo"]');
      assert.deepEqual(
        paths().map((element) => element.getAttribute('class')),
        ['text-success-500', 'text-success-500', 'text-success-500'],
      );
      assert.deepEqual(edits, [
        ['update', 'p0', { strokeColor: 'text-success-500' }],
        ['update', 'p1', { strokeColor: 'text-success-500' }],
      ]);
    });

    test('undo of a resize puts each width back, and the selects show it', async function (assert) {
      await setup(THREE_PATHS, 'Select');
      await drag([50, 150], [250, 350]);
      await select('[aria-label="Size"]', '16');
      edits = [];

      await click('[aria-label="Undo"]');
      assert.deepEqual(
        paths().map((element) => element.getAttribute('stroke-width')),
        ['8', '2', '2'],
      );
      assert.deepEqual(edits, [
        ['update', 'p1', { strokeWidth: 2 }],
        ['update', 'p2', { strokeWidth: 2 }],
      ]);
      assert.dom('[aria-label="Size"]').hasValue('2');
      assert.deepEqual(outlined().length, 2, 'the selection survives');
    });

    test('undo puts deleted paths back on top, bottom to top, and redo deletes them again', async function (assert) {
      await setup(THREE_PATHS, 'Select');
      await drag(path(2), [150, 300]);
      await drag(path(0), SHIFT, [150, 100]);
      await click('[aria-label="Delete selected paths"]');
      edits = [];

      await click('[aria-label="Undo"]');
      assert.deepEqual(
        paths().map((element) => element.dataset['id']),
        ['p1', 'p0', 'p2'],
      );
      assert.deepEqual(edits, [
        ['create', present(THREE_PATHS[0], 'p0')],
        ['create', present(THREE_PATHS[2], 'p2')],
      ]);
      assert.dom(`${OVERLAY} g`).doesNotExist('nothing is selected');

      edits = [];
      await click('[aria-label="Redo"]');
      assert.deepEqual(
        paths().map((element) => element.dataset['id']),
        ['p1'],
      );
      assert.deepEqual(edits, [
        ['delete', 'p0'],
        ['delete', 'p2'],
      ]);
    });

    test('undo of a move puts stored data back byte for byte, keeping the selection', async function (assert) {
      const d = 'M100.50 100L200 100L200 200L100.50 100Z';
      await setup(drawingOf(d, 'M100 300L200 300'), 'Select');
      await drag([50, 50], [250, 350]);
      await drag(path(0), [150, 100], [160, 110]);
      edits = [];

      await click('[aria-label="Undo"]');
      assert.dom(path(0)).hasAttribute('d', d);
      assert.dom(path(1)).hasAttribute('d', 'M100 300L200 300');
      assert.deepEqual(edits, [
        ['update', 'p0', { d }],
        ['update', 'p1', { d: 'M100 300L200 300' }],
      ]);
      assert.deepEqual(outlined(), [d, 'M100 300L200 300']);

      edits = [];
      await click('[aria-label="Redo"]');
      assert.deepEqual(outlined(), [
        'M110.5 110L210 110L210 210Z',
        'M110 310L210 310',
      ]);
      assert.deepEqual(edits, [
        ['update', 'p0', { d: 'M110.5 110L210 110L210 210Z' }],
        ['update', 'p1', { d: 'M110 310L210 310' }],
      ]);
    });

    test('the selection keeps only the paths still drawn', async function (assert) {
      await setup(TWO_PATHS);
      await drag(...lShape());
      await click('[aria-label="Select"]');
      await drag([50, 50], [700, 400]);
      assert.strictEqual(outlined().length, 3);

      await click('[aria-label="Undo"]');
      assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);
    });

    test('a new edit ends what redo could do', async function (assert) {
      await setup();
      await drag(...lShape());
      await click('[aria-label="Undo"]');
      await drag([100, 300], [300, 300]);

      assert.dom('[aria-label="Redo"]').isDisabled();
      assert.false(await redoKey(), 'the shortcut is left alone');
      assert.strictEqual(paths().length, 1);
    });

    test('several undos go back step by step, and redos forward', async function (assert) {
      await setup(drawingOf('M100 100L200 100'), 'Select');
      await drag(path(0), [150, 100]);
      await select('[aria-label="Color"]', 'text-danger-500');
      await select('[aria-label="Size"]', '16');
      await drag(path(0), [150, 100], [170, 100]);

      await click('[aria-label="Undo"]');
      assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
      assert.dom(path(0)).hasAttribute('stroke-width', '16');
      await click('[aria-label="Undo"]');
      assert.dom(path(0)).hasAttribute('stroke-width', '4');
      assert.dom(path(0)).hasClass('text-danger-500');
      await click('[aria-label="Undo"]');
      assert.dom(path(0)).hasClass('text-foreground');
      assert.dom('[aria-label="Undo"]').isDisabled();

      await click('[aria-label="Redo"]');
      await click('[aria-label="Redo"]');
      assert.dom(path(0)).hasClass('text-danger-500');
      assert.dom(path(0)).hasAttribute('stroke-width', '16');
      assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
    });

    test('the shortcuts undo and redo wherever focus is, default-prevented', async function (assert) {
      await setup();
      await drag(...lShape());

      assert.true(await undoKey(), 'Mod-z');
      assert.strictEqual(paths().length, 0);
      assert.true(await redoKey(), 'Shift-Mod-z');
      assert.strictEqual(paths().length, 1);
      await undoKey();
      assert.true(await pressShortcut('y', MOD), 'Mod-y');
      assert.strictEqual(paths().length, 1);

      await click('[aria-label="Select"]');
      assert.true(
        await pressShortcut('z', MOD, canvas()),
        'with focus on the canvas',
      );
      assert.strictEqual(paths().length, 0);
    });

    test('other modifiers make them other shortcuts, and nothing to undo leaves them alone', async function (assert) {
      await setup();
      assert.false(await undoKey(), 'nothing to undo');
      await drag(...lShape());

      for (const modifiers of [
        {},
        NOT_MOD,
        { ...MOD, ...NOT_MOD },
        { ...MOD, altKey: true },
      ]) {
        assert.false(
          await pressShortcut('z', modifiers),
          JSON.stringify(modifiers),
        );
      }
      assert.false(
        await pressShortcut('Y', { ...MOD, shiftKey: true }),
        'Shift-Mod-y',
      );
      assert.strictEqual(paths().length, 1);
    });

    test('the shortcuts leave text fields their own undo', async function (assert) {
      await setup();
      await drag(...lShape());
      const input = document.createElement('input');
      canvas().after(input);

      assert.false(await pressShortcut('z', MOD, input));
      assert.strictEqual(paths().length, 1);
      input.remove();
    });

    test('mid-drag, undo and redo do nothing', async function (assert) {
      await setup();
      await drag([100, 500], [300, 500]);
      await drag(...lShape());
      await click('[aria-label="Undo"]');
      const p = await press([100, 300]);
      await p.move(300, 300);
      edits = [];

      await undoKey();
      await redoKey();
      assert.deepEqual(edits, []);
      await p.up();
      assert.strictEqual(paths().length, 2, 'the first and the new stroke');
      assert.dom('[aria-label="Redo"]').isDisabled();
    });

    test('other paths passed clear the history', async function (assert) {
      const state = await setupState(TWO_PATHS);
      await drag(...lShape());
      await click('[aria-label="Undo"]');

      state.paths = drawingOf('M0 0L5 5');
      await settled();
      assert.dom('[aria-label="Undo"]').isDisabled();
      assert.dom('[aria-label="Redo"]').isDisabled();
    });

    test(`the history keeps the last ${HISTORY_DEPTH} edits`, async function (assert) {
      await setup(drawingOf('M100 100L200 100'), 'Select');
      await drag(path(0), [150, 100]);
      for (let i = 0; i <= HISTORY_DEPTH; i++) {
        await select('[aria-label="Size"]', i % 2 ? '4' : '8');
      }

      for (let i = 0; i < HISTORY_DEPTH; i++) {
        await click('[aria-label="Undo"]');
      }
      assert.dom('[aria-label="Undo"]').isDisabled();
      assert
        .dom(path(0))
        .hasAttribute('stroke-width', '8', 'the first edit is kept');
    });
  });

  module('scaling and rotating', function () {
    // An L, right from (100, 100) to (300, 100), then down to (300, 200):
    // its box is 200 wide and 100 tall, centred on (200, 150).
    const ELL = 'M100 100L300 100L300 200';
    const ELL_BOX = 'M100 100L300 100L300 200L100 200Z';

    /**
     * Clicks a path with the select tool, selecting it.
     *
     * @param index - which path, from the bottom
     * @param x - where, in drawing units
     * @param y - where, in drawing units
     */
    async function clickPath(index: number, x: number, y: number) {
      await drag(path(index), [x, y]);
    }

    /**
     * @param px - screen pixels
     * @returns how many drawing units span them
     */
    const units = (px: number) => px / pxPerUnit();

    /**
     * @returns where to press to turn the box from just outside its top right
     *          corner, 30 units out along its diagonal, and its center,
     *          from its handles
     */
    function rotateGrip(): { from: [number, number]; center: Point } {
      const [tl, tr, br] = boxHandles();
      if (!tl || !tr || !br) throw new Error('the box has no handles');
      const center = { x: (tl.x + br.x) / 2, y: (tl.y + br.y) / 2 };
      const dx = tr.x - center.x;
      const dy = tr.y - center.y;
      const out = 30 / Math.hypot(dx, dy);
      return { from: [tr.x + dx * out, tr.y + dy * out], center };
    }

    /**
     * @param point - the point
     * @param center - the fixed point
     * @param degrees - the turn, clockwise
     * @returns where the point ends up
     */
    function turned(
      point: [number, number],
      center: Point,
      degrees: number,
    ): [number, number] {
      const [x, y] = point;
      const radians = (degrees * Math.PI) / 180;
      const dx = x - center.x;
      const dy = y - center.y;
      return [
        center.x + dx * Math.cos(radians) - dy * Math.sin(radians),
        center.y + dx * Math.sin(radians) + dy * Math.cos(radians),
      ];
    }

    /**
     * Turns the selection by dragging from just outside its box's top right
     * corner (see `rotateGrip`), about the box's center.
     *
     * @param degrees - the turn, clockwise
     */
    async function rotateBy(degrees: number): Promise<void> {
      const { from, center } = rotateGrip();
      await drag(from, turned(from, center, degrees));
    }

    module('the bounding box', function () {
      test('a selected path is framed by its tight bounds, with a handle at each corner', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        assert.dom(BOX).doesNotExist('with nothing selected');

        await clickPath(0, 200, 100);

        assert.dom(BOX).exists({ count: 1 });
        assert.dom(BOX).hasClass('stroke-primary-500');
        assert.strictEqual(boxOutline(), ELL_BOX);
        assert.dom(BOX_OUTLINE).hasAttribute('stroke-dasharray', '4 3');
        assert.dom(BOX_OUTLINE).hasAttribute('fill', 'none');
        assert.deepEqual(handleData(), [
          'M100 100h0',
          'M300 100h0',
          'M300 200h0',
          'M100 200h0',
        ]);
        assert.dom(BOX_HANDLE).hasAttribute('stroke-width', '7');
        assert.dom(BOX_HANDLE).hasAttribute('stroke-linecap', 'square');
        assert.deepEqual(outlined(), [ELL], 'the path is outlined as before');
      });

      test('a curve is framed where it turns', async function (assert) {
        await setup(drawingOf(CURVE), 'Select');
        await clickPath(0, 200, 262.5);
        assert.strictEqual(
          boxOutline(),
          'M100 262.5L300 262.5L300 300L100 300Z',
          'not out to its handles',
        );
      });

      test('a straight line is framed by a box with no height', async function (assert) {
        await setup(drawingOf('M100 100L200 100'), 'Select');
        await clickPath(0, 150, 100);
        assert.strictEqual(boxOutline(), 'M100 100L200 100L200 100L100 100Z');
        assert.dom(`${BOX} rect`).doesNotExist();
      });

      test('several selected paths are framed together', async function (assert) {
        await setup(
          drawingOf('M100 100L200 100', 'M100 300L200 300'),
          'Select',
        );
        await clickPath(0, 150, 100);
        await drag(path(1), SHIFT, [150, 300]);

        assert.dom(BOX).exists({ count: 1 });
        assert.strictEqual(boxOutline(), 'M100 100L200 100L200 300L100 300Z');
      });

      test('there is no box during a marquee', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        const p = await press([20, 20]);
        await p.move(400, 300);
        assert.dom(MARQUEE).exists();
        assert.dom(BOX).doesNotExist('during a marquee');
        await p.up();
        assert.strictEqual(boxOutline(), ELL_BOX, 'around what it selected');

        await drag([600, 350]);
        assert.dom(BOX).doesNotExist('once deselected');
      });

      test('there is no box around a dot', async function (assert) {
        await setup(drawingOf('M150 150L150 150'), 'Select');
        await clickPath(0, 150, 150);

        assert.deepEqual(outlined(), ['M150 150L150 150']);
        assert.dom(BOX).doesNotExist();
      });

      test('the box follows a move', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await drag(path(0), [200, 100], [250, 150]);

        assert.strictEqual(boxOutline(), 'M150 150L350 150L350 250L150 250Z');
      });
    });

    module('the cursor', function () {
      test('hovering a handle shows a scale cursor along its diagonal', async function (assert) {
        await setup(drawingOf('M100 100L200 200'), 'Select');
        await clickPath(0, 150, 150);

        await hover([200, 200]);
        assert.true(decodedCursor().startsWith('url("data:image/svg+xml,'));
        assert.true(decodedCursor().includes('rotate(45 16 16)'), 'turned');
        assert.true(cursorOver().endsWith(' 10 10, nwse-resize'));

        await hover([100, 200]);
        assert.true(decodedCursor().includes('rotate(135 16 16)'));
        assert.true(cursorOver().endsWith('nesw-resize'));

        await hover([150, 300]);
        assert.strictEqual(cursorOver(), 'default', 'off the handles');
      });

      test("on a straight box, a handle's cursor is at 45°, however wide the box", async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        // Not along its diagonal, atan(50 / 100), about 27°.
        await hover([300, 200]);
        assert.true(decodedCursor().includes('rotate(45 16 16)'));
        await hover([300, 100]);
        assert.true(decodedCursor().includes('rotate(315 16 16)'));
        await hover([100, 100]);
        assert.true(decodedCursor().includes('rotate(225 16 16)'));
        await hover([100, 200]);
        assert.true(decodedCursor().includes('rotate(135 16 16)'));
      });

      test("on a turned box, a handle's cursor runs along its diagonal", async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        await rotateBy(30);
        const [, tr] = boxHandles();
        if (!tr) throw new Error('the box has no handles');

        await hover([tr.x, tr.y]);

        // 30° on from the top right corner's diagonal, about -27°.
        assert.true(decodedCursor().includes('rotate(3 16 16)'));
      });

      test("a handle's cursor shows over a path under it", async function (assert) {
        await setup(drawingOf('M100 100L200 200'), 'Select');
        await clickPath(0, 150, 150);

        await hover(path(0), [200, 200]);
        assert.true(cursorOver(path(0)).startsWith('url('));
        assert.strictEqual(cursorOver(path(0)), cursorOver());

        await hover(path(0), [150, 150]);
        assert.strictEqual(cursorOver(path(0)), 'pointer', 'off the handle');
      });

      test('a handle is hovered within a few pixels of it on screen', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        await hover([300 - units(5), 200 - units(5)]);
        assert.true(cursorOver().startsWith('url('), '5px in');
        await hover([300 - units(7), 200]);
        assert.strictEqual(cursorOver(), 'pointer', '7px in');
        await hover([300 + units(5), 200 + units(5)]);
        assert.true(cursorOver().startsWith('url('), '5px out');
      });

      test('with no box, hovering changes nothing', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await hover([300, 200]);
        assert.strictEqual(cursorOver(), 'default', 'nothing selected');

        await clickPath(0, 200, 100);
        await hover([300, 200]);
        assert.true(cursorOver().startsWith('url('));
        // Deselecting lifts the pointer, which then hovers with no box.
        await drag([600, 350]);
        await hover([300, 200]);
        assert.strictEqual(cursorOver(), 'default', 'deselected');
      });

      test('a scale keeps its cursor wherever the pointer goes, and a lifted mouse hovers', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        let p = await press([300, 200]);
        assert.true(decodedCursor().includes('rotate(45 16 16)'), 'pressed');
        await p.move(200, 150);
        assert.true(
          decodedCursor().includes('rotate(45 16 16)'),
          'off the handles',
        );
        await p.up();
        assert.strictEqual(
          boxOutline(),
          'M100 100L200 100L200 150L100 150Z',
          'it was halved',
        );
        assert.true(
          decodedCursor().includes('rotate(45 16 16)'),
          'lifted on its handle, it hovers there',
        );

        p = await press([200, 150]);
        await p.cancel();
        assert.strictEqual(
          cursorOver(),
          'default',
          'a cancelled pointer is gone',
        );

        await hover([200, 150]);
        p = await press([200, 150]);
        await p.up({ pointerType: 'touch' });
        assert.strictEqual(cursorOver(), 'default', 'and so is a finger');
      });

      test('other paths passed mid-scale drop it, and its cursor goes when the pointer lifts', async function (assert) {
        const state = await setupState(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        const p = await press([300, 200]);
        await p.move(400, 200);

        state.paths = drawingOf('M0 0L10 10');
        await settled();
        const next = drawing();
        assert.true(cursorOver().startsWith('url('), 'until the pointer lifts');
        await triggerEvent(
          next,
          'pointermove',
          pointer(client(next, 450, 200)),
        );
        assert.dom(path(0)).hasAttribute('d', 'M0 0L10 10', 'nothing scales');
        await triggerEvent(next, 'pointerup', pointer(client(next, 450, 200)));

        assert.strictEqual(cursorOver(), 'default');
        assert.dom(BOX).doesNotExist();
        assert.deepEqual(edits, []);
      });

      test('a scale cursor follows the corner, mirrored or not', async function (assert) {
        await setup(drawingOf('M100 100L200 200'), 'Select');
        await clickPath(0, 150, 150);

        const p = await press([200, 200]);
        await p.move(300, 200, SHIFT);
        assert.true(
          decodedCursor().includes('rotate(45 16 16)'),
          'twice as wide, still at 45°',
        );
        await p.move(0, 200, SHIFT);
        assert.true(
          decodedCursor().includes('rotate(135 16 16)'),
          'mirrored across',
        );
        await p.move(0, 50);
        assert.true(
          decodedCursor().includes('rotate(225 16 16)'),
          'mirrored through the opposite corner',
        );
        await p.up();
      });
    });

    module('dragging inside the box', function () {
      // Two of three lines selected, framed from (100, 100) to (200, 300),
      // with the third, unselected, between them.
      const ENDS = ['M100 100L200 100', 'M100 300L200 300'];
      const MIDDLE = 'M100 200L200 200';

      /**
       * Draws the three lines, and selects the top and bottom ones.
       *
       * @param assert - QUnit's
       */
      async function selectEnds(assert: Assert): Promise<void> {
        await setup(THREE_PATHS, 'Select');
        await clickPath(0, 150, 100);
        await drag(path(2), SHIFT, [150, 300]);
        assertSelected(assert, ENDS);
      }

      /**
       * @param assert - QUnit's
       * @param expected - the selected paths' data
       */
      function assertSelected(assert: Assert, expected: string[]): void {
        assert.deepEqual(outlined(), expected);
      }

      test('a drag from empty canvas inside the box moves every selected path, as one edit', async function (assert) {
        await selectEnds(assert);
        await drag([150, 150], [160, 160], [180, 190]);

        const moved = ['M130 140L230 140', 'M130 340L230 340'];
        assertSelected(assert, moved);
        assert.deepEqual(pathData(), [moved[0], MIDDLE, moved[1]]);
        assert.dom(MARQUEE).doesNotExist();
        assert.deepEqual(edits, [
          ['update', 'p0', { d: moved[0] }],
          ['update', 'p2', { d: moved[1] }],
        ]);

        await undoKey();
        assert.deepEqual(pathData(), [ENDS[0], MIDDLE, ENDS[1]]);
        assertSelected(assert, ENDS);
      });

      test('it moves a lone path, zoomed and panned', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await wheel([400, 300], { deltaY: -300 });
        await drag({ button: 1 }, [300, 200], [320, 230]);
        assert.true(pxPerUnit() > 0.5, 'zoomed in');
        await clickPath(0, 200, 100);
        await drag([150, 170], [160, 190]);

        assert.dom(path(0)).hasAttribute('d', 'M110 120L310 120L310 220');
      });

      test('a turned box is dragged by its inside, not its bounds', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        await rotateBy(45);

        // Its bounds' bottom left, outside it.
        await hover([115, 235]);
        assert.strictEqual(cursorOver(), 'default');
        // Near its center, (200, 150).
        await hover([200, 160]);
        assert.strictEqual(cursorOver(), 'pointer');
        await drag([200, 160], [220, 160]);
        assert.strictEqual(edits.length, 2, 'the turn, then the move');
        assert.strictEqual(boxDirection(), 45);
      });

      test('a drag from an unselected path inside the box moves the selection, not it', async function (assert) {
        await selectEnds(assert);
        await drag(path(1), [150, 200], [160, 210]);

        assert.dom(path(1)).hasAttribute('d', MIDDLE);
        assertSelected(assert, ['M110 110L210 110', 'M110 310L210 310']);
      });

      test('an Alt-drag from inside the box drags copies', async function (assert) {
        await selectEnds(assert);
        await drag({ altKey: true }, [150, 150], [160, 160]);

        assert.strictEqual(paths().length, 5);
        assert.deepEqual(pathData().slice(0, 3), [ENDS[0], MIDDLE, ENDS[1]]);
        assertSelected(assert, ['M110 110L210 110', 'M110 310L210 310']);
      });

      test('a click inside the box, even a jittery one, deselects on empty canvas', async function (assert) {
        await selectEnds(assert);
        const p = await press([150, 150]);
        assertSelected(assert, ENDS);
        for (const [dx, dy] of JITTER) await p.nudge(dx, dy);
        await p.up();

        assertSelected(assert, []);
        assert.dom('[aria-label="Delete selected paths"]').isDisabled();
        assert.deepEqual(edits, []);
      });

      test('a click inside the box on an unselected path selects only it', async function (assert) {
        await selectEnds(assert);
        await drag(path(1), [150, 200]);

        assertSelected(assert, [MIDDLE]);
        assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
        assert.deepEqual(edits, []);
      });

      test('a click inside the box on a selected path keeps the selection', async function (assert) {
        await selectEnds(assert);
        await drag(path(0), [150, 100]);

        assertSelected(assert, ENDS);
        assert.deepEqual(edits, []);
      });

      test('with Shift, a press inside the box acts as it does anywhere', async function (assert) {
        await selectEnds(assert);
        await drag(SHIFT, [150, 150]);
        assertSelected(assert, ENDS);

        await drag(SHIFT, [130, 150], [160, 250]);
        assertSelected(assert, [...ENDS, MIDDLE]);
        assert.deepEqual(edits, [], 'a marquee, not a move');

        await drag(path(1), SHIFT, [150, 200]);
        assertSelected(assert, ENDS);
      });

      test('a drag from outside the box is still a marquee', async function (assert) {
        await selectEnds(assert);
        const p = await press([50, 180]);
        await p.move(150, 220);
        assert.dom(MARQUEE).exists();
        await p.up();

        assertSelected(assert, [MIDDLE]);
        assert.deepEqual(edits, []);
      });

      test('Escape puts a drag from inside the box back, keeping the selection', async function (assert) {
        await selectEnds(assert);
        const p = await press([150, 150]);
        await p.move(180, 190);
        await pressShortcut('Escape', {}, canvas());
        await p.up();

        assertSelected(assert, ENDS);
        assert.deepEqual(pathData(), [ENDS[0], MIDDLE, ENDS[1]]);
        assert.deepEqual(edits, []);
      });

      test('the cursor is a pointer inside the box, and through a drag from there', async function (assert) {
        await selectEnds(assert);
        await hover([150, 150]);
        assert.strictEqual(cursorOver(), 'pointer');
        assert.strictEqual(cursorOver(drawing()), 'pointer');
        await hover([400, 150]);
        assert.strictEqual(cursorOver(), 'default', 'outside');
        await hover([200, 300]);
        assert.true(cursorOver().startsWith('url('), 'on a handle');

        const p = await press([150, 150]);
        assert.strictEqual(cursorOver(), 'pointer', 'pressed');
        await p.move(400, 150);
        assert.strictEqual(cursorOver(), 'pointer', 'dragged');
        await p.up();
        assert.strictEqual(cursorOver(), 'pointer', 'lifted, still inside');
      });

      test('the cursor goes as the selection does', async function (assert) {
        await selectEnds(assert);
        await drag([150, 150]);
        assert.strictEqual(cursorOver(), 'default', 'a click deselected');

        await selectAgain();
        await pressShortcut('Escape', {}, canvas());
        assert.strictEqual(cursorOver(), 'default', 'Escape deselected');

        await selectAgain();
        await click('[aria-label="Direct selection"]');
        assert.strictEqual(cursorOver(), 'default', 'direct selection');

        await click('[aria-label="Select"]');
        await hover([150, 150]);
        assert.strictEqual(cursorOver(), 'pointer');
        await click('[aria-label="Marker"]');
        assert.strictEqual(cursorOver(), 'crosshair', 'the marker');

        /**
         * Selects the ends again, and hovers inside their box.
         */
        async function selectAgain(): Promise<void> {
          await clickPath(0, 150, 100);
          await drag(path(2), SHIFT, [150, 300]);
          await hover([150, 150]);
          assert.strictEqual(cursorOver(), 'pointer');
        }
      });
    });

    module('scaling', function () {
      test('dragging a corner scales the selection proportionally from the opposite corner', async function (assert) {
        await setup(drawingOf({ d: ELL, strokeWidth: 8 }), 'Select');
        await clickPath(0, 200, 100);

        await drag([300, 200], [400, 200]);

        // Dragged 100 right, the corner goes 7/5 as far along the diagonal.
        assert.dom(path(0)).hasAttribute('d', 'M100 100L380 100L380 240');
        assert.dom(path(0)).hasAttribute('stroke-width', '8');
        assert.strictEqual(edits.length, 1, 'as one edit');
        assert.deepEqual(outlined(), ['M100 100L380 100L380 240']);
        assert.strictEqual(boxOutline(), 'M100 100L380 100L380 240L100 240Z');
      });

      test('a top left corner scales from the bottom right', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        await drag([100, 100], [0, 100]);

        assert.dom(path(0)).hasAttribute('d', 'M20 60L300 60L300 200');
      });

      test('with Shift, each side scales alone, even pressed or let go mid-drag', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        const FREE = 'M100 100L400 100L400 200';
        const PROPORTIONAL = 'M100 100L380 100L380 240';

        const p = await press([300, 200]);
        await p.move(400, 200, SHIFT);
        assert.dom(path(0)).hasAttribute('d', FREE, 'with Shift held');
        await p.move(400, 200);
        assert.dom(path(0)).hasAttribute('d', PROPORTIONAL, 'let go');

        await triggerKeyEvent(canvas(), 'keydown', 'Shift', { shiftKey: true });
        assert.dom(path(0)).hasAttribute('d', FREE, 'pressed, without moving');
        await triggerKeyEvent(canvas(), 'keyup', 'Shift');
        assert.dom(path(0)).hasAttribute('d', PROPORTIONAL, 'let go again');

        await p.up();
        assert.strictEqual(edits.length, 1, 'as one edit');
      });

      test('Shift does nothing without a scale past its threshold', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        await triggerKeyEvent(canvas(), 'keydown', 'Shift', { shiftKey: true });
        await triggerKeyEvent(canvas(), 'keyup', 'Shift');

        let p = await press([300, 200]);
        await triggerKeyEvent(canvas(), 'keydown', 'Shift', { shiftKey: true });
        await triggerKeyEvent(canvas(), 'keyup', 'Shift');
        await p.up();

        p = await press(path(0), [200, 100]);
        await p.move(210, 110);
        await triggerKeyEvent(canvas(), 'keydown', 'Shift', { shiftKey: true });
        await triggerKeyEvent(canvas(), 'keyup', 'Shift');
        await p.up();

        assert.dom(path(0)).hasAttribute('d', 'M110 110L310 110L310 210');
        assert.strictEqual(edits.length, 1, 'only the move');
      });

      test('a corner dragged past the opposite one mirrors the selection', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        await drag([300, 200], [-100, 0]);

        assert.dom(path(0)).hasAttribute('d', 'M100 100L-100 100L-100 0');
      });

      test('a scale never collapses the selection', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        await drag([300, 200], [100, 100]);

        const [width] = boxSides();
        assert.true(
          Math.abs(width * pxPerUnit() - 1) < 0.1,
          `it stays a pixel wide (${width * pxPerUnit()})`,
        );
      });

      test('a click on a handle, or a drag back where it started, is no edit', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        await pressAndMove([300, 200]);
        assert.dom(path(0)).hasAttribute('d', ELL);
        assert.deepEqual(outlined(), [ELL], 'still selected');

        await drag([300, 200], [400, 300], [300, 200]);
        assert.dom(path(0)).hasAttribute('d', ELL, 'as written');
        assert.deepEqual(edits, []);
      });

      test('a straight line scales along its length', async function (assert) {
        await setup(drawingOf('M100 100L200 100'), 'Select');
        await clickPath(0, 150, 100);
        await drag([200, 100], [300, 100]);
        assert.dom(path(0)).hasAttribute('d', 'M100 100L300 100');
      });

      test('a small box gives way to its path, which a press moves', async function (assert) {
        await setup(drawingOf('M100 100L120 110'), 'Select');
        await clickPath(0, 110, 105);

        await drag(path(0), [100, 100], [150, 150]);

        assert.dom(path(0)).hasAttribute('d', 'M150 150L170 160');
      });
    });

    module('rotating', function () {
      test('just outside a corner, the cursor turns the box, even over another path', async function (assert) {
        // The other path runs 20 units, 8 to 10 pixels, above the corner.
        await setup(drawingOf(ELL, 'M280 80L400 80'), 'Select');
        await clickPath(0, 200, 100);

        await hover(path(1), [300, 80]);
        assert.true(cursorOver(path(1)).endsWith(' 10 10, grab'));
        assert.true(decodedCursor().includes('rotate(315 16 16)'));

        await pressAndMove(path(1), [300, 80]);
        assert.deepEqual(outlined(), [ELL], 'a click selects nothing');
        assert.deepEqual(edits, []);

        await drag([300, 80], [270, 250]);
        assert.dom(path(0)).hasAttribute('d', 'M250 50L250 250L150 250');
        assert.dom(path(1)).hasAttribute('d', 'M280 80L400 80');
        assert.strictEqual(edits.length, 1, 'as one edit');
      });

      test('dragging outside a corner turns the selection about its center, and the box with it', async function (assert) {
        await setup(drawingOf({ d: ELL, strokeWidth: 8 }), 'Select');
        await clickPath(0, 200, 100);

        await rotateBy(90);

        assert.dom(path(0)).hasAttribute('d', 'M250 50L250 250L150 250');
        assert.dom(path(0)).hasAttribute('stroke-width', '8');
        assert.deepEqual(outlined(), ['M250 50L250 250L150 250']);
        assert.deepEqual(
          handleData(),
          ['M250 50h0', 'M250 250h0', 'M150 250h0', 'M150 50h0'],
          'its top left corner is turned to the top right',
        );
        assert.strictEqual(boxDirection(), 90);
      });

      test('a nudge and an Alt-drag keep the box turned', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        await rotateBy(90);

        await pressShortcut('ArrowRight', {}, canvas());
        assert.dom(path(0)).hasAttribute('d', 'M251 50L251 250L151 250');
        assert.strictEqual(boxDirection(), 90, 'a nudge');

        await drag(path(0), { altKey: true }, [251, 150], [301, 150]);
        assert.strictEqual(paths().length, 2);
        assert.deepEqual(outlined(), ['M301 50L301 250L201 250']);
        assert.strictEqual(boxDirection(), 90, 'an Alt-drag');
      });

      test('grouping and ungrouping keep the box turned', async function (assert) {
        await setup(drawingOf(ELL, 'M100 300L200 300'), 'Select');
        await drag([50, 50], [350, 350]);
        await rotateBy(90);

        await pressShortcut('g', MOD);
        assert.strictEqual(boxDirection(), 90, 'grouped');
        await pressShortcut('G', { ...MOD, shiftKey: true });
        assert.strictEqual(boxDirection(), 90, 'ungrouped');
        assert.strictEqual(
          edits.length,
          2 + 2 + 2,
          'turned, grouped, ungrouped',
        );
      });

      test('undo and redo turn the box back and forth with a rotate', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        await rotateBy(90);
        await drag(path(0), [250, 150], [260, 150]);

        await click('[aria-label="Undo"]');
        assert.strictEqual(boxDirection(), 90, 'a move keeps it turned');
        await click('[aria-label="Undo"]');
        assert.dom(path(0)).hasAttribute('d', ELL);
        assert.strictEqual(boxDirection(), 0);
        assert.deepEqual(handleData()[0], 'M100 100h0');

        await click('[aria-label="Redo"]');
        assert.dom(path(0)).hasAttribute('d', 'M250 50L250 250L150 250');
        assert.strictEqual(boxDirection(), 90);
      });

      test('a line turns about its middle', async function (assert) {
        await setup(drawingOf('M100 100L200 100'), 'Select');
        await clickPath(0, 150, 100);

        await drag([220, 100], [150, 170]);

        assert.dom(path(0)).hasAttribute('d', 'M150 50L150 150');
      });

      test('turning keeps its cursor, and on the center, the box stays as it was', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        const TURNED = 'M250 50L250 250L150 250';

        const p = await press([300, 80]);
        await p.move(270, 250);
        assert.dom(path(0)).hasAttribute('d', TURNED);
        assert.true(cursorOver().endsWith('grab'));
        // A quarter turn leaves the box straight, its top right corner at
        // the bottom right, so the cursor is at 45°.
        assert.true(decodedCursor().includes('rotate(45 16 16)'));

        await p.move(200, 150);
        assert.dom(path(0)).hasAttribute('d', TURNED, 'on the center');
        await p.up();

        assert.dom(path(0)).hasAttribute('d', TURNED);
        assert.strictEqual(boxDirection(), 90);
        assert.strictEqual(edits.length, 1);
      });

      test('with Shift, a turn snaps to the nearest 45°', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        const SHIFT = { shiftKey: true };

        let { from, center } = rotateGrip();
        await drag(from, [...turned(from, center, 30), SHIFT]);
        assert.strictEqual(boxDirection(), 45, '30° snaps to 45°');
        assert.deepEqual(boxSides(), [200, 100]);
        assert.strictEqual(edits.length, 1);

        // From where the last turn left it, so 70° more ends at 135°.
        ({ from, center } = rotateGrip());
        await drag(from, [...turned(from, center, 70), SHIFT]);
        assert.strictEqual(boxDirection(), 135, '70° snaps to 90°');
        assert.strictEqual(edits.length, 2);
      });

      test('a quarter turn snapped with Shift turns exactly, its cursor at 45°', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        const { from, center } = rotateGrip();
        const to = turned(from, center, 80);

        const p = await press(from);
        await p.move(...to);
        assert.true(
          decodedCursor().includes('rotate(53 16 16)'),
          'unsnapped, 80° on from about -27°',
        );
        await p.move(...to, SHIFT);
        assert.true(decodedCursor().includes('rotate(45 16 16)'), 'snapped');
        await p.up();

        assert.dom(path(0)).hasAttribute('d', 'M250 50L250 250L150 250');
      });

      test('a small turn with Shift snaps to none, and is no edit', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        const { from, center } = rotateGrip();

        await drag(from, [...turned(from, center, 10), SHIFT]);

        assert.dom(path(0)).hasAttribute('d', ELL, 'as written');
        assert.strictEqual(boxDirection(), 0);
        assert.deepEqual(edits, []);
      });

      test('Shift snaps a turn, pressed or let go mid-drag', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        const { from, center } = rotateGrip();
        const to = turned(from, center, 30);

        const p = await press(from);
        await p.move(...to, SHIFT);
        assert.strictEqual(boxDirection(), 45, 'with Shift held');
        await p.move(...to);
        assert.strictEqual(boxDirection(), 30, 'let go');

        await triggerKeyEvent(canvas(), 'keydown', 'Shift', { shiftKey: true });
        assert.strictEqual(boxDirection(), 45, 'pressed, without moving');
        assert.true(decodedCursor().includes('rotate(18 16 16)'), 'its cursor');
        await triggerKeyEvent(canvas(), 'keyup', 'Shift');
        assert.strictEqual(boxDirection(), 30, 'let go again');

        await p.up();
        assert.strictEqual(edits.length, 1, 'as one edit');
        assert.strictEqual(boxDirection(), 30);
      });

      test('a click outside a corner, or a turn back where it started, is no edit', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);

        await pressAndMove([320, 80]);
        assert.dom(path(0)).hasAttribute('d', ELL);

        await drag([320, 80], [270, 250], [320, 80]);
        assert.dom(path(0)).hasAttribute('d', ELL, 'as written');
        assert.strictEqual(boxDirection(), 0, 'the box is straight again');
        assert.deepEqual(edits, []);
      });

      test('the box stays turned through a move, and scales along its turned sides', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        await rotateBy(45);
        assert.strictEqual(boxDirection(), 45);
        assert.deepEqual(boxSides(), [200, 100]);

        // The middle of its top side, which the first segment runs along.
        const [tl, tr] = boxHandles();
        if (!tl || !tr) throw new Error('the box has no handles');
        const middle: [number, number] = [(tl.x + tr.x) / 2, (tl.y + tr.y) / 2];
        await drag(path(0), middle, [middle[0] + 10, middle[1] + 20]);
        assert.strictEqual(boxDirection(), 45, 'moved');
        assert.deepEqual(boxSides(), [200, 100]);

        // Its top right handle, dragged freely 100 along its top side.
        const [, handle] = boxHandles();
        if (!handle) throw new Error('the box has no handles');
        const along = 100 / Math.SQRT2;
        await drag(
          [handle.x, handle.y],
          [handle.x + along, handle.y + along, SHIFT],
        );
        assert.strictEqual(boxDirection(), 45, 'scaled');
        assert.deepEqual(boxSides(), [300, 100], 'along its top side only');
        assert.strictEqual(
          allNodes(parseShape(path(0).getAttribute('d') ?? '')).length,
          3,
          'with every anchor',
        );
      });

      /**
       * @param index - which path, from the bottom
       * @returns where to click it to select it:  the middle of its first
       *          segment, wherever it's been moved, which is never
       *          a box's corner
       */
      function onPath(index: number): [number, number] {
        const [a, b] = allNodes(
          parseShape(path(index).getAttribute('d') ?? ''),
        ).map(({ point }) => point);
        if (!a || !b) throw new Error(`path ${index} has no segment`);
        return [(a.x + b.x) / 2, (a.y + b.y) / 2];
      }

      test('deselecting straightens the box, as does choosing another tool', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        await rotateBy(30);
        assert.strictEqual(boxDirection(), 30);

        await drag([600, 350]);
        await drag(path(0), onPath(0));
        assert.strictEqual(boxDirection(), 0, 'deselected and reselected');

        await rotateBy(30);
        await click('[aria-label="Marker"]');
        await click('[aria-label="Select"]');
        assert.dom(BOX).doesNotExist('the marker drops the selection');
        await drag(path(0), onPath(0));
        assert.strictEqual(boxDirection(), 0);
      });

      test('Shift-adding or Shift-removing a path straightens the box', async function (assert) {
        await setup(drawingOf(ELL, 'M100 300L200 300'), 'Select');
        await clickPath(0, 200, 100);
        await rotateBy(30);

        await drag(path(1), SHIFT, onPath(1));
        assert.strictEqual(outlined().length, 2);
        assert.strictEqual(boxDirection(), 0, 'Shift-adding');

        await rotateBy(30);
        assert.strictEqual(boxDirection(), 30);
        await drag(path(1), SHIFT, onPath(1));
        assert.strictEqual(outlined().length, 1);
        assert.strictEqual(boxDirection(), 0, 'Shift-removing');
      });

      test('a marquee straightens the box, unless it adds nothing', async function (assert) {
        await setup(drawingOf(ELL), 'Select');
        await clickPath(0, 200, 100);
        await rotateBy(30);

        await drag(SHIFT, [600, 350]);
        assert.strictEqual(boxDirection(), 30, 'a Shift-click adding nothing');

        await drag([20, 20], [700, 390]);
        assert.strictEqual(outlined().length, 1);
        assert.strictEqual(boxDirection(), 0, 'a marquee');
      });
    });
  });

  module('changes made elsewhere', function () {
    /**
     * How often the editor handed over its handle.
     */
    let readies: number;

    /**
     * Renders the editor as `setup` does, with `@onReady`.
     *
     * @param given - the paths
     * @param tool - the tool's label
     * @returns the handle it hands over
     */
    async function setupRemote(
      given: readonly Path[],
      tool?: 'Select' | 'Pan' | 'Marker',
    ): Promise<RemotePaths> {
      readies = 0;
      let remote: RemotePaths | undefined;
      /**
       * @param handle - draws changes made elsewhere
       */
      const onReady = (handle: RemotePaths): void => {
        readies++;
        remote = handle;
      };
      await render(
        <template>
          <WhiteboardEditor
            class="h-250 w-400"
            @paths={{given}}
            @onCreate={{onCreate}}
            @onUpdate={{onUpdate}}
            @onDelete={{onDelete}}
            @onDragChange={{onDragChange}}
            @onReady={{onReady}}
          />
        </template>,
      );
      if (tool) await click(`[aria-label="${tool}"]`);
      return present(remote, 'the handle');
    }

    /**
     * @returns the drawn paths' IDs, bottom to top
     */
    function ids(): (string | undefined)[] {
      return paths().map((element) => element.dataset['id']);
    }

    test('put draws a changed path in place, reporting nothing', async function (assert) {
      const remote = await setupRemote(TWO_PATHS);
      const drawn = paths();

      remote.put({
        id: 'p0',
        strokeColor: 'text-danger-500',
        strokeWidth: 16,
        d: 'M1 1L2 2',
      });
      await settled();

      assert.strictEqual(readies, 1);
      assert.deepEqual(paths(), drawn, 'the same elements, in order');
      assert.dom(path(0)).hasAttribute('d', 'M1 1L2 2');
      assert.dom(path(0)).hasAttribute('class', 'text-danger-500');
      assert.dom(path(0)).hasAttribute('stroke-width', '16');
      assert.deepEqual(edits, []);
    });

    test('put draws groups changed elsewhere, which the select tool takes whole', async function (assert) {
      const remote = await setupRemote(THREE_PATHS, 'Select');
      const group = '0f6e1c2d-3b4a-4596-8a7b-6c5d4e3f2a1b';

      for (const id of ['p0', 'p2']) {
        const stored = present(
          THREE_PATHS.find((given) => given.id === id),
          id,
        );
        remote.put({ ...stored, groupIds: [group] });
      }
      await settled();

      assert.deepEqual(
        paths().map((element) => element.getAttribute('data-groups')),
        [group, null, group],
      );
      await drag(path(2), [150, 300]);
      assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);

      remote.put(present(THREE_PATHS[0], 'p0'));
      await settled();
      assert.dom(path(0)).doesNotHaveAttribute('data-groups', 'ungrouped');
      await drag([600, 50]);
      await drag(path(2), [150, 300]);
      assert.deepEqual(outlined(), ['M100 300L200 300']);
      assert.deepEqual(edits, []);
    });

    test('put draws a path not drawn yet on top', async function (assert) {
      const remote = await setupRemote(TWO_PATHS);
      const added: Path = {
        id: 'new',
        strokeColor: 'text-primary-500',
        strokeWidth: 2,
        d: 'M5 5L6 6',
      };

      remote.put(added);
      await settled();

      assert.deepEqual(ids(), ['p0', 'p1', 'new']);
      assert.deepEqual(
        Object.fromEntries(
          [...path(2).attributes].map(({ name, value }) => [name, value]),
        ),
        {
          'data-id': 'new',
          d: 'M5 5L6 6',
          class: 'text-primary-500',
          stroke: 'currentColor',
          'stroke-width': '2',
          fill: 'none',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
      );
      assert.deepEqual(edits, []);
    });

    test('put outlines a selected path as it is now, and shows its style', async function (assert) {
      const remote = await setupRemote(TWO_PATHS, 'Select');
      await drag(path(1), [150, 300]);

      remote.put({
        ...present(TWO_PATHS[1], 'a path'),
        strokeColor: 'text-danger-500',
        d: 'M100 350L200 350',
      });
      await settled();

      assert.deepEqual(outlined(), ['M100 350L200 350']);
      assert
        .dom('[aria-label="Color"] selectedcontent .bg-danger-500')
        .exists();
      assert.deepEqual(edits, []);
    });

    test('remove takes a path off the drawing and the selection', async function (assert) {
      const remote = await setupRemote(THREE_PATHS, 'Select');
      await drag([50, 50], [250, 250]);
      assert.strictEqual(outlined().length, 2);

      remote.remove('p0');
      remote.remove('unknown');
      await settled();

      assert.deepEqual(ids(), ['p1', 'p2']);
      assert.deepEqual(outlined(), ['M100 200L200 200']);
      assert.deepEqual(edits, []);
    });

    test('remove keeps the history', async function (assert) {
      const remote = await setupRemote(TWO_PATHS);
      await drag(...lShape());
      const [, created] = present(edits[0], 'the create') as ['create', Path];
      edits = [];

      remote.remove('p0');
      await settled();
      assert.dom('[aria-label="Undo"]').isEnabled();

      await click('[aria-label="Undo"]');
      assert.deepEqual(ids(), ['p1']);
      assert.deepEqual(edits, [['delete', created.id]]);
    });

    test('undo reports nothing for a path already as it was', async function (assert) {
      const remote = await setupRemote(TWO_PATHS, 'Select');
      await drag(path(1), [150, 300], [150, 350]);
      await click('[aria-label="Marker"]');
      await drag(...lShape());
      const [, created] = present(edits.at(-1), 'the create') as [
        'create',
        Path,
      ];

      remote.remove(created.id);
      remote.put(present(TWO_PATHS[1], 'p1'));
      await settled();
      edits = [];
      await click('[aria-label="Undo"]');
      await click('[aria-label="Undo"]');

      assert.deepEqual(ids(), ['p0', 'p1']);
      assert.dom(path(1)).hasAttribute('d', 'M100 300L200 300');
      assert.deepEqual(edits, [], 'one gone, the other moved back');
    });

    test('sync draws the list in place, reordering, adding and removing, keeping the selection', async function (assert) {
      const remote = await setupRemote(THREE_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      const [p0, , p2] = paths();

      remote.sync([
        present(THREE_PATHS[2], 'a path'),
        { ...present(THREE_PATHS[0], 'a path'), d: 'M100 120L200 120' },
        {
          id: 'p3',
          strokeColor: 'text-primary-500',
          strokeWidth: 2,
          d: 'M0 0L9 9',
        },
      ]);
      await settled();

      assert.deepEqual(ids(), ['p2', 'p0', 'p3']);
      assert.strictEqual(path(0), p2, 'the same elements');
      assert.strictEqual(path(1), p0);
      assert.dom(path(1)).hasAttribute('d', 'M100 120L200 120');
      assert.dom(path(2)).hasAttribute('stroke-width', '2');
      assert.deepEqual(outlined(), ['M100 120L200 120']);
      assert.deepEqual(edits, []);
    });

    test('sync drops a selected path it removes', async function (assert) {
      const remote = await setupRemote(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);

      remote.sync([present(TWO_PATHS[1], 'a path')]);
      await settled();

      assert.deepEqual(ids(), ['p1']);
      assert.dom(OUTLINE).doesNotExist();
      assert.dom('[aria-label="Delete selected paths"]').isDisabled();
    });

    test('sync keeps the history, and undo writes the earlier values back', async function (assert) {
      const remote = await setupRemote(THREE_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      await select('[aria-label="Size"]', '16');
      edits = [];

      // As stored, with the edit made here and one made elsewhere.
      remote.sync(
        THREE_PATHS.map((given) =>
          given.id === 'p0'
            ? { ...given, strokeWidth: 16, strokeColor: 'text-primary-500' }
            : given,
        ),
      );
      await settled();
      assert.dom('[aria-label="Undo"]').isEnabled();

      await click('[aria-label="Undo"]');
      assert.deepEqual(edits, [
        ['update', 'p0', { strokeColor: 'text-danger-500', strokeWidth: 8 }],
      ]);
      assert.dom(path(0)).hasAttribute('stroke-width', '8');

      edits = [];
      await click('[aria-label="Redo"]');
      assert.deepEqual(edits, [['update', 'p0', { strokeWidth: 16 }]]);
    });

    test('other paths passed still draw afresh, clearing the history', async function (assert) {
      const state = await setupState(TWO_PATHS);
      await drag(...lShape());

      state.paths = drawingOf('M0 0L5 5');
      await settled();

      assert.dom('[aria-label="Undo"]').isDisabled();
    });
  });

  module('exporting', function (hooks) {
    /**
     * Keeps what would be downloaded, and downloads nothing.
     */
    class TestDownloadsService extends DownloadsService {
      /**
       * Every file, in order.
       */
      started: { blob: Blob; filename: string }[] = [];

      /**
       * @param blob - the file's contents
       * @param filename - what it would be saved as
       */
      start(blob: Blob, filename: string): void {
        this.started.push({ blob, filename });
      }
    }

    /**
     * The current test's.
     */
    let downloads: TestDownloadsService;

    hooks.beforeEach(function () {
      this.owner.register('service:downloads', TestDownloadsService);
      downloads = this.owner.lookup(
        'service:downloads',
      ) as TestDownloadsService;
    });

    hooks.afterEach(function () {
      document.documentElement.classList.remove('dark');
    });

    /**
     * @returns the button that opens the export menu
     */
    function exportButton(): HTMLButtonElement {
      return present(
        findAll('[role="toolbar"] button').find(
          (button) => button.textContent.trim() === 'Export',
        ),
        'the export button',
      ) as HTMLButtonElement;
    }

    /**
     * @returns the export menu
     */
    function menu(): HTMLElement {
      const id = exportButton().getAttribute('popovertarget') ?? '';
      return present(document.getElementById(id), 'the export menu');
    }

    /**
     * @param format - its label
     * @returns the menu's item
     */
    function item(format: 'SVG' | 'PNG' | 'JPEG'): HTMLButtonElement {
      return present(
        [...menu().querySelectorAll('button')].find(
          (button) => button.textContent.trim() === format,
        ),
        `the ${format} item`,
      );
    }

    /**
     * Opens the menu, and chooses the format.
     *
     * @param format - its label
     */
    async function exportAs(format: 'SVG' | 'PNG' | 'JPEG'): Promise<void> {
      await click(exportButton());
      await click(item(format));
    }

    /**
     * @returns the last SVG exported, parsed
     */
    async function exportedSvg(): Promise<Element> {
      const { blob } = present(downloads.started.at(-1), 'an export');
      return new DOMParser().parseFromString(await blob.text(), 'image/svg+xml')
        .documentElement;
    }

    /**
     * @param svg - an exported SVG
     * @returns each path's data, stroke and width
     */
    function strokes(svg: Element): (string | null)[][] {
      return [...svg.querySelectorAll('path')].map((element) =>
        ['d', 'stroke', 'stroke-width'].map((name) =>
          element.getAttribute(name),
        ),
      );
    }

    test('the export button ends the toolbar, with an icon, its name and a chevron', async function (assert) {
      await setup(TWO_PATHS);
      const button = exportButton();
      const icons = [...button.querySelectorAll('svg')];

      assert.dom(button).hasText('Export');
      assert.dom(button).hasAttribute('type', 'button');
      assert.dom(button).hasClass('drawing-menu-button');
      assert.true(
        find('[role="toolbar"]')?.lastElementChild?.contains(button),
        'it is in the last group',
      );
      assert.strictEqual(icons.length, 2);
      for (const icon of icons) assert.dom(icon).hasAria('hidden', 'true');
      assert
        .dom(icons[0]?.querySelector('path'))
        .hasAttribute(
          'd',
          'M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3',
        );
      assert.dom(menu()).hasAttribute('popover');
      assert.notStrictEqual(button.getAttribute('popovertarget'), '');
    });

    test('it opens a menu of SVG, PNG and JPEG, under the button', async function (assert) {
      await setup(TWO_PATHS);
      assert.false(menu().matches(':popover-open'));

      await click(exportButton());
      assert.true(menu().matches(':popover-open'));
      assert.deepEqual(
        [...menu().querySelectorAll('button')].map((button) =>
          button.textContent.trim(),
        ),
        ['SVG', 'PNG', 'JPEG'],
      );
      const below = exportButton().getBoundingClientRect();
      const shown = menu().getBoundingClientRect();
      assert.true(shown.top >= below.bottom, 'below it');
      assert.strictEqual(
        Math.round(shown.right),
        Math.round(below.right),
        'its right edge on the button’s',
      );

      await click(exportButton());
      assert.false(menu().matches(':popover-open'), 'the button closes it');
      assert.deepEqual(downloads.started, [], 'opening exports nothing');
    });

    test('it is disabled with nothing drawn, and follows edits', async function (assert) {
      await setup();
      assert.dom(exportButton()).isDisabled('a new board');

      await drag(...lShape());
      assert.dom(exportButton()).isEnabled('a stroke');
      await click('[aria-label="Undo"]');
      assert.dom(exportButton()).isDisabled('undone');
      await click('[aria-label="Redo"]');
      assert.dom(exportButton()).isEnabled('redone');

      await click('[aria-label="Select"]');
      await drag(path(0), [200, 100]);
      await click('[aria-label="Delete selected paths"]');
      assert.dom(exportButton()).isDisabled('deleted');
    });

    test('it follows other paths passed, and changes made elsewhere', async function (assert) {
      const state = await setupState(TWO_PATHS);
      assert.dom(exportButton()).isEnabled();
      state.paths = [];
      await settled();
      assert.dom(exportButton()).isDisabled('other paths');

      const noPaths: Path[] = [];
      let remote: RemotePaths | undefined;
      /**
       * @param handle - draws changes made elsewhere
       */
      const onReady = (handle: RemotePaths): void => {
        remote = handle;
      };
      await render(
        <template>
          <WhiteboardEditor
            class="h-250 w-400"
            @paths={{noPaths}}
            @onCreate={{onCreate}}
            @onUpdate={{onUpdate}}
            @onDelete={{onDelete}}
            @onReady={{onReady}}
          />
        </template>,
      );
      const handle = present(remote, 'the handle');
      assert.dom(exportButton()).isDisabled();
      handle.put(TWO_PATHS[0] as Path);
      await settled();
      assert.dom(exportButton()).isEnabled('a path put');
      handle.remove('p0');
      await settled();
      assert.dom(exportButton()).isDisabled('a path removed');
      handle.sync(TWO_PATHS);
      await settled();
      assert.dom(exportButton()).isEnabled('paths synced');
    });

    test('SVG exports the whole drawing, framed, in explicit colors', async function (assert) {
      await setup(THREE_PATHS, 'Select');
      await drag(path(0), [150, 100]);

      await exportAs('SVG');
      assert.false(menu().matches(':popover-open'), 'choosing closes it');
      const [started] = downloads.started;
      assert.strictEqual(downloads.started.length, 1);
      assert.strictEqual(started?.filename, 'whiteboard.svg');
      assert.strictEqual(started?.blob.type, 'image/svg+xml');

      const svg = await exportedSvg();
      // Strokes reach x 96 to 204 and y 96 to 301, with 32 more all round.
      assert.strictEqual(svg.getAttribute('viewBox'), '64 64 172 269');
      assert.strictEqual(svg.getAttribute('width'), '172');
      assert.strictEqual(svg.getAttribute('height'), '269');
      const colors = lightColors();
      assert.deepEqual(strokes(svg), [
        ['M100 100L200 100', colors['text-danger-500'], '8'],
        ['M100 200L200 200', colors['text-danger-500'], '2'],
        ['M100 300L200 300', colors['text-success-500'], '2'],
      ]);
      assert.deepEqual(edits, [], 'exporting is no edit');
    });

    test('others’ pointers, strokes and edits are never exported', async function (assert) {
      const previews: StrokePreview[] = [
        {
          id: '6f9c1b2a-3d4e-4f50-8a61-7b8c9d0e1f23',
          strokeColor: 'text-danger-500',
          strokeWidth: 8,
          d: 'M500 500L900 800',
        },
      ];
      const cursors: RemoteCursor[] = [
        { id: 'a', name: 'Brave Otter', color: '#b91c1c', x: 900, y: 800 },
      ];
      const edits: EditPreview[] = [
        {
          kind: 'transform',
          key: 1,
          ids: ['p0'],
          copies: [],
          reshapes: [],
          follows: [],
          matrix: { a: 1, b: 0, c: 0, d: 1, e: 900, f: 900 },
          landed: new Set(),
        },
      ];
      await render(
        <template>
          <WhiteboardEditor
            class="h-250 w-400"
            @paths={{TWO_PATHS}}
            @onCreate={{onCreate}}
            @onUpdate={{onUpdate}}
            @onDelete={{onDelete}}
            @cursors={{cursors}}
            @previews={{previews}}
            @edits={{edits}}
          />
        </template>,
      );
      assert.dom('svg[data-presence] path[data-preview]').exists();
      assert.dom('svg[data-presence] path[data-edit]').exists();
      assert.dom('svg[data-presence] g[data-cursor]').exists();

      await exportAs('SVG');
      const svg = await exportedSvg();
      assert.deepEqual(
        strokes(svg).map(([d]) => d),
        ['M100 100L200 100', 'M100 300L200 300'],
      );
      assert.strictEqual(svg.querySelector('text'), null);
      assert.strictEqual(svg.querySelector('[opacity]'), null);
      // Framed by the drawing's paths alone.
      assert.strictEqual(svg.getAttribute('viewBox'), '64 64 172 270');
    });

    test('the default color exports black, even in dark mode', async function (assert) {
      document.documentElement.classList.add('dark');
      await setup(drawingOf('M100 100L200 100'));
      assert.strictEqual(
        getComputedStyle(path(0)).color,
        'rgb(255, 255, 255)',
        'the board draws it white',
      );

      await exportAs('SVG');
      assert.deepEqual(strokes(await exportedSvg()), [
        ['M100 100L200 100', '#000000', '4'],
      ]);
    });

    test('panning and choosing a tool change nothing exported', async function (assert) {
      await setup(TWO_PATHS);
      await exportAs('SVG');
      const before = await present(
        downloads.started[0],
        'an export',
      ).blob.text();

      await click('[aria-label="Pan"]');
      await drag([600, 350], [800, 450]);
      await exportAs('SVG');
      const after = await present(
        downloads.started[1],
        'an export',
      ).blob.text();

      assert.strictEqual(after, before);
    });

    test('PNG exports the drawing at twice its size', async function (assert) {
      await setup(TWO_PATHS);

      await exportAs('PNG');
      assert.false(menu().matches(':popover-open'), 'choosing closes it');
      const [started] = downloads.started;
      assert.strictEqual(downloads.started.length, 1);
      assert.strictEqual(started?.filename, 'whiteboard.png');
      assert.strictEqual(started?.blob.type, 'image/png');
      const bitmap = await createImageBitmap(present(started, 'a PNG').blob);
      // The SVG would be 172 by 270, as strokes reach x 96 to 204 and
      // y 96 to 302.
      assert.strictEqual(RASTER_SCALE, 2);
      assert.deepEqual([bitmap.width, bitmap.height], [344, 540]);
    });

    test('JPEG exports the drawing at twice its size', async function (assert) {
      await setup(TWO_PATHS);

      await exportAs('JPEG');
      assert.false(menu().matches(':popover-open'), 'choosing closes it');
      const [started] = downloads.started;
      assert.strictEqual(downloads.started.length, 1);
      assert.strictEqual(started?.filename, 'whiteboard.jpg');
      assert.strictEqual(started?.blob.type, 'image/jpeg');
      const bitmap = await createImageBitmap(present(started, 'a JPEG').blob);
      assert.deepEqual([bitmap.width, bitmap.height], [344, 540]);
    });
  });

  module('cut, copy, and paste', function () {
    /**
     * Checks that the clipboard's text and HTML are the same, then reads them.
     *
     * @param assert - QUnit's
     * @param data - a clipboard
     * @returns the paths on it, as a paste reads them
     */
    function copied(assert: Assert, data: DataTransfer): CopiedPath[] {
      const html = data.getData('text/html');
      assert.strictEqual(data.getData('text/plain'), html, 'text and HTML');
      return present(parseClipboard(html), 'the copied paths');
    }

    /**
     * @param paths - what to put on the clipboard
     * @returns it pasted, as copied from this app
     */
    const pastePaths = (...paths: CopiedPath[]) =>
      clipboardEvent('paste', { 'text/plain': clipboardMarkup(paths) });

    /**
     * @returns each drawn path's ID
     */
    const ids = () => paths().map((element) => element.dataset['id']);

    /**
     * @param element - a drawn path
     * @returns what it draws
     */
    const pathOf = (element: SVGPathElement): Path => ({
      id: present(element.dataset['id'], 'its ID'),
      strokeColor: element.getAttribute('class') as Path['strokeColor'],
      strokeWidth: Number(
        element.getAttribute('stroke-width'),
      ) as Path['strokeWidth'],
      d: present(element.getAttribute('d'), 'its data'),
    });

    test('copying writes the selected paths as this app’s SVG, as text and HTML', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      const before = drawing().outerHTML;

      const { prevented, data } = await clipboardEvent('copy');

      assert.true(prevented, 'the copy is default-prevented');
      assert.deepEqual(copied(assert, data), [
        {
          strokeColor: 'text-success-500',
          strokeWidth: 8,
          d: 'M100 100L200 100',
        },
      ]);
      const svg = present(
        new DOMParser()
          .parseFromString(data.getData('text/plain'), 'image/svg+xml')
          .querySelector('svg'),
        'the copied SVG',
      );
      assert.strictEqual(svg.getAttribute('data-whiteboard-paths'), '1');
      assert.strictEqual(
        svg.getAttribute('viewBox'),
        '64 64 172 72',
        'framed as an export',
      );
      assert.notOk(
        data.getData('text/plain').includes('p0'),
        'without the path’s ID',
      );
      assert.strictEqual(drawing().outerHTML, before, 'nothing changes');
      assert.deepEqual(outlined(), ['M100 100L200 100'], 'it stays selected');
      assert.dom('[aria-label="Undo"]').isDisabled('it isn’t an edit');
      assert.deepEqual(edits, []);
    });

    test('copying several paths copies them bottom to top', async function (assert) {
      await setup(THREE_PATHS, 'Select');
      await drag(path(2), [150, 300]);
      await drag(path(0), SHIFT, [150, 100]);

      const { data } = await clipboardEvent('copy');

      assert.deepEqual(
        copied(assert, data).map(({ d }) => d),
        ['M100 100L200 100', 'M100 300L200 300'],
      );
    });

    test('copying works wherever focus is, but text fields', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(1), [150, 300]);
      await focus('[aria-label="Color"]');

      const { prevented, data } = await clipboardEvent('copy');

      assert.true(prevented);
      assert.deepEqual(
        copied(assert, data).map(({ d }) => d),
        ['M100 300L200 300'],
      );
    });

    test('with nothing selected, copy and cut are left alone', async function (assert) {
      await setup(TWO_PATHS);

      for (const type of ['copy', 'cut'] as const) {
        const { prevented, data } = await clipboardEvent(type);
        assert.false(prevented, `the ${type} is not default-prevented`);
        assert.deepEqual([...data.types], [], 'nothing is copied');
      }
      assert.strictEqual(paths().length, 2);
      await settledWithNoEdits(assert);
    });

    test('a copy pastes back as new paths, offset, on top and selected', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag([50, 50], [250, 350]);
      edits = [];
      const paste = await copyAndPaste();

      assert.true(paste.prevented, 'the paste is default-prevented');
      const created = paths().slice(2);
      assert.deepEqual(ids().slice(0, 2), ['p0', 'p1'], 'the originals stay');
      assert.deepEqual(
        created.map((element) => element.getAttribute('d')),
        ['M124 124L224 124', 'M124 324L224 324'],
        `${PASTE_OFFSET} right and down, in the same order`,
      );
      for (const element of created) {
        const id = present(element.dataset['id'], 'an ID');
        assert.true(UUID.test(id), `${id} is a new ID`);
      }
      assert.deepEqual(
        created
          .map(pathOf)
          .map(({ strokeColor, strokeWidth }) => [strokeColor, strokeWidth]),
        [
          ['text-success-500', 8],
          ['text-foreground', 4],
        ],
        'in their own styles',
      );
      assert.deepEqual(
        edits,
        created.map((element) => ['create', pathOf(element)]),
        'reported as created',
      );
      assert.deepEqual(
        outlined(),
        ['M124 124L224 124', 'M124 324L224 324'],
        'they replace the selection',
      );
    });

    test('pasting selects the pasted paths with the select tool, and shows their style', async function (assert) {
      await setup();
      assert.dom('[aria-label="Marker"]').hasAria('pressed', 'true');

      await pastePaths({
        strokeColor: 'text-primary-500',
        strokeWidth: 16,
        d: 'M100 100L200 100',
      });

      assert.dom('[aria-label="Select"]').hasAria('pressed', 'true');
      assert.deepEqual(outlined(), ['M100 100L200 100'], 'in place');
      assert.dom('[aria-label="Color"]').hasValue('text-primary-500');
      assert.dom('[aria-label="Size"]').hasValue('16');
      assert.dom(path(0)).hasClass('text-primary-500');
      assert.dom(path(0)).hasAttribute('stroke-width', '16');
      assert.dom(path(0)).hasAttribute('stroke', 'currentColor');
      assert.dom('[aria-label="Delete selected paths"]').isEnabled();
    });

    test('pasting again steps clear of every earlier paste', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      const { data } = await clipboardEvent('copy');
      const clipboard = { 'text/html': data.getData('text/html') };

      await clipboardEvent('paste', clipboard);
      await clipboardEvent('paste', clipboard);
      await clipboardEvent('paste', clipboard);

      assert.deepEqual(
        paths()
          .slice(2)
          .map((element) => element.getAttribute('d')),
        ['M124 124L224 124', 'M148 148L248 148', 'M172 172L272 172'],
      );
      assert.deepEqual(outlined(), ['M172 172L272 172'], 'the last selected');
      assert.strictEqual(edits.length, 3);
    });

    test('a paste steps clear of a drawn path even if its data is written otherwise', async function (assert) {
      await setup(drawingOf('M100.50 100L200 100'));

      await pastePaths({
        strokeColor: 'text-foreground',
        strokeWidth: 4,
        d: 'M100.5 100L200 100',
      });

      assert.dom(path(1)).hasAttribute('d', 'M124.5 124L224 124');
    });

    test('a paste out of view is centred in view, panned or not', async function (assert) {
      await setup([], 'Pan');
      const far = {
        strokeColor: 'text-foreground',
        strokeWidth: 4,
        d: 'M5000 5000L5100 5000',
      } as const;

      await pastePaths(far);
      assert.dom(path(0)).hasAttribute('d', 'M750 450L850 450');

      await click('[aria-label="Pan"]');
      await drag([800, 450], [700, 400]);
      assert.dom(DRAWING).hasAttribute('viewBox', '100 50 1600 900');
      await pastePaths(far);
      assert.dom(path(1)).hasAttribute('d', 'M850 500L950 500');
    });

    test('a paste partly in view stays where it was copied from', async function (assert) {
      await setup();

      await pastePaths({
        strokeColor: 'text-foreground',
        strokeWidth: 4,
        d: 'M-100 -100L100 100',
      });

      assert.dom(path(0)).hasAttribute('d', 'M-100 -100L100 100');
    });

    test('a paste is one step:  undo deletes it and redo pastes it again, on top', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag([50, 50], [250, 350]);
      await copyAndPaste();
      const pasted = paths().slice(2).map(pathOf);
      edits = [];

      assert.true(await undoKey(), 'Mod-z');
      assert.deepEqual(ids(), ['p0', 'p1']);
      assert.deepEqual(
        edits,
        pasted.map(({ id }) => ['delete', id]),
      );
      assert.dom(OUTLINE).doesNotExist('nothing is selected');
      assert.dom('[aria-label="Undo"]').isDisabled('one step');

      edits = [];
      assert.true(await redoKey(), 'Shift-Mod-z');
      assert.deepEqual(ids(), ['p0', 'p1', ...pasted.map(({ id }) => id)]);
      assert.deepEqual(
        edits,
        pasted.map((created) => ['create', created]),
      );
    });

    test('cutting copies and deletes the selection, as one step', async function (assert) {
      await setup(THREE_PATHS, 'Select');
      await drag(path(2), [150, 300]);
      await drag(path(0), SHIFT, [150, 100]);

      const { prevented, data } = await clipboardEvent('cut');

      assert.true(prevented, 'the cut is default-prevented');
      assert.deepEqual(
        copied(assert, data).map(({ d }) => d),
        ['M100 100L200 100', 'M100 300L200 300'],
      );
      assert.deepEqual(ids(), ['p1']);
      assert.dom(OUTLINE).doesNotExist('nothing is selected');
      assert.deepEqual(
        edits,
        [
          ['delete', 'p2'],
          ['delete', 'p0'],
        ],
        'as the delete button reports them',
      );

      edits = [];
      await undoKey();
      assert.deepEqual(ids(), ['p1', 'p0', 'p2'], 'back on top, in order');
      assert.deepEqual(edits, [
        ['create', present(THREE_PATHS[0], 'p0')],
        ['create', present(THREE_PATHS[2], 'p2')],
      ]);
      assert.dom('[aria-label="Undo"]').isDisabled('one step');

      edits = [];
      await redoKey();
      assert.deepEqual(ids(), ['p1']);
      assert.deepEqual(edits, [
        ['delete', 'p0'],
        ['delete', 'p2'],
      ]);
    });

    test('a cut pastes back in place, with new IDs, and each undoes alone', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      const { data } = await clipboardEvent('cut');

      await clipboardEvent('paste', { 'text/html': data.getData('text/html') });

      assert.strictEqual(paths().length, 2);
      assert.dom(path(1)).hasAttribute('d', 'M100 100L200 100');
      assert.notStrictEqual(ids()[1], 'p0');
      assert.dom(path(1)).hasClass('text-success-500');

      await undoKey();
      assert.deepEqual(ids(), ['p1'], 'the paste is undone');
      await undoKey();
      assert.deepEqual(ids(), ['p1', 'p0'], 'then the cut');
    });

    test('the clipboard is left to text fields', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      const { data } = await clipboardEvent('copy');
      const input = document.createElement('input');
      canvas().after(input);
      input.focus();

      try {
        for (const type of ['copy', 'cut'] as const) {
          const result = await clipboardEvent(type, {}, input);
          assert.false(
            result.prevented,
            `the ${type} is not default-prevented`,
          );
          assert.deepEqual([...result.data.types], [], 'nothing is copied');
        }
        const paste = await clipboardEvent(
          'paste',
          { 'text/plain': data.getData('text/plain') },
          input,
        );
        assert.false(paste.prevented, 'the paste is not default-prevented');
        const before = await clipboardEvent('copy', {}, document.body);
        assert.false(before.prevented, 'even sent elsewhere');
      } finally {
        input.remove();
      }

      assert.deepEqual(ids(), ['p0', 'p1']);
      assert.deepEqual(outlined(), ['M100 100L200 100'], 'still selected');
      await settledWithNoEdits(assert);
    });

    test('with text selected on the page, copy and cut are left to it', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      const text = document.createElement('p');
      text.textContent = 'Some text';
      canvas().after(text);
      const selection = present(document.getSelection(), 'the selection');

      try {
        selection.selectAllChildren(text);
        for (const type of ['copy', 'cut'] as const) {
          const { prevented } = await clipboardEvent(type);
          assert.false(prevented, `the ${type} is not default-prevented`);
        }
      } finally {
        selection.removeAllRanges();
        text.remove();
      }

      assert.strictEqual(paths().length, 2);
      await settledWithNoEdits(assert);
    });

    test('pasting anything but this app’s copy does nothing', async function (assert) {
      await setup(TWO_PATHS);
      const before = drawing().outerHTML;

      /**
       * @param inner - the SVG's content
       * @param attributes - the SVG's attributes
       * @returns an SVG document
       */
      const svg = (inner: string, attributes = 'data-whiteboard-paths="1"') =>
        `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inner}</svg>`;
      /**
       * @param attributes - the path's attributes
       * @returns this app's SVG of one path
       */
      const one = (attributes: string) => svg(`<path ${attributes}/>`);
      const good = 'class="text-foreground" stroke-width="4"';

      const clipboards: [string, Record<string, string>][] = [
        ['nothing', {}],
        [
          'text',
          { 'text/plain': 'Some text', 'text/html': '<p>Some text</p>' },
        ],
        [
          'another app’s SVG',
          { 'text/plain': svg(`<path ${good} d="M0 0L1 1"/>`, '') },
        ],
        [
          'another version',
          {
            'text/plain': svg(
              `<path ${good} d="M0 0L1 1"/>`,
              'data-whiteboard-paths="2"',
            ),
          },
        ],
        ['no paths', { 'text/plain': svg('') }],
        [
          'another color',
          {
            'text/plain': one(
              'class="text-pink-500" stroke-width="4" d="M0 0L1 1"',
            ),
          },
        ],
        [
          'two colors',
          {
            'text/plain': one(
              'class="text-foreground text-danger-500" stroke-width="4" d="M0 0L1 1"',
            ),
          },
        ],
        [
          'another width',
          {
            'text/plain': one(
              'class="text-foreground" stroke-width="5" d="M0 0L1 1"',
            ),
          },
        ],
        [
          'a width written otherwise',
          {
            'text/plain': one(
              'class="text-foreground" stroke-width="4.0" d="M0 0L1 1"',
            ),
          },
        ],
        [
          'no width',
          { 'text/plain': one('class="text-foreground" d="M0 0L1 1"') },
        ],
        ['relative data', { 'text/plain': one(`${good} d="m0 0l1 1"`) }],
        ['a lone move', { 'text/plain': one(`${good} d="M1 1"`) }],
        ['too precise', { 'text/plain': one(`${good} d="M1 1L2 2.123"`) }],
        ['out of range', { 'text/plain': one(`${good} d="M1 1L1e21 2"`) }],
        [
          'too long',
          { 'text/plain': one(`${good} d="M0 0${'L1 1'.repeat(25_000)}"`) },
        ],
        ['no data', { 'text/plain': one(good) }],
        [
          'another element',
          { 'text/plain': svg(`<path ${good} d="M0 0L1 1"/><circle r="5"/>`) },
        ],
        [
          'an empty group',
          { 'text/plain': svg(`<path ${good} d="M0 0L1 1"/><g></g>`) },
        ],
        [
          'a group of another element',
          { 'text/plain': svg(`<g><path ${good} d="M0 0L1 1"/><rect/></g>`) },
        ],
        [
          'groups nested too deep',
          {
            'text/plain': svg(
              `${'<g>'.repeat(101)}<path ${good} d="M0 0L1 1"/>${'</g>'.repeat(101)}`,
            ),
          },
        ],
        [
          'a path with content',
          {
            'text/plain': svg(
              `<path ${good} d="M0 0L1 1"><title>Line</title></path>`,
            ),
          },
        ],
        [
          'a script',
          {
            'text/plain': svg(
              `<path ${good} d="M0 0L1 1"/><script>alert(1)</script>`,
            ),
          },
        ],
        [
          'more than the SVG',
          { 'text/html': `<p>Hi</p>${one(`${good} d="M0 0L1 1"`)}` },
        ],
        ['two SVGs', { 'text/plain': one(`${good} d="M0 0L1 1"`).repeat(2) }],
      ];
      for (const [name, data] of clipboards) {
        const { prevented } = await clipboardEvent('paste', data);
        assert.false(prevented, `${name}: not default-prevented`);
      }

      assert.strictEqual(drawing().outerHTML, before);
      assert.dom('[aria-label="Undo"]').isDisabled();
      await settledWithNoEdits(assert);
    });

    test('a paste takes the HTML, else the text', async function (assert) {
      await setup();
      /**
       * @param d - its data
       * @returns this app's copy of a line
       */
      const line = (d: string) =>
        clipboardMarkup([
          { strokeColor: 'text-foreground', strokeWidth: 4, d },
        ]);

      await clipboardEvent('paste', {
        'text/plain': line('M0 0L10 0'),
        'text/html': `<meta charset="utf-8">${line('M0 0L20 0')}`,
      });
      assert.dom(path(0)).hasAttribute('d', 'M0 0L20 0', 'the HTML');

      await clipboardEvent('paste', {
        'text/plain': line('M0 0L10 0'),
        'text/html': '<p>Not a drawing</p>',
      });
      assert.dom(path(1)).hasAttribute('d', 'M0 0L10 0', 'the text');
    });

    test('a paste that would leave the API’s range does nothing', async function (assert) {
      // It spans the view, so it's pasted where it was, and steps off itself.
      const wide = 'M-9999999 100L9999999 100';
      await setup(drawingOf(wide), 'Select');
      await drag(path(0), [150, 100]);

      const { prevented } = await copyAndPaste();

      assert.false(prevented);
      assert.deepEqual(ids(), ['p0']);
      await settledWithNoEdits(assert);
    });

    test('mid-drag, the clipboard is left alone', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      const { data } = await clipboardEvent('copy');
      const p = await press(path(0), [150, 100]);

      const copy = await clipboardEvent('copy');
      const cut = await clipboardEvent('cut');
      const paste = await clipboardEvent('paste', {
        'text/html': data.getData('text/html'),
      });
      await p.up();

      assert.false(copy.prevented, 'the copy is not default-prevented');
      assert.deepEqual([...copy.data.types], []);
      assert.false(cut.prevented, 'the cut is not default-prevented');
      assert.false(paste.prevented, 'the paste is not default-prevented');
      assert.deepEqual(ids(), ['p0', 'p1'], 'nothing is cut or pasted');
      await settledWithNoEdits(assert);
    });

    test('a clipboard event without a clipboard does nothing', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);

      /**
       * @param type - the event's type
       * @returns whether it was default-prevented
       */
      const dispatch = (type: string) => {
        const event = new ClipboardEvent(type, {
          bubbles: true,
          cancelable: true,
        });
        document.body.dispatchEvent(event);
        return event.defaultPrevented;
      };

      assert.false(dispatch('cut'), 'a cut is not default-prevented');
      assert.false(dispatch('paste'), 'nor a paste');
      assert.strictEqual(paths().length, 2);
      await settledWithNoEdits(assert);
    });

    test('Safari’s before events are claimed when the editor would take the clipboard', async function (assert) {
      await setup(TWO_PATHS);

      /**
       * @param type - the event's type
       * @param target - where it's sent
       * @returns whether it was default-prevented
       */
      const prevented = (type: string, target: Element) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      /**
       * @param target - where they're sent
       * @returns whether each was default-prevented
       */
      const all = (target: Element = document.body) =>
        ['beforecopy', 'beforecut', 'beforepaste'].map((type) =>
          prevented(type, target),
        );

      assert.deepEqual(all(), [false, false, true], 'with nothing selected');

      await click('[aria-label="Select"]');
      await drag(path(0), [150, 100]);
      assert.deepEqual(all(), [true, true, true], 'with a path selected');

      const input = document.createElement('input');
      canvas().after(input);
      input.focus();
      try {
        assert.deepEqual(all(input), [false, false, false], 'in a text field');
      } finally {
        input.remove();
      }
    });

    test('once the editor is gone, the clipboard is left alone', async function (assert) {
      const state = new State();
      state.paths = TWO_PATHS;
      const shown = new Shown();
      await render(
        <template>
          {{#if shown.value}}
            <WhiteboardEditor
              @paths={{state.paths}}
              @onCreate={{onCreate}}
              @onUpdate={{onUpdate}}
              @onDelete={{onDelete}}
            />
          {{/if}}
        </template>,
      );
      const markup = clipboardMarkup([
        { strokeColor: 'text-foreground', strokeWidth: 4, d: 'M0 0L1 1' },
      ]);

      shown.value = false;
      await settled();
      const { prevented } = await clipboardEvent('paste', {
        'text/plain': markup,
      });

      assert.false(prevented);
      await settledWithNoEdits(assert);
    });
  });

  module('duplicate, select all, and nudge', function () {
    /**
     * @returns each drawn path's ID
     */
    const ids = () => paths().map((element) => element.dataset['id']);

    /**
     * @param element - a drawn path
     * @returns what it draws
     */
    const pathOf = (element: SVGPathElement): Path => ({
      id: present(element.dataset['id'], 'its ID'),
      strokeColor: element.getAttribute('class') as Path['strokeColor'],
      strokeWidth: Number(
        element.getAttribute('stroke-width'),
      ) as Path['strokeWidth'],
      d: present(element.getAttribute('d'), 'its data'),
    });

    /**
     * @returns each drawn path's data
     */
    const data = () => paths().map((element) => element.getAttribute('d'));

    /**
     * Duplicates with the platform's shortcut.
     *
     * @param target - where it's pressed
     * @returns whether it was default-prevented
     */
    const duplicateKey = (target?: Element) => pressShortcut('d', MOD, target);

    /**
     * Selects all with the platform's shortcut.
     *
     * @param target - where it's pressed
     * @returns whether it was default-prevented
     */
    const selectAllKey = (target?: Element) => pressShortcut('a', MOD, target);

    /**
     * Presses an arrow key on the canvas.
     *
     * @param key - which
     * @param modifiers - the modifiers held
     * @returns whether it was default-prevented
     */
    const arrow = (key: string, modifiers: Partial<KeyboardEventInit> = {}) =>
      pressShortcut(key, modifiers, canvas());

    /**
     * Puts a text field after the canvas and focuses it, for `run`,
     * then takes it away.
     *
     * @param run - what to do meanwhile
     */
    async function inTextField(
      run: (input: HTMLInputElement) => Promise<void>,
    ): Promise<void> {
      const input = document.createElement('input');
      canvas().after(input);
      input.focus();
      try {
        await run(input);
      } finally {
        input.remove();
      }
    }

    module('duplicate', function () {
      test('Mod-d duplicates the selection beside it, on top and selected, without the clipboard', async function (assert) {
        await setup(THREE_PATHS, 'Select');
        await drag(path(2), [150, 300]);
        await drag(path(0), SHIFT, [150, 100]);
        let copies = 0;
        /**
         * Counts a clipboard event.
         *
         * @returns how many so far
         */
        const listener = () => copies++;
        document.addEventListener('copy', listener);

        try {
          assert.true(await duplicateKey(), 'the bookmark is prevented');
        } finally {
          document.removeEventListener('copy', listener);
        }

        assert.strictEqual(copies, 0, 'the clipboard is left alone');
        assert.deepEqual(ids().slice(0, 3), ['p0', 'p1', 'p2']);
        const created = paths().slice(3);
        assert.deepEqual(
          created.map((element) => element.getAttribute('d')),
          ['M124 124L224 124', 'M124 324L224 324'],
          'bottom to top, beside them',
        );
        assert.deepEqual(
          created.map((element) => [
            element.getAttribute('class'),
            element.getAttribute('stroke-width'),
          ]),
          [
            ['text-danger-500', '8'],
            ['text-success-500', '2'],
          ],
        );
        for (const element of created) {
          const id = present(element.dataset['id'], 'an ID');
          assert.true(UUID.test(id), `${id} is a new ID`);
        }
        assert.deepEqual(
          edits.map(([kind]) => kind),
          ['create', 'create'],
        );
        assert.deepEqual(outlined(), ['M124 124L224 124', 'M124 324L224 324']);
        assert.dom(canvas()).isFocused();
      });

      test('a duplicate is one step:  undo deletes it, and redo makes it again', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag([50, 50], [250, 350]);
        await duplicateKey();
        const created = paths()
          .slice(2)
          .map((element) => present(element.dataset['id'], 'an ID'));
        edits = [];

        await undoKey();
        assert.deepEqual(ids(), ['p0', 'p1']);
        assert.deepEqual(
          edits,
          created.map((id) => ['delete', id]),
        );
        assert.dom('[aria-label="Undo"]').isDisabled('one step');

        edits = [];
        await redoKey();
        assert.deepEqual(ids(), ['p0', 'p1', ...created]);
        assert.deepEqual(
          edits.map(([kind, path]) => [kind, (path as Path).id]),
          created.map((id) => ['create', id]),
        );
      });

      test('duplicating a duplicate steps on again', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        await duplicateKey();
        await duplicateKey();

        assert.deepEqual(data(), [
          'M100 100L200 100',
          'M100 300L200 300',
          'M124 124L224 124',
          'M148 148L248 148',
        ]);
        assert.deepEqual(outlined(), ['M148 148L248 148']);
      });

      test('with nothing selected, Mod-d is left to the browser', async function (assert) {
        await setup(TWO_PATHS);

        assert.false(await duplicateKey(), 'it bookmarks the page');
        assert.strictEqual(paths().length, 2);
        await settledWithNoEdits(assert);
      });

      test('other modifiers make it another shortcut', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        for (const modifiers of [
          {},
          NOT_MOD,
          { ...MOD, shiftKey: true },
          { ...MOD, altKey: true },
        ]) {
          assert.false(
            await pressShortcut('d', modifiers),
            JSON.stringify(modifiers),
          );
        }
        assert.strictEqual(paths().length, 2);
        await settledWithNoEdits(assert);
      });

      test('Mod-d is left to text fields', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        await inTextField(async (input) => {
          assert.false(await duplicateKey(input));
        });

        assert.strictEqual(paths().length, 2);
        await settledWithNoEdits(assert);
      });

      test('mid-drag, Mod-d does nothing', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        const p = await press(path(0), [150, 100]);
        await p.move(160, 100);

        await duplicateKey();
        await p.up();

        assert.strictEqual(paths().length, 2);
        assert.deepEqual(edits, [['update', 'p0', { d: 'M110 100L210 100' }]]);
      });

      test('the duplicate’s selection can be deleted at once', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        await focus('[aria-label="Select"]');
        await duplicateKey();
        const [, , created] = ids();

        await pressKey(present(document.activeElement, 'focus'), 'Delete');

        assert.deepEqual(ids(), ['p0', 'p1']);
        assert.deepEqual(edits.at(-1), [
          'delete',
          present(created, 'the copy'),
        ]);
      });
    });

    module('duplicating by Alt-drag', function () {
      test('an Alt-drag moves copies, leaving the selection, as one step', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag([50, 50], [250, 350]);

        await drag(path(0), { altKey: true }, [150, 100], [180, 140]);

        assert.deepEqual(data(), [
          'M100 100L200 100',
          'M100 300L200 300',
          'M130 140L230 140',
          'M130 340L230 340',
        ]);
        const created = paths().slice(2).map(pathOf);
        assert.deepEqual(
          created.map(({ strokeColor, strokeWidth }) => [
            strokeColor,
            strokeWidth,
          ]),
          [
            ['text-success-500', 8],
            ['text-foreground', 4],
          ],
        );
        assert.deepEqual(
          edits,
          created.map((path) => ['create', path]),
          'created where they end up',
        );
        assert.deepEqual(outlined(), ['M130 140L230 140', 'M130 340L230 340']);

        edits = [];
        await undoKey();
        assert.deepEqual(ids(), ['p0', 'p1']);
        assert.deepEqual(
          edits,
          created.map(({ id }) => ['delete', id]),
        );
        assert.dom('[aria-label="Undo"]').isDisabled('one step');

        edits = [];
        await redoKey();
        assert.deepEqual(
          edits,
          created.map((path) => ['create', path]),
        );
      });

      test('an Alt-drag of an unselected path copies it alone', async function (assert) {
        await setup(TWO_PATHS, 'Select');

        await drag(path(1), { altKey: true }, [150, 300], [150, 350]);

        assert.deepEqual(data(), [
          'M100 100L200 100',
          'M100 300L200 300',
          'M100 350L200 350',
        ]);
        assert.strictEqual(edits.length, 1);
      });

      test('an Alt-click, or an Alt-drag back to the start, copies nothing', async function (assert) {
        await setup(TWO_PATHS, 'Select');

        await pressAndMove(path(0), { altKey: true }, [150, 100]);
        assert.strictEqual(paths().length, 2, 'a click');
        assert.deepEqual(outlined(), ['M100 100L200 100']);

        await drag(
          path(0),
          { altKey: true },
          [150, 100],
          [200, 150],
          [150, 100],
        );
        assert.deepEqual(ids(), ['p0', 'p1'], 'a drag back');
        assert.deepEqual(
          outlined(),
          ['M100 100L200 100'],
          'the original is selected',
        );
        assert.dom('[aria-label="Undo"]').isDisabled();
        await settledWithNoEdits(assert);
      });
    });

    module('select all', function () {
      test('Mod-a selects every path with the select tool, showing their shared style', async function (assert) {
        await setup(THREE_PATHS);
        assert.dom('[aria-label="Marker"]').hasAria('pressed', 'true');

        assert.true(await selectAllKey(), 'the page’s select all is prevented');

        assert.dom('[aria-label="Select"]').hasAria('pressed', 'true');
        assert.deepEqual(outlined(), [
          'M100 100L200 100',
          'M100 200L200 200',
          'M100 300L200 300',
        ]);
        assert.dom('[aria-label="Color"]').hasValue('text-foreground', 'mixed');
        assert.dom('[aria-label="Size"]').hasValue('4', 'mixed');
        assert.dom(canvas()).isFocused();
        assert.dom('[aria-label="Undo"]').isDisabled('it isn’t an edit');
        await settledWithNoEdits(assert);
      });

      test('Mod-a shows the style when every path shares it', async function (assert) {
        await setup(
          drawingOf(
            { d: 'M100 100L200 100', strokeColor: 'text-danger-500' },
            { d: 'M100 200L200 200', strokeColor: 'text-danger-500' },
          ),
        );

        await selectAllKey();

        assert.dom('[aria-label="Color"]').hasValue('text-danger-500');
      });

      test('with no paths, Mod-a still keeps the page’s select all away', async function (assert) {
        await setup();

        assert.true(await selectAllKey());
        assert.dom(OUTLINE).doesNotExist();
        assert.dom('[aria-label="Marker"]').hasAria('pressed', 'true');
      });

      test('Mod-a is left to text fields, and does nothing mid-drag', async function (assert) {
        await setup(TWO_PATHS, 'Select');

        await inTextField(async (input) => {
          assert.false(await selectAllKey(input), 'in a text field');
        });
        assert.dom(OUTLINE).doesNotExist();

        const p = await press([50, 50]);
        await p.move(250, 150);
        await selectAllKey();
        assert.deepEqual(outlined(), ['M100 100L200 100'], 'mid-drag');
        await p.up();

        assert.false(
          await pressShortcut('a', { ...MOD, shiftKey: true }),
          'Shift-Mod-a is another shortcut',
        );
      });

      test('then Delete deletes every path at once', async function (assert) {
        await setup(TWO_PATHS);

        await selectAllKey();
        await pressKey(present(document.activeElement, 'focus'), 'Delete');

        assert.strictEqual(paths().length, 0);
        assert.deepEqual(edits, [
          ['delete', 'p0'],
          ['delete', 'p1'],
        ]);
      });
    });

    module('nudge', function () {
      test('the arrow keys nudge the selection a unit, and ten with Shift', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        assert.deepEqual([NUDGE, SHIFT_NUDGE], [1, 10]);

        assert.true(await arrow('ArrowRight'), 'default-prevented');
        assert.dom(path(0)).hasAttribute('d', 'M101 100L201 100');
        await arrow('ArrowDown');
        await arrow('ArrowLeft', { shiftKey: true });
        await arrow('ArrowUp', { shiftKey: true });

        const d = 'M91 91L191 91';
        assert.dom(path(0)).hasAttribute('d', d);
        assert.dom(path(1)).hasAttribute('d', 'M100 300L200 300', 'unselected');
        assert.deepEqual(outlined(), [d], 'still selected');
        assert.deepEqual(
          edits,
          [
            ['update', 'p0', { d: 'M101 100L201 100' }],
            ['update', 'p0', { d: 'M101 101L201 101' }],
            ['update', 'p0', { d: 'M91 101L191 101' }],
            ['update', 'p0', { d: 'M91 91L191 91' }],
          ],
          'each press is reported at once',
        );
      });

      test('a run of nudges is one step, undone to the stored data byte for byte', async function (assert) {
        const d = 'M100.50 100L200 100';
        await setup(drawingOf(d, 'M100 300L200 300'), 'Select');
        await drag([50, 50], [250, 350]);
        for (let i = 0; i < 3; i++) await arrow('ArrowRight');
        edits = [];

        await undoKey();
        assert.deepEqual(data(), [d, 'M100 300L200 300']);
        assert.deepEqual(edits, [
          ['update', 'p0', { d }],
          ['update', 'p1', { d: 'M100 300L200 300' }],
        ]);
        assert.dom('[aria-label="Undo"]').isDisabled('one step');
        assert.strictEqual(outlined().length, 2, 'the selection survives');

        edits = [];
        await redoKey();
        assert.deepEqual(data(), ['M103.5 100L203 100', 'M103 300L203 300']);
        assert.deepEqual(edits, [
          ['update', 'p0', { d: 'M103.5 100L203 100' }],
          ['update', 'p1', { d: 'M103 300L203 300' }],
        ]);
      });

      test('another edit, another selection, or undo ends a run', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        await arrow('ArrowRight');
        await select('[aria-label="Size"]', '16');
        await arrow('ArrowRight');
        await drag(path(1), [150, 300]);
        await arrow('ArrowRight');
        await arrow('ArrowRight');

        await undoKey();
        assert.dom(path(1)).hasAttribute('d', 'M100 300L200 300');
        assert.dom(path(0)).hasAttribute('d', 'M102 100L202 100');
        await undoKey();
        assert.dom(path(0)).hasAttribute('d', 'M101 100L201 100');
        assert.dom(path(0)).hasAttribute('stroke-width', '16');
        await undoKey();
        assert.dom(path(0)).hasAttribute('stroke-width', '8');
        await undoKey();
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        assert.dom('[aria-label="Undo"]').isDisabled('four steps');
      });

      test('a nudge after an undo or a redo is a step of its own', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        await arrow('ArrowRight');
        await undoKey();
        await redoKey();

        await arrow('ArrowRight');
        assert.dom(path(0)).hasAttribute('d', 'M102 100L202 100');
        await undoKey();
        assert.dom(path(0)).hasAttribute('d', 'M101 100L201 100');
        await undoKey();
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');

        await arrow('ArrowDown');
        await undoKey();
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        assert.dom('[aria-label="Undo"]').isDisabled();
      });

      test('arrows are left alone with nothing selected, or with other modifiers', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await focus(canvas());

        assert.false(await arrow('ArrowRight'), 'nothing selected');
        await drag(path(0), [150, 100]);
        for (const modifiers of [
          { altKey: true },
          { metaKey: true },
          { ctrlKey: true },
        ]) {
          assert.false(
            await arrow('ArrowRight', modifiers),
            JSON.stringify(modifiers),
          );
        }
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        await settledWithNoEdits(assert);
      });

      test('arrows only nudge from the canvas, not the toolbar or a text field', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        await pressShortcut(
          'ArrowRight',
          {},
          present(find('[aria-label="Size"]'), 'the size select'),
        );
        await inTextField(async (input) => {
          assert.false(await pressShortcut('ArrowRight', {}, input));
        });

        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        await settledWithNoEdits(assert);
      });

      test('mid-drag, the arrows do nothing', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        const p = await press(path(0), [150, 100]);
        await p.move(160, 100);

        await arrow('ArrowRight');
        await p.up();

        assert.dom(path(0)).hasAttribute('d', 'M110 100L210 100');
        assert.strictEqual(edits.length, 1, 'just the move');
      });

      test('a nudge out of the API’s range does nothing', async function (assert) {
        await setup(drawingOf('M9999990 100L9999999 100', 'M100 100L200 100'));
        await selectAllKey();

        await arrow('ArrowRight');

        assert.deepEqual(data(), [
          'M9999990 100L9999999 100',
          'M100 100L200 100',
        ]);
        await settledWithNoEdits(assert);
      });
    });

    test('a paste leaves its selection ready to delete at once', async function (assert) {
      await setup(TWO_PATHS);
      await focus('[aria-label="Marker"]');

      await clipboardEvent('paste', {
        'text/plain': clipboardMarkup([
          { strokeColor: 'text-foreground', strokeWidth: 4, d: 'M0 0L10 0' },
        ]),
      });
      assert.dom(canvas()).isFocused();
      await pressKey(present(document.activeElement, 'focus'), 'Backspace');

      assert.deepEqual(ids(), ['p0', 'p1']);
      assert.strictEqual(edits.at(-1)?.[0], 'delete');
    });
  });

  module('tool keys, Space and middle-button panning, and Escape', function () {
    /**
     * Dispatches a real, cancelable key event, and settles.
     *
     * @param type - `keydown` or `keyup`
     * @param key - the key, as `KeyboardEvent.key` has it
     * @param init - anything else, such as modifiers or `repeat`
     * @param target - where it's pressed
     * @returns whether it was default-prevented
     */
    async function key(
      type: 'keydown' | 'keyup',
      key: string,
      init: Partial<KeyboardEventInit> = {},
      target: Element | Document = document.body,
    ): Promise<boolean> {
      const event = new KeyboardEvent(type, {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      });
      target.dispatchEvent(event);
      await settled();
      return event.defaultPrevented;
    }

    /**
     * Presses Space down, and holds it.
     *
     * @param init - anything else, such as `repeat`
     * @param target - where it's pressed
     * @returns whether it was default-prevented
     */
    const spaceDown = (
      init: Partial<KeyboardEventInit> = {},
      target?: Element,
    ) => key('keydown', ' ', init, target);

    /**
     * Lets go of Space.
     *
     * @param target - where it's let go
     * @returns whether it was default-prevented
     */
    const spaceUp = (target?: Element) => key('keyup', ' ', {}, target);

    /**
     * Presses Escape.
     *
     * @param init - modifiers
     * @param target - where it's pressed
     * @returns whether it was default-prevented
     */
    const escape = (init: Partial<KeyboardEventInit> = {}, target?: Element) =>
      key('keydown', 'Escape', init, target);

    /**
     * Puts a text field after the canvas and focuses it, for `run`,
     * then takes it away.
     *
     * @param run - what to do meanwhile
     */
    async function inTextField(
      run: (input: HTMLInputElement) => Promise<void>,
    ): Promise<void> {
      const input = document.createElement('input');
      canvas().after(input);
      input.focus();
      try {
        await run(input);
      } finally {
        input.remove();
      }
    }

    /**
     * @returns which tool's button is pressed
     */
    const chosen = () =>
      findAll('[role="toolbar"] [aria-pressed="true"]').map((button) =>
        button.getAttribute('aria-label'),
      );

    module('tool keys', function () {
      test('V, H, M and E choose the tools, which show their keys', async function (assert) {
        await setup(TWO_PATHS);

        for (const [letter, label] of [
          ['v', 'Select'],
          ['h', 'Pan'],
          ['m', 'Marker'],
          ['e', 'Eraser'],
        ] as const) {
          assert.true(await key('keydown', letter), `${letter} is prevented`);
          assert.deepEqual(chosen(), [label]);
          const button = `[aria-label="${label}"]`;
          assert
            .dom(button)
            .hasAttribute('title', `${label} (${letter.toUpperCase()})`);
          assert.dom(button).hasAria('keyshortcuts', letter.toUpperCase());
        }
      });

      test('Caps Lock still chooses a tool, but any modifier, Shift too, makes another shortcut', async function (assert) {
        await setup(TWO_PATHS);

        assert.true(await key('keydown', 'V'), 'Caps Lock');
        assert.deepEqual(chosen(), ['Select']);

        for (const modifiers of [
          { shiftKey: true },
          { altKey: true },
          { ctrlKey: true },
          { metaKey: true },
        ]) {
          assert.false(
            await key('keydown', 'm', modifiers),
            JSON.stringify(modifiers),
          );
        }
        assert.deepEqual(chosen(), ['Select']);
      });

      test('the tool keys work as clicking the tools does, wherever focus is', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        await key('keydown', 'v', {}, canvas());
        assert.deepEqual(outlined(), ['M100 100L200 100'], 'V keeps it');

        await focus('[aria-label="Marker"]');
        await key(
          'keydown',
          'h',
          {},
          present(find('[aria-label="Marker"]'), 'the Marker button'),
        );
        assert.deepEqual(chosen(), ['Pan'], 'from a toolbar button');
        assert.dom(OUTLINE).doesNotExist('H, like the Pan button, deselects');
      });

      test('the tool keys are left to text fields and selects', async function (assert) {
        await setup(TWO_PATHS);

        await inTextField(async (input) => {
          assert.false(await key('keydown', 'v', {}, input));
        });
        const size = present(find('[aria-label="Size"]'), 'the size select');
        await focus(size);
        assert.false(
          await key('keydown', 'v', {}, size),
          'a select picks an option by its label',
        );

        assert.deepEqual(chosen(), ['Marker']);
      });

      test('mid-drag, the tool keys do nothing, and the stroke goes on', async function (assert) {
        await setup();
        const p = await press([100, 100]);
        await p.move(200, 100);

        assert.false(await key('keydown', 'v'));
        await p.move(300, 100);
        await p.up();

        assert.deepEqual(chosen(), ['Marker']);
        assert.strictEqual(paths().length, 1);
        assert.deepEqual(
          edits.map(([kind]) => kind),
          ['create'],
          'one stroke',
        );
        assert.strictEqual(
          allNodes(parseShape(path(0).getAttribute('d') ?? '')).at(-1)?.point.x,
          300,
          'drawn to the end',
        );
      });
    });

    module('holding Space', function () {
      test('a drag pans with any tool while Space is held, then the tool is back', async function (assert) {
        await setup(TWO_PATHS);
        assert.dom(canvas()).hasClass('cursor-crosshair');

        assert.true(await spaceDown(), 'the page doesn’t scroll');
        assert.dom(canvas()).hasClass('cursor-grab');
        const p = await press([800, 450]);
        assert.dom(canvas()).hasClass('cursor-grabbing');
        await p.move(700, 400);
        await p.up();
        assert.dom(DRAWING).hasAttribute('viewBox', '100 50 1600 900');
        assert.dom(canvas()).hasClass('cursor-grab', 'still held');
        assert.deepEqual(chosen(), ['Marker'], 'the tool stays chosen');

        assert.true(await spaceUp());
        assert.dom(canvas()).hasClass('cursor-crosshair');
        await drag([100, 500], [200, 500]);
        assert.strictEqual(paths().length, 3, 'the marker draws again');
        assert.strictEqual(edits.length, 1, 'only the stroke');
      });

      test('with the eraser, a drag pans, erasing nothing, and its outline hides meanwhile', async function (assert) {
        await setup(drawingOf('M100 200L700 200'), 'Eraser');
        await hover([400, 100]);
        assert.dom(ERASER).exists();

        await spaceDown();
        assert.dom(ERASER).doesNotExist('the grab cursor shows instead');
        assert.dom(canvas()).hasClass('cursor-grab');
        await drag([400, 100], [400, 300]);
        assert.dom(ERASER).doesNotExist();
        await spaceUp();

        assert.dom(DRAWING).hasAttribute('viewBox', '0 -200 1600 900');
        assert.dom(path(0)).hasAttribute('d', 'M100 200L700 200');
        assert.dom(ERASER).exists('back once Space is let go');
        assert.dom(canvas()).hasClass('cursor-none');
        await settledWithNoEdits(assert);
      });

      test('with the select tool, the selection stays as the view pans', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        await spaceDown({}, canvas());
        // On the selected path, which would otherwise move it.
        await drag(path(0), [150, 100], [250, 100]);
        await spaceUp(canvas());

        assert.dom(DRAWING).hasAttribute('viewBox', '-100 0 1600 900');
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        assert.deepEqual(outlined(), ['M100 100L200 100']);
        await settledWithNoEdits(assert);
      });

      test('key repeats keep it held, and one keyup lets go', async function (assert) {
        await setup();

        await spaceDown();
        for (let i = 0; i < 3; i++) {
          assert.true(await spaceDown({ repeat: true }), 'a repeat');
        }
        assert.dom(canvas()).hasClass('cursor-grab');
        await spaceUp();
        assert.dom(canvas()).hasClass('cursor-crosshair');

        assert.true(
          await spaceUp(),
          'a second keyup, still kept from the page',
        );
        assert
          .dom(canvas())
          .hasClass('cursor-crosshair', 'and lets go of nothing');
      });

      test('pressed mid-stroke, Space is ignored, and the stroke ends as drawn', async function (assert) {
        await setup();
        const p = await press([100, 100]);
        await p.move(200, 100);

        assert.true(await spaceDown(), 'the page still doesn’t scroll');
        assert.dom(canvas()).hasClass('cursor-crosshair');
        await p.move(300, 100);
        await p.up();

        assert.dom(DRAWING).hasAttribute('viewBox', '0 0 1600 900');
        assert.deepEqual(
          edits.map(([kind]) => kind),
          ['create'],
        );
        assert.dom(canvas()).hasClass('cursor-crosshair', 'not held');

        await spaceDown({ repeat: true });
        assert.dom(canvas()).hasClass('cursor-grab', 'held on, it takes over');
        await spaceUp();
      });

      test('pressed mid-move, Space is ignored, and the move ends as dragged', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        const p = await press(path(0), [150, 100]);
        await p.move(160, 100);

        await spaceDown();
        await p.move(170, 100);
        await p.up();

        assert.dom(path(0)).hasAttribute('d', 'M120 100L220 100');
        assert.deepEqual(edits, [['update', 'p0', { d: 'M120 100L220 100' }]]);
        await spaceUp();
      });

      test('let go mid-pan, the pan goes on until the pointer lifts', async function (assert) {
        await setup();
        await spaceDown();
        const p = await press([800, 450]);
        // Half a pixel a unit (see `setupState`).
        await p.nudge(-25, 0);

        await spaceUp();
        await p.nudge(-50, 0);
        assert.dom(canvas()).hasClass('cursor-grabbing');
        await p.up();

        assert.dom(DRAWING).hasAttribute('viewBox', '100 0 1600 900');
        assert.dom(canvas()).hasClass('cursor-crosshair');
        assert.strictEqual(paths().length, 0);
      });

      test('the window losing focus lets go, as its keyup won’t come', async function (assert) {
        await setup();
        await spaceDown();

        window.dispatchEvent(new FocusEvent('blur'));
        await settled();

        assert.dom(canvas()).hasClass('cursor-crosshair');
        window.dispatchEvent(new FocusEvent('blur'));
        await settled();
        await drag([100, 100], [200, 100]);
        assert.strictEqual(paths().length, 1, 'the marker draws');
      });

      test('a keyup in a text field still lets go', async function (assert) {
        await setup();
        await spaceDown();

        await inTextField(async (input) => {
          assert.false(await spaceUp(input), 'the field types its space');
        });

        assert.dom(canvas()).hasClass('cursor-crosshair');
      });

      test('Space is left to text fields, selects, and with modifiers', async function (assert) {
        await setup();

        await inTextField(async (input) => {
          assert.false(await spaceDown({}, input), 'a text field');
        });
        const size = present(find('[aria-label="Size"]'), 'the size select');
        await focus(size);
        assert.false(await spaceDown({}, size), 'a select, which it opens');
        for (const modifiers of [
          { altKey: true },
          { ctrlKey: true },
          { metaKey: true },
        ]) {
          assert.false(await spaceDown(modifiers), JSON.stringify(modifiers));
        }
        assert.dom(canvas()).hasClass('cursor-crosshair');

        assert.true(await spaceDown({ shiftKey: true }), 'Shift');
        await spaceUp();
      });

      test('Space doesn’t press a focused toolbar button', async function (assert) {
        await setup();
        const button = present(find('[aria-label="Select"]'), 'the button');
        await focus(button);

        assert.true(await spaceDown({}, button), 'keydown');
        assert.true(await spaceUp(button), 'keyup');
        assert.deepEqual(chosen(), ['Marker']);
      });
    });

    module('middle-button panning', function () {
      test('a middle drag pans with any tool, leaving it chosen', async function (assert) {
        await setup(TWO_PATHS);

        const p = await press({ button: 1 }, [800, 450]);
        assert.dom(canvas()).hasClass('cursor-grabbing');
        await p.move(700, 400);
        await p.up();

        assert.dom(DRAWING).hasAttribute('viewBox', '100 50 1600 900');
        assert.strictEqual(paths().length, 2, 'no stroke');
        assert.deepEqual(chosen(), ['Marker']);
        assert.dom(canvas()).hasClass('cursor-crosshair');
        await settledWithNoEdits(assert);
      });

      test('with the select tool, a middle drag on a selected path pans, keeping the selection', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        await drag(path(0), { button: 1 }, [150, 100], [250, 100]);

        assert.dom(DRAWING).hasAttribute('viewBox', '-100 0 1600 900');
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        assert.deepEqual(outlined(), ['M100 100L200 100']);
        assert.deepEqual(chosen(), ['Select']);
        await settledWithNoEdits(assert);
      });

      test('the browser’s middle-click autoscroll and paste are prevented on the canvas', async function (assert) {
        await setup();

        for (const type of ['mousedown', 'auxclick']) {
          const event = new MouseEvent(type, {
            button: 1,
            bubbles: true,
            cancelable: true,
          });
          drawing().dispatchEvent(event);
          assert.true(event.defaultPrevented, type);
        }
        const right = new MouseEvent('mousedown', {
          button: 2,
          bubbles: true,
          cancelable: true,
        });
        drawing().dispatchEvent(right);
        assert.false(right.defaultPrevented, 'the right button is left alone');
      });
    });

    module('Escape', function () {
      test('Escape deselects, and with nothing selected is left alone', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag([50, 50], [250, 350]);

        assert.true(await escape());
        assert.dom(OUTLINE).doesNotExist();
        assert.dom(BOX).doesNotExist();
        assert.false(await escape(), 'nothing to deselect');
        assert.deepEqual(chosen(), ['Select'], 'the tool stays');
        await settledWithNoEdits(assert);
      });

      test('Escape is left to text fields, selects, and with modifiers', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);

        await inTextField(async (input) => {
          assert.false(await escape({}, input), 'a text field');
        });
        const size = present(find('[aria-label="Size"]'), 'the size select');
        await focus(size);
        assert.false(await escape({}, size), 'a select, which it closes');
        for (const modifiers of [
          { altKey: true },
          { ctrlKey: true },
          { metaKey: true },
        ]) {
          assert.false(await escape(modifiers), JSON.stringify(modifiers));
        }

        assert.deepEqual(outlined(), ['M100 100L200 100']);
      });

      test('mid-stroke, Escape takes the stroke off, and the rest of the drag does nothing', async function (assert) {
        await setup(TWO_PATHS);
        const p = await press([100, 500]);
        await p.move(200, 500);

        assert.true(await escape());
        assert.strictEqual(paths().length, 2);
        await p.move(300, 500);
        await p.up();

        assert.strictEqual(paths().length, 2);
        assert.dom('[aria-label="Undo"]').isDisabled();
        assert.deepEqual(drags, [
          [true, 0],
          [false, 0],
        ]);
        await settledWithNoEdits(assert);
      });

      test('mid-move, Escape puts the paths back byte for byte, keeping them selected; again, it deselects', async function (assert) {
        const d = 'M100.50 100L200 100';
        await setup(drawingOf(d, 'M100 300L200 300'), 'Select');
        await drag([50, 50], [250, 350]);
        const p = await press(path(0), [150, 100]);
        await p.move(200, 150);

        await escape();
        assert.dom(path(0)).hasAttribute('d', d);
        assert.dom(path(1)).hasAttribute('d', 'M100 300L200 300');
        await p.move(250, 200);
        await p.up();
        assert.dom(path(0)).hasAttribute('d', d);
        assert.deepEqual(outlined(), [d, 'M100 300L200 300']);
        await settledWithNoEdits(assert);

        await escape();
        assert.dom(OUTLINE).doesNotExist();
      });

      test('mid-scale, Escape puts the paths back', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag([50, 50], [250, 350]);
        // The bottom right handle.
        const p = await press([200, 300]);
        await p.move(300, 500);
        assert.notStrictEqual(path(1).getAttribute('d'), 'M100 300L200 300');

        await escape();
        await p.up();

        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        assert.dom(path(1)).hasAttribute('d', 'M100 300L200 300');
        assert.strictEqual(
          boxOutline(),
          'M100 100L200 100L200 300L100 300Z',
          'the box too',
        );
        await settledWithNoEdits(assert);
      });

      test('mid-marquee, Escape puts back the selection it added to', async function (assert) {
        await setup(THREE_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        const p = await press(SHIFT, [50, 150]);
        await p.move(250, 350);
        assert.strictEqual(outlined().length, 3);

        await escape();
        assert.dom(MARQUEE).doesNotExist();
        await p.up();

        assert.deepEqual(outlined(), ['M100 100L200 100']);
      });

      test('mid-Alt-drag, Escape takes the copies off, reselecting the originals', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        const p = await press(path(0), { altKey: true }, [150, 100]);
        await p.move(200, 150);
        assert.strictEqual(paths().length, 3);

        await escape();
        await p.up();

        assert.strictEqual(paths().length, 2);
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        assert.deepEqual(outlined(), ['M100 100L200 100']);
        await settledWithNoEdits(assert);
      });

      test('mid-erase, Escape puts back what it erased, even what it erased whole, and the drag erases no more', async function (assert) {
        const level = 'M100.50 200L700 200';
        await setup(drawingOf(level, 'M390 300L410 300'), 'Eraser');
        const p = await press([400, 100]);
        await p.move(400, 350);
        assert.deepEqual(
          pathData().map((d) => parseShape(d).length),
          [2, 0],
          'it cut one, and erased the other whole',
        );

        assert.true(await escape());
        assert.deepEqual(
          pathData(),
          [level, 'M390 300L410 300'],
          'byte for byte',
        );
        await p.move(600, 200);
        await p.up();

        assert.deepEqual(pathData(), [level, 'M390 300L410 300']);
        assert.dom('[aria-label="Undo"]').isDisabled();
        assert.deepEqual(drags, [
          [true, 0],
          [false, 0],
        ]);
        await settledWithNoEdits(assert);
      });

      test('mid-pan, Escape puts the view back', async function (assert) {
        await setup([], 'Pan');
        const p = await press([800, 450]);
        await p.move(700, 400);

        await escape();
        assert.dom(DRAWING).hasAttribute('viewBox', '0 0 1600 900');
        assert.dom(canvas()).hasClass('cursor-grab');
        await p.move(600, 300);
        await p.up();

        assert.dom(DRAWING).hasAttribute('viewBox', '0 0 1600 900');
      });
    });
  });

  module('erasing', function () {
    // A long level line, 4 units wide.
    const LEVEL = 'M100 200L700 200';

    /**
     * @param width - a stroke's width, in drawing units
     * @returns how far from the pointer's path the eraser reaches its
     *          centerline, in drawing units
     */
    function reach(width: number): number {
      return ERASER_RADIUS_PX / pxPerUnit() + width / 2;
    }

    /**
     * @param d - path data
     * @returns each subpath's ends
     */
    function ends(d: string | null): [Point, Point][] {
      return parseShape(d ?? '').map(({ nodes }) => {
        const first = present(nodes[0], 'a first anchor');
        const last = present(nodes.at(-1), 'a last anchor');
        return [first.point, last.point];
      });
    }

    test('its button chooses it, its outline being the cursor', async function (assert) {
      await setup(drawingOf(LEVEL), 'Eraser');

      assert.dom('[aria-label="Eraser"]').hasAria('pressed', 'true');
      assert.dom('[aria-label="Marker"]').hasAria('pressed', 'false');
      assert.dom('[aria-label="Eraser"]').hasAria('keyshortcuts', 'E');
      assert.dom(canvas()).hasClass('cursor-none');
      assert.strictEqual(reach(4), 18, 'as these tests assume');
    });

    test('a partial erase splits a stroke, keeping its ID, color and width', async function (assert) {
      await setup(
        drawingOf({ d: LEVEL, strokeColor: 'text-danger-500', strokeWidth: 4 }),
        'Eraser',
      );

      await drag([400, 100], [400, 300]);

      assert.strictEqual(paths().length, 1, 'one path, in two pieces');
      assert.dom(path(0)).hasAttribute('data-id', 'p0');
      assert.dom(path(0)).hasClass('text-danger-500');
      assert.dom(path(0)).hasAttribute('stroke-width', '4');
      assert.dom(path(0)).hasAttribute('d', 'M100 200L382 200M418 200L700 200');
      assert.deepEqual(edits, [
        ['update', 'p0', { d: 'M100 200L382 200M418 200L700 200' }],
      ]);
    });

    test('a click erases a spot', async function (assert) {
      await setup(drawingOf(LEVEL), 'Eraser');

      await drag([400, 200]);

      assert.dom(path(0)).hasAttribute('d', 'M100 200L382 200M418 200L700 200');
      assert.strictEqual(edits.length, 1);
    });

    test('it reaches the ink, not just the centerline', async function (assert) {
      const state = await setupState([], 'Eraser');
      // Out of reach of a fine stroke's centerline, but not of a bold one's.
      const gap = reach(2) + 2;
      assert.true(gap <= reach(16));
      state.paths = drawingOf(
        { d: `M100 ${200 + gap}L700 ${200 + gap}`, strokeWidth: 2 },
        { d: `M100 ${200 - gap}L700 ${200 - gap}`, strokeWidth: 16 },
      );
      await settled();

      await drag([300, 200], [500, 200]);

      assert.strictEqual(ends(pathData()[0] ?? '').length, 1, 'fine, missed');
      assert.strictEqual(ends(pathData()[1] ?? '').length, 2, 'bold, cut');
      assert.deepEqual(
        edits.map(([kind, id]) => [kind, id]),
        [['update', 'p1']],
      );
    });

    test('a curve is cut along its curve, into curves', async function (assert) {
      await setup(drawingOf(CURVE), 'Eraser');

      // Across its top, at (200, 262.5).
      await drag([200, 200], [200, 330]);

      const pieces = parseShape(path(0).getAttribute('d') ?? '');
      assert.strictEqual(pieces.length, 2);
      assert.true(
        pieces.every(({ nodes }) => nodes.some((node) => node.in ?? node.out)),
        'each piece is still curved',
      );
      const [left, right] = ends(path(0).getAttribute('d'));
      assert.deepEqual(present(left, 'the left piece')[0], { x: 100, y: 300 });
      assert.deepEqual(present(right, 'the right piece')[1], {
        x: 300,
        y: 300,
      });
    });

    test('a closed stroke opens where it is cut, in one piece', async function (assert) {
      await setup(drawingOf('M200 100L600 100L600 300L200 300Z'), 'Eraser');

      await drag([600, 150], [600, 250]);

      assert
        .dom(path(0))
        .hasAttribute('d', 'M600 268L600 300L200 300L200 100L600 100L600 132');
    });

    test('a stroke erased whole draws nothing until the drag ends, then is deleted', async function (assert) {
      await setup(drawingOf('M390 200L410 200', 'M100 300L200 300'), 'Eraser');

      const p = await press([380, 200]);
      await p.move(420, 200);
      assert.strictEqual(paths().length, 2, 'until the drag ends, it is kept');
      assert.dom(path(0)).hasAttribute('d', '', 'drawing nothing');
      assert.deepEqual(edits, []);
      await p.up();

      assert.deepEqual(pathData(), ['M100 300L200 300']);
      assert.deepEqual(edits, [['delete', 'p0']]);
    });

    test('the drag shows live, and is reported as it ends, as one step that undo and redo replay exactly', async function (assert) {
      const stored = 'M100.50 200L700 200';
      await setup(drawingOf(stored, 'M100 300L700 300'), 'Eraser');

      const p = await press([300, 150]);
      await p.move(300, 250);
      assert.strictEqual(ends(path(0).getAttribute('d')).length, 2, 'live');
      await p.move(500, 250);
      await p.move(500, 350);
      assert.deepEqual(edits, [], 'nothing is reported mid-drag');
      await p.up();

      const erased = pathData();
      assert.deepEqual(
        erased.map((d) => ends(d).length),
        [2, 2],
      );
      assert.deepEqual(edits, [
        ['update', 'p0', { d: erased[0] }],
        ['update', 'p1', { d: erased[1] }],
      ]);
      assert.deepEqual(drags, [
        [true, 0],
        [false, 2],
      ]);

      edits = [];
      assert.true(await undoKey());
      assert.deepEqual(
        pathData(),
        [stored, 'M100 300L700 300'],
        'undone byte for byte',
      );
      assert.deepEqual(edits, [
        ['update', 'p0', { d: stored }],
        ['update', 'p1', { d: 'M100 300L700 300' }],
      ]);

      edits = [];
      assert.true(await redoKey());
      assert.deepEqual(pathData(), erased, 'redone exactly');
      assert.deepEqual(edits, [
        ['update', 'p0', { d: erased[0] }],
        ['update', 'p1', { d: erased[1] }],
      ]);
    });

    test('undo puts a stroke erased whole back on top, and redo deletes it again', async function (assert) {
      await setup(
        drawingOf(
          { d: 'M390 200L410 200', strokeColor: 'text-danger-500' },
          'M100 300L200 300',
        ),
        'Eraser',
      );
      await drag([380, 200], [420, 200]);
      edits = [];

      await undoKey();
      assert.deepEqual(
        paths().map((element) => element.dataset['id']),
        ['p1', 'p0'],
      );
      assert.deepEqual(edits, [
        [
          'create',
          {
            id: 'p0',
            strokeColor: 'text-danger-500',
            strokeWidth: 4,
            d: 'M390 200L410 200',
          },
        ],
      ]);

      edits = [];
      await redoKey();
      assert.deepEqual(pathData(), ['M100 300L200 300']);
      assert.deepEqual(edits, [['delete', 'p0']]);
    });

    test('a drag that erases nothing is no edit', async function (assert) {
      await setup(drawingOf(LEVEL), 'Eraser');

      await drag([100, 50], [700, 50]);
      await drag([400, 350]);

      assert.deepEqual(pathData(), [LEVEL]);
      assert.dom('[aria-label="Undo"]').isDisabled();
      await settledWithNoEdits(assert);
    });

    test('a stroke is left where the drag crosses its bounds, not its ink', async function (assert) {
      await setup(drawingOf('M100 100L300 300'), 'Eraser');

      await drag([260, 120], [280, 140]);

      assert.deepEqual(pathData(), ['M100 100L300 300']);
      await settledWithNoEdits(assert);
    });

    test('a cancelled drag keeps what it erased', async function (assert) {
      await setup(drawingOf(LEVEL, 'M390 300L410 300'), 'Eraser');

      const p = await press([400, 100]);
      await p.move(400, 350);
      const live = pathData();
      await p.cancel();

      assert.deepEqual(pathData(), [live[0]], 'the cut stays, the rest goes');
      assert.deepEqual(edits, [
        ['update', 'p0', { d: live[0] }],
        ['delete', 'p1'],
      ]);
    });

    test('choosing a tool mid-erase keeps what it erased, and ends it', async function (assert) {
      await setup(drawingOf(LEVEL), 'Eraser');
      const p = await press([400, 100]);
      await p.move(400, 300);

      await click('[aria-label="Marker"]');
      const kept = pathData();
      assert.deepEqual(edits, [['update', 'p0', { d: kept[0] }]]);
      await p.move(600, 300);
      await p.up();

      assert.deepEqual(pathData(), kept, 'the rest of the drag erases nothing');
      assert.strictEqual(edits.length, 1);
    });

    test('other paths passed mid-erase drop it', async function (assert) {
      const state = await setupState(drawingOf(LEVEL), 'Eraser');
      const p = await press([400, 100]);
      await p.move(400, 300);

      state.paths = drawingOf('M0 0L5 5');
      await settled();
      await p.move(500, 300);
      await p.up();

      assert.deepEqual(pathData(), ['M0 0L5 5']);
      await settledWithNoEdits(assert);
    });

    test('a stroke whose pieces would be too long to store is left whole', async function (assert) {
      // Exactly as long as the API takes:  cut, it would be longer.
      const padding = 'L700 200'.repeat(12498);
      const long = `${LEVEL}${padding}`;
      assert.true(isPathData(long));
      assert.false(isPathData(`M100 200L382 200M418 200L700 200${padding}`));
      await setup(drawingOf(long, 'M100 300L700 300'), 'Eraser');

      await drag([400, 100], [400, 400]);

      assert.strictEqual(path(0).getAttribute('d'), long);
      assert.deepEqual(
        edits.map(([kind, id]) => [kind, id]),
        [['update', 'p1']],
        'what can be stored is erased',
      );
    });

    test('choosing it drops the selection, and erasing leaves focus be', async function (assert) {
      await setup(TWO_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      assert.dom(OUTLINE).exists();

      await click('[aria-label="Eraser"]');
      assert.dom(OUTLINE).doesNotExist();
      await drag([150, 50], [150, 150]);

      assert.dom(canvas()).isNotFocused();
      assert.dom(OUTLINE).doesNotExist();
      await undoKey();
      assert.dom(OUTLINE).doesNotExist('even after an undo');
    });

    test('its outline follows the pointer, at its reach', async function (assert) {
      await setup(drawingOf(LEVEL), 'Eraser');
      assert.dom(ERASER).doesNotExist('not until the pointer is over it');

      await hover([300, 100]);
      /**
       * @returns the outline
       */
      const outline = () => present(find(ERASER), 'the outline');
      assert.strictEqual(rounded(outline(), 'cx'), 300, 'at x');
      assert.strictEqual(rounded(outline(), 'cy'), 100, 'at y');
      assert.strictEqual(
        rounded(outline(), 'r'),
        ERASER_RADIUS_PX / pxPerUnit(),
        'as wide as it reaches',
      );
      assert.dom(ERASER).hasAttribute('vector-effect', 'non-scaling-stroke');

      const p = await press([300, 100]);
      await p.move(500, 150);
      assert.strictEqual(rounded(outline(), 'cx'), 500, 'dragged');
      await p.up();
      assert.dom(ERASER).exists('a lifted mouse still hovers');

      await triggerEvent(canvas(), 'pointerleave');
      assert.dom(ERASER).doesNotExist('it goes with the pointer');

      await hover([300, 100]);
      const touch = await press([300, 100]);
      await touch.up({ pointerType: 'touch' });
      assert.dom(ERASER).doesNotExist('a lifted finger is gone');

      await hover([300, 100]);
      await click('[aria-label="Marker"]');
      assert.dom(ERASER).doesNotExist('nor with another tool');
      await hover([300, 100]);
      assert.dom(ERASER).doesNotExist();
    });

    test('a middle drag pans, erasing nothing', async function (assert) {
      await setup(drawingOf(LEVEL), 'Eraser');

      await drag({ button: 1 }, [400, 100], [400, 300]);

      assert.dom(DRAWING).hasAttribute('viewBox', '0 -200 1600 900');
      assert.dom(path(0)).hasAttribute('d', LEVEL);
      await settledWithNoEdits(assert);
    });
  });

  module('others on the board', function () {
    const PRESENCE = 'svg[data-presence]';
    const PREVIEW = `${PRESENCE} > path[data-preview]`;
    const CURSOR = `${PRESENCE} > g[data-cursor]`;
    const STROKE_ID = '6f9c1b2a-3d4e-4f50-8a61-7b8c9d0e1f23';
    const PREVIEWS: StrokePreview[] = [
      {
        id: STROKE_ID,
        strokeColor: 'text-danger-500',
        strokeWidth: 8,
        d: 'M100 500L300 500',
      },
    ];
    const CURSORS: RemoteCursor[] = [
      {
        id: 'conn-alice',
        name: 'Brave Otter',
        color: '#b91c1c',
        x: 150,
        y: 120,
      },
    ];

    /**
     * What the editor reported for the others, and its edits, in order.
     */
    type Live =
      | ['cursor', Point | null]
      | ['stroke', LiveStroke, Point]
      | ['end', string, boolean]
      | ['create', string]
      | ['transform', LiveEditPaths, AffineMatrix]
      | ['erase', Point, number]
      | ['editEnd', boolean]
      | ['update', string, PathChanges]
      | ['delete', string];

    /**
     * The editor's args for the others.
     */
    class Others {
      /**
       * See the editor's.
       */
      @tracked paths: readonly Path[] = [];

      /**
       * See the editor's.
       */
      @tracked cursors: readonly RemoteCursor[] = [];

      /**
       * See the editor's.
       */
      @tracked previews: readonly StrokePreview[] = [];

      /**
       * See the editor's.
       */
      @tracked edits: readonly EditPreview[] = [];

      /**
       * The editor's size classes.
       */
      @tracked size = 'h-250 w-400';

      /**
       * What it reported.
       */
      log: Live[] = [];

      /**
       * Its handle, once ready.
       */
      remote?: RemotePaths;
    }

    /**
     * Renders the editor with the others' args.
     *
     * @param given - the paths
     * @param tool - the tool to choose, if not the marker
     * @returns its args, to change
     */
    async function setupOthers(
      given: readonly Path[] = [],
      tool?: 'Select' | 'Eraser',
    ): Promise<Others> {
      const others = new Others();
      others.paths = given;
      /**
       * @param point - where the pointer is
       * @returns how many reports there are
       */
      const onCursor = (point: Point | null) =>
        others.log.push(['cursor', point]);
      /**
       * @param stroke - the stroke
       * @param point - its new point
       * @returns how many reports there are
       */
      const onLiveStroke = (stroke: LiveStroke, point: Point) =>
        others.log.push(['stroke', stroke, point]);
      /**
       * @param id - the stroke's
       * @param cancelled - whether it's cancelled
       * @returns how many reports there are
       */
      const onLiveStrokeEnd = (id: string, cancelled: boolean) =>
        others.log.push(['end', id, cancelled]);
      /**
       * @param created - the path
       * @returns how many reports there are
       */
      const onCreated = (created: Path) =>
        others.log.push(['create', created.id]);
      /**
       * @param id - the path
       * @param changes - what changed
       * @returns how many reports there are
       */
      const onUpdated = (id: string, changes: PathChanges) =>
        others.log.push(['update', id, changes]);
      /**
       * @param id - the path
       * @returns how many reports there are
       */
      const onDeleted = (id: string) => others.log.push(['delete', id]);
      /**
       * @param paths - the gesture's
       * @param matrix - its transform
       * @returns how many reports there are
       */
      const onLiveTransform = (paths: LiveEditPaths, matrix: AffineMatrix) =>
        others.log.push(['transform', paths, matrix]);
      /**
       * @param point - where to
       * @param scale - pixels per unit
       * @returns how many reports there are
       */
      const onLiveErase = (point: Point, scale: number) =>
        others.log.push(['erase', point, scale]);
      /**
       * @param cancelled - whether it's cancelled
       * @returns how many reports there are
       */
      const onLiveEditEnd = (cancelled: boolean) =>
        others.log.push(['editEnd', cancelled]);
      /**
       * @param remote - the handle
       */
      const onReady = (remote: RemotePaths) => {
        others.remote = remote;
      };
      await render(
        <template>
          <WhiteboardEditor
            class={{others.size}}
            @paths={{others.paths}}
            @onCreate={{onCreated}}
            @onUpdate={{onUpdated}}
            @onDelete={{onDeleted}}
            @onReady={{onReady}}
            @onCursor={{onCursor}}
            @onLiveTransform={{onLiveTransform}}
            @onLiveErase={{onLiveErase}}
            @onLiveEditEnd={{onLiveEditEnd}}
            @edits={{others.edits}}
            @onLiveStroke={{onLiveStroke}}
            @onLiveStrokeEnd={{onLiveStrokeEnd}}
            @cursors={{others.cursors}}
            @previews={{others.previews}}
          >
            <:toolbar>
              <span data-test-roster>Here</span>
            </:toolbar>
          </WhiteboardEditor>
        </template>,
      );
      if (tool) await click(`[aria-label="${tool}"]`);
      return others;
    }

    /**
     * @param point - a point
     * @returns it rounded to hundredths
     */
    function round(point: Point): Point {
      const { x, y } = point;
      return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
    }

    test('it reports where the pointer is, in drawing units, and as it leaves', async function (assert) {
      const others = await setupOthers();
      await hover([150, 120]);
      await click('[aria-label="Select"]');
      await drag([200, 200], [250, 220]);
      await triggerEvent(canvas(), 'pointerleave');

      const cursors = others.log
        .filter(([kind]) => kind === 'cursor')
        .map(([, point]) => (point ? round(point as Point) : point));
      assert.deepEqual(cursors, [{ x: 150, y: 120 }, { x: 250, y: 220 }, null]);
    });

    test('a marker stroke is reported point by point, and its end just before it is saved', async function (assert) {
      const others = await setupOthers();
      await drag([100, 100], [150, 120], [200, 100]);

      const id = present(paths()[0]?.dataset['id'], 'its ID');
      const stroke: LiveStroke = {
        id,
        strokeColor: 'text-foreground',
        strokeWidth: 4,
      };
      assert.deepEqual(
        others.log
          .filter(([kind]) => kind !== 'cursor')
          .map((entry) =>
            entry[0] === 'stroke'
              ? ['stroke', entry[1], round(entry[2])]
              : entry,
          ),
        [
          ['stroke', stroke, { x: 100, y: 100 }],
          ['stroke', stroke, { x: 150, y: 120 }],
          ['stroke', stroke, { x: 200, y: 100 }],
          ['end', id, false],
          ['create', id],
        ],
      );
    });

    test('a head joined to the stroke before ends its own stroke cancelled, and only changes that stroke', async function (assert) {
      const others = await setupOthers();
      await drag(
        ...polyline([
          [300, 400],
          [660, 400],
        ]),
      );
      const tail = present(paths()[0]?.dataset['id'], 'its ID');
      others.log = [];

      await drag(...separateHead([664, 404], [1, 0], 56));

      const head = (
        others.log.find(([kind]) => kind === 'stroke')?.[1] as LiveStroke
      ).id;
      assert.notStrictEqual(head, tail, 'a stroke of its own while drawn');
      assert.deepEqual(
        others.log.filter(([kind]) => kind !== 'cursor' && kind !== 'stroke'),
        [
          ['end', head, true],
          ['update', tail, { d: path(0).getAttribute('d') ?? '' }],
        ],
      );
    });

    test('a stroke cancelled by Escape, or dropped by other paths, ends cancelled', async function (assert) {
      const others = await setupOthers();
      let p = await press([100, 100]);
      await p.move(200, 100);
      await pressKey(canvas(), 'Escape');
      await p.up();

      p = await press([100, 200]);
      others.paths = drawingOf('M0 0L5 5');
      await settled();
      await p.up();

      const ends = others.log.filter(
        ([kind]) => kind !== 'cursor' && kind !== 'stroke',
      );
      assert.strictEqual(ends.length, 2);
      assert.deepEqual(
        ends.map(([kind, , cancelled]) => [kind, cancelled]),
        [
          ['end', true],
          ['end', true],
        ],
      );
    });

    test('others’ strokes are drawn as they come, apart from the drawing', async function (assert) {
      const others = await setupOthers(TWO_PATHS);
      await click('[aria-label="Select"]');
      others.previews = PREVIEWS;
      await settled();

      assert.dom(PRESENCE).hasAria('hidden', 'true');
      assert.dom(PRESENCE).hasClass('pointer-events-none');
      assert.dom(PRESENCE).hasAttribute('viewBox', '0 0 1600 900');
      assert.dom(PREVIEW).hasAttribute('data-preview', STROKE_ID);
      assert.dom(PREVIEW).hasAttribute('d', 'M100 500L300 500');
      assert.dom(PREVIEW).hasClass('text-danger-500');
      assert.dom(PREVIEW).hasAttribute('stroke-width', '8');
      assert.strictEqual(paths().length, 2, 'not drawn');
      assert.false(others.remote?.has(STROKE_ID), 'nor known to the drawing');

      const { clientX, clientY } = client(drawing(), 200, 500);
      assert.false(
        find(PRESENCE)?.contains(document.elementFromPoint(clientX, clientY)),
        'not under the pointer',
      );
      await pressShortcut('a', MOD, canvas());
      assert.strictEqual(findAll(OUTLINE).length, 2, 'nor selected with all');
      assert.deepEqual(edits, []);

      others.previews = [];
      await settled();
      assert.dom(PREVIEW).doesNotExist();
    });

    test('others’ pointers are drawn with their names, the same size whatever the scale', async function (assert) {
      const others = await setupOthers();
      others.cursors = CURSORS;
      await settled();

      /**
       * @returns the arrow
       */
      const arrow = () =>
        present(
          find(`${CURSOR} > path[data-arrow]`),
          'the arrow',
        ) as SVGPathElement;
      /**
       * @returns the arrow's size on screen, to the pixel
       */
      const arrowSize = () => {
        const { width, height } = arrow().getBoundingClientRect();
        return [Math.round(width), Math.round(height)];
      };
      /**
       * @returns where the arrow's tip is, in drawing units
       */
      const tip = () => {
        const matrix = present(arrow().getScreenCTM(), 'its screen matrix');
        const { x, y } = new DOMPoint(0, 0).matrixTransform(
          DOMMatrix.fromMatrix(matrix),
        );
        return toDrawingAt(x, y);
      };
      const scale = pxPerUnit();

      assert.dom(CURSOR).hasAttribute('data-cursor', 'conn-alice');
      assert.dom(`${CURSOR} > text`).hasText('Brave Otter');
      assert.dom(`${CURSOR} > text`).hasAttribute('fill', '#b91c1c');
      assert
        .dom(`${CURSOR} > path[data-arrow]`)
        .hasAttribute('fill', '#b91c1c');
      // Its corners are all arcs, so its outline is rounded to match.
      assert
        .dom(`${CURSOR} > path[data-arrow]`)
        .hasAttribute('stroke-linejoin', 'round');
      assert.dom(`${CURSOR} > path[data-shadow]`).hasAttribute('fill', 'black');
      assert.deepEqual(tip(), { x: 150, y: 120 });
      const size = arrowSize();

      others.size = 'h-125 w-200';
      await waitUntil(
        () => pxPerUnit() !== scale && arrowSize()[0] === size[0],
      );
      // Not quite half, as the toolbar keeps its height.
      assert.true(pxPerUnit() < scale * 0.6, 'the drawing is about half');
      assert.deepEqual(arrowSize(), size, 'the pointer is not');
      assert.deepEqual(tip(), { x: 150, y: 120 }, 'and still points there');

      others.cursors = [];
      await settled();
      assert.dom(CURSOR).doesNotExist();
    });

    test('a second finger cancels a stroke for the others too, and a pinch reports the point under it', async function (assert) {
      const others = await setupOthers();
      const first = await press(TOUCH, [700, 450]);
      await first.move(720, 450);
      const second = await press(SECOND_TOUCH, [900, 450]);
      await first.nudge(-50, 0);
      await second.nudge(50, 0);
      await second.up();
      await first.up();

      const id = present(
        others.log.find(([kind]) => kind === 'stroke')?.[1] as
          LiveStroke | undefined,
        'the stroke',
      ).id;
      assert.deepEqual(
        others.log.filter(([kind]) => kind === 'end' || kind === 'create'),
        [['end', id, true]],
        'cancelled, and never saved',
      );
      const cursors = others.log
        .filter(([kind]) => kind === 'cursor')
        .map(([, point]) => (point ? round(point as Point) : point));
      // The pinch started between (720, 450) and (900, 450).
      assert.deepEqual(
        cursors,
        [
          { x: 720, y: 450 },
          { x: 810, y: 450 },
          { x: 810, y: 450 },
          null,
          null,
        ],
        'the point under the pinch’s middle, until the fingers leave',
      );
    });

    test('others’ pointers keep their size on screen as it zooms', async function (assert) {
      const others = await setupOthers();
      others.cursors = CURSORS;
      await settled();
      /**
       * @returns the arrow's size on screen, to the pixel
       */
      const arrowSize = () => {
        const arrow = present(find(`${CURSOR} > path[data-arrow]`), 'it');
        const { width, height } = arrow.getBoundingClientRect();
        return [Math.round(width), Math.round(height)];
      };
      const size = arrowSize();

      await wheel([150, 120], { deltaY: -100 });
      await wheel([150, 120], { deltaY: -100 });
      assert.true(pxPerUnit() > 0.7, 'the drawing is larger');
      assert.deepEqual(arrowSize(), size, 'the pointer is not');
    });

    test('the toolbar block goes before the export menu, which it pushes right', async function (assert) {
      await setupOthers();
      const roster = present(find('[data-test-roster]'), 'the roster');
      const group = present(roster.parentElement, 'its group');
      const exportGroup = present(group.nextElementSibling, 'the export menu');

      assert.dom(group).hasClass('ml-auto');
      assert.dom(exportGroup).doesNotHaveClass('ml-auto');
      assert.true(exportGroup.textContent.includes('Export'));
    });

    test('the handle says whether a path is drawn', async function (assert) {
      const others = await setupOthers(TWO_PATHS);
      const remote = present(others.remote, 'the handle');

      assert.true(remote.has('p0'));
      assert.false(remote.has(STROKE_ID));
      remote.put({ ...(TWO_PATHS[0] as Path), id: STROKE_ID });
      assert.true(remote.has(STROKE_ID));
    });

    module('edits', function () {
      const EDIT = 'svg[data-presence] g[data-edits] > path';

      /**
       * @param others - the args
       * @returns its edit reports, and what it saved
       */
      function editLog(others: Others): Live[] {
        return others.log.filter(([kind]) =>
          [
            'transform',
            'erase',
            'editEnd',
            'update',
            'delete',
            'create',
          ].includes(kind),
        );
      }

      /**
       * @param others - the args
       * @returns the transforms reported
       */
      function transforms(others: Others): [LiveEditPaths, AffineMatrix][] {
        return others.log.flatMap<[LiveEditPaths, AffineMatrix]>((entry) =>
          entry[0] === 'transform' ? [[entry[1], entry[2]]] : [],
        );
      }

      /**
       * @param d - path data
       * @param matrix - a transform
       * @returns the data, so transformed
       */
      function mapped(d: string, matrix: AffineMatrix): string {
        return formatShape(mapNodes(parseShape(d), matrix));
      }

      /**
       * @param edit - what's shown of someone else's edit
       * @returns it, as `@edits` takes it
       */
      function transformEdit(
        edit: Partial<Extract<EditPreview, { kind: 'transform' }>>,
      ): EditPreview {
        return {
          kind: 'transform',
          key: 1,
          ids: ['p0'],
          copies: [],
          reshapes: [],
          follows: [],
          matrix: translation(0, 50),
          landed: new Set(),
          ...edit,
        };
      }

      /**
       * @param id - a drawn path's
       * @returns whether it's hidden for someone else's edit
       */
      function isHidden(id: string): boolean {
        const element = present(find(`${DRAWING} path[data-id="${id}"]`), id);
        return (
          element.hasAttribute('data-previewed') &&
          element.getAttribute('opacity') === '0'
        );
      }

      test('a move is reported live, its paths named once, and ended just before it is saved', async function (assert) {
        const others = await setupOthers(TWO_PATHS);
        await click('[aria-label="Select"]');
        const p = await press(path(0), [150, 100]);
        await p.move(160, 110);
        await p.move(170, 125);
        await p.up();

        const reported = transforms(others);
        assert.strictEqual(reported.length, 2);
        assert.deepEqual(reported[0]?.[0], {
          ids: ['p0'],
          copies: [],
          reshapes: [],
          follows: [],
        });
        assert.strictEqual(reported[0]?.[0], reported[1]?.[0], 'one object');
        assert.deepEqual(
          reported.map(([, { e, f }]) => round({ x: e, y: f })),
          [
            { x: 10, y: 10 },
            { x: 20, y: 25 },
          ],
        );
        assert.deepEqual(
          editLog(others)
            .slice(2)
            .map(([kind, second]) => [kind, second]),
          [
            ['editEnd', false],
            ['update', 'p0'],
          ],
        );
        assert.strictEqual(
          path(0).getAttribute('d'),
          mapped('M100 100L200 100', present(reported[1], 'the last')[1]),
          'the last transform is what was saved',
        );
      });

      test('a click reports nothing live, and Escape ends a move cancelled', async function (assert) {
        const others = await setupOthers(TWO_PATHS);
        await click('[aria-label="Select"]');
        await drag(path(0), [150, 100]);
        assert.deepEqual(transforms(others), [], 'a click');

        const p = await press(path(0), [150, 100]);
        await p.move(170, 120);
        await pressKey(canvas(), 'Escape');
        await p.up();

        assert.deepEqual(
          editLog(others)
            .filter(([kind]) => kind !== 'transform')
            .slice(-1),
          [['editEnd', true]],
        );
        assert.deepEqual(
          editLog(others).filter(([kind]) => kind === 'update'),
          [],
        );
      });

      test('a scale and a rotate are reported live, ending where they are saved', async function (assert) {
        const ell = 'M100 100L300 100L300 200';
        const others = await setupOthers(drawingOf(ell));
        await click('[aria-label="Select"]');
        await drag(path(0), [200, 100]);
        // The click changed nothing, so it ended cancelled, if anything.
        others.log = [];
        const corner = present(boxHandles()[2], 'the bottom right handle');
        await drag(
          [corner.x, corner.y],
          [corner.x + 50, corner.y + 20],
          [corner.x + 100, corner.y + 40],
        );
        const scaled = transforms(others);
        assert.strictEqual(scaled.length, 2);
        assert.strictEqual(
          path(0).getAttribute('d'),
          mapped(ell, present(scaled[1], 'the last')[1]),
        );

        const before = path(0).getAttribute('d') ?? '';
        const turn = present(boxHandles()[1], 'the top right handle');
        await drag(
          [turn.x + 30, turn.y - 30],
          [turn.x + 60, turn.y + 100],
          [turn.x + 90, turn.y + 400],
        );
        const turned = transforms(others).slice(2);
        assert.strictEqual(turned.length, 2);
        assert.notStrictEqual(
          turned[0]?.[0],
          scaled[0]?.[0],
          'another gesture',
        );
        assert.strictEqual(
          path(0).getAttribute('d'),
          mapped(before, present(turned[1], 'the last')[1]),
        );
        assert.deepEqual(
          editLog(others)
            .filter(([kind]) => kind === 'editEnd')
            .map(([, cancelled]) => cancelled),
          [false, false],
        );
      });

      test('an Alt-drag reports its copies by their new IDs, the originals staying put', async function (assert) {
        const others = await setupOthers(TWO_PATHS);
        await click('[aria-label="Select"]');
        await drag(path(0), { altKey: true }, [150, 100], [200, 150]);

        const [[paths, matrix] = []] = transforms(others);
        const copy = present(paths?.copies[0], 'the copy');
        assert.deepEqual(paths, {
          ids: ['p0'],
          copies: [copy],
          reshapes: [],
          follows: [],
        });
        assert.deepEqual(round({ x: matrix?.e ?? 0, y: matrix?.f ?? 0 }), {
          x: 50,
          y: 50,
        });
        assert.deepEqual(editLog(others).slice(-2), [
          ['editEnd', false],
          ['create', copy],
        ]);
      });

      test('an erase reports its sweep at its scale, ended just before it is saved', async function (assert) {
        const others = await setupOthers(TWO_PATHS, 'Eraser');
        await drag([150, 50], [150, 75], [150, 150]);

        const sweep = others.log.flatMap((entry) =>
          entry[0] === 'erase' ? [[round(entry[1]), entry[2]]] : [],
        );
        assert.deepEqual(
          sweep.map(([point]) => point),
          [
            { x: 150, y: 50 },
            { x: 150, y: 75 },
            { x: 150, y: 150 },
          ],
        );
        assert.true(
          sweep.every(([, scale]) => scale === pxPerUnit()),
          'at its scale',
        );
        assert.deepEqual(
          editLog(others)
            .filter(([kind]) => kind !== 'erase')
            .map(([kind, second]) => [kind, second]),
          [
            ['editEnd', false],
            ['update', 'p0'],
          ],
        );

        others.log = [];
        await drag([700, 700], [710, 710]);
        assert.deepEqual(
          editLog(others).slice(-1),
          [['editEnd', true]],
          'erasing nothing',
        );
      });

      test('others’ transforms draw their paths moved, in place of the stored ones', async function (assert) {
        const others = await setupOthers(TWO_PATHS);
        others.edits = [transformEdit({})];
        await settled();

        assert.true(isHidden('p0'));
        assert.false(isHidden('p1'));
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100', 'as stored');
        assert.dom(EDIT).exists({ count: 1 });
        assert.dom(EDIT).hasAttribute('data-edit', 'p0');
        assert.dom(EDIT).doesNotHaveAttribute('data-id');
        assert.dom(EDIT).hasAttribute('d', 'M100 150L200 150');
        assert.dom(EDIT).hasClass('text-success-500');
        assert.dom(EDIT).hasAttribute('stroke-width', '8');
        assert.true(others.remote?.has('p0'));

        others.edits = [transformEdit({ matrix: translation(10, 50) })];
        await settled();
        assert.dom(EDIT).hasAttribute('d', 'M110 150L210 150', 'as it moves');

        await pressShortcut('a', MOD, canvas());
        assert.deepEqual(
          outlined(),
          ['M100 300L200 300'],
          'select all skips it',
        );

        others.edits = [transformEdit({ landed: new Set(['p0']) })];
        await settled();
        assert.false(isHidden('p0'), 'drawn as stored since');
        assert.dom(EDIT).doesNotExist();

        others.edits = [transformEdit({})];
        await settled();
        others.edits = [];
        await settled();
        assert.false(isHidden('p0'), 'or gone');
        assert.dom(EDIT).doesNotExist();
        assert.deepEqual(editLog(others), []);
      });

      test('an Alt-drag’s copies are drawn by their new IDs, the originals left be', async function (assert) {
        const others = await setupOthers(TWO_PATHS);
        others.edits = [transformEdit({ copies: ['c0'] })];
        await settled();

        assert.false(isHidden('p0'));
        assert.dom(EDIT).hasAttribute('data-edit', 'c0');
        assert.dom(EDIT).hasAttribute('d', 'M100 150L200 150');

        // Drawn as it's saved, so it isn't drawn twice.
        present(others.remote, 'the handle').put({
          ...(TWO_PATHS[0] as Path),
          id: 'c0',
          d: 'M100 150L200 150',
        });
        assert.dom(EDIT).doesNotExist();
        assert.strictEqual(paths().length, 3);
      });

      test('a path changed as it’s previewed is previewed from its new data', async function (assert) {
        const others = await setupOthers(TWO_PATHS);
        others.edits = [transformEdit({})];
        await settled();

        present(others.remote, 'the handle').put({
          ...(TWO_PATHS[0] as Path),
          d: 'M0 0L10 0',
          strokeColor: 'text-danger-500',
        });
        assert.dom(EDIT).hasAttribute('d', 'M0 50L10 50');
        assert.dom(EDIT).hasClass('text-danger-500');

        present(others.remote, 'the handle').remove('p0');
        assert.dom(EDIT).doesNotExist('nor once it’s gone');
      });

      test('others’ erases cut what they reach, as they do for whoever erases', async function (assert) {
        const sender = await setupOthers(TWO_PATHS, 'Eraser');
        const p = await press([150, 50]);
        await p.move(150, 75);
        await p.move(150, 150);
        const cut = path(0).getAttribute('d');
        const points = sender.log.flatMap((entry) =>
          entry[0] === 'erase' ? [entry[1].x, entry[1].y] : [],
        );
        const scale = pxPerUnit();
        await pressKey(canvas(), 'Escape');
        await p.up();
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');

        const others = await setupOthers(TWO_PATHS);
        others.edits = [
          { kind: 'erase', key: 1, scale, points, landed: new Set() },
        ];
        await settled();
        assert.true(isHidden('p0'));
        assert.dom(EDIT).hasAttribute('d', cut ?? '');
        assert.strictEqual((cut?.match(/M/g) ?? []).length, 2, 'cut in two');

        others.edits = [
          {
            kind: 'erase',
            key: 1,
            scale,
            points: [...points, 150, 300],
            landed: new Set(),
          },
        ];
        await settled();
        assert.true(isHidden('p1'), 'and on, as it sweeps');
        assert.dom(EDIT).exists({ count: 2 });

        others.edits = [
          {
            kind: 'erase',
            key: 1,
            scale,
            points: [...points, 150, 300, 80, 300, 220, 300],
            landed: new Set(),
          },
        ];
        await settled();
        assert.true(isHidden('p1'), 'erased whole');
        assert.dom(EDIT).exists({ count: 1 }, 'with nothing left to show');

        others.edits = [];
        await settled();
        assert.false(isHidden('p0'), 'shown again once it ends');
        assert.false(isHidden('p1'));
        assert.dom(EDIT).doesNotExist();
        assert.deepEqual(editLog(others), []);
      });

      test('a path hidden for someone else’s edit is out of reach until it ends', async function (assert) {
        const others = await setupOthers(TWO_PATHS, 'Select');
        others.edits = [transformEdit({})];
        await settled();
        assert.dom(path(0)).hasAttribute('pointer-events', 'none');
        assert.dom(path(1)).doesNotHaveAttribute('pointer-events');

        // Sent to it anyway, as `pathAt` checks for itself.
        await drag(path(0), [150, 100]);
        assert.dom(OUTLINE).doesNotExist('not clicked');
        await drag(path(0), [150, 100], [170, 120]);
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100', 'nor moved');

        await drag([50, 50], [400, 400]);
        assert.deepEqual(outlined(), ['M100 300L200 300'], 'nor marqueed');

        await pressShortcut('Escape', {}, canvas());
        await pressShortcut('a', MOD, canvas());
        assert.deepEqual(outlined(), ['M100 300L200 300'], 'nor all selected');

        const { clientX, clientY } = client(drawing(), 150, 150);
        assert.false(
          find(PRESENCE)?.contains(document.elementFromPoint(clientX, clientY)),
          'nor is its edit',
        );

        await click('[aria-label="Eraser"]');
        await drag([150, 50], [150, 150]);
        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100', 'nor erased');
        assert.deepEqual(editLog(others).slice(-1), [['editEnd', true]]);
        assert.true(isHidden('p0'), 'and still hidden');

        others.edits = [];
        await settled();
        assert.dom(path(0)).doesNotHaveAttribute('pointer-events');
        await click('[aria-label="Select"]');
        await drag(path(0), [150, 100]);
        assert.deepEqual(outlined(), ['M100 100L200 100'], 'once it ends');
        await pressShortcut('a', MOD, canvas());
        assert.strictEqual(outlined().length, 2);
      });

      test('a click on a hidden path falls through to the path beneath', async function (assert) {
        const others = await setupOthers(
          drawingOf(
            { d: 'M100 100L200 100', strokeWidth: 16 },
            'M100 100L200 100',
          ),
          'Select',
        );
        others.edits = [transformEdit({ ids: ['p1'] })];
        await settled();

        await drag(path(1), [150, 100]);
        await triggerKeyEvent(canvas(), 'keydown', 'Delete');
        assert.deepEqual(
          editLog(others).filter(([kind]) => kind !== 'editEnd'),
          [['delete', 'p0']],
        );
      });

      test('a path already selected stays selected, and can still be grabbed, as its outline shows where', async function (assert) {
        const others = await setupOthers(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        others.edits = [transformEdit({ ids: ['p0', 'p1'] })];
        await settled();

        assert.true(isHidden('p0'));
        assert.dom(path(0)).doesNotHaveAttribute('pointer-events');
        assert.dom(path(1)).hasAttribute('pointer-events', 'none');
        assert.deepEqual(outlined(), ['M100 100L200 100'], 'undisturbed');

        const p = await press(path(0), [150, 100]);
        assert.false(isHidden('p0'), 'pressed:  its own drag shows');
        assert.dom(`${EDIT}[data-edit="p0"]`).doesNotExist();
        assert.true(isHidden('p1'), 'but not the rest');

        await p.move(160, 100);
        others.edits = [
          transformEdit({ ids: ['p0', 'p1'], matrix: translation(0, 60) }),
        ];
        await settled();
        assert
          .dom(path(0))
          .hasAttribute('d', 'M110 100L210 100', 'undisturbed');
        assert.dom(`${EDIT}[data-edit="p0"]`).doesNotExist();
        await p.up();

        assert.true(isHidden('p0'), 'and theirs again, once it’s done');
        assert
          .dom(`${EDIT}[data-edit="p0"]`)
          .hasAttribute('d', 'M110 160L210 160');
        assert.deepEqual(outlined(), ['M110 100L210 100'], 'still selected');

        await pressShortcut('Escape', {}, canvas());
        assert
          .dom(path(0))
          .hasAttribute(
            'pointer-events',
            'none',
            'out of reach once deselected',
          );
      });

      test('erasing leaves others’ edits showing, and their paths be', async function (assert) {
        const others = await setupOthers(TWO_PATHS, 'Eraser');
        others.edits = [transformEdit({})];
        await settled();

        const e = await press([150, 250]);
        await e.move(150, 350);
        assert.true(isHidden('p0'));
        assert.dom(`${EDIT}[data-edit="p0"]`).exists();
        others.edits = [
          transformEdit({ ids: ['p0', 'p1'], matrix: translation(0, 60) }),
        ];
        await settled();
        assert.false(isHidden('p1'), 'its own erase shows');
        await e.up();

        assert.dom(path(0)).hasAttribute('d', 'M100 100L200 100');
        assert.deepEqual(
          editLog(others)
            .filter(([kind]) => kind !== 'erase')
            .map(([kind, id]) => [kind, id]),
          [
            ['editEnd', false],
            ['update', 'p1'],
          ],
        );
        assert.true(isHidden('p1'), 'and theirs again, once it’s done');
      });

      module('sticky arrows', function () {
        // A square from (400, 300) to (600, 500), and an arrow from
        // (100, 400) to the middle of its left side.
        const BOX = 'M400 300L600 300L600 500L400 500Z';
        const INTO = 'M100 400L400 400M380 390L400 400L380 410';

        // A line, away from both.
        const BELOW = 'M100 800L200 800';

        /**
         * @param d - an arrow's data
         * @param ends - which are attached
         * @param matrix - what they're attached to is moved by
         * @returns its data, as it follows
         */
        function followed(d: string, ends: Ends, matrix: AffineMatrix): string {
          const parts = present(arrowParts(parseShape(d)), `${d} as an arrow`);
          return formatShape(followArrow(parts, ends, matrix));
        }

        /**
         * @param id - a path's
         * @returns what someone else's edit draws of it, if anything
         */
        function editOf(id: string): string | null | undefined {
          return find(`${EDIT}[data-edit="${id}"]`)?.getAttribute('d');
        }

        test('a move reports the arrows that follow it, by their ends, and saves them with it', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO), 'Select');

          await drag(path(0), [500, 300], [550, 350]);

          const [[paths] = []] = transforms(others);
          assert.deepEqual(paths, {
            ids: ['p0'],
            copies: [],
            reshapes: [],
            follows: [{ id: 'p1', ends: 'end' }],
          });
          assert.deepEqual(
            editLog(others)
              .slice(1)
              .map(([kind, id]) => [kind, id]),
            [
              ['editEnd', false],
              ['update', 'p0'],
              ['update', 'p1'],
            ],
          );
        });

        test('someone else’s move draws the arrows that follow it, as they follow', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO));

          others.edits = [
            transformEdit({ follows: [{ id: 'p1', ends: 'end' }] }),
          ];
          await settled();

          const move = translation(0, 50);
          assert.true(isHidden('p0'));
          assert.true(isHidden('p1'), 'the arrow too');
          assert.strictEqual(editOf('p0'), mapped(BOX, move));
          assert.strictEqual(editOf('p1'), followed(INTO, 'end', move));
          assert.true(D.test(editOf('p1') ?? ''));

          others.edits = [
            transformEdit({
              follows: [{ id: 'p1', ends: 'end' }],
              landed: new Set(['p1']),
            }),
          ];
          await settled();
          assert.false(isHidden('p1'), 'until it lands');
          assert.strictEqual(editOf('p1'), undefined);
        });

        // The box with its bottom left corner moved 50 down, which takes
        // the arrow 25 down, halfway along the side.
        const CORNER = 'M400 300L600 300L600 500L400 550Z';
        const HALFWAY = translation(0, 25);

        test('a move of points reports them, not the path, and the arrows that follow', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO, BELOW));
          await click('[aria-label="Direct selection"]');
          await drag([400, 500]);
          // A line, with both its points, so it moves whole.
          await drag(path(2), SHIFT, [150, 800]);

          await drag([400, 500], [400, 550]);

          const reported = transforms(others);
          assert.deepEqual(reported, [
            [
              {
                ids: ['p2'],
                copies: [],
                reshapes: [{ id: 'p0', anchors: [3], handle: null }],
                follows: [{ id: 'p1', ends: 'end' }],
              },
              translation(0, 50),
            ],
          ]);
          assert.strictEqual(pathData()[0], CORNER);
        });

        test('a drag of a handle reports it, by its point', async function (assert) {
          const curved =
            'M100 400C100 300 300 400 400 400M380 390L400 400L380 410';
          const others = await setupOthers(drawingOf(curved));
          await click('[aria-label="Direct selection"]');
          await drag([400, 400]);

          await drag([300, 400], [300, 350]);

          assert.deepEqual(transforms(others)[0]?.[0].reshapes, [
            { id: 'p0', anchors: [1], handle: 'in' },
          ]);
        });

        test('someone else’s reshape draws just as it’s saved, arrows and all, whichever lands first', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO));
          const edit = {
            ids: [],
            reshapes: [{ id: 'p0', anchors: [3], handle: null }],
            follows: [{ id: 'p1', ends: 'end' as const }],
          };
          const arrow = followed(INTO, 'end', HALFWAY);

          others.edits = [transformEdit(edit)];
          await settled();
          assert.true(isHidden('p0'));
          assert.true(isHidden('p1'), 'the arrow too');
          assert.strictEqual(editOf('p0'), CORNER);
          assert.strictEqual(editOf('p1'), arrow);

          path(0).setAttribute('d', CORNER);
          others.edits = [transformEdit({ ...edit, landed: new Set(['p0']) })];
          await settled();
          assert.false(isHidden('p0'));
          assert.strictEqual(editOf('p1'), arrow, 'it doesn’t go twice as far');

          others.edits = [];
          await settled();
          assert.false(isHidden('p1'));
        });

        test('someone else’s reshape of a path that’s gone draws nothing, and its arrows go as the rest does', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO));
          others.edits = [
            transformEdit({
              ids: ['p0'],
              reshapes: [
                { id: 'gone', anchors: [0], handle: null },
                { id: 'p1', anchors: [0], handle: null },
              ],
              follows: [{ id: 'p1', ends: 'end' }],
            }),
          ];
          await settled();

          assert.strictEqual(editOf('gone'), undefined);
          assert.strictEqual(editOf('p0'), mapped(BOX, translation(0, 50)));
          assert.strictEqual(
            editOf('p1'),
            'M100 450L400 400M378.63 393.42L400 400L381.92 413.15',
            'reshaped, not following',
          );
        });

        test('an arrow said to follow is drawn as it is if it’s moved itself, is gone, or is no longer an arrow', async function (assert) {
          const headless = 'M100 450L400 450M380 440L400 450';
          const others = await setupOthers(drawingOf(BOX, INTO, headless));

          others.edits = [
            transformEdit({
              ids: ['p0', 'p1'],
              follows: [
                { id: 'p1', ends: 'end' },
                { id: 'p2', ends: 'end' },
                { id: 'gone', ends: 'both' },
              ],
            }),
          ];
          await settled();

          const move = translation(0, 50);
          assert.strictEqual(editOf('p1'), mapped(INTO, move), 'moved whole');
          assert.false(isHidden('p2'), 'no longer an arrow');
          assert.strictEqual(editOf('p2'), undefined);
          assert.strictEqual(editOf('gone'), undefined);
        });

        test('this tab’s own move, and the arrows following it, show over someone else’s', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO), 'Select');
          const p = await press(path(0), [500, 300]);
          await p.move(550, 300);
          const ours = path(1).getAttribute('d');

          others.edits = [
            transformEdit({ follows: [{ id: 'p1', ends: 'end' }] }),
          ];
          await settled();
          assert.false(isHidden('p1'), 'ours, following');
          assert.strictEqual(editOf('p1'), undefined);
          assert.strictEqual(path(1).getAttribute('d'), ours);

          await p.up();
          assert.true(isHidden('p1'), 'and theirs again, once it’s done');
        });

        test('an arrow hidden for someone else’s edit doesn’t follow', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO), 'Select');
          others.edits = [transformEdit({ ids: ['p1'] })];
          await settled();

          await drag(path(0), [500, 300], [550, 300]);

          assert.dom(path(1)).hasAttribute('d', INTO);
          assert.deepEqual(
            editLog(others)
              .filter(([kind]) => kind === 'update')
              .map(([, id]) => id),
            ['p0'],
          );
        });

        test('a path hidden for someone else’s edit has no arrows following its nudge', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO), 'Select');
          await drag(path(0), [500, 300]);
          others.edits = [transformEdit({ ids: ['p0'] })];
          await settled();

          await pressShortcut('ArrowRight', {}, canvas());
          assert
            .dom(path(0))
            .hasAttribute('d', 'M401 300L601 300L601 500L401 500Z');
          assert.dom(path(1)).hasAttribute('d', INTO);
        });

        test('an arrow taken off mid-drag, by a change made elsewhere, is not saved', async function (assert) {
          const others = await setupOthers(drawingOf(BOX, INTO), 'Select');
          const p = await press(path(0), [500, 300]);
          await p.move(550, 300);

          present(others.remote, 'the handle').remove('p1');
          await p.up();

          assert.deepEqual(
            editLog(others)
              .filter(([kind]) => kind === 'update')
              .map(([, id]) => id),
            ['p0'],
          );
        });
      });
    });
  });

  module('groups', function () {
    // Two groups' IDs, the second nested in the first in `NESTED`.
    const OUTER = '4a3b2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d';
    const INNER = '9b2f6c1e-0d4a-4e8b-9c3f-2a1b0c9d8e7f';

    // A line at the top, two grouped in the middle, and one at the bottom.
    const GROUPED = drawingOf(
      'M100 100L200 100',
      { d: 'M100 200L200 200', groupIds: [INNER] },
      { d: 'M300 200L400 200', groupIds: [INNER] },
      'M100 300L200 300',
    );

    // A group of a line and a group of two lines, then a line alone.
    const NESTED = drawingOf(
      { d: 'M100 100L200 100', groupIds: [OUTER] },
      { d: 'M300 100L400 100', groupIds: [OUTER, INNER] },
      { d: 'M100 200L200 200', groupIds: [OUTER, INNER] },
      'M100 300L200 300',
    );

    /**
     * @returns each drawn path's groups, as the editor keeps them, or `null`
     *          for one in none
     */
    const groups = () =>
      paths().map((element) => element.getAttribute('data-groups'));

    /**
     * @param value - a path's groups, as `groups` gives them
     * @returns them, if they're two, outermost first
     */
    function twoGroups(value: string | null | undefined): [string, string] {
      const [outer, inner, ...more] = present(value, 'groups').split(' ');
      if (!outer || !inner || more.length > 0) {
        throw new Error(`${value} is not two groups`);
      }
      return [outer, inner];
    }

    /**
     * Groups with the platform's shortcut.
     *
     * @param target - where it's pressed
     * @returns whether it was default-prevented
     */
    const groupKey = (target?: Element) => pressShortcut('g', MOD, target);

    /**
     * Ungroups with the platform's shortcut, which Shift uppercases.
     *
     * @param target - where it's pressed
     * @returns whether it was default-prevented
     */
    const ungroupKey = (target?: Element) =>
      pressShortcut('G', { ...MOD, shiftKey: true }, target);

    test('clicking a grouped path selects its whole group, and in nested groups, the outermost', async function (assert) {
      await setup(GROUPED, 'Select');

      await drag(path(1), [150, 200]);
      assert.deepEqual(outlined(), ['M100 200L200 200', 'M300 200L400 200']);

      await drag(path(0), [150, 100]);
      assert.deepEqual(outlined(), ['M100 100L200 100'], 'alone');

      await setup(NESTED, 'Select');
      await drag(path(2), [150, 200]);
      assert.deepEqual(outlined(), [
        'M100 100L200 100',
        'M300 100L400 100',
        'M100 200L200 200',
      ]);
      await settledWithNoEdits(assert);
    });

    test('Shift-clicking a grouped path adds or takes out its whole group', async function (assert) {
      await setup(GROUPED, 'Select');
      await drag(path(0), [150, 100]);

      await drag(path(2), SHIFT, [350, 200]);
      assert.deepEqual(outlined(), [
        'M100 100L200 100',
        'M100 200L200 200',
        'M300 200L400 200',
      ]);

      await drag(path(1), SHIFT, [150, 200]);
      assert.deepEqual(outlined(), ['M100 100L200 100']);
      await settledWithNoEdits(assert);
    });

    test('a marquee touching a grouped path selects its whole group', async function (assert) {
      await setup(GROUPED, 'Select');

      // Touches only the group's first path.
      await drag([50, 150], [250, 250]);
      assert.deepEqual(outlined(), ['M100 200L200 200', 'M300 200L400 200']);

      // Touches only the group's second path.
      await drag(path(0), [150, 100]);
      await drag(SHIFT, [350, 150], [450, 250]);
      assert.deepEqual(outlined(), [
        'M100 100L200 100',
        'M100 200L200 200',
        'M300 200L400 200',
      ]);
    });

    test('dragging a grouped path moves its whole group, as one edit', async function (assert) {
      await setup(GROUPED, 'Select');

      await drag(path(1), [150, 200], [150, 250]);

      assert.deepEqual(edits, [
        ['update', 'p1', { d: 'M100 250L200 250' }],
        ['update', 'p2', { d: 'M300 250L400 250' }],
      ]);
      assert.deepEqual(groups(), [null, INNER, INNER, null], 'still grouped');
    });

    test('Mod-g groups the selected paths where they are, as one step, keeping them selected', async function (assert) {
      await setup(THREE_PATHS, 'Select');
      await drag(path(0), [150, 100]);
      await drag(path(2), SHIFT, [150, 300]);
      const before = pathData();

      assert.true(await groupKey(), 'the browser’s find is prevented');

      const group = present(groups()[0], 'the new group');
      assert.true(UUID.test(group), `${group} is a new ID`);
      assert.deepEqual(groups(), [group, null, group]);
      assert.deepEqual(pathData(), before, 'nothing is restacked');
      assert.deepEqual(edits, [
        ['update', 'p0', { groupIds: [group] }],
        ['update', 'p2', { groupIds: [group] }],
      ]);
      assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);

      await drag([600, 50]);
      await drag(path(2), [150, 300]);
      assert.deepEqual(
        outlined(),
        ['M100 100L200 100', 'M100 300L200 300'],
        'a click selects the group',
      );

      edits = [];
      assert.true(await undoKey());
      assert.deepEqual(groups(), [null, null, null]);
      assert.deepEqual(edits, [
        ['update', 'p0', { groupIds: [] }],
        ['update', 'p2', { groupIds: [] }],
      ]);
      assert.dom('[aria-label="Undo"]').isDisabled('one step');
      assert.deepEqual(outlined(), ['M100 100L200 100', 'M100 300L200 300']);

      edits = [];
      assert.true(await redoKey());
      assert.deepEqual(groups(), [group, null, group], 'the same group');
      assert.deepEqual(edits, [
        ['update', 'p0', { groupIds: [group] }],
        ['update', 'p2', { groupIds: [group] }],
      ]);
    });

    test('grouping needs two or more items, and ungrouping a group, or the shortcuts are left to the browser', async function (assert) {
      await setup(GROUPED, 'Select');
      assert.false(await groupKey(), 'with nothing selected');
      assert.false(await ungroupKey(), 'with nothing selected');

      await drag(path(0), [150, 100]);
      assert.false(await groupKey(), 'with one path');
      assert.false(await ungroupKey(), 'with no group');

      await drag(path(1), [150, 200]);
      assert.false(await groupKey(), 'with one group, of two paths');

      await drag(path(3), [150, 300]);
      await drag(path(0), SHIFT, [150, 100]);
      assert.false(await ungroupKey(), 'with two paths in no group');
      await settledWithNoEdits(assert);
    });

    test('grouping that would nest a path too deep groups nothing', async function (assert) {
      const deep = Array.from({ length: MAX_GROUP_DEPTH }, () =>
        crypto.randomUUID(),
      );
      await setup(
        drawingOf('M100 100L200 100', {
          d: 'M100 200L200 200',
          groupIds: deep,
        }),
        'Select',
      );
      await drag(path(0), [150, 100]);
      await drag(path(1), SHIFT, [150, 200]);

      await groupKey();

      assert.deepEqual(groups(), [null, deep.join(' ')]);
      await settledWithNoEdits(assert);
      assert.dom('[aria-label="Undo"]').isDisabled('nor is it an undo step');
    });

    test('a group grouped with a path is nested in the new group, and ungrouping takes off one level', async function (assert) {
      await setup(GROUPED, 'Select');
      await drag(path(1), [150, 200]);
      await drag(path(0), SHIFT, [150, 100]);

      await groupKey();

      const outer = present(groups()[0], 'the new group');
      assert.deepEqual(groups(), [
        outer,
        `${outer} ${INNER}`,
        `${outer} ${INNER}`,
        null,
      ]);
      assert.deepEqual(edits, [
        ['update', 'p0', { groupIds: [outer] }],
        ['update', 'p1', { groupIds: [outer, INNER] }],
        ['update', 'p2', { groupIds: [outer, INNER] }],
      ]);
      await drag([600, 50]);
      await drag(path(2), [350, 200]);
      assert.strictEqual(outlined().length, 3, 'the outer group is one item');

      edits = [];
      assert.true(await ungroupKey());
      assert.deepEqual(groups(), [null, INNER, INNER, null]);
      assert.deepEqual(edits, [
        ['update', 'p0', { groupIds: [] }],
        ['update', 'p1', { groupIds: [INNER] }],
        ['update', 'p2', { groupIds: [INNER] }],
      ]);
      assert.strictEqual(outlined().length, 3, 'the paths stay selected');

      assert.true(await ungroupKey());
      assert.deepEqual(groups(), [null, null, null, null]);
      assert.false(await ungroupKey(), 'no group is left');
      assert.strictEqual(outlined().length, 3);

      await drag([600, 50]);
      await drag(path(2), [350, 200]);
      assert.deepEqual(outlined(), ['M300 200L400 200'], 'each path alone');
    });

    test('ungrouping takes every selected group apart, as one step', async function (assert) {
      const other = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f';
      await setup(
        drawingOf(
          { d: 'M100 100L200 100', groupIds: [OUTER] },
          { d: 'M100 200L200 200', groupIds: [other] },
          { d: 'M100 300L200 300', groupIds: [OUTER] },
          { d: 'M100 400L200 400', groupIds: [other] },
          'M100 450L200 450',
        ),
        'Select',
      );
      await pressShortcut('a', MOD);

      assert.true(await ungroupKey());

      assert.deepEqual(groups(), [null, null, null, null, null]);
      assert.deepEqual(
        edits.map(([, id]) => id),
        ['p0', 'p1', 'p2', 'p3'],
        'only the paths in groups',
      );
      await undoKey();
      assert.deepEqual(groups(), [OUTER, other, OUTER, other, null]);
    });

    test('the shortcuts are left alone with other modifiers, in text fields, and mid-drag', async function (assert) {
      await setup(GROUPED, 'Select');
      await drag([50, 50], [450, 350]);

      for (const modifiers of [
        NOT_MOD,
        { ...MOD, ...NOT_MOD },
        { ...MOD, altKey: true },
        { ...MOD, shiftKey: true, altKey: true },
      ]) {
        assert.false(
          await pressShortcut('g', modifiers),
          JSON.stringify(modifiers),
        );
      }

      const input = document.createElement('input');
      canvas().after(input);
      input.focus();
      assert.false(await groupKey(input), 'a text field');
      assert.false(await ungroupKey(input), 'a text field');
      input.remove();

      const p = await press(path(0), [150, 100]);
      await p.move(150, 120);
      assert.false(await groupKey(), 'mid-drag');
      assert.false(await ungroupKey(), 'mid-drag');
      await p.up();

      assert.deepEqual(groups(), [null, INNER, INNER, null]);
      assert.deepEqual(
        edits.map(([kind]) => kind),
        ['update', 'update', 'update', 'update'],
        'just the move',
      );
    });

    test('deleting a group deletes its paths, and undo puts them back in it, on top', async function (assert) {
      await setup(GROUPED, 'Select');
      await drag(path(2), [350, 200]);

      await pressKey(canvas(), 'Delete');
      assert.deepEqual(pathData(), ['M100 100L200 100', 'M100 300L200 300']);
      assert.deepEqual(edits, [
        ['delete', 'p1'],
        ['delete', 'p2'],
      ]);

      edits = [];
      await undoKey();
      assert.deepEqual(groups(), [null, null, INNER, INNER]);
      assert.deepEqual(
        edits,
        GROUPED.slice(1, 3).map((given) => ['create', given]),
      );
      await drag([600, 50]);
      await drag(path(3), [350, 200]);
      assert.deepEqual(outlined(), ['M100 200L200 200', 'M300 200L400 200']);
    });

    test('the eraser leaves groups be:  pieces stay in them, and a path erased whole leaves the rest', async function (assert) {
      const given = drawingOf(
        { d: 'M100 200L700 200', groupIds: [INNER] },
        { d: 'M400 400L400 400', groupIds: [INNER] },
      );
      await setup(given, 'Eraser');

      await drag([400, 100], [400, 300]);
      await drag([400, 400]);

      assert.deepEqual(pathData(), ['M100 200L382 200M418 200L700 200']);
      assert.deepEqual(groups(), [INNER]);
      assert.deepEqual(edits, [
        ['update', 'p0', { d: 'M100 200L382 200M418 200L700 200' }],
        ['delete', 'p1'],
      ]);

      edits = [];
      await undoKey();
      assert.deepEqual(groups(), [INNER, INNER]);
      assert.deepEqual(edits, [['create', present(given[1], 'the dot')]]);
    });

    test('a duplicate and an Alt-drag are grouped as what they copy, in new groups', async function (assert) {
      await setup(NESTED, 'Select');
      await drag(path(0), [150, 100]);

      await pressShortcut('d', MOD);

      const copied = groups().slice(4);
      const [outer, inner] = twoGroups(copied[1]);
      assert.deepEqual(copied, [
        outer,
        `${outer} ${inner}`,
        `${outer} ${inner}`,
      ]);
      assert.notStrictEqual(outer, OUTER);
      assert.notStrictEqual(inner, INNER);
      assert.deepEqual(
        edits.map(([, created]) => (created as Path).groupIds),
        [[outer], [outer, inner], [outer, inner]],
      );
      assert.strictEqual(outlined().length, 3, 'the copies are selected');

      await drag(path(4), { altKey: true }, [174, 124], [174, 174]);

      const again = groups().slice(7);
      const [outer2, inner2] = twoGroups(again[1]);
      assert.deepEqual(again, [
        outer2,
        `${outer2} ${inner2}`,
        `${outer2} ${inner2}`,
      ]);
      assert.notStrictEqual(outer2, outer);
      assert.notStrictEqual(inner2, inner);
      assert.deepEqual(groups().slice(0, 7), [
        OUTER,
        `${OUTER} ${INNER}`,
        `${OUTER} ${INNER}`,
        null,
        ...copied,
      ]);
    });

    test('a copy writes its groups as nested `g`s, which paste as new groups', async function (assert) {
      await setup(NESTED, 'Select');
      await drag(path(1), [350, 100]);

      const { data } = await clipboardEvent('copy');

      const markup = data.getData('text/plain');
      const svg = present(
        new DOMParser()
          .parseFromString(markup, 'image/svg+xml')
          .querySelector('svg'),
        'the copied SVG',
      );
      assert.deepEqual(
        [...svg.querySelectorAll('*')].map((element) => [
          element.localName,
          element.parentElement?.localName,
          element.attributes.length,
        ]),
        [
          ['g', 'svg', 0],
          ['path', 'g', 7],
          ['g', 'g', 0],
          ['path', 'g', 7],
          ['path', 'g', 7],
        ],
        'plain groups, nested',
      );
      assert.notOk(markup.includes(OUTER), 'without the groups’ IDs');

      await clipboardEvent('paste', { 'text/plain': markup });

      const pasted = groups().slice(4);
      const [outer, inner] = twoGroups(pasted[1]);
      assert.deepEqual(pasted, [
        outer,
        `${outer} ${inner}`,
        `${outer} ${inner}`,
      ]);
      assert.false([OUTER, INNER].includes(outer), 'a new group');
      assert.false([OUTER, INNER].includes(inner), 'a new group');

      await clipboardEvent('paste', { 'text/plain': markup });
      assert.notStrictEqual(
        groups()[7],
        outer,
        'each paste in a group of its own',
      );
    });
  });

  module('sticky arrows', function () {
    // A square, 200 wide, from (400, 300) to (600, 500), centred on
    // (500, 400).
    const BOX = 'M400 300L600 300L600 500L400 500Z';

    // An arrow from (100, 400) to the middle of the box's left side, its
    // barbs 20 back and 10 off.
    const INTO = 'M100 400L400 400M380 390L400 400L380 410';

    // An arrow from the middle of the box's right side out to (800, 400).
    const OUT_OF = 'M600 400L800 400M780 390L800 400L780 410';

    // A barb's length, as each of these arrows' is.
    const BARB = Math.round(Math.hypot(20, 10) * 100) / 100;

    /**
     * @param index - which path, from the bottom
     * @returns its arrow's parts
     */
    function arrowOf(index: number): ArrowParts {
      const d = path(index).getAttribute('d') ?? '';
      return present(arrowParts(parseShape(d)), `${d} as an arrow`);
    }

    /**
     * @param point - a point
     * @returns it, rounded to hundredths, off float error
     */
    function roundPoint(point: Point): Point {
      return {
        x: Math.round(point.x * 100) / 100,
        y: Math.round(point.y * 100) / 100,
      };
    }

    /**
     * @param index - which path, from the bottom
     * @returns its arrow's start and tip, rounded to hundredths
     */
    function endsOf(index: number): [Point, Point] {
      const { start, tip } = arrowOf(index);
      return [roundPoint(start), roundPoint(tip)];
    }

    /**
     * @param index - which path, from the bottom
     * @returns its arrow's barbs' lengths, rounded to hundredths
     */
    function barbsOf(index: number): number[] {
      const { head, tip } = arrowOf(index);
      return [head.nodes[0], head.nodes[2]].map((node) => {
        const { x, y } = present(node, 'a barb').point;
        return Math.round(Math.hypot(x - tip.x, y - tip.y) * 100) / 100;
      });
    }

    /**
     * @param d - an arrow's data
     * @param ends - which are attached
     * @param matrix - what they're attached to is moved by
     * @returns its data, as it follows
     */
    function followed(d: string, ends: Ends, matrix: AffineMatrix): string {
      const parts = present(arrowParts(parseShape(d)), `${d} as an arrow`);
      return formatShape(followArrow(parts, ends, matrix));
    }

    /**
     * @returns the data each edit reported wrote
     */
    function written(): string[] {
      return edits.flatMap((edit) =>
        edit[0] === 'update' && edit[2].d ? [edit[2].d] : [],
      );
    }

    test('an arrow drawn to a path follows it as it moves, one step of the history with it', async function (assert) {
      await setup(drawingOf(BOX, INTO), 'Select');
      await drag(path(0), [500, 300]);

      await drag(path(0), [500, 300], [550, 350]);

      const box = 'M450 350L650 350L650 550L450 550Z';
      const arrow = followed(INTO, 'end', translation(50, 50));
      assert.deepEqual(pathData(), [box, arrow]);
      assert.deepEqual(
        endsOf(1),
        [
          { x: 100, y: 400 },
          { x: 450, y: 450 },
        ],
        'its start stays, and its tip goes with the box',
      );
      assert.deepEqual(barbsOf(1), [BARB, BARB], 'its head keeps its size');
      assert.deepEqual(outlined(), [box], 'it isn’t selected');
      assert.deepEqual(edits, [
        ['update', 'p0', { d: box }],
        ['update', 'p1', { d: arrow }],
      ]);
      for (const d of written()) assert.true(D.test(d), d);

      edits = [];
      await undoKey();
      assert.deepEqual(pathData(), [BOX, INTO], 'one undo takes back both');
      assert.deepEqual(edits, [
        ['update', 'p0', { d: BOX }],
        ['update', 'p1', { d: INTO }],
      ]);
      assert.dom('[aria-label="Undo"]').isDisabled();

      edits = [];
      await redoKey();
      assert.deepEqual(pathData(), [box, arrow], 'one redo makes both again');
      assert.strictEqual(edits.length, 2);
    });

    test('an arrow drawn from a path follows by its start', async function (assert) {
      await setup(drawingOf(BOX, OUT_OF), 'Select');
      await drag(path(0), [500, 300]);

      await drag(path(0), [500, 300], [500, 200]);

      assert
        .dom(path(1))
        .hasAttribute('d', followed(OUT_OF, 'start', translation(0, -100)));
      assert.deepEqual(endsOf(1), [
        { x: 600, y: 300 },
        { x: 800, y: 400 },
      ]);
      assert.deepEqual(barbsOf(1), [BARB, BARB]);
    });

    test('arrows follow a scale, their heads keeping their size', async function (assert) {
      await setup(drawingOf(BOX, INTO, OUT_OF), 'Select');
      await drag(path(0), [500, 300]);

      // The bottom right corner, half as far again from the top left.
      await drag([600, 500], [700, 600]);

      assert
        .dom(path(0))
        .hasAttribute('d', 'M400 300L700 300L700 600L400 600Z');
      assert.deepEqual(endsOf(1), [
        { x: 100, y: 400 },
        { x: 400, y: 450 },
      ]);
      assert.deepEqual(endsOf(2), [
        { x: 700, y: 450 },
        { x: 800, y: 400 },
      ]);
      assert.deepEqual(barbsOf(1), [BARB, BARB]);
      assert.deepEqual(barbsOf(2), [BARB, BARB]);
      assert.strictEqual(edits.length, 3);

      await undoKey();
      assert.deepEqual(pathData(), [BOX, INTO, OUT_OF]);
    });

    test('an arrow follows a turn, snapped with Shift, and undo turns the box back too', async function (assert) {
      await setup(drawingOf(BOX, INTO), 'Select');
      await drag(path(0), [500, 300]);
      // Just outside the top right corner, 30 out along its diagonal.
      const from: XY = [600 + 30 / Math.SQRT2, 300 - 30 / Math.SQRT2];

      await drag(from, [500 + 170, 400 + 95, SHIFT]);

      const turn = rotationAbout({ x: 500, y: 400 }, Math.PI / 2);
      assert
        .dom(path(0))
        .hasAttribute('d', 'M600 300L600 500L400 500L400 300Z');
      assert.dom(path(1)).hasAttribute('d', followed(INTO, 'end', turn));
      assert.deepEqual(endsOf(1), [
        { x: 100, y: 400 },
        { x: 500, y: 300 },
      ]);
      assert.strictEqual(boxDirection(), 90);

      await undoKey();
      assert.deepEqual(pathData(), [BOX, INTO]);
      assert.strictEqual(boxDirection(), 0, 'the box turns back');
      await redoKey();
      assert.strictEqual(boxDirection(), 90, 'and on again');
    });

    test('an arrow between two moved paths moves whole with them', async function (assert) {
      const other = 'M900 300L1100 300L1100 500L900 500Z';
      const between = 'M600 400L900 400M880 390L900 400L880 410';
      await setup(drawingOf(BOX, other, between), 'Select');
      await drag(path(0), [500, 300]);
      await drag(path(1), SHIFT, [1000, 300]);

      await drag(path(1), [1000, 300], [1030, 260]);

      assert
        .dom(path(2))
        .hasAttribute(
          'd',
          formatShape(mapNodes(parseShape(between), translation(30, -40))),
        );
      assert.strictEqual(edits.length, 3);
    });

    test('an arrow in the selection, or in a group with it, moves whole', async function (assert) {
      await setup(drawingOf(BOX, INTO), 'Select');
      await drag(path(0), [500, 300]);
      await drag(path(1), SHIFT, [200, 400]);

      await drag(path(0), [500, 300], [500, 250]);
      const moved = formatShape(
        mapNodes(parseShape(INTO), translation(0, -50)),
      );
      assert.dom(path(1)).hasAttribute('d', moved, 'selected');

      await pressShortcut('g', MOD);
      await drag([1500, 800]);
      await drag(path(0), [500, 250]);
      await drag(path(0), [500, 250], [500, 200]);
      assert
        .dom(path(1))
        .hasAttribute(
          'd',
          formatShape(mapNodes(parseShape(INTO), translation(0, -100))),
          'grouped',
        );
    });

    test('an arrow close to the path follows it, though their inks don’t touch', async function (assert) {
      // Its tip 8 units off the box, so their 4-wide inks are 4 apart.
      const near = 'M100 400L392 400M372 390L392 400L372 410';
      await setup(drawingOf(BOX, near), 'Select');
      await drag(path(0), [500, 300]);

      await drag(path(0), [500, 300], [550, 300]);

      const arrow = followed(near, 'end', translation(50, 0));
      assert.deepEqual(pathData(), [
        'M450 300L650 300L650 500L450 500Z',
        arrow,
      ]);
      assert.deepEqual(endsOf(1), [
        { x: 100, y: 400 },
        { x: 442, y: 400 },
      ]);
    });

    test('an arrow farther from the path, or inside it away from its sides, stays put', async function (assert) {
      // Its tip 20 units off the box, so their 4-wide inks are 16 apart.
      const far = 'M100 400L380 400M360 390L380 400L360 410';
      // Its tip inside the box, away from its sides.
      const inside = 'M100 450L450 450M430 440L450 450L430 460';
      await setup(drawingOf(BOX, far, inside), 'Select');
      await drag(path(0), [500, 300]);

      await drag(path(0), [500, 300], [550, 300]);

      assert.deepEqual(pathData().slice(1), [far, inside]);
      assert.deepEqual(edits, [
        ['update', 'p0', { d: 'M450 300L650 300L650 500L450 500Z' }],
      ]);
    });

    test('an arrow erased in two follows, both pieces', async function (assert) {
      const split = 'M100 400L200 400M250 400L400 400M380 390L400 400L380 410';
      await setup(drawingOf(BOX, split), 'Select');
      await drag(path(0), [500, 300]);

      await drag(path(0), [500, 300], [500, 400]);

      const arrow = followed(split, 'end', translation(0, 100));
      assert.dom(path(1)).hasAttribute('d', arrow);
      assert.strictEqual(parseShape(arrow).length, 3, 'still in two');
      assert.deepEqual(endsOf(1), [
        { x: 100, y: 400 },
        { x: 400, y: 500 },
      ]);
    });

    test('paths that are not arrows, or arrows that are no longer arrows, stay put', async function (assert) {
      // A stroke of two lines, ending on the box, and an arrow whose head has
      // lost a barb.
      const stroke = 'M300 300L350 450L400 400';
      const headless = 'M100 400L400 400M380 390L400 400';
      await setup(drawingOf(BOX, stroke, headless), 'Select');
      await drag(path(0), [500, 300]);

      await drag(path(0), [500, 300], [550, 300]);

      assert.deepEqual(pathData().slice(1), [stroke, headless]);
      assert.strictEqual(edits.length, 1);
    });

    test('a run of nudges moves the arrow too, as one step', async function (assert) {
      await setup(drawingOf(BOX, INTO), 'Select');
      await drag(path(0), [500, 300]);

      await pressShortcut('ArrowRight', {}, canvas());
      await pressShortcut('ArrowDown', { shiftKey: true }, canvas());

      assert
        .dom(path(1))
        .hasAttribute(
          'd',
          followed(
            followed(INTO, 'end', translation(1, 0)),
            'end',
            translation(0, 10),
          ),
        );
      assert.deepEqual(endsOf(1), [
        { x: 100, y: 400 },
        { x: 401, y: 410 },
      ]);
      assert.strictEqual(edits.length, 4, 'both, on each press');

      edits = [];
      await undoKey();
      assert.deepEqual(pathData(), [BOX, INTO]);
      assert.strictEqual(edits.length, 2);
      assert.dom('[aria-label="Undo"]').isDisabled('one step');
    });

    test('once the arrow is nudged off the path, the path is nudged alone', async function (assert) {
      await setup(drawingOf(BOX, INTO), 'Select');
      await drag(path(0), [500, 300]);
      await pressShortcut('ArrowRight', {}, canvas());

      await drag(path(1), [200, 400]);
      // Twice, so its tip is 20 off the box, out of reach.
      await pressShortcut('ArrowLeft', { shiftKey: true }, canvas());
      await pressShortcut('ArrowLeft', { shiftKey: true }, canvas());
      await drag(path(0), [500, 300]);
      await pressShortcut('ArrowLeft', {}, canvas());

      assert.deepEqual(
        edits.map((edit) => edit[1]),
        ['p0', 'p1', 'p1', 'p1', 'p0'],
        'the arrow alone, now it’s off the box, then the box alone',
      );
      await undoKey();
      await undoKey();
      await undoKey();
      assert.deepEqual(pathData(), [BOX, INTO], 'three steps');
    });

    test('Escape puts the arrow back with the path', async function (assert) {
      await setup(drawingOf(BOX, INTO), 'Select');
      await drag(path(0), [500, 300]);

      const p = await press(path(0), [500, 300]);
      await p.move(550, 350);
      assert.notStrictEqual(path(1).getAttribute('d'), INTO, 'following');
      await pressKey(canvas(), 'Escape');
      await p.up();

      assert.deepEqual(pathData(), [BOX, INTO]);
      assert.deepEqual(edits, []);

      const q = await press(path(0), [500, 300]);
      await pressKey(canvas(), 'Escape');
      await q.up();
      assert.deepEqual(pathData(), [BOX, INTO], 'before it was a drag');
    });

    test('an Alt-drag’s copy has nothing following it', async function (assert) {
      await setup(drawingOf(BOX, INTO), 'Select');
      await drag(path(0), [500, 300]);

      await drag(path(0), { altKey: true }, [500, 300], [550, 350]);

      assert.deepEqual(pathData().slice(0, 2), [BOX, INTO]);
      assert.deepEqual(
        edits.map(([kind]) => kind),
        ['create'],
      );
    });

    test('an arrow that would leave the range the API takes stays as it was', async function (assert) {
      // Its tail bulges nearly as far as data may go, so stretching it by
      // a tenth would take it past.
      const bulging =
        'M300 400C300 9500000 400 9500000 400 400M390 410L400 400L410 410';
      await setup(drawingOf(BOX, bulging), 'Select');
      await drag(path(0), [500, 300]);

      await pressShortcut('ArrowRight', { shiftKey: true }, canvas());
      assert.deepEqual(pathData(), [BOX, bulging], 'a nudge does nothing');
      assert.deepEqual(edits, []);

      await drag(path(0), [500, 300], [530, 300]);
      assert
        .dom(path(0))
        .hasAttribute('d', 'M430 300L630 300L630 500L430 500Z');
      assert.dom(path(1)).hasAttribute('d', bulging, 'a drag leaves it');
      assert.strictEqual(edits.length, 1);
    });

    module('as an arrow is drawn', function () {
      // A line 360 units, 180px, long, ending at (660, 400), heading right.
      const TAIL = polyline([
        [300, 400],
        [660, 400],
      ]);

      // The tail with a head drawn at its end, in one stroke.
      const ARROW = withHead(TAIL, 'retraced', 56);

      /**
       * @param x - where it is
       * @returns a tall line there, 4 wide, as the arrows are
       */
      const side = (x: number) => `M${x} 200L${x} 600`;

      /**
       * @returns the arrow, the path drawn last
       */
      const arrow = () => present(paths().at(-1), 'the arrow');

      /**
       * @returns the arrow's tip
       */
      function tip(): Point {
        const d = arrow().getAttribute('d') ?? '';
        return present(arrowParts(parseShape(d)), `${d} as an arrow`).tip;
      }

      test('an arrow drawn close to a path is left as drawn, and follows it', async function (assert) {
        // Its tip about 12 units off the line, so their 4-wide inks are about
        // 8 apart.
        await setup(drawingOf(side(672)), 'Marker');

        await drag(...ARROW);

        const drawn = tip();
        assert.true(Math.abs(drawn.x - 660) <= 4, `as drawn: ${drawn.x}`);
        const d = arrow().getAttribute('d') ?? '';
        assert.true(D.test(d), d);
        assert.deepEqual(
          edits.map(([kind]) => kind),
          ['create'],
        );
        assert.strictEqual((edits[0] as ['create', Path])[1].d, d);

        await click('[aria-label="Select"]');
        await drag(path(0), [672, 300]);
        await drag(path(0), [672, 300], [712, 300]);
        const moved = present(
          arrowParts(parseShape(arrow().getAttribute('d') ?? '')),
          'the arrow, still',
        );
        assert.strictEqual(moved.start.x, 300, 'its start stays');
        assert.true(
          Math.abs(moved.tip.x - (drawn.x + 40)) < 0.01,
          `its tip follows, the gap kept: ${moved.tip.x}`,
        );
      });

      test('an arrow is two steps of the history, as drawn', async function (assert) {
        await setup(drawingOf(side(672)), 'Marker');

        await drag(...ARROW);
        await undoKey();
        assert.false(
          !!arrowParts(parseShape(arrow().getAttribute('d') ?? '')),
          'one undo, and it’s the smoothed stroke',
        );
        await undoKey();
        assert.strictEqual(paths().length, 1, 'two, and it’s gone');
        assert.dom('[aria-label="Undo"]').isDisabled();
      });

      test('a head joined to the stroke before close to a path is left as drawn', async function (assert) {
        await setup(drawingOf(side(672)), 'Marker');
        await drag(...TAIL);

        await drag(...separateHead([664, 404], [1, 0], 56));

        assert.strictEqual(paths().length, 2, 'joined');
        assert.true(Math.abs(tip().x - 660) <= 4, `as drawn: ${tip().x}`);
        assert.deepEqual(
          edits.map(([kind]) => kind),
          ['create', 'update'],
        );

        await undoKey();
        assert.strictEqual(paths().length, 3, 'the head’s stroke is back');
        await undoKey();
        await undoKey();
        assert.dom('[aria-label="Undo"]').isDisabled('in three steps');
      });
    });
  });

  module('direct selection', function () {
    const POINT = `${SELECTED} > path[data-anchor]`;
    const HANDLE = `${SELECTED} > path[data-handle]`;

    // Smooth at its middle point, (200, 300), whose handles are 50 above
    // and below it.
    const S = 'M100 300C100 250 200 250 200 300C200 350 300 350 300 300';

    // A square, 200 wide, from (400, 300) to (600, 500).
    const BOX = 'M400 300L600 300L600 500L400 500Z';

    // An arrow from (100, 400) to the middle of the box's left side.
    const INTO = 'M100 400L400 400M380 390L400 400L380 410';

    /**
     * @returns which points of each selected path are selected, by index
     */
    function selectedPoints(): number[][] {
      return findAll(SELECTED).map((group) =>
        [...group.querySelectorAll('[data-anchor]')].flatMap((anchor, index) =>
          anchor.getAttribute('data-anchor') === 'selected' ? [index] : [],
        ),
      );
    }

    /**
     * @returns the handles that show, by side, with each one's marker's data
     */
    function handles(): [string | null, string | null][] {
      return findAll(HANDLE).map((handle) => [
        handle.getAttribute('data-handle'),
        handle.getAttribute('d'),
      ]);
    }

    /**
     * Presses a key on the canvas.
     *
     * @param key - the key
     * @returns whether it was default-prevented
     */
    const key = (key: string) => pressKey(canvas(), key);

    module('choosing it', function () {
      test('A chooses it, and from Select every point stays selected, with no box', async function (assert) {
        await setup(TWO_PATHS, 'Select');
        await drag(path(0), [150, 100]);
        assert.dom(BOX_OUTLINE).exists();

        await pressShortcut('a', {});

        assert
          .dom('[aria-label="Direct selection"]')
          .hasAria('pressed', 'true');
        assert.deepEqual(outlined(), ['M100 100L200 100']);
        assert.deepEqual(selectedPoints(), [[0, 1]]);
        assert.dom(BOX_OUTLINE).doesNotExist();
        assert.dom(canvas()).hasClass('cursor-default');
        await settledWithNoEdits(assert);
      });

      test('back to Select takes whole paths and groups, and any other tool deselects', async function (assert) {
        const groupIds = ['4a3b2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d'];
        await setup(
          drawingOf(
            { d: 'M100 100L200 100', groupIds },
            { d: 'M100 200L200 200', groupIds },
          ),
          'Direct selection',
        );
        await drag([100, 100]);
        assert.deepEqual(selectedPoints(), [[0]], 'its group is ignored');

        await click('[aria-label="Direct selection"]');
        assert.deepEqual(selectedPoints(), [[0]], 'chosen again, it stays');

        await click('[aria-label="Select"]');
        assert.deepEqual(selectedPoints(), [
          [0, 1],
          [0, 1],
        ]);
        assert.dom(BOX_OUTLINE).exists();

        await click('[aria-label="Direct selection"]');
        await click('[aria-label="Marker"]');
        assert.dom(OUTLINE).doesNotExist();
        await click('[aria-label="Direct selection"]');
        assert.dom(OUTLINE).doesNotExist('with nothing to bring back');
      });
    });

    module('selecting', function () {
      test('a press near a point selects it, and one off everything deselects', async function (assert) {
        await setup(drawingOf(S), 'Direct selection');

        // 5px on screen, as a drawing unit is half a pixel.
        await drag([110, 300]);
        assert.deepEqual(selectedPoints(), [[0]]);
        assert.deepEqual(outlined(), [S]);

        await drag([200, 300]);
        assert.deepEqual(selectedPoints(), [[1]], 'instead');

        await drag([100, 314]);
        assert.dom(OUTLINE).doesNotExist('7px off');
        await settledWithNoEdits(assert);
      });

      test('a press near a point is as near on screen at any zoom', async function (assert) {
        await setup(drawingOf('M400 450L1200 450'), 'Direct selection');
        // Zoomed in about the first point, so it stays where it is.
        for (let i = 0; i < 10; i++) {
          await wheel([400, 450], { deltaY: -100 });
        }
        assert.true(pxPerUnit() > 2, 'zoomed in');

        await drag([400, 450 + 5 / pxPerUnit()]);
        assert.deepEqual(selectedPoints(), [[0]]);
        await drag([400, 450 + 7 / pxPerUnit()]);
        assert.dom(OUTLINE).doesNotExist();
      });

      test('a selected path’s point is grabbed before another’s on top', async function (assert) {
        await setup(
          drawingOf('M100 100L200 100', 'M100 100L200 200'),
          'Direct selection',
        );

        await drag([100, 100]);
        assert.deepEqual(outlined(), ['M100 100L200 200'], 'the topmost');

        await drag([200, 100]);
        await drag([100, 100]);
        assert.deepEqual(outlined(), ['M100 100L200 100']);
        assert.deepEqual(selectedPoints(), [[0]]);
      });

      test('a press on the line between two points selects both, and past an end, that one', async function (assert) {
        await setup(
          drawingOf({ d: 'M100 100L200 100L300 100L300 200', strokeWidth: 16 }),
          'Direct selection',
        );

        await drag(path(0), [250, 105]);
        assert.deepEqual(selectedPoints(), [[1, 2]]);

        // Zoomed in, so its round cap reaches past the point's own reach.
        for (let i = 0; i < 10; i++) {
          await wheel([100, 100], { deltaY: -100 });
        }
        assert.true(7 * pxPerUnit() > POINT_REACH_PX);
        await drag(path(0), [93, 100]);
        assert.deepEqual(selectedPoints(), [[0]]);
      });

      test('Shift-click toggles a point, and adds a line’s, across paths', async function (assert) {
        await setup(TWO_PATHS, 'Direct selection');
        await drag([100, 100]);

        await drag(SHIFT, [100, 300]);
        assert.deepEqual(selectedPoints(), [[0], [0]]);
        await drag(path(0), SHIFT, [150, 100]);
        assert.deepEqual(selectedPoints(), [[0, 1], [0]]);
        await drag(path(0), SHIFT, [150, 100]);
        assert.deepEqual(selectedPoints(), [[0, 1], [0]], 'a line only adds');
        await drag(SHIFT, [100, 100]);
        assert.deepEqual(selectedPoints(), [[1], [0]]);

        // Shift taking a point out drags nothing.
        await drag(SHIFT, [200, 100], [250, 150]);
        assert.deepEqual(outlined(), ['M100 300L200 300'], 'its last point');
        await settledWithNoEdits(assert);
      });

      test('a marquee selects the points in it, and with Shift adds them', async function (assert) {
        await setup(TWO_PATHS, 'Direct selection');

        await drag([50, 50], [150, 350]);
        assert.deepEqual(selectedPoints(), [[0], [0]]);
        assert.dom(MARQUEE).doesNotExist('once it ends');

        await drag(SHIFT, [250, 50], [170, 150]);
        assert.deepEqual(selectedPoints(), [[0, 1], [0]]);

        await drag([120, 50], [180, 350]);
        assert.dom(OUTLINE).doesNotExist('one across lines, but no points');
        await settledWithNoEdits(assert);
      });

      test('Escape mid-marquee goes back to what it added to', async function (assert) {
        await setup(TWO_PATHS, 'Direct selection');
        await drag([100, 100]);

        const p = await press(SHIFT, [250, 50]);
        await p.move(50, 350);
        assert.deepEqual(selectedPoints(), [
          [0, 1],
          [0, 1],
        ]);
        await key('Escape');
        assert.deepEqual(selectedPoints(), [[0]]);
        await p.up();
        await key('Escape');
        assert.dom(OUTLINE).doesNotExist('then deselects');
      });

      test('select all, and a duplicate’s copies, have every point selected', async function (assert) {
        await setup(TWO_PATHS, 'Direct selection');

        await pressShortcut('a', MOD);
        assert.deepEqual(selectedPoints(), [
          [0, 1],
          [0, 1],
        ]);

        await key('Escape');
        await drag([100, 100]);
        await pressShortcut('d', MOD);
        assert.strictEqual(paths().length, 3, 'the whole path');
        assert.deepEqual(selectedPoints(), [[0, 1]]);
        assert
          .dom('[aria-label="Direct selection"]')
          .hasAria('pressed', 'true', 'the tool stays');
      });

      test('unselected points are hollow, and over a blue path they’re edged', async function (assert) {
        await setup(
          drawingOf({ d: S, strokeColor: 'text-primary-500' }),
          'Direct selection',
        );
        await drag([200, 300]);

        assert.dom(`${SELECTED} > [data-anchor-hollow]`).exists({ count: 2 });
        assert.dom(`${SELECTED} > [data-anchor-edge]`).exists({ count: 3 });
        assert.dom(POINT).hasClass('stroke-primary-500');
        assert.dom(HANDLE).hasClass('stroke-primary-500');

        await select('[aria-label="Color"]', 'text-danger-500');
        assert.dom(`${SELECTED} > [data-anchor-edge]`).doesNotExist();
        assert.deepEqual(selectedPoints(), [[1]], 'recoloring keeps it');
      });

      test('grouping keeps the points selected', async function (assert) {
        await setup(TWO_PATHS, 'Direct selection');
        await drag([50, 50], [150, 350]);

        assert.true(await pressShortcut('g', MOD));

        assert.strictEqual(edits.length, 2);
        assert.deepEqual(selectedPoints(), [[0], [0]]);
      });
    });

    module('moving points', function () {
      test('a drag moves the selected points, with their handles, as one edit', async function (assert) {
        await setup(drawingOf(S), 'Direct selection');

        await drag([200, 300], [220, 310], [250, 330]);

        const moved =
          'M100 300C100 250 250 280 250 330C250 380 300 350 300 300';
        assert.deepEqual(pathData(), [moved]);
        assert.deepEqual(outlined(), [moved]);
        assert.deepEqual(selectedPoints(), [[1]]);
        assert.deepEqual(edits, [['update', 'p0', { d: moved }]]);

        await undoKey();
        assert.deepEqual(pathData(), [S]);
        assert.deepEqual(selectedPoints(), [[1]], 'still selected');
        assert.dom('[aria-label="Undo"]').isDisabled('one step');
        await redoKey();
        assert.deepEqual(pathData(), [moved]);
      });

      test('a drag from a selected point moves them all, across paths', async function (assert) {
        await setup(TWO_PATHS, 'Direct selection');
        await drag([50, 50], [150, 350]);

        await drag([100, 300], [80, 320]);

        assert.deepEqual(pathData(), ['M80 120L200 100', 'M80 320L200 300']);
        assert.strictEqual(edits.length, 2);
      });

      test('a line drags both its points, and a path with every point moves whole', async function (assert) {
        await setup(drawingOf(BOX), 'Direct selection');

        await drag(path(0), [500, 300], [500, 250]);
        assert.deepEqual(pathData(), ['M400 250L600 250L600 500L400 500Z']);

        await pressShortcut('a', MOD);
        await drag([400, 250], [410, 260]);
        assert.deepEqual(pathData(), ['M410 260L610 260L610 510L410 510Z']);
      });

      test('a jittery click, and a drag back to the start, edit nothing', async function (assert) {
        // Not as the editor writes it, so an edit of nothing would show.
        const d = 'M100.50 100L200 100';
        await setup(drawingOf(d), 'Direct selection');

        await drag([200, 100], [250, 150]);
        await undoKey();
        assert.deepEqual(pathData(), [d], 'undone byte for byte');

        edits = [];
        await pressAndMove([200, 100]);
        await drag([200, 100], [250, 150], [200, 100]);
        await settledWithNoEdits(assert);
      });

      test('Escape mid-drag puts them back, still selected', async function (assert) {
        await setup(drawingOf(S), 'Direct selection');
        const p = await press([200, 300]);
        await p.move(300, 400);
        assert.notDeepEqual(pathData(), [S]);

        await key('Escape');
        await p.up();

        assert.deepEqual(pathData(), [S]);
        assert.deepEqual(selectedPoints(), [[1]]);
        await settledWithNoEdits(assert);
      });

      test('a point dragged out of the API’s range stays as it was', async function (assert) {
        await setup(
          drawingOf('M9999990 100L200 100L300 100'),
          'Direct selection',
        );
        // The first point is far off, so it's selected by its line.
        await drag(path(0), [150, 100]);
        await drag(path(0), [400, 100], [460, 100]);

        assert.deepEqual(pathData(), ['M9999990 100L200 100L300 100']);
        await settledWithNoEdits(assert);
      });

      test('a closed path’s last point left on its first becomes one with it, so neither is selected', async function (assert) {
        await setup(drawingOf(BOX), 'Direct selection');
        const p = await press([400, 500]);
        await p.move(400, 300);
        assert.dom(HANDLE).doesNotExist();
        await p.up();

        assert.strictEqual(edits.length, 1);
        assert.dom(OUTLINE).doesNotExist();
        await undoKey();
        assert.deepEqual(pathData(), [BOX]);
      });

      test('a dot’s points move as one, so it stays a dot', async function (assert) {
        await setup(drawingOf('M100 100L100 100'), 'Direct selection');

        await drag([100, 100], [150, 160]);

        assert.deepEqual(pathData(), ['M150 160L150 160']);
      });
    });

    module('handles', function () {
      test('they show only for a lone point', async function (assert) {
        await setup(drawingOf(S, 'M100 500L200 500'), 'Direct selection');

        await drag([200, 300]);
        assert.deepEqual(handles(), [
          ['in', 'M200 250h0'],
          ['out', 'M200 350h0'],
        ]);
        assert
          .dom(`${SELECTED} > [data-handle-line="in"]`)
          .hasAttribute('d', 'M200 300L200 250');

        await drag([100, 300]);
        assert.deepEqual(handles(), [['out', 'M100 250h0']], 'an end has one');
        await drag(SHIFT, [200, 300]);
        assert.deepEqual(handles(), [], 'two points');
        await drag([200, 300]);
        await drag(SHIFT, [100, 500]);
        assert.deepEqual(handles(), [], 'two paths');
        await drag([100, 500]);
        assert.deepEqual(handles(), [], 'a line’s point');
        await click('[aria-label="Select"]');
        assert.deepEqual(handles(), [], 'the select tool');
      });

      test('at a smooth point, dragging one turns the other, keeping its length', async function (assert) {
        await setup(drawingOf(S), 'Direct selection');
        await drag([200, 300]);

        // Pressed 4 units off, which it stays.
        await drag([204, 350], [274, 300]);

        const bent = 'M100 300C100 250 150 300 200 300C270 300 300 350 300 300';
        assert.deepEqual(pathData(), [bent]);
        assert.deepEqual(handles(), [
          ['in', 'M150 300h0'],
          ['out', 'M270 300h0'],
        ]);
        assert.deepEqual(selectedPoints(), [[1]]);
        assert.deepEqual(edits, [['update', 'p0', { d: bent }]]);

        await undoKey();
        assert.deepEqual(pathData(), [S]);
      });

      test('at a corner, it moves alone', async function (assert) {
        const corner =
          'M100 300C100 250 150 250 200 300C200 350 300 350 300 300';
        await setup(drawingOf(corner), 'Direct selection');
        await drag([200, 300]);

        await drag([150, 250], [180, 220]);

        assert.deepEqual(pathData(), [
          'M100 300C100 250 180 220 200 300C200 350 300 350 300 300',
        ]);
      });

      test('one left on its point is gone, and the point can still be grabbed', async function (assert) {
        await setup(drawingOf(S), 'Direct selection');
        await drag([100, 300]);
        await drag([100, 250], [100, 300]);
        assert.deepEqual(handles(), []);

        await drag([100, 300], [80, 300]);
        assert.deepEqual(pathData(), [
          'M80 300C80 300 200 250 200 300C200 350 300 350 300 300',
        ]);
      });
    });

    module('nudging', function () {
      test('the arrow keys nudge the points, a run of the same ones one step', async function (assert) {
        await setup(TWO_PATHS, 'Direct selection');
        await drag([100, 100]);

        await key('ArrowUp');
        await key('ArrowUp');
        assert.deepEqual(pathData()[0], 'M100 98L200 100');
        assert.deepEqual(selectedPoints(), [[0]]);
        await drag([200, 100]);
        await key('ArrowDown');
        assert.deepEqual(pathData()[0], 'M100 98L200 101');

        await undoKey();
        assert.deepEqual(pathData()[0], 'M100 98L200 100', 'its other point');
        await undoKey();
        assert.deepEqual(pathData()[0], 'M100 100L200 100');
        assert.dom('[aria-label="Undo"]').isDisabled();
      });
    });

    module('deleting', function () {
      test('Delete takes out the points, healing the path, as one edit', async function (assert) {
        await setup(
          drawingOf(S, 'M100 500L200 500', 'M100 600L200 600L300 600'),
          'Direct selection',
        );
        assert
          .dom('[aria-label="Delete selected points"]')
          .hasAttribute('title', 'Delete selected points')
          .isDisabled();
        // Bottom path last, so the order comes from the drawing.
        await drag([200, 600]);
        await drag(SHIFT, [200, 500]);
        await drag(SHIFT, [200, 300]);

        await key('Delete');

        const healed = 'M100 300C100 250 300 350 300 300';
        assert.deepEqual(pathData(), [healed, 'M100 600L300 600']);
        assert.deepEqual(edits, [
          ['update', 'p0', { d: healed }],
          ['delete', 'p1'],
          ['update', 'p2', { d: 'M100 600L300 600' }],
        ]);
        assert.dom(OUTLINE).doesNotExist();

        await undoKey();
        assert.deepEqual([...pathData()].sort(), [
          'M100 300C100 250 200 250 200 300C200 350 300 350 300 300',
          'M100 500L200 500',
          'M100 600L200 600L300 600',
        ]);
        assert.dom('[aria-label="Undo"]').isDisabled('one step');
      });

      test('copy and cut take the whole path', async function (assert) {
        await setup(TWO_PATHS, 'Direct selection');
        await drag([100, 100]);

        const { data } = await clipboardEvent('cut');

        const [copied] = present(
          parseClipboard(data.getData('text/html')),
          'the copied paths',
        );
        assert.strictEqual(copied?.d, 'M100 100L200 100');
        assert.deepEqual(edits, [['delete', 'p0']]);
      });
    });

    module('arrows', function () {
      test('an arrow follows the side it points at as its points move, in one step', async function (assert) {
        await setup(drawingOf(BOX, INTO), 'Direct selection');

        // The bottom left corner moves, so the middle of the side goes half
        // as far.
        await drag([400, 500], [440, 540]);

        const box = 'M400 300L600 300L600 500L440 540Z';
        const parts = present(arrowParts(parseShape(INTO)), 'an arrow');
        const arrow = formatShape(
          followArrow(parts, 'end', translation(20, 20)),
        );
        assert.deepEqual(pathData(), [box, arrow]);
        assert.deepEqual(edits, [
          ['update', 'p0', { d: box }],
          ['update', 'p1', { d: arrow }],
        ]);
        assert.deepEqual(outlined(), [box], 'it isn’t selected');

        await undoKey();
        assert.deepEqual(pathData(), [BOX, INTO], 'one undo takes back both');
      });

      test('it stays put where what it points at does, dragged or nudged', async function (assert) {
        await setup(drawingOf(BOX, INTO), 'Direct selection');

        await drag([600, 500], [640, 540]);
        await key('ArrowRight');

        assert.strictEqual(pathData()[1], INTO);
        assert.deepEqual(
          edits.map(([, id]) => id),
          ['p0', 'p0'],
        );
      });

      test('it follows a nudge, and Escape puts it back mid-drag', async function (assert) {
        await setup(drawingOf(BOX, INTO), 'Direct selection');
        const p = await press([400, 500]);
        await p.move(440, 540);
        assert.notStrictEqual(pathData()[1], INTO);
        await key('Escape');
        await p.up();
        assert.deepEqual(pathData(), [BOX, INTO]);

        await pressKey(canvas(), 'ArrowLeft');
        await pressKey(canvas(), 'ArrowLeft');
        const { tip } = present(
          arrowParts(parseShape(pathData()[1] ?? '')),
          'still an arrow',
        );
        assert.deepEqual(tip, { x: 399, y: 400 });
        await undoKey();
        assert.deepEqual(pathData(), [BOX, INTO], 'one step');
      });

      test('its own tip is one point, and its head goes with it, turning', async function (assert) {
        await setup(drawingOf(INTO), 'Direct selection');

        await drag([400, 400], [100, 700]);

        assert.deepEqual(selectedPoints(), [[1, 3]]);
        assert.deepEqual(pathData(), [
          'M100 400L100 700M110 680L100 700L90 680',
        ]);
      });

      test('at its tip, the handle of its curve shows, and turns its head', async function (assert) {
        const curved =
          'M100 400C100 300 300 400 400 400M380 390L400 400L380 410';
        await setup(drawingOf(curved), 'Direct selection');
        await drag([400, 400]);
        assert.deepEqual(handles(), [['in', 'M300 400h0']]);

        await drag([300, 400], [400, 300]);

        assert.deepEqual(pathData(), [
          'M100 400C100 300 400 300 400 400M410 380L400 400L390 380',
        ]);
        assert.deepEqual(selectedPoints(), [[1, 3]]);
      });

      test('an arrow edited with what it points at moves only by its own points', async function (assert) {
        await setup(drawingOf(BOX, INTO), 'Direct selection');
        await drag([400, 300]);
        await drag(SHIFT, [100, 400]);

        await drag([100, 400], [100, 420]);

        const [box, arrow] = pathData();
        assert.strictEqual(box, 'M400 320L600 300L600 500L400 500Z');
        const { start, tip } = present(
          arrowParts(parseShape(arrow ?? '')),
          'still an arrow',
        );
        assert.deepEqual(start, { x: 100, y: 420 });
        assert.deepEqual(tip, { x: 400, y: 400 });
      });
    });

    test('its points stay selected through a change made elsewhere, unless there are more or fewer', async function (assert) {
      let remote: RemotePaths | undefined;
      /**
       * @param handle - draws changes made elsewhere
       */
      const onReady = (handle: RemotePaths): void => {
        remote = handle;
      };
      await render(
        <template>
          <WhiteboardEditor
            class="h-250 w-400"
            @paths={{TWO_PATHS}}
            @onCreate={{onCreate}}
            @onUpdate={{onUpdate}}
            @onDelete={{onDelete}}
            @onReady={{onReady}}
          />
        </template>,
      );
      await click('[aria-label="Direct selection"]');
      await drag([100, 100]);
      const handle = present(remote, 'the handle');
      const [first] = drawingOf('M110 110L200 100');

      handle.put(present(first, 'a path'));
      await settled();
      assert.deepEqual(outlined(), ['M110 110L200 100']);
      assert.deepEqual(selectedPoints(), [[0]]);

      handle.put({ ...present(first, 'a path'), d: 'M0 0L50 50L200 100' });
      await settled();
      assert.dom(OUTLINE).doesNotExist();
    });
  });
});
