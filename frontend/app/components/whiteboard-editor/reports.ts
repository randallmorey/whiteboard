import { idOf } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import type {
  FollowItem,
  TransformItem,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/transform';
import type { AffineMatrix } from 'whiteboard-frontend/utils/geometry';
import type { Path, PathChanges } from 'whiteboard-frontend/utils/drawing';
import type { Point } from 'whiteboard-frontend/utils/path-data';
import type {
  LiveEditPaths,
  LiveStroke,
} from 'whiteboard-frontend/utils/presence';

/**
 * What the editor reports as it's used:  its edits, path by path, and what
 * the others are shown meanwhile.
 */
export interface EditorReports {
  /**
   * Called with each path drawn, once its stroke ends.
   */
  onCreate: (path: Path) => void;
  /**
   * Called with what each edit changes, once per path it changes.
   */
  onUpdate: (id: string, changes: PathChanges) => void;
  /**
   * Called with each path deleted.
   */
  onDelete: (id: string) => void;
  /**
   * Called as the pointer moves over the canvas, or drags from it, with where
   * it is in drawing coordinates, and with `null` as it leaves.  A pinch's is
   * the point under its fingers (see `zoomTo`).
   */
  onCursor?: (point: Point | null) => void;
  /**
   * Called with each point of a marker stroke as it's drawn, the first as it
   * starts:  raw, as the stroke is only smoothed once it ends.
   */
  onLiveStroke?: (stroke: LiveStroke, point: Point) => void;
  /**
   * Called as a marker stroke ends:  saved, just before `onCreate`,
   * or cancelled, and so taken off.
   */
  onLiveStrokeEnd?: (id: string, cancelled: boolean) => void;
  /**
   * Called as a move, scale or rotate moves its paths, with them and
   * the arrows that follow them, the same object throughout the gesture,
   * and the transform from their data as it started.  An Alt-drag's are its
   * copies' (see `LiveEditPaths`).
   */
  onLiveTransform?: (paths: LiveEditPaths, matrix: AffineMatrix) => void;
  /**
   * Called as the eraser sweeps, with where to, in drawing coordinates,
   * and screen pixels per drawing unit, as its reach is on screen.
   */
  onLiveErase?: (point: Point, scale: number) => void;
  /**
   * Called as a move, scale, rotate or erase ends:  saved, just before its
   * edits are reported, or cancelled, as by Escape, or as it changed nothing.
   */
  onLiveEditEnd?: (cancelled: boolean) => void;
}

/**
 * @param drawn - a stroke, as drawn so far
 * @returns its own fields, for `onLiveStroke`
 */
export function liveStroke(drawn: Path): LiveStroke {
  const { id, strokeColor, strokeWidth } = drawn;
  return { id, strokeColor, strokeWidth };
}

/**
 * @param items - the paths a move, scale or rotate moves
 * @param followers - the arrows that follow them
 * @returns them, named, for `onLiveTransform`
 */
export function liveEditPaths(
  items: readonly TransformItem[],
  followers: readonly FollowItem[],
): LiveEditPaths {
  return {
    ids: items.filter(({ edit }) => !edit).map(({ path }) => idOf(path)),
    copies: [],
    reshapes: items.flatMap(({ path, edit }) =>
      edit ? [{ id: idOf(path), ...edit }] : [],
    ),
    follows: followers.map(({ path, ends }) => ({ id: idOf(path), ends })),
  };
}
