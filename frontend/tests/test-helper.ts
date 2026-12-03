import '@warp-drive/ember/install';
import Application from 'whiteboard-frontend/app';
import config from 'whiteboard-frontend/config/environment';
import * as QUnit from 'qunit';
import { setApplication } from '@ember/test-helpers';
import { setup } from 'qunit-dom';
import { start as qunitStart, setupEmberOnerrorValidation } from 'ember-qunit';

/**
 * Sets up the test environment and starts QUnit.
 */
export function start() {
  setApplication(Application.create(config.APP));

  setup(QUnit.assert);
  setupEmberOnerrorValidation();

  qunitStart();
}
