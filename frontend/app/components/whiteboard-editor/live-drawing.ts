import { assert } from '@ember/debug';
import { tracked } from '@glimmer/tracking';
import {
  createPath,
  dataOf,
  idOf,
  itemOfPath,
  setGroups,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/path-elements';
import {
  screenMatrix,
  toDrawing,
  type ScreenPoint,
} from 'whiteboard-frontend/components/whiteboard-editor/utils/pointer';
import {
  parseShape,
  type Point,
  type Shape,
} from 'whiteboard-frontend/utils/path-data';
import type { Path } from 'whiteboard-frontend/utils/drawing';

/**
 * The live SVG element, which is the source of truth for what's drawn,
 * edited in place so strokes needn't re-render on every move.  Nothing here
 * reports anything:  that's for whoever changes it.
 */
export default class LiveDrawing {
  /**
   * The element, once mounted.
   */
  private element?: SVGSVGElement;

  /**
   * How many paths are drawn, recounted wherever they're added or removed
   * (see `recount`), as the element isn't tracked.
   */
  @tracked private pathCount = 0;

  /**
   * Each drawn path's shape, as last parsed, with the data it's of.
   */
  private shapes = new WeakMap<SVGPathElement, { d: string; shape: Shape }>();

  /**
   * @param svg - the element, as it mounts
   */
  attach(svg: SVGSVGElement): void {
    this.element = svg;
  }

  /**
   * @returns whether the element is there yet
   */
  get isMounted(): boolean {
    return this.element !== undefined;
  }

  /**
   * Asserts it's mounted.
   *
   * @returns the element
   */
  get svg(): SVGSVGElement {
    assert('The drawing has not mounted yet', this.element);
    return this.element;
  }

  /**
   * @returns whether there's nothing drawn, as last counted
   */
  get isEmpty(): boolean {
    return this.pathCount === 0;
  }

  /**
   * Called wherever paths are added or removed:  as the drawing mounts,
   * as a stroke ends, as paths are deleted, pasted, undone or redone, and as
   * changes made elsewhere are drawn.
   */
  recount(): void {
    this.pathCount = this.svg.querySelectorAll('path').length;
  }

  /**
   * @returns every drawn path, bottom to top
   */
  get paths(): SVGPathElement[] {
    return [...this.svg.querySelectorAll('path')];
  }

  /**
   * @returns every drawn path, by ID
   */
  byId(): Map<string, SVGPathElement> {
    return new Map(this.paths.map((path) => [idOf(path), path]));
  }

  /**
   * Every path of the paths' items, even those hidden for others' edits,
   * which are as much in their groups as any.
   *
   * @param paths - drawn paths
   * @returns every drawn path in their items (see `itemOf`), bottom to top
   */
  itemsOf(paths: readonly SVGPathElement[]): SVGPathElement[] {
    const items = new Set(paths.map(itemOfPath));
    return this.paths.filter((path) => items.has(itemOfPath(path)));
  }

  /**
   * @param path - a drawn path
   * @returns its shape, parsed once for each data it has
   */
  shapeOf(path: SVGPathElement): Shape {
    const d = dataOf(path);
    const cached = this.shapes.get(path);
    if (cached?.d === d) return cached.shape;
    const shape = parseShape(d);
    this.shapes.set(path, { d, shape });
    return shape;
  }

  /**
   * Draws the paths afresh, in place of whatever was drawn.
   *
   * @param paths - what to draw, bottom to top
   */
  replace(paths: readonly Path[]): void {
    this.svg.replaceChildren(...paths.map(createPath));
    this.recount();
  }

  /**
   * @param path - what to draw, on top
   * @returns its element
   */
  add(path: Path): SVGPathElement {
    const element = createPath(path);
    this.svg.append(element);
    return element;
  }

  /**
   * @param path - what to draw
   * @param drawn - every drawn path, by ID (see `byId`)
   * @returns its element:  the one drawn, updated, or a new one on top
   */
  put(path: Path, drawn: Map<string, SVGPathElement>): SVGPathElement {
    const element = drawn.get(path.id);
    if (!element) return this.add(path);
    element.setAttribute('d', path.d);
    element.setAttribute('class', path.strokeColor);
    element.setAttribute('stroke-width', String(path.strokeWidth));
    setGroups(element, path.groupIds);
    return element;
  }

  /**
   * @returns the matrix from drawing coordinates to the screen's
   *          (see `screenMatrix`)
   */
  screen(): DOMMatrix {
    return screenMatrix(this.svg);
  }

  /**
   * @param at - a pointer's position
   * @returns the position, in drawing coordinates
   */
  pointAt(at: ScreenPoint): Point {
    return toDrawing(at, this.screen().inverse());
  }

  /**
   * So the canvas's keys (Delete, Backspace and the arrows, see `onKeyDown`)
   * act on a selection made by a shortcut, with no click first,
   * without scrolling to it, as a press of the select tool focuses it.
   */
  focusCanvas(): void {
    const canvas = this.svg.parentElement;
    assert('The drawing is in the canvas', canvas);
    canvas.focus({ preventScroll: true });
  }
}
