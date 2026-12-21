import '@warp-drive/ember/install';
import Application from 'whiteboard-frontend/app';
import config from 'whiteboard-frontend/config/environment';
import * as QUnit from 'qunit';
import { setApplication } from '@ember/test-helpers';
import { setup } from 'qunit-dom';
import { sendCoverage } from 'ember-cli-code-coverage/test-support';
import { start as qunitStart, setupEmberOnerrorValidation } from 'ember-qunit';

declare global {
  /**
   * The global that testem's client script adds to the test page.
   */
  interface Window {
    Testem?: {
      afterTests(
        cb: (config: unknown, data: unknown, callback: () => void) => void,
      ): void;
    };
  }
}

/**
 * Sets up the test environment and starts QUnit.
 */
export function start() {
  setApplication(Application.create(config.APP));

  setup(QUnit.assert);
  setupEmberOnerrorValidation();

  // Under testem, report coverage from an `afterTests` hook: testem waits for
  // it before shutting down, whereas a `QUnit.done` POST races the shutdown
  // and the report is never written.
  if (window.Testem) {
    window.Testem.afterTests((_config, _data, callback) => {
      void sendCoverage(callback);
    });
  } else {
    QUnit.done(() => sendCoverage());
  }

  qunitStart();
}
