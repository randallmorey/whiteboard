import { modifier } from 'ember-modifier';
import {
  eraseItem,
  sweepEraser,
  type EraseItem,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/eraser';
import {
  createPath,
  dataOf,
  idOf,
  isPreviewed,
  pathWith,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import {
  arrowParts,
  findAttachments,
  followArrow,
  followReshape,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/sticky-arrows';
import {
  movedData,
  movedShape,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/transform';
import { pointsOf } from 'whiteboard-frontend/utils/geometry';
import {
  formatShape,
  mapNodes,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';
import type EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import type { PointsEdit } from 'whiteboard-frontend/components/whiteboard-editor/utils/edit-points';
import type { Path } from 'whiteboard-frontend/utils/drawing';
import type { EditPreview } from 'whiteboard-frontend/utils/presence';

/**
 * Someone else's move, scale or rotate.
 */
type TransformPreview = Extract<EditPreview, { kind: 'transform' }>;

/**
 * Someone else's erase.
 */
type ErasePreview = Extract<EditPreview, { kind: 'erase' }>;

/**
 * Someone else's erase, replayed here over the drawn paths
 * (see `RemoteEdits`):  how many of its points have been swept, and each path
 * as it erases it, from that path's data as it was when first swept,
 * so a path whose data changes since is swept again from the start.
 */
interface EraseReplay {
  swept: number;
  items: Map<SVGPathElement, EraseItem>;
}

/**
 * A path someone else is moving, whole or only some of its points, as it was
 * when their edit first showed here.
 */
interface ReshapedPath {
  shape: Shape;
  edit?: PointsEdit | undefined;
}

/**
 * The edits, as they're worked out:  from every drawn path, by ID, and those
 * this tab's own gesture is changing, to what each edit shows, by ID,
 * and the drawn paths that hides.
 */
interface Rendering {
  readonly drawn: ReadonlyMap<string, SVGPathElement>;
  readonly own: ReadonlySet<SVGPathElement>;
  readonly shown: Map<string, Path>;
  readonly hidden: Set<SVGPathElement>;
}

/**
 * What a `RemoteEdits` works with.
 */
export interface RemoteEditsOptions {
  /**
   * What the edits change.
   */
  drawing: LiveDrawing;
  /**
   * Whose paths can still be clicked while hidden (see `canHit`).
   */
  selection: EditorSelection;
  /**
   * The paths this tab's gesture is changing, which others' edits
   * never show over.
   */
  ownPaths: () => readonly SVGPathElement[];
}

/**
 * Draws others' edits, as they are now, over the drawing:  each path they
 * change hidden (made transparent, and out of reach, as `canHit` says,
 * but still exported as stored), and drawn in the edit layer as they
 * change it.  A path drawn as stored since (see `EditPreview.landed`), or one
 * this tab's gesture is changing, shows as it is here; a copy already drawn
 * isn't drawn again.  Where two edits change one path, the later shows.
 *
 * What's kept between renders only follows from `@edits` and the drawing:
 * `render` must be called whenever the drawing, or what this tab's gesture is
 * changing, does.  It bypasses rendering, changing the DOM directly,
 * and reads nothing tracked, so calling it from a modifier such as `mount`
 * doesn't make that depend on the edits.
 */
export default class RemoteEdits {
  /**
   * See the constructor.
   */
  private readonly options: RemoteEditsOptions;

  /**
   * Where they're drawn, once it's there (see `show`).
   */
  private layer?: SVGGElement;

  /**
   * `@edits`, as last given.
   */
  private edits: readonly EditPreview[] = [];

  /**
   * Their paths, drawn in the layer, by ID.
   */
  private elements = new Map<string, SVGPathElement>();

  /**
   * Others' erases, replayed here, by their keys.
   */
  private eraseReplays = new Map<number, EraseReplay>();

  /**
   * The paths others' edits reshape, by those edits' keys
   * (see `reshapedPaths`).
   */
  private reshaped = new Map<number, ReshapedPath[]>();

  /**
   * @param options - what it works with
   */
  constructor(options: RemoteEditsOptions) {
    this.options = options;
  }

  /**
   * Draws the edits as they change, into the layer it's on.
   */
  show = modifier(
    (layer: SVGGElement, [edits]: [readonly EditPreview[] | undefined]) => {
      this.layer = layer;
      this.edits = edits ?? [];
      this.render();
    },
  );

  /**
   * Redraws the edits over the drawing as it is now (see the class's docs).
   */
  render = (): void => {
    const { drawing, ownPaths, selection } = this.options;
    const { edits, layer } = this;
    if (!layer || !drawing.isMounted) return;
    const rendering: Rendering = {
      drawn: drawing.byId(),
      own: new Set(ownPaths()),
      shown: new Map(),
      hidden: new Set(),
    };
    for (const edit of edits) {
      if (edit.kind === 'transform') this.transform(edit, rendering);
      else this.erase(edit, rendering);
    }
    const keys = new Set(edits.map(({ key }) => key));
    for (const kept of [this.eraseReplays, this.reshaped]) {
      for (const key of kept.keys()) {
        if (!keys.has(key)) kept.delete(key);
      }
    }
    for (const path of rendering.drawn.values()) {
      if (rendering.hidden.has(path)) {
        path.setAttribute('data-previewed', '');
        path.setAttribute('opacity', '0');
      } else if (isPreviewed(path)) {
        path.removeAttribute('data-previewed');
        path.removeAttribute('opacity');
        path.removeAttribute('pointer-events');
      }
    }
    selection.syncHittable();
    this.draw(layer, rendering.shown);
  };

  /**
   * Maps each path's data as it's drawn here; an Alt-drag's copies are drawn
   * by their new IDs, their originals left be.  A path only some of whose
   * points move is reshaped (see `reshape`).  The arrows that follow are
   * drawn as they follow (see `followArrow` and `followReshape`), from their
   * data as it's drawn here, unless they're among its paths, or are no longer
   * arrows (see `arrowParts`).
   *
   * @param edit - someone else's move, scale or rotate
   * @param rendering - where what it shows and hides is added
   */
  private transform(edit: TransformPreview, rendering: Rendering): void {
    const { drawing } = this.options;
    const { drawn, hidden, own, shown } = rendering;
    const { copies, follows, ids, landed, matrix, reshapes } = edit;
    ids.forEach((id, index) => {
      const path = drawn.get(id);
      if (!path || own.has(path)) return;
      const copy = copies[index];
      const previewId = copy ?? id;
      if (landed.has(previewId) || (copy && drawn.has(copy))) return;
      const d = formatShape(mapNodes(drawing.shapeOf(path), matrix));
      shown.set(previewId, { ...pathWith(path, d), id: previewId });
      if (!copy) hidden.add(path);
    });
    for (const { id, ...points } of reshapes) {
      const path = drawn.get(id);
      if (!path || own.has(path) || landed.has(id)) continue;
      const shape = drawing.shapeOf(path);
      const item = { shape, edit: points, original: dataOf(path) };
      shown.set(id, pathWith(path, movedData(item, matrix)));
      hidden.add(path);
    }
    const changing = new Set([...ids, ...reshapes.map(({ id }) => id)]);
    const targets = this.reshapedPaths(edit, drawn);
    for (const { id, ends } of follows) {
      const path = drawn.get(id);
      if (!path || own.has(path) || landed.has(id) || changing.has(id)) {
        continue;
      }
      const parts = arrowParts(drawing.shapeOf(path));
      if (!parts) continue;
      const shape =
        targets.length > 0
          ? followReshape(
              parts,
              findAttachments(parts, ends, targets),
              (target) => movedShape(target, matrix),
            )
          : followArrow(parts, ends, matrix);
      shown.set(id, pathWith(path, formatShape(shape)));
      hidden.add(path);
    }
  }

  /**
   * Replayed over the drawn paths (see `replayErase`), so it cuts what it
   * cuts for its sender.
   *
   * @param edit - someone else's erase
   * @param rendering - where what it shows and hides is added
   */
  private erase(edit: ErasePreview, rendering: Rendering): void {
    const { drawn, hidden, own, shown } = rendering;
    for (const { path, shape } of this.replayErase(edit, drawn)) {
      const id = idOf(path);
      if (edit.landed.has(id) || own.has(path)) continue;
      hidden.add(path);
      shown.delete(id);
      if (shape.length > 0) {
        shown.set(id, pathWith(path, formatShape(shape)));
      }
    }
  }

  /**
   * Updates the layer's paths in place, adding and removing what's needed.
   *
   * @param layer - where they're drawn
   * @param shown - what to draw, bottom to top, by ID
   */
  private draw(layer: SVGGElement, shown: ReadonlyMap<string, Path>): void {
    for (const [id, element] of this.elements) {
      if (shown.has(id)) continue;
      element.remove();
      this.elements.delete(id);
    }
    for (const [id, path] of shown) {
      let element = this.elements.get(id);
      if (element) {
        element.setAttribute('d', path.d);
        element.setAttribute('class', path.strokeColor);
        element.setAttribute('stroke-width', String(path.strokeWidth));
      } else {
        element = createPath(path);
        // Not a drawn path, so nothing looking for those finds it.
        element.removeAttribute('data-id');
        element.dataset['edit'] = id;
        this.elements.set(id, element);
      }
      // In order, as moving it to the end puts it on top.
      layer.append(element);
    }
  }

  /**
   * Where the arrows that follow a reshape go depends on the paths they're
   * attached to (see `findAttachments`), so those are kept as they were when
   * it first showed:  they're saved, and so drawn as they end up,
   * before the arrows are.
   *
   * @param edit - someone else's move
   * @param drawn - every drawn path, by ID
   * @returns the paths it moves, or none if it moves them all whole
   */
  private reshapedPaths(
    edit: TransformPreview,
    drawn: Rendering['drawn'],
  ): ReshapedPath[] {
    const { key, ids, reshapes } = edit;
    if (reshapes.length === 0) return [];
    let paths = this.reshaped.get(key);
    if (!paths) {
      /**
       * @param id - a path's
       * @param points - which of its points move, if not all
       * @returns it, as it is now, if it's drawn
       */
      const asDrawn = (id: string, points?: PointsEdit): ReshapedPath[] => {
        const path = drawn.get(id);
        return path
          ? [{ shape: this.options.drawing.shapeOf(path), edit: points }]
          : [];
      };
      paths = [
        ...ids.flatMap((id) => asDrawn(id)),
        ...reshapes.flatMap(({ id, ...points }) => asDrawn(id, points)),
      ];
      this.reshaped.set(key, paths);
    }
    return paths;
  }

  /**
   * Sweeps someone else's eraser over the drawn paths, from where it last got
   * to, as their eraser does (see `sweepEraser`), at their scale.  A path new
   * since, or whose data has changed, is swept from the start.
   *
   * @param edit - their erase
   * @param drawn - every drawn path, by ID
   * @returns the paths it has erased, with what's left of each
   */
  private replayErase(
    edit: ErasePreview,
    drawn: Rendering['drawn'],
  ): EraseItem[] {
    let replay = this.eraseReplays.get(edit.key);
    if (!replay) {
      replay = { swept: 0, items: new Map() };
      this.eraseReplays.set(edit.key, replay);
    }
    const { items } = replay;
    const { points, scale } = edit;
    const toScreen = { a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 };
    const spots = pointsOf(points);
    /**
     * Sweeps from one point to another, the first a spot.
     *
     * @param sweeping - the paths
     * @param start - the first point's index
     * @param end - past the last's
     */
    const sweep = (sweeping: EraseItem[], start: number, end: number) => {
      spots.slice(start, end).forEach((point, offset) => {
        const last = spots[start + offset - 1] ?? point;
        sweepEraser(sweeping, last, point, toScreen);
      });
    };
    const fresh: EraseItem[] = [];
    const current = new Set(drawn.values());
    for (const path of items.keys()) {
      if (!current.has(path)) items.delete(path);
    }
    for (const path of current) {
      const item = items.get(path);
      if (item?.original === dataOf(path)) continue;
      const replaced = eraseItem(path);
      items.set(path, replaced);
      fresh.push(replaced);
    }
    sweep(fresh, 0, replay.swept);
    const count = spots.length;
    sweep([...items.values()], replay.swept, count);
    replay.swept = count;
    return [...items.values()].filter(({ erased }) => erased);
  }
}
