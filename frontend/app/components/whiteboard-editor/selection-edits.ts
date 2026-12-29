import { assert } from '@ember/debug';
import { deletePoints } from 'whiteboard-frontend/components/whiteboard-editor/utils/edit-points';
import { MAX_GROUP_DEPTH } from 'whiteboard-frontend/components/whiteboard-editor/utils/groups';
import {
  byDrawingOrder,
  groupsOf,
  idOf,
  itemOfPath,
  pathOf,
  setGroups,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import {
  reselect,
  selectPath,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import {
  findFollowers,
  followedData,
  movedShape,
  reselectItems,
  transformItems,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/transform';
import { translation } from 'whiteboard-frontend/utils/geometry';
import {
  formatShape,
  isPathData,
  parseShape,
  type Point,
} from 'whiteboard-frontend/utils/path-data';
import { randomUuid } from 'whiteboard-frontend/utils/uuid';
import type EditHistory from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import type { PathChange } from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import type EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import type { EditorReports } from 'whiteboard-frontend/components/whiteboard-editor/reports';
import type StrokeStyle from 'whiteboard-frontend/components/whiteboard-editor/stroke-style';
import type {
  StrokeColor,
  StrokeWidth,
} from 'whiteboard-frontend/utils/drawing';

/**
 * What a `SelectionEdits` works with.
 */
export interface SelectionEditsOptions {
  /**
   * What the edits change.
   */
  drawing: LiveDrawing;
  /**
   * What they're of.
   */
  selection: EditorSelection;
  /**
   * Restyled along with the selection.
   */
  style: StrokeStyle;
  /**
   * Where each is recorded.
   */
  history: EditHistory;
  /**
   * Told of each, path by path.
   */
  report: Pick<EditorReports, 'onUpdate' | 'onDelete'>;
}

/**
 * The edits made to the selection at once, with no drag:  restyling, deleting,
 * grouping and nudging it.  Each is reported at once, path by path, and is
 * one step of the undo history.
 */
export default class SelectionEdits {
  /**
   * See the constructor.
   */
  private readonly options: SelectionEditsOptions;

  /**
   * @param options - what they work with
   */
  constructor(options: SelectionEditsOptions) {
    this.options = options;
  }

  /**
   * Sets the next stroke's color, and restyles the selection,
   * where it differs.
   *
   * @param color - the color
   */
  setColor(color: StrokeColor): void {
    const { history, report, selection, style } = this.options;
    style.color = color;
    const changes: PathChange[] = [];
    for (const { path } of selection.current) {
      if (path.getAttribute('class') === color) continue;
      const before = pathOf(path);
      path.setAttribute('class', color);
      changes.push({ id: before.id, before, after: pathOf(path) });
      report.onUpdate(before.id, { strokeColor: color });
    }
    // So the overlay follows the new color (see `overlayStroke`).
    if (changes.length > 0) {
      selection.current = selection.current.flatMap(reselect);
    }
    history.record(changes);
  }

  /**
   * Sets the next stroke's width, and restyles the selection,
   * where it differs.
   *
   * @param size - the width
   */
  setSize(size: StrokeWidth): void {
    const { history, report, selection, style } = this.options;
    const value = String(size);
    style.size = size;
    const changes: PathChange[] = [];
    for (const { path } of selection.current) {
      if (path.getAttribute('stroke-width') === value) continue;
      const before = pathOf(path);
      path.setAttribute('stroke-width', value);
      changes.push({ id: before.id, before, after: pathOf(path) });
      report.onUpdate(before.id, { strokeWidth: size });
    }
    history.record(changes);
  }

  /**
   * One edit:  deletes the selection.  With direct selection,
   * only the selected points go.
   */
  delete(): void {
    if (this.options.selection.isDirect) this.deletePoints();
    else this.deletePaths();
  }

  /**
   * One edit:  takes out each selected path's selected points, healing it
   * (see `deletePoints`), or deletes it, if that leaves nothing.  The arrows
   * attached to it stay put, as when it's erased.  Nothing is left selected.
   */
  private deletePoints(): void {
    const { drawing, history, report, selection } = this.options;
    const changes = [...selection.current]
      .sort((a, b) => byDrawingOrder(a.path, b.path))
      .map(({ path, points }): PathChange => {
        assert('Direct selection selects points', points);
        const before = pathOf(path);
        const { id } = before;
        const left = deletePoints(parseShape(before.d), points);
        if (left.length === 0) {
          path.remove();
          report.onDelete(id);
          return { id, before, after: null };
        }
        const d = formatShape(left);
        path.setAttribute('d', d);
        report.onUpdate(id, { d });
        return { id, before, after: pathOf(path) };
      });
    selection.current = [];
    drawing.recount();
    history.record(changes);
  }

  /**
   * One edit:  deletes the selected paths, whole.
   */
  deletePaths(): void {
    const { drawing, history, report, selection } = this.options;
    // Bottom to top, so undo puts them back in the same order.
    const changes = selection.current
      .map(({ path }) => path)
      .sort(byDrawingOrder)
      .map((path) => ({ id: idOf(path), before: pathOf(path), after: null }));
    for (const { path } of selection.current) {
      path.remove();
      report.onDelete(idOf(path));
    }
    selection.current = [];
    drawing.recount();
    history.record(changes);
  }

  /**
   * Read from the drawing, so it's only as fresh as the selection,
   * which grouping and ungrouping replace too.
   *
   * @returns whether grouping is possible, which needs two or more items
   *          selected (see `itemOf`), as one is already one thing to select,
   *          even a group
   */
  get canGroup(): boolean {
    const { current } = this.options.selection;
    return new Set(current.map(({ path }) => itemOfPath(path))).size > 1;
  }

  /**
   * @returns whether ungrouping is possible, which needs a group selected
   */
  get canUngroup(): boolean {
    const { current } = this.options.selection;
    return current.some(({ path }) => groupsOf(path).length > 0);
  }

  /**
   * One edit:  puts every path of the selected items (see `itemsOf`) in a new
   * group, inside the groups each was in, so a group grouped with others is
   * nested in the new one.  Each path is reported with its new groups,
   * and stays where it's stacked.  The whole group becomes the selection,
   * which it already was if the select tool chose it, so the box keeps its
   * angle; direct selection, which ignores groups, keeps its points.  If it
   * would put a path in more than `MAX_GROUP_DEPTH` groups, as the API takes,
   * nothing is grouped.
   *
   * Only if `canGroup`.
   */
  group(): void {
    const { drawing, selection } = this.options;
    const paths = drawing.itemsOf(selection.current.map(({ path }) => path));
    if (paths.some((path) => groupsOf(path).length >= MAX_GROUP_DEPTH)) return;
    const groupId = randomUuid();
    this.regroup(paths, (groupIds) => [groupId, ...groupIds]);
    if (!selection.isDirect) selection.current = paths.map(selectPath);
  }

  /**
   * One edit:  takes every path of each selected group (see `itemOf`) out of
   * that group, one level, so a group nested in it is a group of its
   * own again.  Each path is reported with its new groups, and the selection
   * stays as it was, so the box keeps its angle.
   *
   * Only if `canUngroup`.
   */
  ungroup(): void {
    const { drawing, selection } = this.options;
    const grouped = selection.current
      .map(({ path }) => path)
      .filter((path) => groupsOf(path).length > 0);
    this.regroup(drawing.itemsOf(grouped), (groupIds) => groupIds.slice(1));
  }

  /**
   * Reports each path's new groups, as one step of the history.
   *
   * @param paths - the paths to regroup, bottom to top
   * @param change - from a path's groups to its new ones, outermost first
   */
  private regroup(
    paths: readonly SVGPathElement[],
    change: (groupIds: string[]) => string[],
  ): void {
    const { history, report } = this.options;
    const changes = paths.map((path): PathChange => {
      const before = pathOf(path);
      const groupIds = change(groupsOf(path));
      setGroups(path, groupIds);
      report.onUpdate(before.id, { groupIds });
      return { id: before.id, before, after: pathOf(path) };
    });
    history.record(changes);
  }

  /**
   * Moves the selection by whole drawing units (see `NUDGE`), reporting each
   * path's data at once, as there's no end to wait for, as a drag has.
   * The arrows attached to it follow, as they do a move (see `findFollowers`),
   * found afresh on each press.  Nudges in a row of the same paths,
   * with the same arrows following, are one step of the history, as a drag is
   * however far it goes (see `recordNudge`).  Direct selection's points are
   * nudged as they're dragged (see `reshape`), and an arrow that wouldn't
   * move isn't changed.  A nudge that would take a path or an arrow out of
   * the API's range (see `isPathData`) does nothing.  The box keeps its angle,
   * as a move's does.
   *
   * @param by - how far, in drawing units
   */
  nudge(by: Point): void {
    const { drawing, history, report, selection } = this.options;
    const matrix = translation(by.x, by.y);
    const items = transformItems(selection.current).sort((a, b) =>
      byDrawingOrder(a.path, b.path),
    );
    const found = findFollowers(drawing.paths, items);
    const data = followedData(found, matrix);
    const followers = found.flatMap(({ path, start, original }, index) => {
      const d = data[index];
      return d === undefined || d === start ? [] : [{ path, original, d }];
    });
    const moves = [
      ...items.map((item) => ({
        path: item.path,
        original: item.original,
        d: formatShape(movedShape(item, matrix)),
      })),
      ...followers,
    ].sort((a, b) => byDrawingOrder(a.path, b.path));
    if (!moves.every(({ d }) => isPathData(d))) return;
    const changes = moves.map(({ path, d, original }) => {
      path.setAttribute('d', d);
      const after = pathOf(path);
      report.onUpdate(after.id, { d });
      return { id: after.id, before: { ...after, d: original }, after };
    });
    selection.current = reselectItems(items);
    history.recordNudge(
      changes,
      items.map((item) => String(item.points)).join(' '),
      followers.map(({ path }) => idOf(path)),
    );
  }
}
