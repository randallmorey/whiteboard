import {
  find,
  settled,
  triggerEvent,
  triggerKeyEvent,
} from '@ember/test-helpers';
import { present } from 'whiteboard-frontend/tests/helpers';

// Pointer helpers for drawing on a drawing editor's `svg[data-drawing]`.

const DRAWING = 'svg[data-drawing]';

/**
 * Maps drawing units to client coordinates with the drawing's current screen
 * matrix, which accounts for the test container's 0.5 scale.
 *
 * @param svg - the drawing
 * @param x - the x coordinate
 * @param y - the y coordinate
 * @returns the client coordinates
 */
export function client(svg: SVGSVGElement, x: number, y: number) {
  const point = new DOMPoint(x, y).matrixTransform(
    present(svg.getScreenCTM(), "the drawing's screen matrix"),
  );
  return { clientX: point.x, clientY: point.y };
}

/**
 * `triggerEvent` builds plain `Event`s, so every pointer property the editor
 * reads is given.  pointerId 1 is Chrome's always-present mouse pointer,
 * so `setPointerCapture` accepts it.
 *
 * @param coords - where it is, in client coordinates
 * @param coords.clientX - its x
 * @param coords.clientY - its y
 * @returns the event's properties
 */
export function pointer(coords: { clientX: number; clientY: number }) {
  return {
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    ...coords,
  };
}

/**
 * Pointers whose capture is pretended, by the element they're captured on
 * (see `allowCapture`).
 */
const pretended = new WeakMap<Element, Set<number>>();

/**
 * `setPointerCapture` only takes a pointer the browser has, and Chrome only
 * has 1, the mouse, so any other, such as a second finger, has its capture
 * pretended on the canvas, which the drag modifier captures on.  Pointer 1's
 * is left real.
 *
 * @param svg - the drawing
 * @param pointerId - the pointer to be captured
 */
function allowCapture(svg: SVGSVGElement, pointerId: number): void {
  if (pointerId === 1) return;
  const canvas = present(
    svg.closest<HTMLElement>('[role="application"]'),
    'the canvas',
  );
  let captured = pretended.get(canvas);
  if (!captured) {
    const fakes = new Set<number>();
    captured = fakes;
    pretended.set(canvas, fakes);
    const real = HTMLElement.prototype;
    /**
     * @param id - a pointer
     */
    canvas.setPointerCapture = (id) => {
      if (id === 1) real.setPointerCapture.call(canvas, id);
      else fakes.add(id);
    };
    /**
     * @param id - a pointer
     * @returns whether it's captured
     */
    canvas.hasPointerCapture = (id) =>
      id === 1 ? real.hasPointerCapture.call(canvas, id) : fakes.has(id);
    /**
     * @param id - a pointer
     */
    canvas.releasePointerCapture = (id) => {
      if (id === 1) real.releasePointerCapture.call(canvas, id);
      else fakes.delete(id);
    };
  }
}

/**
 * A finger, for `press`, e.g. `press(TOUCH, [100, 100])`.
 */
export const TOUCH: PointerEventInit = { pointerType: 'touch' };

/**
 * A second finger, as `TOUCH` is the first, for a pinch.
 */
export const SECOND_TOUCH: PointerEventInit = {
  pointerType: 'touch',
  pointerId: 2,
  isPrimary: false,
};

/**
 * Chrome keeps a wheel's client coordinates, as any `MouseEvent`'s, to whole
 * pixels, so a wheel at a point is at the pixel nearest it.
 *
 * @param svg - the drawing
 * @param x - the x coordinate
 * @param y - the y coordinate
 * @returns the client coordinates a wheel there has
 */
export function wheelClient(svg: SVGSVGElement, x: number, y: number) {
  const { clientX, clientY } = client(svg, x, y);
  return { clientX: Math.round(clientX), clientY: Math.round(clientY) };
}

/**
 * Turns the wheel over the drawing at a point (in drawing units, at the pixel
 * nearest it, see `wheelClient`), or at client coordinates, so wheels in
 * a row are at one pixel however the view zooms, with a real,
 * cancelable event, as a mouse or trackpad would, then settles,
 * e.g. `wheel([400, 300], { deltaY: -100 })` to zoom in a notch.
 *
 * @param at - where, in drawing units or client coordinates
 * @param init - the wheel's properties, such as `deltaY` and `ctrlKey`
 * @returns whether it was default-prevented
 */
export async function wheel(
  at: readonly [number, number] | Pick<MouseEvent, 'clientX' | 'clientY'>,
  init: WheelEventInit,
): Promise<boolean> {
  const svg = present(find(DRAWING), 'the drawing') as SVGSVGElement;
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    ...('clientX' in at ? at : wheelClient(svg, ...at)),
    ...init,
  });
  svg.dispatchEvent(event);
  await settled();
  return event.defaultPrevented;
}

/**
 * What a browser sends after a drag's `pointerup` (Chrome's order, as traced
 * with real input):  a mouse or pen loses the capture, then clicks; a finger
 * loses the capture, then leaves the element, as it can't hover.
 */
const AFTER_UP: Record<string, string[]> = {
  mouse: ['lostpointercapture', 'click'],
  pen: ['lostpointercapture', 'click'],
  touch: ['lostpointercapture', 'pointerout', 'pointerleave'],
};

/**
 * The events a browser sends as a drag's pointer lifts at `init`
 * (whose `pointerType` picks them, see `AFTER_UP`), each with the element it
 * goes to:  everything to the drag's element (the canvas), which has
 * the capture, but `pointerup` to the drawing, as the helpers always have,
 * from which it bubbles there.
 *
 * @param svg - the drawing
 * @param init - the lifting pointer's properties
 * @returns each element, event type and properties, in order
 */
export function release(
  svg: SVGSVGElement,
  init: PointerEventInit,
): [Element, string, PointerEventInit][] {
  const canvas = present(svg.closest('[role="application"]'), 'the canvas');
  const after = AFTER_UP[init.pointerType ?? 'mouse'] ?? [];
  return [
    [svg, 'pointerup', init],
    ...after.map((type): [Element, string, PointerEventInit] => [
      canvas,
      type,
      init,
    ]),
  ];
}

/**
 * Lifts the pointer as `release` describes, one settled event at a time.
 *
 * @param svg - the drawing
 * @param init - the lifting pointer's properties
 */
async function lift(svg: SVGSVGElement, init: PointerEventInit) {
  for (const [on, type, event] of release(svg, init)) {
    await triggerEvent(on, type, { ...event });
  }
}

/**
 * Every point along an L:  right from (100, 100) to (300, 100), then down to
 * (300, 300), every 10 units.
 *
 * @returns the points
 */
export function lShape(): [number, number][] {
  const points: [number, number][] = [];
  for (let x = 100; x <= 300; x += 10) points.push([x, 100]);
  for (let y = 110; y <= 300; y += 10) points.push([300, y]);
  return points;
}

/**
 * Every point round a circle, every 6° from its right, a little past where it
 * started, as a hand closes one, wobbling by 2% of its radius either way.
 *
 * @param cx - its center's x
 * @param cy - its center's y
 * @param r - its radius
 * @returns the points
 */
export function circle(cx: number, cy: number, r: number): [number, number][] {
  const points: [number, number][] = [];
  for (let degrees = 0; degrees <= 380; degrees += 6) {
    const angle = (degrees * Math.PI) / 180;
    const radius = r * (1 + 0.02 * Math.sin(3 * angle));
    points.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]);
  }
  return points;
}

/**
 * The modifier keys (or anything else) held during a pointer event,
 * e.g. `{ shiftKey: true }`.
 */
export type Keys = PointerEventInit;

/**
 * Shift, held.
 */
export const SHIFT: Keys = { shiftKey: true };

/**
 * A point in drawing units, with the keys held as the pointer gets there.
 */
export type At = readonly [number, number] | readonly [number, number, Keys];

/**
 * What every pointer helper may start with:  the element pressed on, as if it
 * were under the pointer (the only drawing by default; any other element
 * stands for the drawing it's in), then the keys held as it's pressed.
 */
type Lead = [] | [Element] | [Keys] | [Element, Keys];

/**
 * Splits a pointer helper's arguments into the drawing, the element pressed
 * on, the keys held as it's pressed, and the rest.
 *
 * @param args - see `Lead`
 * @returns the parts
 */
function lead<T>(args: unknown[]): {
  svg: SVGSVGElement;
  target: Element;
  keys: Keys;
  rest: T[];
} {
  const rest = [...args];
  const target =
    rest[0] instanceof Element
      ? (rest.shift() as Element)
      : present(find(DRAWING), 'the drawing');
  const keys = rest[0] && !Array.isArray(rest[0]) ? (rest.shift() as Keys) : {};
  const svg = present(target.closest(DRAWING), 'the drawing pressed on');
  return { svg: svg as SVGSVGElement, target, keys, rest: rest as T[] };
}

/**
 * Drags through the points (in drawing units, all mapped before
 * the drag starts), one settled event at a time,
 * e.g. `drag(path, SHIFT, [100, 100], [200, 100])`.  See `Lead` for what may
 * come before them.
 *
 * @param args - see `Lead`
 */
export async function drag(...args: [...Lead, ...At[]]): Promise<void> {
  const { svg, target, keys, rest } = lead<At>(args);
  const coords = rest.map(([x, y, held = {}]) => ({
    ...client(svg, x, y),
    ...held,
  }));
  const [first, ...moves] = coords;
  const last = present(coords.at(-1), 'the last point');
  const kind = { pointerType: keys.pointerType ?? 'mouse' };
  await triggerEvent(target, 'pointerdown', {
    ...pointer(present(first, 'a point')),
    ...keys,
  });
  for (const point of moves) {
    await triggerEvent(svg, 'pointermove', { ...pointer(point), ...kind });
  }
  await lift(svg, { ...pointer(last), ...kind });
}

/**
 * A pointer pressed by `press`, to move and lift one step at a time.
 */
export interface Press {
  /**
   * Where it was pressed, in client coordinates.
   */
  start: { clientX: number; clientY: number };
  /**
   * Moves it to (x, y), in drawing units, mapped as it moves there.
   */
  move: (x: number, y: number, keys?: Keys) => Promise<void>;
  /**
   * Moves it by (dx, dy) client pixels from where it was pressed.
   */
  nudge: (dx: number, dy: number) => Promise<void>;
  /**
   * Lifts it where it last was (`keys` may say otherwise), followed by what
   * a browser sends next (see `release`).
   */
  up: (keys?: Keys) => Promise<void>;
  /**
   * Cancels it where it last was.
   */
  cancel: () => Promise<void>;
}

/**
 * Presses at a point (in drawing units), as `drag` does, and settles,
 * e.g. `const p = await press([100, 100])`, then `p.move(200, 100)`, `p.up()`.
 * Every later event goes to the drawing pressed on, as the same pointer:
 * `SECOND_TOUCH` presses another finger, whose capture is pretended
 * (see `allowCapture`).
 *
 * @param args - see `Lead`
 * @returns the pressed pointer
 */
export async function press(...args: [...Lead, At]): Promise<Press> {
  const { svg, target, keys, rest } = lead<At>(args);
  const [x, y, held = {}] = present(rest[0], 'a point');
  const start = client(svg, x, y);
  let last = start;
  const kind = {
    pointerType: keys.pointerType ?? held.pointerType ?? 'mouse',
    pointerId: keys.pointerId ?? held.pointerId ?? 1,
    isPrimary: keys.isPrimary ?? held.isPrimary ?? true,
  };
  allowCapture(svg, kind.pointerId);
  await triggerEvent(target, 'pointerdown', {
    ...pointer(start),
    ...held,
    ...keys,
  });
  /**
   * Moves the pointer.
   *
   * @param to - where, in client coordinates
   * @param moved - the keys held
   */
  const moveTo = async (to: typeof start, moved: Keys = {}) => {
    last = to;
    await triggerEvent(svg, 'pointermove', {
      ...pointer(to),
      ...kind,
      ...moved,
    });
  };
  return {
    start,
    /**
     * @param x - where, in drawing units
     * @param y - where, in drawing units
     * @param moved - the keys held
     * @returns when it's settled
     */
    move(x, y, moved) {
      return moveTo(client(svg, x, y), moved);
    },
    /**
     * @param dx - client pixels right of the press
     * @param dy - client pixels below it
     * @returns when it's settled
     */
    nudge(dx, dy) {
      return moveTo({
        clientX: start.clientX + dx,
        clientY: start.clientY + dy,
      });
    },
    /**
     * @param lifted - other properties
     * @returns when it's settled
     */
    up(lifted = {}) {
      return lift(svg, { ...pointer(last), ...kind, ...lifted });
    },
    /**
     * @returns when it's settled
     */
    cancel() {
      return triggerEvent(svg, 'pointercancel', { ...pointer(last), ...kind });
    },
  };
}

/**
 * Moves the pointer to a point (in drawing units) with no drag in progress,
 * over the element `drag` would press on.
 *
 * @param args - see `Lead`
 */
export async function hover(...args: [...Lead, At]): Promise<void> {
  const { svg, target, keys, rest } = lead<At>(args);
  const [x, y, held = {}] = present(rest[0], 'a point');
  await triggerEvent(target, 'pointermove', {
    ...pointer(client(svg, x, y)),
    ...held,
    ...keys,
  });
}

/**
 * Drags through the points as `drag` does, but with real,
 * synchronously dispatched events, so nothing settles in between.
 *
 * @param args - see `Lead`
 */
export function dragNow(...args: [...Lead, ...At[]]): void {
  const { svg, target, keys, rest } = lead<At>(args);
  const coords = rest.map(([x, y, held = {}]) => ({
    ...client(svg, x, y),
    ...held,
  }));
  /**
   * @param on - the element
   * @param type - the event's type
   * @param init - its properties
   * @returns whether it's not default-prevented
   */
  const dispatch = (on: Element, type: string, init: PointerEventInit) =>
    on.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, ...init }),
    );
  const [first, ...moves] = coords;
  dispatch(target, 'pointerdown', {
    ...pointer(present(first, 'a point')),
    ...keys,
  });
  for (const point of moves) dispatch(svg, 'pointermove', pointer(point));
  const last = pointer(present(coords.at(-1), 'the last point'));
  for (const [on, type, init] of release(svg, last)) dispatch(on, type, init);
}

/**
 * Presses `key` on `target` with `triggerKeyEvent` (which resolves
 * to nothing), and resolves to whether the keydown was default-prevented,
 * as seen once it has bubbled all the way up.
 *
 * @param target - where it is pressed
 * @param key - the key
 * @returns whether it was default-prevented
 */
export async function pressKey(target: Element, key: string): Promise<boolean> {
  let prevented: boolean | undefined;
  /**
   * Notes whether it's default-prevented.
   *
   * @param event - the keydown
   */
  const listener = (event: Event) => {
    prevented = event.defaultPrevented;
  };
  document.addEventListener('keydown', listener);
  try {
    await triggerKeyEvent(target, 'keydown', key);
  } finally {
    document.removeEventListener('keydown', listener);
  }
  return present(prevented, 'the keydown');
}

/**
 * Client-pixel offsets from the press that a real click's pointer drifts
 * through before it lifts:  a move right where it was pressed, half a pixel,
 * then 2px, all short of the drag threshold.
 */
export const JITTER: [number, number][] = [
  [0, 0],
  [0.5, 0],
  [1.2, 1.6],
];

/**
 * Presses at a point (in drawing units), as `drag` does, moves the pointer
 * through the offsets after it (in client pixels from the press, so the test
 * container's scale doesn't shrink them), then lifts it at the last,
 * one settled event at a time.  With no offsets, it's a jittery click.
 *
 * @param args - see `Lead`
 */
export async function pressAndMove(
  ...args: [...Lead, At, ...[number, number][]]
): Promise<void> {
  const { svg, target, keys, rest } = lead<[number, number]>(args);
  const [at, ...offsets] = rest;
  const start = client(svg, ...present(at, 'a point'));
  const coords = (offsets.length ? offsets : JITTER).map(([dx, dy]) => ({
    clientX: start.clientX + dx,
    clientY: start.clientY + dy,
  }));
  await triggerEvent(target, 'pointerdown', { ...pointer(start), ...keys });
  for (const point of coords) {
    await triggerEvent(svg, 'pointermove', pointer(point));
  }
  await lift(svg, pointer(coords.at(-1) ?? start));
}

/**
 * What a clipboard event left:  whether it was default-prevented, and its
 * clipboard, with whatever was copied to it.
 */
export interface ClipboardResult {
  prevented: boolean;
  data: DataTransfer;
}

/**
 * Dispatches a real, cancelable clipboard event at `target` (by default,
 * the body, where a browser sends one with no text selected), as a shortcut
 * or the Edit menu would, then waits for everything to settle.  Its clipboard
 * starts with `data` (format to value), as a paste's holds what was copied.
 *
 * @param type - the event's type
 * @param data - what the clipboard holds, by format
 * @param target - where it's sent
 * @returns what it left
 */
export async function clipboardEvent(
  type: 'copy' | 'cut' | 'paste',
  data: Record<string, string> = {},
  target: EventTarget = document.body,
): Promise<ClipboardResult> {
  const clipboardData = new DataTransfer();
  for (const [format, value] of Object.entries(data)) {
    clipboardData.setData(format, value);
  }
  const event = new ClipboardEvent(type, {
    clipboardData,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  await settled();
  return { prevented: event.defaultPrevented, data: clipboardData };
}

/**
 * Copies with a clipboard event, then pastes what it copied with another,
 * both at the body.
 *
 * @returns what the paste left
 */
export async function copyAndPaste(): Promise<ClipboardResult> {
  const { data } = await clipboardEvent('copy');
  return clipboardEvent('paste', {
    'text/plain': data.getData('text/plain'),
    'text/html': data.getData('text/html'),
  });
}

/**
 * A point in drawing units, as the pointer helpers take it.
 */
export type XY = [number, number];

/**
 * Every `step` units along a polyline, wobbling a sixteenth of a step
 * (half a unit, by default) off it, alternately either way, as `circle`
 * wobbles, then exactly its last point.
 *
 * @param corners - the polyline, at least one point
 * @param step - how far apart the points are
 * @returns the points
 */
export function polyline(corners: readonly XY[], step = 8): XY[] {
  const points: XY[] = [];
  corners.slice(1).forEach(([bx, by], index) => {
    const [ax, ay] = present(corners[index], 'a corner');
    const length = Math.hypot(bx - ax, by - ay);
    const count = Math.max(1, Math.round(length / step));
    for (let i = 0; i < count; i++) {
      const off = ((points.length % 2 ? 1 : -1) * step) / 16;
      points.push([
        ax + ((bx - ax) * i) / count + (off * (ay - by)) / length,
        ay + ((by - ay) * i) / count + (off * (bx - ax)) / length,
      ]);
    }
  });
  return [...points, present(corners.at(-1), 'the last corner')];
}

/**
 * Every `step` units along a curve, roughly, wobbling as `polyline` does.
 *
 * @param at - the curve, as `t` goes from 0 to 1
 * @param length - about how long it is
 * @param step - how far apart the points are
 * @returns the points
 */
export function curve(at: (t: number) => XY, length: number, step = 8): XY[] {
  const count = Math.max(2, Math.round(length / step));
  return polyline(
    Array.from({ length: count + 1 }, (_, i) => at(i / count)),
    step,
  );
}

/**
 * An arc's tail, drawn about (cx, cy) from one angle to another.
 *
 * @param cx - its center's x
 * @param cy - its center's y
 * @param r - its radius
 * @param from - where it starts, in degrees, clockwise from the right
 * @param to - where it ends
 * @returns the points
 */
export function arc(
  cx: number,
  cy: number,
  r: number,
  from: number,
  to: number,
): XY[] {
  /**
   * @param degrees - an angle
   * @returns it in radians
   */
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  return curve(
    (t) => {
      const angle = radians(from + (to - from) * t);
      return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
    },
    (Math.abs(to - from) * Math.PI * r) / 180,
  );
}

/**
 * An S-curve's tail:  from one point to another, bulging a whole wave off
 * the line between them, one way then the other.
 *
 * @param from - where it starts
 * @param to - where it ends
 * @param bulge - how far it bulges off the line
 * @returns the points
 */
export function sCurve(from: XY, to: XY, bulge: number): XY[] {
  const [ax, ay] = from;
  const [bx, by] = to;
  const length = Math.hypot(bx - ax, by - ay);
  const nx = (ay - by) / length;
  const ny = (bx - ax) / length;
  return curve((t) => {
    const off = bulge * Math.sin(2 * Math.PI * t);
    return [ax + (bx - ax) * t + nx * off, ay + (by - ay) * t + ny * off];
  }, length * 1.3);
}

/**
 * A head's barbs' ends, at a tip.
 *
 * @param tip - where it points
 * @param direction - the way it points, any length
 * @param length - each barb's
 * @param halfAngle - how far each turns from straight back, in degrees
 * @returns one barb's end, and the other's
 */
export function barbEnds(
  tip: XY,
  direction: XY,
  length: number,
  halfAngle = 30,
): [XY, XY] {
  const [x, y] = tip;
  const back = Math.atan2(-direction[1], -direction[0]);
  const turn = (halfAngle * Math.PI) / 180;
  /**
   * @param angle - a barb's direction, in radians
   * @returns its end
   */
  const end = (angle: number): XY => [
    x + length * Math.cos(angle),
    y + length * Math.sin(angle),
  ];
  return [end(back + turn), end(back - turn)];
}

/**
 * How a head is drawn:  `retraced` from the tip out along one barb, back,
 * then out along the other; `closed` from the tip out along one barb,
 * across to the other's end, and back to the tip.
 */
export type HeadStyle = 'retraced' | 'closed';

/**
 * A tail, then its head, without lifting, as one stroke.
 *
 * @param tail - the tail's points, ending at the tip
 * @param style - how the head is drawn
 * @param length - each barb's length
 * @param halfAngle - how far each turns from straight back, in degrees
 * @param step - how far apart the head's points are
 * @returns the points
 */
export function withHead(
  tail: readonly XY[],
  style: HeadStyle,
  length: number,
  halfAngle = 30,
  step = 8,
): XY[] {
  const tip = present(tail.at(-1), 'the tip');
  const before = present(tail.at(-3), 'a point before the tip');
  const [a, b] = barbEnds(
    tip,
    [tip[0] - before[0], tip[1] - before[1]],
    length,
    halfAngle,
  );
  const head =
    style === 'retraced'
      ? polyline([tip, a, tip, b], step)
      : polyline([tip, a, b, tip], step);
  return [...tail.slice(0, -1), ...head];
}

/**
 * A head on its own:  from one barb's end to the tip and out to the other's,
 * or, `closed`, from the tip round a triangle and back.
 *
 * @param tip - where it points
 * @param direction - the way it points, any length
 * @param length - each barb's length
 * @param halfAngle - how far each turns from straight back, in degrees
 * @param closed - whether it's a triangle
 * @param step - how far apart the points are
 * @returns the points
 */
export function separateHead(
  tip: XY,
  direction: XY,
  length: number,
  halfAngle = 30,
  closed = false,
  step = 8,
): XY[] {
  const [a, b] = barbEnds(tip, direction, length, halfAngle);
  return closed
    ? polyline([tip, a, b, tip], step)
    : polyline([a, tip, b], step);
}
