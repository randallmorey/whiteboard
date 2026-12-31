import {
  DEFAULT_VIEW_BOX,
  clampZoom,
  formatViewBox,
  zoomOf,
  type ViewBox,
} from 'whiteboard-frontend/utils/drawing';

/**
 * What this browser's view of each whiteboard is kept under,
 * before the whiteboard's slug, namespaced by the app's name.  Each has its
 * own key, so tabs on different whiteboards never overwrite each other's.
 */
export const VIEW_KEY_PREFIX = 'whiteboard:view:';

/**
 * A view as kept:  its top left corner, and its zoom rather than its size,
 * as its proportions are always `DEFAULT_VIEW_BOX`'s.
 */
interface ViewSettings {
  x: number;
  y: number;
  /**
   * See `zoomOf`.
   */
  zoom: number;
}

/**
 * @param value - anything, as from storage
 * @returns whether it's view settings, though its zoom may be out of range
 */
function isViewSettings(value: unknown): value is ViewSettings {
  const { x, y, zoom } = (value ?? {}) as Record<string, unknown>;
  return [x, y, zoom].every(Number.isFinite) && (zoom as number) > 0;
}

/**
 * Reads the view kept in storage for a whiteboard.  With none, or anything
 * else, it's `DEFAULT_VIEW_BOX`, and storage that's unavailable is no error.
 *
 * @param boardSlug - the whiteboard's slug
 * @returns this browser's last view of it
 */
export function loadView(boardSlug: string): ViewBox {
  let stored: unknown;
  try {
    // Access to it can throw, as when cookies are blocked.
    stored = JSON.parse(
      window.localStorage.getItem(VIEW_KEY_PREFIX + boardSlug) ?? 'null',
    );
  } catch {
    // Unreadable, or not JSON:  the default.
  }
  if (!isViewSettings(stored)) return { ...DEFAULT_VIEW_BOX };
  const zoom = clampZoom(stored.zoom);
  return {
    x: stored.x,
    y: stored.y,
    width: DEFAULT_VIEW_BOX.width / zoom,
    height: DEFAULT_VIEW_BOX.height / zoom,
  };
}

/**
 * Keeps the view of a whiteboard in storage, so it survives reloads.
 * The default isn't kept, so a whiteboard that's only opened leaves nothing.
 * Storage that's full or unavailable is no error:  the view then lasts as
 * long as the editor.
 *
 * @param boardSlug - the whiteboard's slug
 * @param view - the area shown
 */
export function saveView(boardSlug: string, view: ViewBox): void {
  const key = VIEW_KEY_PREFIX + boardSlug;
  const settings: ViewSettings = { x: view.x, y: view.y, zoom: zoomOf(view) };
  try {
    if (formatViewBox(view) === formatViewBox(DEFAULT_VIEW_BOX)) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(settings));
    }
  } catch {
    // It lasts as long as the editor.
  }
}
