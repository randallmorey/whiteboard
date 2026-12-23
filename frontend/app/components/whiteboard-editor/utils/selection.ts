/**
 * A selected path.  Direct selection selects some of its anchors, `points`,
 * by index (see `Shape`), sorted, unique and never empty; the select tool
 * takes it whole, and leaves them out.  `P` is generic so this is testable
 * without a DOM.  A selection has at most one entry per path.
 */
export interface PointSelection<P = unknown> {
  readonly path: P;
  readonly points?: readonly number[];
}

/**
 * @param points - anchors, by index
 * @returns them, sorted, without repeats
 */
export function sortPoints(points: Iterable<number>): number[] {
  return [...new Set(points)].sort((a, b) => a - b);
}

/**
 * Whether pressing the points drags the selection as it is,
 * or selects them first.
 *
 * @param selections - the selection
 * @param path - a path
 * @param points - some of its anchors
 * @returns whether they're all selected
 */
export function isSelected<S extends PointSelection>(
  selections: readonly S[],
  path: S['path'],
  points: readonly number[],
): boolean {
  const selected = new Set(
    selections.find((selection) => selection.path === path)?.points,
  );
  return points.every((point) => selected.has(point));
}

/**
 * A path already selected keeps its entry, and so its place; any other is
 * added at the end.
 *
 * @param selections - the selection
 * @param added - the entries to add
 * @returns the new selection
 */
export function addPoints<S extends PointSelection>(
  selections: readonly S[],
  added: readonly S[],
): S[] {
  const merged = new Map(selections.map((entry) => [entry.path, entry]));
  for (const entry of added) {
    const existing = merged.get(entry.path);
    merged.set(
      entry.path,
      existing
        ? {
            ...existing,
            points: sortPoints(
              [existing, entry].flatMap(({ points = [] }) => points),
            ),
          }
        : entry,
    );
  }
  return [...merged.values()];
}

/**
 * Drops the path's entry if it's left with no points.
 *
 * @param selections - the selection
 * @param path - a path
 * @param points - the anchors to take out
 * @returns the new selection
 */
export function removePoints<S extends PointSelection>(
  selections: readonly S[],
  path: S['path'],
  points: readonly number[],
): S[] {
  return selections.flatMap((entry) => {
    if (entry.path !== path) return [entry];
    const kept = entry.points?.filter((point) => !points.includes(point));
    return kept?.length ? [{ ...entry, points: kept }] : [];
  });
}

/**
 * Ignores order:  a turned bounding box stays turned only while it frames
 * the same paths.  `P` is generic so this is testable without a DOM.
 *
 * @param a - one selection
 * @param b - another
 * @returns whether they select exactly the same paths
 */
export function samePaths<P>(
  a: readonly { readonly path: P }[],
  b: readonly { readonly path: P }[],
): boolean {
  const paths = new Set(a.map(({ path }) => path));
  return a.length === b.length && b.every(({ path }) => paths.has(path));
}
