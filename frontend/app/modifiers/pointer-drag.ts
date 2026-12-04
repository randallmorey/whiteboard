import Modifier, { type ArgsFor } from 'ember-modifier';
import { registerDestructor } from '@ember/destroyable';
import type Owner from '@ember/owner';

/**
 * Gets the raw event, so callers can map its client coordinates as they need.
 */
export type PointerDragCallback = (event: PointerEvent) => void;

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
    };
    Positional: [];
  };
}

/**
 * Reports one primary-button pointer's drag:  `onStart` on `pointerdown`,
 * `onMove` on each `pointermove`, and `onEnd` on whichever of `pointerup`,
 * `pointercancel` or `lostpointercapture` ends it.  The optional `onHover`
 * gets moves between drags, to preview what a press would do; touches can't
 * hover, so theirs aren't reported.
 *
 * Other pointers and buttons are ignored until the drag ends.  The pointer is
 * captured so moves outside the element still report, and `pointerdown` is
 * default-prevented so no text selection or native drag starts.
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

    if (this.element) return;
    this.element = element;

    const { signal } = this.controller;

    element.addEventListener('pointerdown', this.onPointerDown, { signal });
    element.addEventListener('pointermove', this.onPointerMove, { signal });

    // Any of these ends the drag; `endDrag` ignores repeats.
    element.addEventListener('pointerup', this.endDrag, { signal });
    element.addEventListener('pointercancel', this.endDrag, { signal });
    element.addEventListener('lostpointercapture', this.endDrag, { signal });
  }

  /**
   * Ignored mid-drag, and for other buttons.
   *
   * @param event - the `pointerdown`
   */
  private onPointerDown = (event: PointerEvent): void => {
    if (this.pointerId !== null || event.button !== 0) return;
    event.preventDefault(); // No text selection or native drag.
    this.pointerId = event.pointerId;
    this.element?.setPointerCapture(this.pointerId);
    this.onStart(event);
  };

  /**
   * Between drags, any non-touch move is a hover.
   *
   * @param event - the `pointermove`
   */
  private onPointerMove = (event: PointerEvent): void => {
    if (this.pointerId === null) {
      if (event.pointerType !== 'touch') this.onHover?.(event);
      return;
    }
    if (event.pointerId !== this.pointerId) return;
    this.onMove(event);
  };

  /**
   * Ignores repeats for an ended drag, as releasing capture itself
   * fires `lostpointercapture`.
   *
   * @param event - the `pointerup`, `pointercancel` or `lostpointercapture`
   */
  private endDrag = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    this.pointerId = null;
    if (this.element?.hasPointerCapture(event.pointerId)) {
      this.element.releasePointerCapture(event.pointerId);
    }
    this.onEnd(event);
  };
}
