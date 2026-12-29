import type { TOC } from '@ember/component/template-only';
import type { ModifierLike } from '@glint/template';
import type {
  EditPreview,
  RemoteCursor,
  StrokePreview,
} from 'whiteboard-frontend/utils/presence';

/**
 * A pointer's arrow, in screen pixels, after the macOS one:  a head with
 * a vertical left edge and a 45° right one, and a tail that leans right.
 * Every corner is a circular arc:  the tip just slightly, at 0.5,
 * and the others as round as their edges allow up to 2:  the head's base and
 * the tail's end are too short for 2 at both ends, so their arcs meet, at 1.2
 * to 1.4.  It's set so its outline, 2 wide and painted under the fill
 * (half of it showing), comes to its point at the origin:  the outermost
 * point of the tip's arc, along the tip's bisector.
 */
const CURSOR_ARROW_PATH =
  'M0.07 1.39L0.07 12.59A1.33 1.33 0 0 0 2.32 13.55' +
  'A1.33 1.33 0 0 1 4.44 13.97L5.6 16.51A1.42 1.42 0 0 0 7.45 17.23' +
  'A1.42 1.42 0 0 0 8.19 15.36L7.1 12.84A1.19 1.19 0 0 1 8.19 11.17' +
  'A1.19 1.19 0 0 0 9.03 9.14L0.93 1.03A0.5 0.5 0 0 0 0.07 1.39Z';

/**
 * The arrow's transform:  a little larger than its path, about its tip,
 * so the tip stays on the cursor's point.
 */
const CURSOR_ARROW_TRANSFORM = 'scale(1.2)';

/**
 * Its drop shadow's transform:  the arrow's, nudged down and right.
 */
const CURSOR_SHADOW_TRANSFORM = `${CURSOR_ARROW_TRANSFORM} translate(0.5 1)`;

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * The drawing's `viewBox`.
     */
    viewBox: string;
    /**
     * Others' strokes as they're drawn.
     */
    previews?: readonly StrokePreview[];
    /**
     * Others' pointers.
     */
    cursors?: readonly RemoteCursor[];
    /**
     * Drawing units per screen pixel, so pointers keep their size on screen.
     */
    pixel: number;
    /**
     * Others' edits as they happen.
     */
    edits?: readonly EditPreview[];
    /**
     * Draws the edits in the layer it's on, beneath the strokes and pointers.
     */
    showEdits: ModifierLike<{
      Element: SVGGElement;
      Args: { Positional: [edits: readonly EditPreview[] | undefined] };
    }>;
  };
  Element: SVGSVGElement;
}

/**
 * @param cursor - someone else's
 * @param pixel - drawing units per screen pixel
 * @returns its transform:  at its point, scaled so it's the same size on
 *          screen whatever the view
 */
function cursorTransform(cursor: RemoteCursor, pixel: number): string {
  return `translate(${cursor.x} ${cursor.y}) scale(${pixel})`;
}

/**
 * Others' edits, strokes and pointers, over everything, and apart from
 * the drawing and overlay, so they're never selected, hit or exported.
 * It shares the drawing's box and viewBox, so it lines up.
 */
const PresenceOverlay: TOC<Signature> = <template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    data-presence
    class="pointer-events-none absolute inset-0 size-full"
    viewBox={{@viewBox}}
    ...attributes
  >
    {{! Others' edits, drawn imperatively (see `RemoteEdits`). }}
    <g data-edits {{@showEdits @edits}}></g>
    {{#each @previews key="id" as |preview|}}
      <path
        d={{preview.d}}
        data-preview={{preview.id}}
        class={{preview.strokeColor}}
        stroke="currentColor"
        stroke-width={{preview.strokeWidth}}
        fill="none"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    {{/each}}
    {{! Drawn in screen pixels:  scaled by drawing units per pixel. }}
    {{#each @cursors key="id" as |cursor|}}
      <g data-cursor={{cursor.id}} transform={{cursorTransform cursor @pixel}}>
        {{! A drop shadow:  the arrow again, nudged down and faint. }}
        <path
          d={{CURSOR_ARROW_PATH}}
          data-shadow
          transform={{CURSOR_SHADOW_TRANSFORM}}
          opacity="0.2"
          fill="black"
          stroke="black"
          stroke-width="2"
        />
        <path
          d={{CURSOR_ARROW_PATH}}
          data-arrow
          transform={{CURSOR_ARROW_TRANSFORM}}
          fill={{cursor.color}}
          stroke="white"
          stroke-width="2"
          stroke-linejoin="round"
          paint-order="stroke"
        />
        {{! Outlined in the background's color, so it reads on
            either theme, over anything. }}
        <text
          x="15"
          y="32"
          fill={{cursor.color}}
          font-size="13"
          font-weight="600"
          paint-order="stroke"
          stroke-width="4"
          stroke-linejoin="round"
          class="stroke-background font-sans"
        >{{cursor.name}}</text>
      </g>
    {{/each}}
  </svg>
</template>;

export default PresenceOverlay;
