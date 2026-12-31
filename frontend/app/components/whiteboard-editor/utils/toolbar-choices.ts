import {
  COLORS,
  SIZES,
  isStrokeColor,
  isStrokeWidth,
  type StrokeColor,
  type StrokeWidth,
} from 'whiteboard-frontend/utils/drawing';
import {
  isTool,
  type Tool,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/tools';

/**
 * Where this browser's toolbar choices are kept, namespaced by the app's name.
 */
export const TOOLBAR_KEY = 'whiteboard:toolbar';

/**
 * What's chosen in the toolbar.
 */
export interface ToolbarChoices {
  tool: Tool;
  /**
   * The next stroke's color class.
   */
  color: StrokeColor;
  /**
   * The next stroke's width, in drawing units.
   */
  size: StrokeWidth;
}

/**
 * What's chosen until something else is.
 */
export const DEFAULT_CHOICES: Readonly<ToolbarChoices> = {
  tool: 'marker',
  color: COLORS[0].stroke,
  size: SIZES[1].width,
};

/**
 * Reads the choices kept in storage.  Any that's missing, or isn't one
 * the toolbar has, is the default, and storage that's unavailable is no error.
 *
 * @returns this browser's last choices
 */
export function loadChoices(): ToolbarChoices {
  let stored: unknown;
  try {
    // Access to it can throw, as when cookies are blocked.
    stored = JSON.parse(window.localStorage.getItem(TOOLBAR_KEY) ?? 'null');
  } catch {
    // Unreadable, or not JSON:  the defaults.
  }
  const { tool, color, size } = (stored ?? {}) as Record<string, unknown>;
  return {
    tool: isTool(tool) ? tool : DEFAULT_CHOICES.tool,
    color: isStrokeColor(color) ? color : DEFAULT_CHOICES.color,
    size: isStrokeWidth(size) ? size : DEFAULT_CHOICES.size,
  };
}

/**
 * Keeps the choices in storage, so they survive reloads.  Storage that's full
 * or unavailable is no error:  they then last as long as the editor.
 *
 * @param choices - what's chosen
 */
export function saveChoices(choices: ToolbarChoices): void {
  try {
    window.localStorage.setItem(TOOLBAR_KEY, JSON.stringify(choices));
  } catch {
    // They last as long as the editor.
  }
}
