/**
 * Where this browser's identity is kept, namespaced by the app's name.
 */
export const IDENTITY_KEY = 'whiteboard:identity';

/**
 * The longest name the API takes (see `docs/api.md` §6).
 */
export const MAX_NAME_LENGTH = 40;

/**
 * Identity colors, as `#rrggbb`:  Tailwind's 700s, dark enough for white
 * initials, and for a cursor's label to read on either theme.
 */
export const IDENTITY_COLORS = [
  '#b91c1c',
  '#c2410c',
  '#a16207',
  '#4d7c0f',
  '#15803d',
  '#0f766e',
  '#0369a1',
  '#1d4ed8',
  '#4338ca',
  '#7e22ce',
  '#a21caf',
  '#be185d',
] as const;

/**
 * The first half of a made-up name.
 */
const ADJECTIVES = [
  'Brave',
  'Bright',
  'Calm',
  'Clever',
  'Cosy',
  'Curious',
  'Daring',
  'Eager',
  'Gentle',
  'Happy',
  'Jolly',
  'Kind',
  'Lively',
  'Lucky',
  'Merry',
  'Nimble',
  'Patient',
  'Plucky',
  'Quick',
  'Quiet',
  'Sunny',
  'Swift',
  'Witty',
  'Zesty',
] as const;

/**
 * The second half of a made-up name.
 */
const ANIMALS = [
  'Badger',
  'Beaver',
  'Crane',
  'Dolphin',
  'Falcon',
  'Ferret',
  'Fox',
  'Gecko',
  'Hare',
  'Hedgehog',
  'Heron',
  'Koala',
  'Lynx',
  'Marmot',
  'Moose',
  'Otter',
  'Owl',
  'Panda',
  'Puffin',
  'Robin',
  'Seal',
  'Tiger',
  'Walrus',
  'Wombat',
] as const;

/**
 * Who this browser is to the others on a board.
 */
export interface Identity {
  /**
   * Shown by its avatar and cursor.
   */
  name: string;
  /**
   * One of `IDENTITY_COLORS`.
   */
  color: string;
}

/**
 * What of `localStorage` is used, so tests can stand in for it.
 */
export type IdentityStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * @param items - to pick from
 * @param random - in [0, 1)
 * @returns one of them
 */
function pick<T>(items: readonly T[], random: () => number): T {
  return items[Math.floor(random() * items.length)] ?? (items[0] as T);
}

/**
 * Also for values from outside the app, such as storage.
 *
 * @param value - anything
 * @returns whether it's a name the API takes:  trimmed, not empty, no longer
 *          than `MAX_NAME_LENGTH`, with no control characters
 */
export function isName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    [...value].length <= MAX_NAME_LENGTH &&
    !/\p{Cc}/u.test(value)
  );
}

/**
 * @param value - anything
 * @returns whether it's an identity, with one of `IDENTITY_COLORS`
 */
export function isIdentity(value: unknown): value is Identity {
  if (typeof value !== 'object' || value === null) return false;
  const { name, color } = value as { name?: unknown; color?: unknown };
  return (
    isName(name) &&
    IDENTITY_COLORS.some((identityColor) => identityColor === color)
  );
}

/**
 * @param random - in [0, 1)
 * @returns a friendly made-up identity, such as a blue Brave Otter
 */
export function randomIdentity(random: () => number = Math.random): Identity {
  return {
    name: `${pick(ADJECTIVES, random)} ${pick(ANIMALS, random)}`,
    color: pick(IDENTITY_COLORS, random),
  };
}

/**
 * Reads the identity kept in storage, or makes one up and keeps it, so it
 * survives reloads.  Storage that's unavailable, or holds anything else,
 * is no error:  the identity then lasts as long as the tab.
 *
 * @param storage - where it's kept
 * @param random - in [0, 1), for making one up
 * @returns this browser's identity
 */
export function loadIdentity(
  storage?: IdentityStorage,
  random: () => number = Math.random,
): Identity {
  try {
    storage ??= window.localStorage;
  } catch {
    // Access to it can throw, as when cookies are blocked.
    return randomIdentity(random);
  }
  try {
    const stored: unknown = JSON.parse(storage.getItem(IDENTITY_KEY) ?? '');
    if (isIdentity(stored)) return { name: stored.name, color: stored.color };
  } catch {
    // Unreadable, or not JSON:  made up afresh.
  }
  const identity = randomIdentity(random);
  try {
    storage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  } catch {
    // Full or unavailable:  it lasts as long as the tab.
  }
  return identity;
}

/**
 * @param name - a name
 * @returns its initials:  the first letters of its first two words
 */
export function initialsOf(name: string): string {
  // `[first]` takes a whole code point, even outside the BMP.
  return name
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map(([first]) => first)
    .join('')
    .toLocaleUpperCase();
}
