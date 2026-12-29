import { assert } from '@ember/debug';
import { modifier } from 'ember-modifier';
import {
  clipboardMarkup,
  parseClipboard,
  type CopiedPath,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/clipboard';
import { copyGroups } from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import {
  byDrawingOrder,
  dataOf,
  pathOf,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import { pathBounds } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import {
  editsText,
  hasTextSelection,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/shortcuts';
import {
  rectsIntersect,
  translation,
  unionRects,
  type AffineMatrix,
} from 'whiteboard-frontend/utils/geometry';
import {
  formatShape,
  isPathData,
  mapNodes,
  parseShape,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';
import { randomUuid } from 'whiteboard-frontend/utils/uuid';
import type EditHistory from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import type EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import type { EditorReports } from 'whiteboard-frontend/components/whiteboard-editor/reports';
import type SelectionEdits from 'whiteboard-frontend/components/whiteboard-editor/selection-edits';
import type Viewport from 'whiteboard-frontend/components/whiteboard-editor/viewport';
import type { Path } from 'whiteboard-frontend/utils/drawing';

/**
 * Drawing units a paste steps right and down, each way, off drawn paths it
 * would hide exactly (see `pasteOffset`):  clear at any width the toolbar
 * offers, yet near enough to read as a copy of what it's beside.
 */
export const PASTE_OFFSET = 24;

/**
 * What an `EditorClipboard` works with.
 */
export interface EditorClipboardOptions {
  /**
   * Where copies are drawn.
   */
  drawing: LiveDrawing;
  /**
   * What's copied, and the copies, once drawn.
   */
  selection: EditorSelection;
  /**
   * Deletes what's cut.
   */
  edits: Pick<SelectionEdits, 'deletePaths'>;
  /**
   * Where a paste or a duplicate is recorded.
   */
  history: EditHistory;
  /**
   * What's in view, where a paste goes.
   */
  viewport: Viewport;
  /**
   * Told of each path drawn.
   */
  report: Pick<EditorReports, 'onCreate'>;
  /**
   * Whether a gesture is in progress, which any of these would fight.
   */
  isBusy: () => boolean;
}

/**
 * Copy, cut and paste by the system clipboard, so paths paste between boards,
 * and duplicate, which does the same without it.
 */
export default class EditorClipboard {
  /**
   * See the constructor.
   */
  private readonly options: EditorClipboardOptions;

  /**
   * @param options - what it works with
   */
  constructor(options: EditorClipboardOptions) {
    this.options = options;
  }

  /**
   * Takes copy, cut and paste for as long as the editor is shown.
   *
   * Uses clipboard events, not keys, so every platform's shortcuts and
   * the Edit menu work, the system clipboard carries paths between boards and
   * tabs, and reading it needs no permission.  Like the history shortcuts,
   * they're taken wherever focus is, as a board has one editor and the marker
   * never focuses the canvas.  Focus in text leaves them to it (see `takes`).
   * An event taken is default-prevented, so the browser doesn't also act;
   * one that isn't is left alone.
   *
   * Safari only fires copy, cut or paste outside editable content and without
   * a text selection if `beforecopy`, `beforecut` or `beforepaste` is
   * default-prevented, so each is whenever its event would be taken.
   */
  events = modifier(() => {
    /**
     * @param event - a `copy`, `cut` or `paste` anywhere in the document
     */
    const onClipboard = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      if (!data || !this.takes(event)) return;
      if (event.type === 'paste') {
        if (this.paste(data)) event.preventDefault();
      } else {
        this.copy(data);
        event.preventDefault();
        // Whole, as they were copied, even with direct selection.
        if (event.type === 'cut') this.options.edits.deletePaths();
      }
    };

    /**
     * Lets Safari fire the events this editor takes (see above).
     *
     * @param event - a `beforecopy`, `beforecut` or `beforepaste`
     */
    const onBefore = (event: Event) => {
      if (this.takes(event)) event.preventDefault();
    };

    const types = ['copy', 'cut', 'paste'] as const;
    const befores = ['beforecopy', 'beforecut', 'beforepaste'];
    for (const type of types) document.addEventListener(type, onClipboard);
    for (const type of befores) document.addEventListener(type, onBefore);
    return () => {
      for (const type of types) {
        document.removeEventListener(type, onClipboard);
      }
      for (const type of befores) document.removeEventListener(type, onBefore);
    };
  });

  /**
   * Leaves the clipboard to text being edited, which has its own, as undo
   * does (see `onHistoryKey`), and to a drag, which it would fight.  Copy and
   * cut need a selection, or they'd empty the clipboard, and no text selected
   * on the page, which they'd copy (see `hasTextSelection`).
   * Paste needs neither.
   *
   * @param event - a clipboard event, or the `before` event Safari sends
   *                ahead of one
   * @returns whether the editor takes it
   */
  private takes(event: Event): boolean {
    if (this.options.isBusy()) return false;
    if (editsText(event.target) || editsText(document.activeElement)) {
      return false;
    }
    if (event.type === 'paste' || event.type === 'beforepaste') return true;
    return !this.options.selection.isEmpty && !hasTextSelection();
  }

  /**
   * @returns the selected paths, bottom to top, so they paste in
   *          the same order
   */
  private selectedPaths(): Path[] {
    return this.options.selection.current
      .map(({ path }) => path)
      .sort(byDrawingOrder)
      .map(pathOf);
  }

  /**
   * Copies the selected paths as this app's own SVG (see `clipboardMarkup`).
   * Written as text and as HTML, for whatever it's pasted into.
   * Changes nothing, so it isn't an edit; a cut deletes what it copied after
   * (see `events`).
   *
   * @param data - the event's clipboard
   */
  private copy(data: DataTransfer): void {
    assert(
      'Something must be selected to copy it',
      !this.options.selection.isEmpty,
    );
    const markup = clipboardMarkup(this.selectedPaths());
    data.setData('text/plain', markup);
    data.setData('text/html', markup);
  }

  /**
   * Takes this app's copy as HTML, else as text, and nothing else
   * (see `parseClipboard`), and adds it (see `addCopies`).
   *
   * @param data - the paste event's clipboard
   * @returns whether anything was pasted
   */
  private paste(data: DataTransfer): boolean {
    const copied = ['text/html', 'text/plain']
      .map((type) => parseClipboard(data.getData(type)))
      .find((paths) => paths !== undefined);
    return copied ? this.addCopies(copied) : false;
  }

  /**
   * Pastes the selection without the clipboard (see `addCopies`),
   * so the copies land just beside it.  Mid-drag it does nothing, like undo.
   */
  duplicate(): void {
    if (this.options.isBusy() || this.options.selection.isEmpty) return;
    this.addCopies(this.selectedPaths());
  }

  /**
   * One edit, for a paste and a duplicate.  Each path is drawn anew,
   * with a new ID, in new groups grouped as the copied ones are
   * (see `copyGroups`), on top, in the order given, and reported as created,
   * so it's saved like a stroke.  They become the selection, switching to
   * the select tool from any that doesn't keep one, and focusing the canvas,
   * so Delete and the arrow keys act on them at once (see `focusCanvas`).
   * Placed by `pasteOffset`; if that would take a path out of the API's range
   * (see `isPathData`), nothing is added.
   *
   * @param copied - the paths, bottom to top
   * @returns whether anything was added
   */
  private addCopies(copied: readonly CopiedPath[]): boolean {
    const { drawing, history, report, selection } = this.options;
    const shapes = copied.map(({ d }) => parseShape(d));
    const offset = this.pasteOffset(shapes);
    const created: Path[] = copyGroups(copied).map((path, index) => {
      const shape = shapes[index];
      assert('Each copied path has a shape', shape);
      const d = formatShape(mapNodes(shape, offset));
      return { ...path, id: randomUuid(), d };
    });
    if (!created.every(({ d }) => isPathData(d))) return false;
    const added = created.map((path) => {
      const element = drawing.add(path);
      report.onCreate(path);
      return element;
    });
    drawing.recount();
    history.record(
      created.map((path) => ({ id: path.id, before: null, after: path })),
    );
    selection.selectAs(added);
    return true;
  }

  /**
   * Where a paste goes:  where it was copied from, if any of it is in view,
   * so a copy stays beside what it copies and a cut pastes back in place;
   * else centred in view, so it's always seen.  From there it steps
   * `PASTE_OFFSET` right and down until none of its paths would sit exactly
   * on a drawn one, so a copy never hides what it copies, and each paste of
   * it lands clear of the last.
   *
   * @param shapes - the pasted paths', as copied
   * @returns the matrix to move them by, in drawing coordinates
   */
  private pasteOffset(shapes: Shape[]): AffineMatrix {
    const bounds = unionRects(shapes.map(pathBounds));
    const view = this.options.viewport.viewBox;
    let dx = 0;
    let dy = 0;
    if (!rectsIntersect(bounds, view)) {
      dx = view.x + view.width / 2 - (bounds.x + bounds.width / 2);
      dy = view.y + view.height / 2 - (bounds.y + bounds.height / 2);
    }
    // As written here, as stored data needn't match (see `TransformItem`).
    const drawn = new Set(
      this.options.drawing.paths.map((path) =>
        formatShape(parseShape(dataOf(path))),
      ),
    );
    /**
     * @param step - how many `PASTE_OFFSET`s off
     * @returns the matrix
     */
    const at = (step: number) =>
      translation(dx + step * PASTE_OFFSET, dy + step * PASTE_OFFSET);
    let step = 0;
    while (
      shapes.some((shape) => drawn.has(formatShape(mapNodes(shape, at(step)))))
    ) {
      step++;
    }
    return at(step);
  }
}
