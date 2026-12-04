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
