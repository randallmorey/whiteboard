import { fn } from '@ember/helper';
import { on } from '@ember/modifier';
import type { TOC } from '@ember/component/template-only';
import ExportMenu from 'whiteboard-frontend/components/whiteboard-editor/export-menu';
import Icon from 'whiteboard-frontend/components/whiteboard-editor/icon';
import {
  DELETE_ICON_PATH,
  REDO_ICON_PATH,
  UNDO_ICON_PATH,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/icons';
import { historyShortcuts } from 'whiteboard-frontend/components/whiteboard-editor/utils/shortcuts';
import {
  TOOLS,
  toolTitle,
  type Tool,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/tools';
import chooseValue from 'whiteboard-frontend/modifiers/choose-value';
import {
  COLORS,
  SIZES,
  type StrokeColor,
  type StrokeWidth,
} from 'whiteboard-frontend/utils/drawing';
import type { ExportFormat } from 'whiteboard-frontend/components/whiteboard-editor/utils/export';

/**
 * This platform's history shortcuts.
 */
const { undo: UNDO_KEYS, redo: REDO_KEYS } = historyShortcuts();

/**
 * The component's types.
 */
interface Signature {
  Args: {
    /**
     * The chosen tool.
     */
    tool: Tool;
    /**
     * Called with the tool pressed.
     */
    onTool: (tool: Tool) => void;
    /**
     * The color the select shows.
     */
    color: StrokeColor;
    /**
     * Called with the color select's `change`.
     */
    onColorChange: (event: Event) => void;
    /**
     * The width the size select shows.
     */
    size: StrokeWidth;
    /**
     * Called with the size select's `change`.
     */
    onSizeChange: (event: Event) => void;
    /**
     * What the delete button deletes.
     */
    deleteLabel: string;
    /**
     * Whether there's nothing to delete.
     */
    cannotDelete: boolean;
    /**
     * Deletes the selection.
     */
    onDelete: () => void;
    /**
     * Whether there's nothing to undo.
     */
    cannotUndo: boolean;
    /**
     * Undoes the last edit.
     */
    onUndo: () => void;
    /**
     * Whether there's nothing to redo.
     */
    cannotRedo: boolean;
    /**
     * Redoes the last edit undone.
     */
    onRedo: () => void;
    /**
     * Whether there's nothing to export.
     */
    cannotExport: boolean;
    /**
     * Called with the format to export as.
     */
    onExport: (format: ExportFormat) => void;
    /**
     * Whether there's a block to show, as a block that only passes on another
     * is there even if the other isn't.
     */
    hasExtras: boolean;
  };
  Blocks: {
    /**
     * Shown at the toolbar's end, before the export menu.
     */
    default: [];
  };
}

/**
 * @param tool - the button's tool
 * @param current - the chosen tool
 * @returns the button's `aria-pressed`
 */
function pressed(tool: Tool, current: Tool): string {
  return String(tool === current);
}

/**
 * The editor's toolbar:  the tools, the stroke's color and size, delete,
 * undo and redo, and the export menu.  It only shows what it's given and says
 * what's pressed.
 */
const Toolbar: TOC<Signature> = <template>
  <div
    role="toolbar"
    aria-label="Drawing tools"
    class="overflow-clip border-b border-default-200 p-3 @container"
  >
    {{! On a narrow screen the groups wrap.  Each starts with a divider
        and a padding, the first's and the export menu's clear.  The
        groups' row starts that far before the clipped toolbar's padding,
        so the group that starts each line hides its divider and lines up
        with the rest.  It ends a padding past the toolbar's, so the group
        that ends each line takes no more room than its controls, and
        the export menu ends at the toolbar's padding. }}
    <div
      class="-ms-[calc(--spacing(3)+1px)] -me-3 flex flex-wrap items-center gap-y-3"
    >
      {{! Narrower on a phone, so all five fit beside the color and size. }}
      <div class="flex gap-0.5 border-s border-transparent px-3 @md:gap-1.5">
        {{#each TOOLS as |tool|}}
          <button
            type="button"
            aria-label={{tool.label}}
            title={{toolTitle tool}}
            aria-keyshortcuts={{tool.key}}
            aria-pressed={{pressed tool.id @tool}}
            class="flex h-12 w-10 cursor-pointer items-center justify-center rounded-md text-default-500 transition-colors hover:bg-default-100 hover:text-primary-600 active:bg-primary-50 active:text-primary-700 aria-pressed:bg-primary-50 aria-pressed:text-primary-700 @md:w-12"
            {{on "click" (fn @onTool tool.id)}}
          >
            <Icon
              @path={{tool.iconPath}}
              @solid={{tool.solid}}
              class="h-7.5 w-7.5"
            />
          </button>
        {{/each}}
      </div>

      <div class="flex gap-1.5 border-s border-default-200 px-3">
        {{! A customizable select's button only shows the chosen option; it
            isn't a second control. }}
        {{! template-lint-disable no-nested-interactive }}
        <select
          class="drawing-select"
          aria-label="Color"
          title="Color"
          {{on "change" @onColorChange}}
          {{chooseValue @color}}
        >
          <button type="button"><selectedcontent></selectedcontent></button>
          {{#each COLORS as |color|}}
            <option value={{color.stroke}}>
              <span class="block size-6 rounded-sm {{color.swatch}}"></span>
              <span class="sr-only">{{color.label}}</span>
            </option>
          {{/each}}
        </select>

        <select
          class="drawing-select"
          aria-label="Size"
          title="Size"
          {{on "change" @onSizeChange}}
          {{chooseValue @size}}
        >
          <button type="button"><selectedcontent></selectedcontent></button>
          {{#each SIZES as |size|}}
            <option value={{size.width}}>
              <span class="flex size-6 items-center justify-center">
                <span class="block rounded-full bg-current {{size.dot}}"></span>
              </span>
              <span class="sr-only">{{size.label}}</span>
            </option>
          {{/each}}
        </select>
      </div>

      <div class="flex gap-1.5 border-s border-default-200 px-3">
        <button
          type="button"
          aria-label={{@deleteLabel}}
          title={{@deleteLabel}}
          disabled={{@cannotDelete}}
          class="flex h-12 w-12 cursor-pointer items-center justify-center rounded-md text-default-500 transition-colors hover:bg-default-100 hover:text-danger-600 active:bg-danger-50 active:text-danger-700 disabled:cursor-default disabled:bg-transparent disabled:text-default-300"
          {{on "click" @onDelete}}
        >
          <Icon @path={{DELETE_ICON_PATH}} class="h-7.5 w-7.5" />
        </button>
      </div>

      <div class="flex gap-1.5 border-s border-default-200 px-3">
        <button
          type="button"
          aria-label="Undo"
          title="Undo"
          aria-keyshortcuts={{UNDO_KEYS}}
          disabled={{@cannotUndo}}
          class="flex h-12 w-12 cursor-pointer items-center justify-center rounded-md text-default-500 transition-colors hover:bg-default-100 hover:text-primary-600 active:bg-primary-50 active:text-primary-700 disabled:cursor-default disabled:bg-transparent disabled:text-default-300"
          {{on "click" @onUndo}}
        >
          <Icon @path={{UNDO_ICON_PATH}} class="h-7.5 w-7.5" />
        </button>
        <button
          type="button"
          aria-label="Redo"
          title="Redo"
          aria-keyshortcuts={{REDO_KEYS}}
          disabled={{@cannotRedo}}
          class="flex h-12 w-12 cursor-pointer items-center justify-center rounded-md text-default-500 transition-colors hover:bg-default-100 hover:text-primary-600 active:bg-primary-50 active:text-primary-700 disabled:cursor-default disabled:bg-transparent disabled:text-default-300"
          {{on "click" @onRedo}}
        >
          <Icon @path={{REDO_ICON_PATH}} class="h-7.5 w-7.5" />
        </button>
      </div>

      {{! Apart, on the right, before the export menu. }}
      {{#if @hasExtras}}
        <div class="ml-auto flex items-center border-s border-transparent px-3">
          {{yield}}
        </div>
      {{/if}}
      <ExportMenu
        class={{unless @hasExtras "ml-auto"}}
        @disabled={{@cannotExport}}
        @onExport={{@onExport}}
      />
    </div>
  </div>
</template>;

export default Toolbar;
