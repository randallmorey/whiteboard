import { modifier } from 'ember-modifier';
import {
  editCommand,
  editsText,
  hasOwnKeys,
  historyCommand,
  isPanKey,
  toolShortcut,
  type EditCommand,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/shortcuts';
import type CanvasCursor from 'whiteboard-frontend/components/whiteboard-editor/canvas-cursor';
import type EditHistory from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import type EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import type SelectionEdits from 'whiteboard-frontend/components/whiteboard-editor/selection-edits';
import type { Tool } from 'whiteboard-frontend/components/whiteboard-editor/utils/tools';

/**
 * What the shortcuts do.
 */
export interface EditorCommands extends Record<
  'undo' | 'redo' | EditCommand,
  () => void
> {
  /**
   * Chooses a tool.
   */
  selectTool: (tool: Tool) => void;
  /**
   * Escape was pressed, which it default-prevents only if it acts.
   */
  onEscape: (event: KeyboardEvent) => void;
}

/**
 * What an `EditorKeys` works with.
 */
export interface EditorKeysOptions {
  /**
   * Whether there's a selection to act on.
   */
  selection: Pick<EditorSelection, 'isEmpty'>;
  /**
   * Whether there's anything to undo or redo.
   */
  history: Pick<EditHistory, 'cannotUndo' | 'cannotRedo'>;
  /**
   * Whether grouping and ungrouping are possible.
   */
  edits: Pick<SelectionEdits, 'canGroup' | 'canUngroup'>;
  /**
   * Told whether Space is held.
   */
  cursor: Pick<CanvasCursor, 'spaceHeld'>;
  /**
   * Whether a gesture is in progress.
   */
  isBusy: () => boolean;
  /**
   * What they do.
   */
  commands: EditorCommands;
}

/**
 * The shortcuts taken wherever focus is, as a board has one editor and
 * the marker never focuses the canvas.  The canvas's own keys
 * (Delete, Backspace and the arrows) are its own (see `onKeyDown`).
 */
export default class EditorKeys {
  /**
   * See the constructor.
   */
  private readonly options: EditorKeysOptions;

  /**
   * @param options - what it works with
   */
  constructor(options: EditorKeysOptions) {
    this.options = options;
  }

  /**
   * Binds the history and editing shortcuts for as long as
   * the editor is shown.
   */
  historyKeys = modifier(() => {
    document.addEventListener('keydown', this.onHistoryKey);
    document.addEventListener('keydown', this.onEditKey);
    return () => {
      document.removeEventListener('keydown', this.onHistoryKey);
      document.removeEventListener('keydown', this.onEditKey);
    };
  });

  /**
   * Binds the tool keys (see `toolShortcut`), Space to pan while held
   * (see `spaceHeld`) and Escape (see `onEscape`) for as long as
   * the editor is shown.
   *
   * Like undo, they're taken wherever focus is, as the marker never focuses
   * the canvas, so after a stroke focus is wherever it was.  Unlike undo,
   * they're also left to selects and the export menu, which have keys of
   * their own (see `hasOwnKeys`).  The arrows, which the selects also use,
   * stay the canvas's alone (see `onKeyDown`).
   *
   * Space is default-prevented on the way down and up, so it neither scrolls
   * the page nor presses a focused button.  Pressed mid-drag, it's ignored,
   * so a stroke or a move goes on as it was, though held on, its repeats take
   * over once the drag ends.  Letting go of Space, or the window losing focus
   * while it's held, which would hide its `keyup`, goes back to the tool.
   * A `keyup` anywhere lets go, even in text, so it can't stick.  The tool
   * keys are ignored mid-drag, like undo, so they can't end one.
   */
  toolKeys = modifier(() => {
    const { commands, cursor, isBusy } = this.options;

    /**
     * @param event - a `keydown` anywhere in the document
     */
    const onKeyDown = (event: KeyboardEvent) => {
      if (hasOwnKeys(event.target)) return;
      if (isPanKey(event)) {
        event.preventDefault();
        if (!isBusy() && !cursor.spaceHeld) cursor.spaceHeld = true;
      } else if (event.key === 'Escape') {
        if (!event.altKey && !event.ctrlKey && !event.metaKey) {
          commands.onEscape(event);
        }
      } else {
        const tool = toolShortcut(event);
        if (!tool || isBusy()) return;
        event.preventDefault();
        commands.selectTool(tool);
      }
    };

    /**
     * @param event - a `keyup` anywhere in the document
     */
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== ' ') return;
      if (!hasOwnKeys(event.target)) event.preventDefault();
      if (cursor.spaceHeld) cursor.spaceHeld = false;
    };

    /**
     * The window lost focus, so a held Space's `keyup` won't come here.
     */
    const onBlur = () => {
      if (cursor.spaceHeld) cursor.spaceHeld = false;
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });

  /**
   * Undoes or redoes on the history shortcuts, unless focus is in text,
   * which has its own undo.  With nothing to undo or redo, the browser's
   * default is left alone, as ProseMirror does.
   *
   * @param event - a `keydown` anywhere in the document
   */
  private onHistoryKey = (event: KeyboardEvent): void => {
    const { commands, history } = this.options;
    const command = historyCommand(event);
    if (!command || editsText(event.target)) return;
    if (command === 'undo' ? history.cannotUndo : history.cannotRedo) return;
    event.preventDefault();
    commands[command]();
  };

  /**
   * Duplicates, selects all, groups or ungroups on the editing shortcuts
   * (see `editCommand`), wherever focus is, as undo does, unless it's in text,
   * which has its own select all.
   *
   * Select all is always default-prevented there, as the page's own would
   * only highlight the toolbar.  Duplicate is only with a selection, so with
   * none the browser's bookmark shortcut still works, as undo with nothing to
   * undo leaves the browser's.  Mid-drag both do nothing (see `duplicate`
   * and `selectAll`).  Group and ungroup are only when they'd act,
   * so otherwise the browser's own (⌘G finds the next match) still works;
   * mid-drag they're left to it too.
   *
   * @param event - a `keydown` anywhere in the document
   */
  private onEditKey = (event: KeyboardEvent): void => {
    const { commands, edits, isBusy, selection } = this.options;
    const command = editCommand(event);
    if (!command || editsText(event.target)) return;
    if (command === 'duplicate' && selection.isEmpty) return;
    if (command === 'group' && (isBusy() || !edits.canGroup)) return;
    if (command === 'ungroup' && (isBusy() || !edits.canUngroup)) return;
    event.preventDefault();
    commands[command]();
  };
}
