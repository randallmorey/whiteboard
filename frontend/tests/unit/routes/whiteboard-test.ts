import { module, test } from 'qunit';
import { setupTest } from 'whiteboard-frontend/tests/helpers';
import { setupApi } from 'whiteboard-frontend/tests/helpers/api';
import { setupChanges } from 'whiteboard-frontend/tests/helpers/changes';
import type Transition from '@ember/routing/transition';
import type WhiteboardRoute from 'whiteboard-frontend/routes/whiteboard';

const BOARD = { id: '0b0f7c9e-6f1a-4c55-9a39-1f2d4c3b7a10', slug: 'b' };

module('Unit | Route | whiteboard', function (hooks) {
  setupTest(hooks);
  const stub = setupApi(hooks);
  const changes = setupChanges(hooks);

  hooks.beforeEach(function () {
    stub().respond(({ call }) =>
      call === 'GET /api/whiteboards/b'
        ? { status: 200, json: BOARD }
        : { status: 200, json: [] },
    );
  });

  for (const isAborted of [false, true]) {
    test(`a board loaded for a transition ${isAborted ? 'since aborted closes its changes' : 'keeps its changes open'}`, async function (assert) {
      const route = this.owner.lookup('route:whiteboard') as WhiteboardRoute;
      const model = await route.model({ slug: 'b' }, {
        isAborted,
      } as Transition);

      assert.propContains(model, { whiteboard: BOARD, paths: [] });
      assert.strictEqual(changes().socket.isClosed, isAborted);
    });
  }
});
