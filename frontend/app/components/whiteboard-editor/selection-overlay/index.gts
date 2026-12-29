import type { TOC } from '@ember/component/template-only';
import {
  anchorMarkers,
  boxMarkers,
  corners,
  type HandleMarker,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/markers';
import {
  edgesPoints,
  overlayStroke,
  type Selection,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import type { OrientedBox } from 'whiteboard-frontend/components/whiteboard-editor/utils/bounding-box';
import type { EraserOutline } from 'whiteboard-frontend/components/whiteboard-editor/utils/eraser';
import type { Rect } from 'whiteboard-frontend/utils/geometry';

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
     * The selected paths.
     */
    selections: readonly Selection[];
    /**
     * A lone selected point's handles, if it has any.
     */
    handles: readonly HandleMarker[];
    /**
     * The bounding box, if there's one.
     */
    box: OrientedBox | null;
    /**
     * The eraser's outline, if it shows.
     */
    eraser: EraserOutline | null;
    /**
     * The marquee, in drawing coordinates, if there's one.
     */
    marquee: Rect | null;
  };
}

/**
 * What shows of the selection and the eraser, over the drawing, in an SVG of
 * its own, so it's never part of the drawing.  It shares the drawing's box,
 * viewBox and aspect handling, so it lines up.
 */
const SelectionOverlay: TOC<Signature> = <template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    data-overlay
    class="pointer-events-none absolute inset-0 size-full"
    viewBox={{@viewBox}}
  >
    {{! Keyed, so moves and marquees, which replace the selection on every
        pointer move, update these in place. }}
    {{#each @selections key="path" as |selection|}}
      <g data-selection fill="none" class={{overlayStroke selection}}>
        <path
          d={{selection.d}}
          data-outline
          stroke-width="1"
          vector-effect="non-scaling-stroke"
        />
        {{! Only for a lone point, so only in its path's group, under its
            squares.  Dots, smaller than the squares, so they're never
            mistaken for points. }}
        {{#each @handles key="side" as |handle|}}
          <path
            d={{handle.line}}
            data-handle-line={{handle.side}}
            class="stroke-primary-500"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <path
            d={{handle.dot}}
            data-handle={{handle.side}}
            class="stroke-primary-500"
            stroke-width="5"
            stroke-linecap="round"
            vector-effect="non-scaling-stroke"
          />
        {{/each}}
        {{! See `marker` for how these draw as fixed-size squares. }}
        {{#each (anchorMarkers selection) key="@index" as |anchor|}}
          {{#if (edgesPoints selection)}}
            <path
              d={{anchor.d}}
              data-anchor-edge
              class="stroke-background"
              stroke-width="9"
              stroke-linecap="square"
              vector-effect="non-scaling-stroke"
            />
          {{/if}}
          <path
            d={{anchor.d}}
            data-anchor={{if anchor.selected "selected" "unselected"}}
            class={{if (edgesPoints selection) "stroke-primary-500"}}
            stroke-width="7"
            stroke-linecap="square"
            vector-effect="non-scaling-stroke"
          />
          {{#unless anchor.selected}}
            {{! Hollows it out, leaving a ring. }}
            <path
              d={{anchor.d}}
              data-anchor-hollow
              class="stroke-background"
              stroke-width="5"
              stroke-linecap="square"
              vector-effect="non-scaling-stroke"
            />
          {{/unless}}
        {{/each}}
      </g>
    {{/each}}
    {{! Like the marquee, but paths, as the box may be turned.  See
        `marker` for its handles. }}
    {{#if @box}}
      {{#let (boxMarkers @box) as |box|}}
        <g data-bounding-box class="stroke-primary-500">
          <path
            d={{box.outline}}
            fill="none"
            stroke-width="1"
            stroke-dasharray="4 3"
            vector-effect="non-scaling-stroke"
          />
          {{#each box.handles as |handle|}}
            <path
              d={{handle}}
              data-box-handle
              stroke-width="7"
              stroke-linecap="square"
              vector-effect="non-scaling-stroke"
            />
          {{/each}}
        </g>
      {{/let}}
    {{/if}}
    {{! Its radius is in drawing units, scaled to be ERASER_RADIUS_PX
        on screen (see `followEraser`). }}
    {{#if @eraser}}
      <circle
        data-eraser
        cx={{@eraser.x}}
        cy={{@eraser.y}}
        r={{@eraser.r}}
        fill="none"
        class="stroke-primary-500"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />
    {{/if}}
    {{#if @marquee}}
      <g data-marquee class="stroke-primary-500">
        <rect
          fill="none"
          x={{@marquee.x}}
          y={{@marquee.y}}
          width={{@marquee.width}}
          height={{@marquee.height}}
          stroke-width="1"
          stroke-dasharray="4 3"
          vector-effect="non-scaling-stroke"
        />
        {{#each (corners @marquee) as |corner|}}
          <path
            d={{corner}}
            stroke-width="7"
            stroke-linecap="square"
            vector-effect="non-scaling-stroke"
          />
        {{/each}}
      </g>
    {{/if}}
  </svg>
</template>;

export default SelectionOverlay;
