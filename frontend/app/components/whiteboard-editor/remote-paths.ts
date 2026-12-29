import type EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import type { Path } from 'whiteboard-frontend/utils/drawing';

/**
 * Draws changes made elsewhere into the live drawing, in place,
 * keeping the undo history and as much of the selection as is still drawn.
 * Not for mid-drag, which they'd disrupt:  hold them until `@onDragChange`
 * says it's over.
 */
export interface RemotePaths {
  /**
   * Draws a path as given:  in place if it's drawn, else on top.
   */
  put(path: Path): void;
  /**
   * Takes a path off the drawing, and the selection, if it's there.
   */
  remove(id: string): void;
  /**
   * Whether a path is drawn.
   */
  has(id: string): boolean;
  /**
   * Draws the paths as given, bottom to top, reordering those already drawn,
   * and takes any others off.
   */
  sync(paths: readonly Path[]): void;
}

/**
 * The parent may call these as the drawing mounts, so they read
 * the selection's untracked copy (see `EditorSelection.refresh`).
 * They report nothing, as they aren't edits made here.
 *
 * @param drawing - where they draw
 * @param selection - kept up to date with what's drawn
 * @param onChange - called after each change
 * @returns the handle for the parent
 */
export function remotePaths(
  drawing: LiveDrawing,
  selection: EditorSelection,
  onChange: () => void,
): RemotePaths {
  /**
   * After every change.
   */
  const update = () => {
    drawing.recount();
    selection.refresh();
    onChange();
  };
  return {
    /**
     * @param path - what to draw
     */
    put(path) {
      drawing.put(path, drawing.byId());
      update();
    },
    /**
     * @param id - the path's
     */
    remove(id) {
      drawing.byId().get(id)?.remove();
      update();
    },
    /**
     * @param id - the path's
     * @returns whether it's drawn
     */
    has: (id) => drawing.byId().has(id),
    /**
     * @param paths - what to draw, bottom to top
     */
    sync(paths) {
      const drawn = drawing.byId();
      const kept = new Set<SVGPathElement>();
      for (const path of paths) {
        const element = drawing.put(path, drawn);
        // Moves it to the top, so they end up in the given order.
        drawing.svg.appendChild(element);
        kept.add(element);
      }
      for (const element of drawn.values()) {
        if (!kept.has(element)) element.remove();
      }
      update();
    },
  };
}
