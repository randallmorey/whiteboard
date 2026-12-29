import {
  TOOLS,
  type Tool,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/tools';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * Drawing units an arrow key nudges the selection, and with Shift.
 * Units, not screen px as the handles' sizes are, so a nudge moves paths by
 * the same whole amount however wide the window, keeping their coordinates
 * round, as Illustrator's keyboard increment does.  Shift moves ten times as
 * far, as in most drawing apps.
 */
export const NUDGE = 1;

/**
 * See `NUDGE`.
 */
export const SHIFT_NUDGE = 10;

/**
 * Each arrow key's direction, in drawing coordinates (y runs down).
 */
const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/**
 * Whether ⌘, not Ctrl, is the shortcut modifier, as on Apple platforms.
 */
export const IS_APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform);

/**
 * The history shortcuts (see `historyCommand`), for `aria-keyshortcuts`.
 *
 * @param apple - whether ⌘ is the modifier
 * @returns the undo shortcut, and the redo shortcuts
 */
export function historyShortcuts(apple = IS_APPLE): {
  undo: string;
  redo: string;
} {
  const mod = apple ? 'Meta' : 'Control';
  return { undo: `${mod}+Z`, redo: `${mod}+Shift+Z ${mod}+Y` };
}

/**
 * The keys of a shortcut.
 */
type ShortcutKeys = Pick<
  KeyboardEvent,
  'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'
>;

/**
 * Reads the history shortcuts:  Mod-z undoes, and Shift-Mod-z and Mod-y redo,
 * where Mod is ⌘ on Apple platforms and Ctrl elsewhere.  Any other modifier
 * makes it another shortcut.
 *
 * @param event - a `keydown`
 * @param apple - whether ⌘ is the modifier
 * @returns what the keys do, if they're a history shortcut
 */
export function historyCommand(
  event: ShortcutKeys,
  apple = IS_APPLE,
): 'undo' | 'redo' | undefined {
  const mod = apple ? event.metaKey : event.ctrlKey;
  const other = apple ? event.ctrlKey : event.metaKey;
  if (!mod || other || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !event.shiftKey) return 'redo';
  return undefined;
}

/**
 * What an editing shortcut does (see `editCommand`).
 */
export type EditCommand = 'duplicate' | 'selectAll' | 'group' | 'ungroup';

/**
 * Reads the editing shortcuts as `historyCommand` reads its own:
 * Mod-d duplicates, Mod-a selects every path, and as in Illustrator,
 * Mod-g groups and Shift-Mod-g ungroups, where Mod is ⌘ on Apple platforms
 * and Ctrl elsewhere.  Alt or the other platform's modifier makes it another
 * shortcut, and so does Shift, but for ungrouping.  Shift may uppercase
 * the key, so case doesn't matter.
 *
 * @param event - a `keydown`
 * @param apple - whether ⌘ is the modifier
 * @returns what the keys do, if they're an editing shortcut
 */
export function editCommand(
  event: ShortcutKeys,
  apple = IS_APPLE,
): EditCommand | undefined {
  const mod = apple ? event.metaKey : event.ctrlKey;
  const other = apple ? event.ctrlKey : event.metaKey;
  if (!mod || other || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  if (key === 'g') return event.shiftKey ? 'ungroup' : 'group';
  if (event.shiftKey) return undefined;
  if (key === 'd') return 'duplicate';
  if (key === 'a') return 'selectAll';
  return undefined;
}

/**
 * Only Shift may be held, which nudges further; any other modifier makes it
 * another shortcut (⌘-arrows move a text caret, Alt-arrows a word).
 *
 * @param event - a `keydown`
 * @returns which way an arrow key nudges, in steps of `NUDGE` or
 *          `SHIFT_NUDGE`, if it's one
 */
export function nudgeOf(event: ShortcutKeys): Point | undefined {
  const direction = ARROWS[event.key];
  if (!direction || event.altKey || event.ctrlKey || event.metaKey) {
    return undefined;
  }
  const step = event.shiftKey ? SHIFT_NUDGE : NUDGE;
  return { x: direction.x * step, y: direction.y * step };
}

/**
 * Reads the tool keys:  V selects, A selects points, H pans (the hand),
 * M draws and E erases, as in most drawing apps' V, H and E, and as in
 * Illustrator's A.  Plain letters, so any modifier makes it another shortcut,
 * Shift included (Figma's Shift-letters are other tools), but Caps Lock,
 * which only changes the case, doesn't.
 *
 * @param event - a `keydown`
 * @returns the tool the key chooses, if it's a tool key
 */
export function toolShortcut(event: ShortcutKeys): Tool | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return undefined;
  }
  const key = event.key.toUpperCase();
  return TOOLS.find((tool) => tool.key === key)?.id;
}

/**
 * Space pans while held, with or without Shift, which only changes which way
 * the page would scroll.  ⌘, Ctrl or Alt makes it another shortcut, such as
 * the system's input source or Spotlight.
 *
 * @param event - a `keydown`
 * @returns whether it's the pan key
 */
export function isPanKey(event: ShortcutKeys): boolean {
  return event.key === ' ' && !event.altKey && !event.ctrlKey && !event.metaKey;
}

/**
 * @param target - where a key was pressed
 * @returns whether it edits text, which has its own undo
 */
export function editsText(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('input, textarea'))
  );
}

/**
 * A copy or cut of the page's own text mustn't be taken for the selection's.
 * The canvas is `select-none`, so text selected is never the editor's.
 *
 * @returns whether any text is selected on the page
 */
export function hasTextSelection(): boolean {
  const selection = document.getSelection();
  return selection !== null && !selection.isCollapsed;
}

/**
 * The tool keys, Space and Escape are left to these (see `toolKeys`).
 *
 * @param target - where a key was pressed
 * @returns whether it has keys of its own:  text, which edits
 *          (see `editsText`); a select, which picks an option by typing its
 *          label (M for Medium), opens on Space and closes on Escape;
 *          or an open popover's, such as the export menu, which Escape closes
 */
export function hasOwnKeys(target: EventTarget | null): boolean {
  return (
    editsText(target) ||
    (target instanceof Element && target.closest('select, [popover]') !== null)
  );
}
