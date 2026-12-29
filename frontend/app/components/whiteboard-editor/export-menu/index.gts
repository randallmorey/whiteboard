import { fn, uniqueId } from '@ember/helper';
import { on } from '@ember/modifier';
import type { TOC } from '@ember/component/template-only';
import Icon from 'whiteboard-frontend/components/whiteboard-editor/icon';
import {
  CHEVRON_ICON_PATH,
  EXPORT_ICON_PATH,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/icons';
import type { ExportFormat } from 'whiteboard-frontend/components/whiteboard-editor/utils/export';

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * Whether there's nothing to export.
     */
    disabled: boolean;
    /**
     * Called with the format chosen.
     */
    onExport: (format: ExportFormat) => void;
  };
  Element: HTMLDivElement;
}

/**
 * The export button and its menu of formats.  A button and a popover rather
 * than a select, as choosing a format acts at once and leaves nothing chosen.
 * Each item closes the popover as it exports.
 */
const ExportMenu: TOC<Signature> = <template>
  {{#let (uniqueId) as |menuId|}}
    {{! No divider, as it's apart, on the right. }}
    <div class="flex border-s border-transparent px-3" ...attributes>
      <button
        type="button"
        class="drawing-menu-button"
        popovertarget={{menuId}}
        disabled={{@disabled}}
      >
        <Icon @path={{EXPORT_ICON_PATH}} class="h-7.5 w-7.5" />
        Export
        <Icon
          @path={{CHEVRON_ICON_PATH}}
          class="drawing-menu-chevron h-6 w-6"
        />
      </button>
      <div id={{menuId}} popover class="drawing-menu">
        <button
          type="button"
          popovertarget={{menuId}}
          popovertargetaction="hide"
          disabled={{@disabled}}
          {{on "click" (fn @onExport "svg")}}
        >SVG</button>
        <button
          type="button"
          popovertarget={{menuId}}
          popovertargetaction="hide"
          disabled={{@disabled}}
          {{on "click" (fn @onExport "png")}}
        >PNG</button>
        <button
          type="button"
          popovertarget={{menuId}}
          popovertargetaction="hide"
          disabled={{@disabled}}
          {{on "click" (fn @onExport "jpeg")}}
        >JPEG</button>
      </div>
    </div>
  {{/let}}
</template>;

export default ExportMenu;
