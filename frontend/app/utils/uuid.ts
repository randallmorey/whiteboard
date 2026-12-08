/**
 * A version 4 UUID from `Math.random`, as `crypto.randomUUID` exists only in
 * secure contexts (HTTPS or localhost).  It isn't unguessable, which is fine:
 * the app's IDs only tell things apart, and grant nothing.
 *
 * @returns a lowercase UUID
 */
export function randomUuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const nibble = Math.floor(Math.random() * 16);
    // The variant's top two bits are `10`.
    return (char === 'x' ? nibble : (nibble & 0x3) | 0x8).toString(16);
  });
}
