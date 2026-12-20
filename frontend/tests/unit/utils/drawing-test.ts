import { module, test } from 'qunit';
import {
  DEFAULT_VIEW_BOX,
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  zoomOf,
  zoomView,
  type ViewBox,
} from 'whiteboard-frontend/utils/drawing';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * Where a point is in a view's frame on screen, which zooming keeps put:
 * 0 at its left or top edge, 1 at its right or bottom.
 *
 * @param view - the view
 * @param point - a drawing point
 * @returns its place in the frame
 */
function inFrame(view: ViewBox, point: Point): Point {
  return {
    x: (point.x - view.x) / view.width,
    y: (point.y - view.y) / view.height,
  };
}

/**
 * @param view - the view
 * @param place - a place in its frame (see `inFrame`)
 * @returns the drawing point there
 */
function atFrame(view: ViewBox, place: Point): Point {
  return {
    x: view.x + place.x * view.width,
    y: view.y + place.y * view.height,
  };
}

/**
 * @param point - a point
 * @returns it rounded off float error
 */
function round(point: Point): Point {
  return {
    x: Math.round(point.x * 1e6) / 1e6,
    y: Math.round(point.y * 1e6) / 1e6,
  };
}

module('Unit | Utility | drawing | zoom', function () {
  test('the default view is zoom 1, and half its size is 2', function (assert) {
    assert.strictEqual(zoomOf(DEFAULT_VIEW_BOX), 1);
    assert.strictEqual(zoomOf({ x: 5, y: 5, width: 800, height: 450 }), 2);
  });

  test('zoom is clamped to its limits', function (assert) {
    assert.true(MIN_ZOOM < 1, 'out from the default');
    assert.true(MAX_ZOOM > 1, 'and in');
    assert.strictEqual(clampZoom(1.5), 1.5);
    assert.strictEqual(clampZoom(MAX_ZOOM * 3), MAX_ZOOM);
    assert.strictEqual(clampZoom(MIN_ZOOM / 3), MIN_ZOOM);
  });

  test('zooming keeps the point under the pointer put', function (assert) {
    const start = { x: 100, y: -50, width: 1600, height: 900 };
    const anchor = { x: 400, y: 300 };
    const place = inFrame(start, anchor);
    const view = zoomView(start, 2, anchor);

    assert.deepEqual(
      { width: view.width, height: view.height },
      { width: 800, height: 450 },
      'half the size, in the same proportions',
    );
    assert.deepEqual(round(atFrame(view, place)), anchor);
    assert.deepEqual(
      round(atFrame(zoomView(view, 0.5, anchor), place)),
      anchor,
      'zooming out too',
    );
  });

  test('zooming past a limit stops there, still about the pointer', function (assert) {
    const anchor = { x: 900, y: 200 };
    const place = inFrame(DEFAULT_VIEW_BOX, anchor);
    const zoomedIn = zoomView(DEFAULT_VIEW_BOX, MAX_ZOOM * 4, anchor);
    const zoomedOut = zoomView(DEFAULT_VIEW_BOX, MIN_ZOOM / 4, anchor);

    assert.strictEqual(zoomOf(zoomedIn), MAX_ZOOM);
    assert.strictEqual(zoomOf(zoomedOut), MIN_ZOOM);
    assert.deepEqual(round(atFrame(zoomedIn, place)), anchor);
    assert.deepEqual(round(atFrame(zoomedOut, place)), anchor);
    assert.deepEqual(
      zoomView(zoomedIn, MAX_ZOOM * 2, anchor),
      zoomedIn,
      'zooming further in at the limit changes nothing',
    );
  });

  test('a moving pinch pans:  the point under its middle follows it', function (assert) {
    const start = { ...DEFAULT_VIEW_BOX };
    const anchor = { x: 800, y: 450 };
    // The fingers' middle has moved 200 units right and 100 down, as the
    // start view measures it.
    const to = { x: 1000, y: 550 };
    const view = zoomView(start, 2, anchor, to);

    assert.deepEqual(view, { x: 300, y: 175, width: 800, height: 450 });
    assert.deepEqual(
      round(atFrame(view, inFrame(start, to))),
      anchor,
      'the point is under the middle where it is now',
    );
    assert.deepEqual(
      zoomView(start, 1, anchor, to),
      { x: -200, y: -100, width: 1600, height: 900 },
      'without spreading, it only pans',
    );
    assert.deepEqual(
      zoomView(start, MAX_ZOOM * 2, anchor, to),
      zoomView(start, MAX_ZOOM, anchor, to),
      'past the limit, it still pans',
    );
  });
});
