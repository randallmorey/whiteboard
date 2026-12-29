import { assert } from '@ember/debug';
import { tracked } from '@glimmer/tracking';
import {
  dataOf,
  idOf,
  pathOf,
  restyle,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import { reselect } from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import type EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import type { EditorReports } from 'whiteboard-frontend/components/whiteboard-editor/reports';
import type StrokeStyle from 'whiteboard-frontend/components/whiteboard-editor/stroke-style';
import type { Path } from 'whiteboard-frontend/utils/drawing';

/**
 * How many edits undo reaches back, as in ProseMirror's history.
 */
export const HISTORY_DEPTH = 100;

/**
 * One path, before and after an edit; `null` where it isn't drawn.
 */
export interface PathChange {
  id: string;
  before: Path | null;
  after: Path | null;
}

/**
 * One edit, as undo and redo take it:  every path it changed, bottom to top,
 * and for a move, scale or rotate, the bounding box's angle before and after,
 * so the box turns back and forth with its paths, and the arrows that
 * followed them (see `FollowItem`), which the box doesn't frame.
 */
interface HistoryStep {
  changes: PathChange[];
  angles?: { before: number; after: number } | undefined;
  followers?: readonly string[] | undefined;
}

/**
 * What an `EditHistory` works with.
 */
export interface EditHistoryOptions {
  /**
   * Where undo and redo draw.
   */
  drawing: LiveDrawing;
  /**
   * Kept through both, as far as its paths are still drawn.
   */
  selection: EditorSelection;
  /**
   * Shows the selection's style after both.
   */
  style: StrokeStyle;
  /**
   * Told what they change, as edits.
   */
  report: Pick<EditorReports, 'onCreate' | 'onUpdate' | 'onDelete'>;
  /**
   * Called once an edit is recorded, undone or redone, but not as a nudge
   * extends the last (see `recordNudge`).
   */
  onChange: () => void;
}

/**
 * The undo history.  Undo and redo draw what they change and report it as
 * edits, so it's saved like any other.  A path that comes back,
 * whether undeleted or redrawn, goes on top, as the API stores
 * a re-created path.
 */
export default class EditHistory {
  /**
   * See the constructor.
   */
  private readonly options: EditHistoryOptions;

  /**
   * The edits that undo takes back, oldest first.
   */
  @tracked private done: readonly HistoryStep[] = [];

  /**
   * The edits that redo makes again, most recently undone last.
   */
  @tracked private undone: readonly HistoryStep[] = [];

  /**
   * The step the last nudge recorded or extended, which the next nudge
   * extends while it's still the last edit (see `recordNudge`).  Undo and
   * redo clear it.
   */
  private nudged?: HistoryStep;

  /**
   * Which points that nudge moved, for direct selection, so nudging others of
   * the same path is another step.
   */
  private nudgedPoints = '';

  /**
   * The last plain marker stroke, and the step it recorded, which a separate
   * arrowhead joins while it's still the last edit (see `lastStroke`).
   * Redo puts the same step back, so it still counts.
   */
  private strokeStep?: { step: HistoryStep; stroke: Path };

  /**
   * @param options - what it works with
   */
  constructor(options: EditHistoryOptions) {
    this.options = options;
  }

  /**
   * @returns whether there's nothing to undo
   */
  get cannotUndo(): boolean {
    return this.done.length === 0;
  }

  /**
   * @returns whether there's nothing to redo
   */
  get cannotRedo(): boolean {
    return this.undone.length === 0;
  }

  /**
   * Forgets every edit, as the paths they changed may be gone.
   */
  clear(): void {
    this.done = [];
    this.undone = [];
  }

  /**
   * Adds an edit to the history, forgetting the oldest past `HISTORY_DEPTH`.
   * A new edit can't be redone over, so it ends what redo could do.
   *
   * @param changes - the paths it changed; none, and it isn't an edit
   * @param angles - the box's angle before and after, for a transform
   * @param followers - the arrows among `changes` that followed
   *                    a transform's paths
   */
  record(
    changes: PathChange[],
    angles?: HistoryStep['angles'],
    followers?: readonly string[],
  ): void {
    if (changes.length === 0) return;
    this.done = [...this.done, { changes, angles, followers }].slice(
      -HISTORY_DEPTH,
    );
    this.undone = [];
    this.options.onChange();
  }

  /**
   * Nudges in a row of the same paths, with the same arrows following,
   * are one step:  each extends the last, until any other edit, undo or redo,
   * or another selection, even of other points of the same paths,
   * ends the run.
   *
   * @param changes - the paths it changed
   * @param points - which of their points it moved, if not all
   * @param followers - the arrows among `changes` that followed
   */
  recordNudge(
    changes: PathChange[],
    points: string,
    followers: readonly string[],
  ): void {
    const last = this.done.at(-1);
    const ids = new Set(changes.map(({ id }) => id));
    if (
      last &&
      last === this.nudged &&
      points === this.nudgedPoints &&
      last.changes.length === ids.size &&
      last.changes.every(({ id }) => ids.has(id))
    ) {
      const afters = new Map(changes.map(({ id, after }) => [id, after]));
      const extended = {
        ...last,
        changes: last.changes.map((change) => {
          const after = afters.get(change.id);
          assert('The same paths are nudged', after);
          return { ...change, after };
        }),
      };
      this.done = [...this.done.slice(0, -1), extended];
      this.nudged = extended;
    } else {
      const angle = this.options.selection.boxAngle;
      this.record(changes, { before: angle, after: angle }, followers);
      this.nudged = this.done.at(-1);
      this.nudgedPoints = points;
    }
  }

  /**
   * Notes that the edit just recorded is a plain marker stroke
   * (see `lastStroke`).
   *
   * @param stroke - the stroke, as drawn
   */
  markStroke(stroke: Path): void {
    const step = this.done.at(-1);
    assert('The stroke is recorded', step);
    this.strokeStep = { step, stroke };
  }

  /**
   * A path counts only while the last edit is the plain stroke that drew it,
   * still drawn as it was, so nothing since, here or elsewhere, changed it.
   *
   * @returns the stroke just before, as drawn now, if there's one
   */
  lastStroke(): Path | undefined {
    const last = this.strokeStep;
    if (!last || last.step !== this.done.at(-1)) return undefined;
    const element = this.options.drawing.byId().get(last.stroke.id);
    if (!element || dataOf(element) !== last.stroke.d) return undefined;
    return pathOf(element);
  }

  /**
   * Takes back the last edit, if there's one.
   */
  undo(): void {
    const step = this.done.at(-1);
    if (!step) return;
    this.nudged = undefined;
    this.done = this.done.slice(0, -1);
    this.undone = [...this.undone, step];
    this.replay(step, 'before');
  }

  /**
   * Makes the last undone edit again, if there's one.
   */
  redo(): void {
    const step = this.undone.at(-1);
    if (!step) return;
    this.nudged = undefined;
    this.undone = this.undone.slice(0, -1);
    this.done = [...this.done, step];
    this.replay(step, 'after');
  }

  /**
   * Draws each path of a step as it was on one side of it, and reports
   * the difference, path by path, as edits.  A path that comes back goes on
   * top (see the class's docs).
   *
   * @param step - the edit
   * @param side - `before` to undo it, `after` to redo it
   */
  private replay(step: HistoryStep, side: 'before' | 'after'): void {
    const { drawing, onChange, report, selection, style } = this.options;
    const drawn = drawing.byId();
    for (const { id, [side]: target } of step.changes) {
      const path = drawn.get(id);
      if (!target) {
        path?.remove();
        if (path) report.onDelete(id);
      } else if (!path) {
        drawing.add(target);
        report.onCreate(target);
      } else {
        const changes = restyle(path, target);
        if (Object.keys(changes).length > 0) report.onUpdate(id, changes);
      }
    }
    drawing.recount();
    const selections = selection.current
      .filter(({ path }) => path.isConnected)
      .flatMap(reselect);
    selection.current = selections;
    // The arrows that followed are no part of what the box framed.
    const followed = new Set(step.followers);
    const ids = new Set(
      step.changes.map(({ id }) => id).filter((id) => !followed.has(id)),
    );
    const sameItems =
      selections.length === ids.size &&
      selections.every(({ path }) => ids.has(idOf(path)));
    if (step.angles && sameItems) selection.boxAngle = step.angles[side];
    style.showStyleOf(selections);
    onChange();
  }
}
