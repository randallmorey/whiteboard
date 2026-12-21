import Modifier, { type ArgsFor } from 'ember-modifier';
import { registerDestructor } from '@ember/destroyable';
import type Owner from '@ember/owner';
import { assert } from '@ember/debug';

/**
 * Gets the raw event, so callers can map its client coordinates as they need.
 */
export type PointerDragCallback = (event: PointerEvent) => void;

/**
 * Gets both fingers' latest events, the first finger's first.
 */
export type PinchCallback = (
  pointers: readonly [PointerEvent, PointerEvent],
) => void;

/**
 * The modifier's types.
 */
interface Signature {
  Element: HTMLElement;
  Args: {
    Named: {
      onStart: PointerDragCallback;
      onMove: PointerDragCallback;
      onEnd: PointerDragCallback;
      onHover?: PointerDragCallback;
      /**
       * Whether the middle button drags too, e.g. to pan.  Callbacks tell it
       * apart by the `pointerdown`'s `button`.
       */
      middle?: boolean;
      /**
       * Called as a second finger joins a touch drag, which ends it without
       * `onEnd` (see the class's docs).  Without it, second fingers are
       * ignored, as other pointers are.
       */
      onPinchStart?: PinchCallback;
      /**
       * Called as either finger of a pinch moves.
       */
      onPinchMove?: PinchCallback;
      /**
       * Called as either finger of a pinch lifts, ending it.
       */
      onPinchEnd?: () => void;
    };
    Positional: [];
  };
}

/**
 * Reports one primary-button pointer's drag:  `onStart` on `pointerdown`,
 * `onMove` on each `pointermove`, and `onEnd` on whichever of `pointerup`,
 * `pointercancel` or `lostpointercapture` ends it.  The optional `onHover`
 * gets moves between drags, to preview what a press would do; touches can't
 * hover, so theirs aren't reported.  With `middle`, a middle-button press
 * drags the same way.
 *
 * Other pointers and buttons are ignored until the drag ends.  The pointer is
 * captured so moves outside the element still report, and `pointerdown` is
 * default-prevented so no text selection or native drag starts.  A middle
 * press that drags is also default-prevented as a `mousedown` and
 * an `auxclick`, so the browser neither autoscrolls nor pastes (as Linux does
 * on a middle click).
 *
 * With `onPinchStart`, a second finger down on a touch drag makes it a pinch
 * instead:  the drag ends there, reported to `onPinchStart`, not `onEnd`,
 * so it can be undone rather than kept, and the pinch is reported until
 * either finger lifts.  The other is then ignored until it lifts too,
 * unless another finger joins it, pinching again, so a pinch can go on finger
 * over finger.  Both fingers are captured, and other pointers ignored,
 * as during a drag.
 */
export default class PointerDragModifier extends Modifier<Signature> {
  /**
   * Doubles as a guard:  `modify` reruns whenever a callback changes,
   * but listeners attach once.
   */
  private element: HTMLElement | null = null;

  /**
   * Aborted on destroy, removing every listener.
   */
  private readonly controller = new AbortController();

  /**
   * The dragging pointer; `null` between drags.
   */
  private pointerId: number | null = null;

  /**
   * The dragging pointer's latest event, for a pinch it becomes part of.
   */
  private last: PointerEvent | null = null;

  /**
   * A pinch's two fingers' latest events, by pointer; `null` but during one.
   */
  private pinch: Map<number, PointerEvent> | null = null;

  /**
   * Fingers left down by a pinch, ignored until they lift or another joins
   * them (see the class's docs).
   */
  private readonly idle = new Map<number, PointerEvent>();

  /**
   * From the latest args.
   */
  declare private onStart: PointerDragCallback;

  /**
   * From the latest args.
   */
  declare private onMove: PointerDragCallback;

  /**
   * From the latest args.
   */
  declare private onEnd: PointerDragCallback;

  /**
   * From the latest args, if given.
   */
  declare private onHover?: PointerDragCallback;

  /**
   * From the latest args, if given.
   */
  declare private onPinchStart?: PinchCallback;

  /**
   * From the latest args, if given.
   */
  declare private onPinchMove?: PinchCallback;

  /**
   * From the latest args, if given.
   */
  declare private onPinchEnd?: () => void;

  /**
   * From the latest args.
   */
  private middle = false;

  /**
   * @param owner - passed to `Modifier`
   * @param args - passed to `Modifier`
   */
  constructor(owner: Owner, args: ArgsFor<Signature>) {
    super(owner, args);
    registerDestructor(this, () => this.controller.abort());
  }

  /**
   * Swaps in the latest callbacks, so a drag in progress uses them at once.
   * Listeners attach only once.
   *
   * @param element - where drags are watched
   * @param positional - none
   * @param named - the callbacks
   */
  modify(
    element: HTMLElement,
    positional: Signature['Args']['Positional'],
    named: Signature['Args']['Named'],
  ): void {
    this.onStart = named.onStart;
    this.onMove = named.onMove;
    this.onEnd = named.onEnd;
    this.onHover = named.onHover;
    this.onPinchStart = named.onPinchStart;
    this.onPinchMove = named.onPinchMove;
    this.onPinchEnd = named.onPinchEnd;
    this.middle = named.middle ?? false;

    if (this.element) return;
    this.element = element;

    const { signal } = this.controller;

    element.addEventListener('pointerdown', this.onPointerDown, { signal });
    element.addEventListener('pointermove', this.onPointerMove, { signal });

    // Any of these ends the drag; `endDrag` ignores repeats.
    element.addEventListener('pointerup', this.endDrag, { signal });
    element.addEventListener('pointercancel', this.endDrag, { signal });
    element.addEventListener('lostpointercapture', this.endDrag, { signal });

    // A middle press's own defaults (see the class's docs).
    element.addEventListener('mousedown', this.onMiddleClick, { signal });
    element.addEventListener('auxclick', this.onMiddleClick, { signal });
  }

  /**
   * @param button - a press's
   * @returns whether it drags
   */
  private drags(button: number): boolean {
    return button === 0 || (this.middle && button === 1);
  }

  /**
   * Ignored mid-drag, but for a finger that starts a pinch, and for
   * other buttons.
   *
   * @param event - the `pointerdown`
   */
  private onPointerDown = (event: PointerEvent): void => {
    if (this.pinch || !this.drags(event.button)) return;
    const partner = this.partnerOf(event);
    if (partner) {
      event.preventDefault();
      this.startPinch(partner, event);
      return;
    }
    if (this.pointerId !== null) return;
    event.preventDefault(); // No text selection or native drag.
    this.pointerId = event.pointerId;
    this.last = event;
    this.element?.setPointerCapture(this.pointerId);
    this.onStart(event);
  };

  /**
   * @param event - a `pointerdown`
   * @returns the finger it pinches with, if it's a finger that starts a pinch:
   *          the dragging one's, or one left idle by a pinch
   */
  private partnerOf(event: PointerEvent): PointerEvent | undefined {
    if (event.pointerType !== 'touch' || !this.onPinchStart) return undefined;
    if (this.pointerId !== null) {
      const last = this.last;
      return last?.pointerType === 'touch' && last.pointerId !== event.pointerId
        ? last
        : undefined;
    }
    return this.idle.values().next().value;
  }

  /**
   * Ends any drag, unreported to `onEnd`, as `onPinchStart` takes over.
   *
   * @param partner - the finger already down
   * @param event - the new finger's `pointerdown`
   */
  private startPinch(partner: PointerEvent, event: PointerEvent): void {
    this.pointerId = null;
    this.last = null;
    this.idle.delete(partner.pointerId);
    this.pinch = new Map([
      [partner.pointerId, partner],
      [event.pointerId, event],
    ]);
    this.element?.setPointerCapture(event.pointerId);
    this.onPinchStart?.([partner, event]);
  }

  /**
   * @param pinch - its fingers' latest events, by pointer
   * @returns them
   */
  private pinchPointers(
    pinch: Map<number, PointerEvent>,
  ): [PointerEvent, PointerEvent] {
    const [first, second] = pinch.values();
    assert('A pinch has two fingers', first && second);
    return [first, second];
  }

  /**
   * @param event - a `mousedown` or `auxclick`
   */
  private onMiddleClick = (event: MouseEvent): void => {
    if (this.middle && event.button === 1) event.preventDefault();
  };

  /**
   * Between drags, any non-touch move is a hover.
   *
   * @param event - the `pointermove`
   */
  private onPointerMove = (event: PointerEvent): void => {
    const { pinch } = this;
    if (pinch?.has(event.pointerId)) {
      pinch.set(event.pointerId, event);
      this.onPinchMove?.(this.pinchPointers(pinch));
      return;
    }
    if (this.idle.has(event.pointerId)) {
      this.idle.set(event.pointerId, event);
      return;
    }
    if (this.pointerId === null) {
      if (event.pointerType !== 'touch') this.onHover?.(event);
      return;
    }
    if (event.pointerId !== this.pointerId) return;
    this.last = event;
    this.onMove(event);
  };

  /**
   * Ignores repeats for an ended drag, as releasing capture itself
   * fires `lostpointercapture`.
   *
   * @param event - the `pointerup`, `pointercancel` or `lostpointercapture`
   */
  private endDrag = (event: PointerEvent): void => {
    const { pointerId } = event;
    const { pinch } = this;
    if (pinch?.has(pointerId)) {
      this.endPinch(pinch, event);
      return;
    }
    if (this.idle.delete(pointerId)) {
      this.release(pointerId);
      return;
    }
    if (pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.last = null;
    this.release(pointerId);
    this.onEnd(event);
  };

  /**
   * Leaves the other finger idle, still captured, so its lifting reaches here.
   *
   * @param pinch - its fingers' latest events, by pointer
   * @param event - the lifting finger's `pointerup`,
   *                `pointercancel` or `lostpointercapture`
   */
  private endPinch(
    pinch: Map<number, PointerEvent>,
    event: PointerEvent,
  ): void {
    this.pinch = null;
    for (const [pointerId, other] of pinch) {
      if (pointerId !== event.pointerId) this.idle.set(pointerId, other);
    }
    this.release(event.pointerId);
    this.onPinchEnd?.();
  }

  /**
   * Releasing fires `lostpointercapture`, which then finds the pointer no
   * longer tracked, and is ignored.
   *
   * @param pointerId - a pointer that's done
   */
  private release(pointerId: number): void {
    if (this.element?.hasPointerCapture(pointerId)) {
      this.element.releasePointerCapture(pointerId);
    }
  }
}
