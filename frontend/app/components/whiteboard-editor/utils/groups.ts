import type { Path } from 'whiteboard-frontend/utils/drawing';
import { randomUuid } from 'whiteboard-frontend/utils/uuid';

/**
 * How many groups a path can be in, one inside another, as the API takes
 * (docs/api.md §2).  Far past any drawing's, so grouping past it just
 * does nothing.
 */
export const MAX_GROUP_DEPTH = 100;

/**
 * A board is a flat list of paths, so a group isn't an element,
 * as ember-notes' `<g>` is:  it's the paths that share its ID.  Each path
 * lists its groups outermost first, so a group grouped with others is nested
 * in the new one, as in ember-notes.  The select tool works on whole items,
 * as ember-notes' move tool does (see its `topItem`), so selecting a grouped
 * path selects every path of its outermost group.
 *
 * @param path - a path
 * @param path.id - its ID
 * @param path.groupIds - its groups, outermost first
 * @returns its item:  its outermost group's ID, or its own if it's in none
 */
export function itemOf({
  id,
  groupIds,
}: Pick<Path, 'id' | 'groupIds'>): string {
  return groupIds?.[0] ?? id;
}

/**
 * @param path - a path
 * @param groupIds - its new groups, outermost first
 * @returns it in those groups, with no `groupIds` if they're none
 *          (see `Path.groupIds`)
 */
export function withGroups<P extends Pick<Path, 'groupIds'>>(
  path: P,
  groupIds: readonly string[],
): P {
  const regrouped = { ...path };
  delete regrouped.groupIds;
  return groupIds.length > 0 ? { ...regrouped, groupIds } : regrouped;
}

/**
 * For copies, which mustn't join their originals' groups:  each group is
 * given a new ID, the same on every path in it, so the copies are grouped
 * among themselves just as the paths they copy are, in groups of their own.
 *
 * @param paths - the copies, in their originals' groups
 * @param newId - makes up an ID
 * @returns them, in new groups
 */
export function copyGroups<P extends Pick<Path, 'groupIds'>>(
  paths: readonly P[],
  newId: () => string = randomUuid,
): P[] {
  const renamed = new Map<string, string>();
  /**
   * @param groupId - an original group's ID
   * @returns its copy's
   */
  const rename = (groupId: string): string => {
    let id = renamed.get(groupId);
    if (id === undefined) {
      id = newId();
      renamed.set(groupId, id);
    }
    return id;
  };
  return paths.map((path) =>
    withGroups(path, (path.groupIds ?? []).map(rename)),
  );
}
