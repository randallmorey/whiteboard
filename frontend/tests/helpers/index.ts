import {
  setupApplicationTest as upstreamSetupApplicationTest,
  setupRenderingTest as upstreamSetupRenderingTest,
  setupTest as upstreamSetupTest,
  type SetupTestOptions,
} from 'ember-qunit';
import { TOOLBAR_KEY } from 'whiteboard-frontend/components/whiteboard-editor/utils/toolbar-choices';
import { VIEW_KEY_PREFIX } from 'whiteboard-frontend/components/whiteboard-editor/utils/view-settings';
import { setupChanges } from 'whiteboard-frontend/tests/helpers/changes';

// This file exists to provide wrappers around ember-qunit's
// test setup functions. This way, you can easily extend the setup that is
// needed per test type.

/**
 * Forgets every whiteboard's view, which the editor keeps in storage.
 */
function forgetViews() {
  for (const key of Object.keys(window.localStorage)) {
    if (key.startsWith(VIEW_KEY_PREFIX)) window.localStorage.removeItem(key);
  }
}

/**
 * Forgets the toolbar's choices and the whiteboards' views, which the editor
 * keeps in storage, so each test starts with the defaults, and leaves
 * none behind.
 *
 * @param hooks - the QUnit module's hooks
 */
function setupEditorStorage(hooks: NestedHooks) {
  /**
   * Forgets them.
   */
  const forget = () => {
    window.localStorage.removeItem(TOOLBAR_KEY);
    forgetViews();
  };
  hooks.beforeEach(forget);
  hooks.afterEach(forget);
}

/**
 * Wraps ember-qunit's `setupApplicationTest` with this app's
 * application test setup.
 *
 * @param hooks - the QUnit module's hooks
 * @param options - options to pass through to ember-qunit
 */
function setupApplicationTest(hooks: NestedHooks, options?: SetupTestOptions) {
  upstreamSetupApplicationTest(hooks, options);

  // Every whiteboard connects to its live changes, which no test has
  // a server for.
  setupChanges(hooks);

  setupEditorStorage(hooks);

  // Additional setup for application tests can be done here.
  //
  // For example, if you need an authenticated session for each
  // application test, you could do:
  //
  // hooks.beforeEach(async function () {
  //   await authenticateSession(); // ember-simple-auth
  // });
  //
  // This is also a good place to call test setup functions coming
  // from other addons:
  //
  // setupIntl(hooks, 'en-us'); // ember-intl
  // setupMirage(hooks); // ember-cli-mirage
}

/**
 * Wraps ember-qunit's `setupRenderingTest` with this app's
 * rendering test setup.
 *
 * @param hooks - the QUnit module's hooks
 * @param options - options to pass through to ember-qunit
 */
function setupRenderingTest(hooks: NestedHooks, options?: SetupTestOptions) {
  upstreamSetupRenderingTest(hooks, options);

  setupEditorStorage(hooks);

  // Additional setup for rendering tests can be done here.
}

/**
 * Wraps ember-qunit's `setupTest` with this app's unit test setup.
 *
 * @param hooks - the QUnit module's hooks
 * @param options - options to pass through to ember-qunit
 */
function setupTest(hooks: NestedHooks, options?: SetupTestOptions) {
  upstreamSetupTest(hooks, options);

  // Additional setup for unit tests can be done here.
}

/**
 * For lookups a test relies on, so a missing one fails with a clear message,
 * e.g. `present(find(CANVAS), 'the canvas')`.
 *
 * @param value - what was looked up
 * @param description - what it is
 * @returns it, unless it's `null` or `undefined`, when it throws
 */
function present<T>(value: T | null | undefined, description: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${description} to be present`);
  }
  return value;
}

/**
 * Stands in for a property of a browser object, such as `window.localStorage`,
 * until the returned function puts it back, e.g. in a `finally`.
 *
 * @param object - whose property
 * @param key - which
 * @param descriptor - what to stand in for it:  a `value` or a `get`
 * @returns puts back what was there, the object's own or its prototype's
 */
function replaceProperty(
  object: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor,
): () => void {
  const own = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, {
    configurable: true,
    ...('value' in descriptor && { writable: true }),
    ...descriptor,
  });
  return () => {
    if (own) Object.defineProperty(object, key, own);
    else Reflect.deleteProperty(object, key);
  };
}

export {
  forgetViews,
  present,
  replaceProperty,
  setupApplicationTest,
  setupRenderingTest,
  setupTest,
};
