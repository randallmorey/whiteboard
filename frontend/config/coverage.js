'use strict';

// Configures ember-cli-code-coverage, which instruments the app when
// `COVERAGE=true` (as `npm test` sets it) and writes the report to
// `coverage/`.  `scripts/check-coverage.mjs` then requires 100%.
module.exports = {
  excludes: ['tests/**/*'],
  // The text table lists only the files short of 100%, then the totals.
  reporters: ['html', 'lcov', ['text', { skipFull: true }], 'text-summary'],
  /**
   * Keeps each file's path as the source map gives it.  Under Vite, that is
   * already the file's real path.  The addon's own remapping, written for
   * older builds, would move `app/app.ts` to `app/app/app.ts`, and then leave
   * the file out as missing.
   *
   * @param {string} root - the project's root
   * @param {string} relativePath - the path, relative to the root
   * @param {string} filepath - the path from the source map
   * @returns {string} the path to report the file under
   */
  modifyAssetLocation: (root, relativePath, filepath) => filepath,
};
