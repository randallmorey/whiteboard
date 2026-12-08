import { module, test } from 'qunit';
import { setupTest } from 'whiteboard-frontend/tests/helpers';
import { setupApi, UUID } from 'whiteboard-frontend/tests/helpers/api';
import { statusOf } from 'whiteboard-frontend/services/api';
import { CLIENT_ID } from 'whiteboard-frontend/utils/client-id';
import type ApiService from 'whiteboard-frontend/services/api';

const PATH = {
  id: '5f0c7a52-3d0f-4f0e-8a67-0a3c1c8f2b11',
  whiteboardId: '0b0f7c9e-6f1a-4c55-9a39-1f2d4c3b7a10',
  strokeColor: 'text-foreground',
  strokeWidth: 4,
  d: 'M0 0L1 1',
} as const;

const JSON_TYPE = 'application/json';

module('Unit | Service | api', function (hooks) {
  setupTest(hooks);
  const stub = setupApi(hooks);
  let api: ApiService;

  hooks.beforeEach(function () {
    api = this.owner.lookup('service:api') as ApiService;
  });

  test('each method sends its request', async function (assert) {
    stub().respond(({ call }) =>
      call.startsWith('DELETE')
        ? { status: 204 }
        : { status: 200, json: { slug: 'a b' } },
    );

    const created = await api.createWhiteboard();
    await api.findWhiteboard('a/b ?');
    await api.listPaths('a/b ?');
    await api.findPath(PATH.id);
    await api.createPath(PATH);
    await api.updatePath(PATH.id, { d: 'M1 1L2 2' });
    await api.deletePath(PATH.id);

    assert.deepEqual(created, { slug: 'a b' } as unknown as typeof created);
    assert.deepEqual(stub().requests, [
      { call: 'POST /api/whiteboards', body: {}, contentType: JSON_TYPE },
      { call: 'GET /api/whiteboards/a%2Fb%20%3F', contentType: null },
      { call: 'GET /api/whiteboards/a%2Fb%20%3F/paths', contentType: null },
      { call: `GET /api/paths/${PATH.id}`, contentType: null },
      {
        call: 'POST /api/paths',
        body: PATH,
        contentType: JSON_TYPE,
        clientId: CLIENT_ID,
      },
      {
        call: `PATCH /api/paths/${PATH.id}`,
        body: { d: 'M1 1L2 2' },
        contentType: JSON_TYPE,
        clientId: CLIENT_ID,
      },
      {
        call: `DELETE /api/paths/${PATH.id}`,
        contentType: null,
        clientId: CLIENT_ID,
      },
    ]);
  });

  test('path writes say which tab sent them, with an ID it made up', function (assert) {
    assert.true(UUID.test(CLIENT_ID), CLIENT_ID);
  });

  test('a path is read as stored, and a missing one is a 404', async function (assert) {
    stub().respond(({ call }) =>
      call === `GET /api/paths/${PATH.id}`
        ? { status: 200, json: PATH }
        : { status: 404, json: { error: { code: 'not_found' } } },
    );

    assert.deepEqual(await api.findPath(PATH.id), PATH);
    await assert.rejects(
      api.findPath('a/b'),
      (error: unknown) => statusOf(error) === 404,
    );
    assert.strictEqual(stub().calls.at(-1), 'GET /api/paths/a%2Fb');
  });

  test('a failure has its status, whatever its body', async function (assert) {
    stub().respond(() => ({ status: 422, json: { error: { code: 'x' } } }));
    await assert.rejects(
      api.deletePath(PATH.id),
      (error: unknown) => statusOf(error) === 422,
    );

    stub().respond(() => ({ status: 502, text: '<h1>Bad gateway</h1>' }));
    await assert.rejects(
      api.deletePath(PATH.id),
      (error: unknown) => statusOf(error) === 502,
    );

    stub().respond(() => 'offline');
    await assert.rejects(
      api.deletePath(PATH.id),
      (error: unknown) => statusOf(error) === 0,
    );
  });

  test('anything else has no status', function (assert) {
    assert.strictEqual(statusOf(new Error('no status')), 0);
    assert.strictEqual(statusOf(undefined), 0);
  });
});
