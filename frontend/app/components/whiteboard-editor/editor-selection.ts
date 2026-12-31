import { assert } from '@ember/debug';
import { cached, tracked } from '@glimmer/tracking';
import {
  boxContains,
  hitBox,
  isSmallBox,
  orientedBounds,
  type BoxHit,
  type OrientedBox,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/bounding-box';
import { withGlued } from 'whiteboard-frontend/components/whiteboard-editor/utils/edit-points';
import {
  handleMarkers,
  type HandleMarker,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/markers';
import { isPreviewed } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import { pathBounds } from 'whiteboard-frontend/components/whiteboard-editor/utils/path-geometry';
import {
  toDrawing,
  type Hover,
  type ScreenPoint,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import {
  reselect,
  selectPath,
  type Selection,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/selected-path';
import { samePaths } from 'whiteboard-frontend/components/whiteboard-editor/utils/selection';
import { DEFAULT_CHOICES } from 'whiteboard-frontend/components/whiteboard-editor/utils/toolbar-choices';
import {
  rotationAbout,
  unionRects,
  type Rect,
} from 'whiteboard-frontend/utils/geometry';
import {
  allNodes,
  mapNodes,
  parseShape,
} from 'whiteboard-frontend/utils/path-data';
import type LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import type StrokeStyle from 'whiteboard-frontend/components/whiteboard-editor/stroke-style';
import type { Tool } from 'whiteboard-frontend/components/whiteboard-editor/utils/tools';

/**
 * The chosen tool and what it has selected, which go together:
 * only the selection tools keep a selection, the select tool of whole items,
 * and direct selection of paths' points.  Selecting isn't an edit, so nothing
 * here is reported.
 */
export default class EditorSelection {
  /**
   * The toolbar's chosen tool.
   */
  @tracked tool: Tool;

  /**
   * Backs `current`.
   */
  @tracked private selected: readonly Selection[] = [];

  /**
   * Untracked copy of `selected` for the setter to compare against:
   * reading the tracked one there would consume it, and a modifier that then
   * replaced it (as `mount` does) would update a value it had used.
   */
  private previous: readonly Selection[] = [];

  /**
   * Radians, clockwise.  Rotating turns the box with its paths, until other
   * paths are selected.  It frames the selection, not the drawing, so it's
   * never saved.
   */
  @tracked boxAngle = 0;

  /**
   * In drawing coordinates; `null` when there's none.
   */
  @tracked marquee: Rect | null = null;

  /**
   * What it's of.
   */
  private readonly drawing: LiveDrawing;

  /**
   * Shows the selection's style.
   */
  private readonly style: StrokeStyle;

  /**
   * @param drawing - what it's of
   * @param style - shows the selection's style
   * @param tool - the tool to start with
   */
  constructor(
    drawing: LiveDrawing,
    style: StrokeStyle,
    tool: Tool = DEFAULT_CHOICES.tool,
  ) {
    this.drawing = drawing;
    this.style = style;
    this.tool = tool;
  }

  /**
   * Replaced whole on every change, so the overlay follows a move.
   *
   * @returns the selection
   */
  get current(): readonly Selection[] {
    return this.selected;
  }

  /**
   * Selecting other paths, or none, straightens the box; moving, scaling or
   * rotating the same ones keeps it.
   *
   * @param selections - the new selection
   */
  set current(selections: readonly Selection[]) {
    if (!samePaths(this.previous, selections)) this.boxAngle = 0;
    this.previous = selections;
    this.selected = selections;
    this.syncHittable();
  }

  /**
   * Then restyling only sets the next stroke, and deleting is disabled.
   *
   * @returns whether nothing is selected
   */
  get isEmpty(): boolean {
    return this.current.length === 0;
  }

  /**
   * @returns whether direct selection is chosen, which selects points
   */
  get isDirect(): boolean {
    return this.tool === 'direct';
  }

  /**
   * Only the selection tools keep the selection:  from Select to Direct
   * selection, with every point selected, and back, whole items
   * (see `wholeItems`).
   *
   * @param tool - the tool
   */
  chooseTool(tool: Tool): void {
    const previous = this.tool;
    this.tool = tool;
    if (tool !== 'select' && tool !== 'direct') {
      this.current = [];
    } else if (tool !== previous && !this.isEmpty) {
      const paths = this.current.map(({ path }) => path);
      this.current = (tool === 'select' ? this.wholeItems(paths) : paths).map(
        this.selectWhole,
      );
      this.style.showStyleOf(this.current);
    }
  }

  /**
   * @param path - a drawn path
   * @returns it, selected as the tool does it:  with direct selection,
   *          every point of it
   */
  private selectWhole = (path: SVGPathElement): Selection => {
    const selection = selectPath(path);
    if (!this.isDirect) return selection;
    return {
      ...selection,
      points: allNodes(this.drawing.shapeOf(path)).map((_, index) => index),
    };
  };

  /**
   * Selects the paths whole, with the select tool, unless direct selection is
   * chosen, as only those keep a selection, shows their shared style in
   * the selects, as a marquee does, and focuses the canvas
   * (see `focusCanvas`).
   *
   * @param paths - at least one drawn path
   */
  selectAs(paths: SVGPathElement[]): void {
    if (!this.isDirect) this.tool = 'select';
    this.current = paths.map(this.selectWhole);
    this.style.showStyleOf(this.current);
    this.drawing.focusCanvas();
  }

  /**
   * Selects every path, as a marquee around them all would.  Paths hidden for
   * others' edits are skipped, unless they're selected already (see `canHit`).
   */
  selectAll(): void {
    const all = this.drawing.paths.filter((path) => this.canHit(path));
    if (all.length > 0) this.selectAs(all);
  }

  /**
   * What the select tool takes for the paths, as it takes whole items:
   * every path of their items (see `itemsOf`), but those hidden for others'
   * edits, unless already selected (see `canHit`), as a marquee skips them.
   *
   * @param paths - drawn paths, such as one clicked
   * @returns them, and the rest of their items, bottom to top
   */
  wholeItems(paths: readonly SVGPathElement[]): SVGPathElement[] {
    return this.drawing
      .itemsOf(paths)
      .filter((path) => paths.includes(path) || this.canHit(path));
  }

  /**
   * After a change made elsewhere:  drops selected paths no longer drawn,
   * redraws the overlay for those whose data or color changed, and shows
   * their style in the selects.  Reads `previous`, not the tracked selection
   * (see there).
   */
  refresh(): void {
    const before = this.previous;
    const after = before
      .filter(({ path }) => path.isConnected)
      .flatMap(reselect);
    const same =
      after.length === before.length &&
      after.every(
        ({ d, color }, index) =>
          d === before[index]?.d && color === before[index]?.color,
      );
    if (!same) this.current = after;
    this.style.showStyleOf(after);
  }

  /**
   * A path hidden for someone else's edit can't be clicked, marqueed,
   * erased or selected with all, as it isn't seen there, unless it's selected
   * already:  then its outline shows where it's stored, so it can be grabbed
   * there, and dragged, as before the edit started.
   *
   * @param path - a drawn path
   * @returns whether a click can hit it
   */
  canHit(path: SVGPathElement): boolean {
    return (
      !isPreviewed(path) ||
      this.previous.some((selection) => selection.path === path)
    );
  }

  /**
   * Keeps the browser's hit-testing in step with `canHit`, so a click on
   * a hidden path falls through to what's beneath.
   */
  syncHittable(): void {
    for (const path of this.drawing.svg.querySelectorAll<SVGPathElement>(
      'path[data-previewed]',
    )) {
      if (this.canHit(path)) path.removeAttribute('pointer-events');
      else path.setAttribute('pointer-events', 'none');
    }
  }

  /**
   * The browser already skips paths that can't be hit (see `syncHittable`);
   * this checks again, for an event sent to one anyway, and then
   * looks beneath it.
   *
   * @param event - a press
   * @returns the drawn path it hits, if any
   */
  pathAt(event: PointerEvent): SVGPathElement | undefined {
    const { svg } = this.drawing;
    /**
     * @param element - anything
     * @returns whether it's a drawn path a click can hit
     */
    const hits = (element: unknown): element is SVGPathElement =>
      element instanceof SVGPathElement &&
      svg.contains(element) &&
      this.canHit(element);
    const { target, clientX, clientY } = event;
    if (hits(target)) return target;
    if (!(target instanceof SVGPathElement && svg.contains(target))) {
      return undefined;
    }
    return document.elementsFromPoint(clientX, clientY).find(hits);
  }

  /**
   * As tight as the paths' shape (see `pathBounds`), along axes turned
   * by `boxAngle`.  Derived, not stored:  every move, scale and rotate
   * replaces the selection, and scaling or turning along the box's axes keeps
   * it tight.  None during a marquee, or for a dot, which has no size, or for
   * direct selection, whose points only move.
   *
   * @returns the box, or `null`
   */
  @cached
  get box(): OrientedBox | null {
    const { boxAngle: angle, current } = this;
    if (this.isDirect) return null;
    if (this.marquee || current.length === 0) return null;
    const unturn = rotationAbout({ x: 0, y: 0 }, -angle);
    const rect = unionRects(
      current.map(({ d }) => pathBounds(mapNodes(parseShape(d), unturn))),
    );
    if (rect.width === 0 && rect.height === 0) return null;
    return orientedBounds(rect, angle);
  }

  /**
   * A box too small on screen (see `isSmallBox`) yields to its own paths,
   * so pressing one moves it, rather than scaling it by handles that cover it.
   *
   * @param at - the pointer, and what it's over
   * @param at.clientX - its screen x
   * @param at.clientY - its screen y
   * @param at.target - what it's over
   * @returns the hit, or `undefined`
   */
  boxHitAt({ clientX, clientY, target }: Hover): BoxHit | undefined {
    const box = this.box;
    if (!box) return undefined;
    const matrix = this.drawing.screen();
    const pxPerUnit = matrix.a;
    if (
      isSmallBox(box, pxPerUnit) &&
      this.current.some(({ path }) => path === target)
    ) {
      return undefined;
    }
    return hitBox(
      box,
      toDrawing({ clientX, clientY }, matrix.inverse()),
      pxPerUnit,
    );
  }

  /**
   * Handles aside, which win (see `boxHitAt`).
   *
   * @param at - the pointer
   * @returns whether it's inside the bounding box, if there's one,
   *          where a drag moves the selection
   */
  isInBox(at: ScreenPoint): boolean {
    const { box } = this;
    return box !== null && boxContains(box, this.drawing.pointAt(at));
  }

  /**
   * Only for a lone point, as with more, which ones a drag moves would
   * be unclear.  Points that go together count as one (see `withGlued`),
   * the first of which has the handles, as an arrow's tail does at its tip.
   * Derived from the selection's data, which a drag replaces on every move,
   * so they follow it.
   *
   * @returns the direct selection's handles, if it has any
   */
  @cached
  get handles(): HandleMarker[] {
    const [selection, ...others] = this.current;
    if (!selection?.points || others.length > 0) return [];
    const { d, points } = selection;
    const [anchor] = points;
    assert('A selected path has a selected point', anchor !== undefined);
    const shape = parseShape(d);
    if (withGlued(shape, [anchor]).length < points.length) return [];
    const node = allNodes(shape)[anchor];
    // Mid-drag, a closed path's last point may be on its first, as one.
    return node ? handleMarkers(node) : [];
  }
}
