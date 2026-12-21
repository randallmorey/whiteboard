import { module, test } from 'qunit';
import { replaceProperty } from 'whiteboard-frontend/tests/helpers';
import {
  IDENTITY_COLORS,
  IDENTITY_KEY,
  initialsOf,
  isIdentity,
  loadIdentity,
  randomIdentity,
  type IdentityStorage,
} from 'whiteboard-frontend/utils/identity';

/**
 * A stand-in for `localStorage`.
 */
class FakeStorage implements IdentityStorage {
  /**
   * What it holds.
   */
  items = new Map<string, string>();

  /**
   * @param key - an item's
   * @returns its value, if it's there
   */
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  /**
   * @param key - an item's
   * @param value - its value
   */
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

/**
 * @param values - in [0, 1), repeated
 * @returns a stand-in for `Math.random` that gives them in turn
 */
function sequence(...values: number[]): () => number {
  let index = 0;
  return () => values[index++ % values.length] ?? 0;
}

module('Unit | Utility | identity', function () {
  test('it makes up a friendly name and a color', function (assert) {
    assert.deepEqual(randomIdentity(sequence(0)), {
      name: 'Brave Badger',
      color: IDENTITY_COLORS[0],
    });
    assert.deepEqual(randomIdentity(sequence(0.999)), {
      name: 'Zesty Wombat',
      color: '#be185d',
    });
    for (let i = 0; i < 50; i++) {
      assert.true(isIdentity(randomIdentity()), 'always one it would keep');
    }
  });

  test('it keeps what it makes up, and reads it back', function (assert) {
    const storage = new FakeStorage();
    const made = loadIdentity(storage, sequence(0.5));

    assert.deepEqual(JSON.parse(storage.getItem(IDENTITY_KEY) ?? ''), made);
    assert.deepEqual(loadIdentity(storage, sequence(0)), made, 'not again');
  });

  test('it makes one up afresh for anything else kept', function (assert) {
    for (const kept of [
      'nope',
      'null',
      '[]',
      '{"name":"Ann"}',
      '{"name":"Ann","color":"red"}',
      '{"name":"Ann","color":"#123456"}',
      '{"name":" Ann","color":"#b91c1c"}',
      '{"name":"","color":"#b91c1c"}',
      `{"name":"${'a'.repeat(41)}","color":"#b91c1c"}`,
      '{"name":"A\\u0000nn","color":"#b91c1c"}',
    ]) {
      const storage = new FakeStorage();
      storage.setItem(IDENTITY_KEY, kept);

      const identity = loadIdentity(storage, sequence(0));
      assert.deepEqual(
        identity,
        { name: 'Brave Badger', color: IDENTITY_COLORS[0] },
        kept,
      );
      assert.deepEqual(
        JSON.parse(storage.getItem(IDENTITY_KEY) ?? ''),
        identity,
        'and keeps it',
      );
    }
    const storage = new FakeStorage();
    storage.setItem(IDENTITY_KEY, '{"name":"Ann Lee","color":"#b91c1c"}');
    assert.deepEqual(loadIdentity(storage), {
      name: 'Ann Lee',
      color: '#b91c1c',
    });
  });

  test('storage that fails is no error', function (assert) {
    const broken: IdentityStorage = {
      /**
       * Fails.
       */
      getItem: () => {
        throw new Error('Blocked');
      },
      /**
       * Fails.
       */
      setItem: () => {
        throw new Error('Full');
      },
    };

    assert.deepEqual(loadIdentity(broken, sequence(0)), {
      name: 'Brave Badger',
      color: IDENTITY_COLORS[0],
    });
  });

  test('local storage that cannot be reached is no error', function (assert) {
    const restore = replaceProperty(window, 'localStorage', {
      /**
       * Fails, as with cookies blocked.
       */
      get: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
    try {
      assert.deepEqual(loadIdentity(undefined, sequence(0)), {
        name: 'Brave Badger',
        color: IDENTITY_COLORS[0],
      });
    } finally {
      restore();
    }
  });

  test('a random number past the end of its range picks the first', function (assert) {
    assert.deepEqual(randomIdentity(sequence(1)), randomIdentity(sequence(0)));
  });

  test('initials are the first letters of the first two words', function (assert) {
    assert.strictEqual(initialsOf('Brave Otter'), 'BO');
    assert.strictEqual(initialsOf('ann'), 'A');
    assert.strictEqual(initialsOf('Ann  Lee Smith'), 'AL');
    assert.strictEqual(initialsOf('élan vital'), 'ÉV');
    assert.strictEqual(initialsOf(' 𝒜da  '), '𝒜');
  });
});
