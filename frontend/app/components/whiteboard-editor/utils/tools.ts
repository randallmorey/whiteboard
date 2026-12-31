/**
 * What dragging on the canvas does.
 */
export type Tool = 'select' | 'direct' | 'pan' | 'marker' | 'eraser';

/**
 * `iconPath` is a 24px icon:  stroked, or if it's `solid`, filled.
 */
export interface ToolButton {
  id: Tool;
  label: string;
  /**
   * The letter that chooses it (see `toolShortcut`), as `KeyboardEvent.key`
   * has it with Caps Lock on, and as `aria-keyshortcuts` names it.
   */
  key: string;
  iconPath: string;
  solid?: boolean;
}

/**
 * In toolbar order.
 */
export const TOOLS: ToolButton[] = [
  {
    // Heroicons has no plain pointer, so this is one in its style.
    id: 'select',
    label: 'Select',
    key: 'V',
    iconPath: 'M6 3v16l4-4 2.75 6 2.25-1-2.75-5.75h5.25L6 3Z',
  },
  {
    // One in the same style, solid, as Illustrator's is, to tell it from
    // Select's:  a pointer on an arc, with squares for the arc's anchors.
    // Every subpath winds clockwise, so where they overlap, they join.
    id: 'direct',
    label: 'Direct selection',
    key: 'A',
    solid: true,
    iconPath:
      'M2.86 11.47A12.13 12.13 0 0 1 20.79 4.05L20.03 5.34A10.63 10.63 0 0 0 4.32 11.84ZM1.89 9.95h3.41v3.41h-3.41ZM8.55 2.25h3.41v3.41h-3.41ZM18.7 2.98h3.41v3.41h-3.41ZM10.26 3.97L20.93 14.64H17.02L19.86 20.68L17.37 21.75L14.53 15.34L10.26 19.61Z',
  },
  {
    // Heroicons' `hand-raised`.
    id: 'pan',
    label: 'Pan',
    key: 'H',
    iconPath:
      'M10.05 4.575a1.575 1.575 0 1 0-3.15 0v3m3.15-3v-1.5a1.575 1.575 0 0 1 3.15 0v1.5m-3.15 0 .075 5.925m3.075.75V4.575m0 0a1.575 1.575 0 0 1 3.15 0V15M6.9 7.575a1.575 1.575 0 1 0-3.15 0v8.175a6.75 6.75 0 0 0 6.75 6.75h2.018a5.25 5.25 0 0 0 3.712-1.538l1.732-1.732a5.25 5.25 0 0 0 1.538-3.712l.003-2.024a.668.668 0 0 1 .198-.471 1.575 1.575 0 1 0-2.228-2.228 3.818 3.818 0 0 0-1.12 2.687M6.9 7.575V12m6.27 4.318A4.49 4.49 0 0 1 16.35 15m.002 0h-.002',
  },
  {
    // Heroicons has no felt-tip marker, so this is one in its style.
    id: 'marker',
    label: 'Marker',
    key: 'M',
    iconPath:
      'M15.54 4.77L19.78 9.01L11.3 17.5L8.11 18.56L5.99 16.44L7.05 13.25ZM5.99 16.44L4.23 18.2L7.41 19.26L8.11 18.56M11.65 8.66L15.89 12.9',
  },
  {
    // Our own eraser, as Heroicons has none:  a block on its corner,
    // its tip banded, on the line it rubs out.
    id: 'eraser',
    label: 'Eraser',
    key: 'E',
    iconPath:
      'M3.51 14.83L14.83 3.51L20.49 9.17L9.17 20.49ZM7.76 10.58L13.42 16.24M9.17 20.49H20.25',
  },
];

/**
 * For values from outside the app, such as storage.
 *
 * @param value - anything
 * @returns whether it's a tool from `TOOLS`
 */
export function isTool(value: unknown): value is Tool {
  return TOOLS.some(({ id }) => id === value);
}

/**
 * @param tool - a toolbar button's
 * @returns its tooltip, with its key, e.g. `Marker (M)`
 */
export function toolTitle(tool: ToolButton): string {
  return `${tool.label} (${tool.key})`;
}
