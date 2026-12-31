import { module, test } from 'qunit';
import {
  click,
  currentURL,
  find,
  findAll,
  getContext,
  select,
  settled,
  triggerKeyEvent,
  visit,
  triggerEvent,
  waitFor,
  waitUntil,
  type TestContext,
} from '@ember/test-helpers';
import {
  present,
  setupApplicationTest,
} from 'whiteboard-frontend/tests/helpers';
import {
  D,
  Deferred,
  NOT_FOUND,
  UUID,
  setupApi,
  type ApiAnswer,
  type ApiRequest,
} from 'whiteboard-frontend/tests/helpers/api';
import {
  circle,
  drag,
  dragNow,
  hover,
  lShape,
  polyline,
  press,
  separateHead,
  SHIFT,
  wheel,
  withHead,
} from 'whiteboard-frontend/tests/helpers/drawing';
import {
  ALICE,
  BOB,
  TEST_IDENTITY,
  testChanges,
} from 'whiteboard-frontend/tests/helpers/changes';
import { GONE, OPEN_TIMEOUT } from 'whiteboard-frontend/services/changes';
import { RETRY_DELAYS } from 'whiteboard-frontend/services/path-queue';
import {
  SEND_INTERVAL,
  SWEEP_INTERVAL,
  type ClientMessage,
} from 'whiteboard-frontend/utils/presence';
import { CLIENT_ID } from 'whiteboard-frontend/utils/client-id';
import { VIEW_KEY_PREFIX } from 'whiteboard-frontend/components/whiteboard-editor/utils/view-settings';
import { IS_APPLE } from 'whiteboard-frontend/components/whiteboard-editor/utils/shortcuts';
import type { StoredPath } from 'whiteboard-frontend/services/api';
import type PathQueueService from 'whiteboard-frontend/services/path-queue';

const BOARD = {
  id: '0b0f7c9e-6f1a-4c55-9a39-1f2d4c3b7a10',
  slug: 'team-planning',
};

const STORED: StoredPath[] = [
  {
    id: '5f0c7a52-3d0f-4f0e-8a67-0a3c1c8f2b11',
    whiteboardId: BOARD.id,
    strokeColor: 'text-foreground',
    strokeWidth: 4,
    d: 'M100 100L300 100',
  },
  {
    id: 'a3f1de7c-92bd-4e0b-8a8e-5f3fb6f0c9d2',
    whiteboardId: BOARD.id,
    strokeColor: 'text-primary-500',
    strokeWidth: 8,
    d: 'M100 300L300 300',
  },
];

// A line 360 units long, ending at (660, 400), heading right:  an arrow's
// tail, clear of the stored paths.
const TAIL = polyline([
  [300, 400],
  [660, 400],
]);

const LIST = `GET /api/whiteboards/${BOARD.slug}/paths`;
const READ = `GET /api/whiteboards/${BOARD.slug}`;
const REJECTED: ApiAnswer = {
  status: 422,
  json: { error: { code: 'validation_failed', message: 'No.', fields: {} } },
};

/**
 * @returns the drawn paths
 */
function paths(): SVGPathElement[] {
  return findAll('svg[data-drawing] path') as unknown as SVGPathElement[];
}

/**
 * @param index - which one, from the bottom
 * @returns a drawn path
 */
function path(index: number): SVGPathElement {
  return present(paths()[index], `path ${index}`);
}

/**
 * @returns the drawn paths' data
 */
function drawn(): (string | null)[] {
  return paths().map((element) => element.getAttribute('d'));
}

/**
 * Answers for a whiteboard with the stored paths, as the API does.
 *
 * @param request - the request
 * @returns the answer
 */
function answer(request: ApiRequest): ApiAnswer {
  const { call } = request;
  if (call === 'POST /api/whiteboards') return { status: 201, json: BOARD };
  if (call === READ) return { status: 200, json: BOARD };
  if (call === LIST) return { status: 200, json: STORED };
  if (call === 'POST /api/paths') return { status: 201, json: {} };
  if (call.startsWith('PATCH /api/paths/')) return { status: 200, json: {} };
  if (call.startsWith('DELETE /api/paths/')) return { status: 204 };
  return NOT_FOUND;
}

/**
 * The URLs the router pushes onto, and replaces in, the history,
 * through the test build's `none` location.  It has no `replaceURL`,
 * so the router would push replacements too; this gives it one,
 * as `HistoryLocation` has.
 *
 * @returns the URLs, as they come
 */
function spyOnHistory(): { pushed: string[]; replaced: string[] } {
  const { owner } = getContext() as TestContext;
  const location = owner.lookup('location:none') as {
    setURL: (url: string) => void;
    replaceURL?: (url: string) => void;
  };
  const pushed: string[] = [];
  const replaced: string[] = [];
  const setURL = location.setURL.bind(location);
  /**
   * @param url - pushed
   */
  location.setURL = (url) => {
    pushed.push(url);
    setURL(url);
  };
  /**
   * @param url - put in place of the current one
   */
  location.replaceURL = (url) => {
    replaced.push(url);
    setURL(url);
  };
  return { pushed, replaced };
}

/**
 * Waits a little, for what must not happen.
 *
 * @returns when it's over
 */
function aMoment(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 30));
}

module('Acceptance | whiteboard', function (hooks) {
  setupApplicationTest(hooks);
  const stub = setupApi(hooks);

  hooks.beforeEach(function () {
    stub().respond(answer);
  });

  /**
   * @returns the requests that change paths, as they were sent
   */
  function writes(): [string, unknown?][] {
    return stub()
      .requests.filter(({ call }) => call.includes('/api/paths'))
      .map(({ call, body }) => (body === undefined ? [call] : [call, body]));
  }

  module('routes', function () {
    test('/ creates one whiteboard and replaces the URL with its own', async function (assert) {
      const { pushed, replaced } = spyOnHistory();

      await visit('/');

      assert.strictEqual(currentURL(), '/team-planning');
      assert.deepEqual(stub().requests[0], {
        call: 'POST /api/whiteboards',
        body: {},
        contentType: 'application/json',
      });
      assert.deepEqual(stub().calls, ['POST /api/whiteboards', READ, LIST]);
      assert.false(pushed.includes('/team-planning'), pushed.join());
      assert.deepEqual(replaced, ['/team-planning']);
      assert.dom('[aria-label="Drawing canvas"]').exists();
    });

    test('/:slug draws the stored paths, bottom to top, creating nothing', async function (assert) {
      await visit('/team-planning');

      assert.deepEqual(stub().calls, [READ, LIST]);
      assert.deepEqual(
        paths().map((element) => [
          element.getAttribute('d'),
          element.getAttribute('class'),
          element.getAttribute('stroke'),
          element.getAttribute('stroke-width'),
          element.getAttribute('fill'),
          element.getAttribute('stroke-linecap'),
          element.getAttribute('stroke-linejoin'),
          element.getAttribute('transform'),
        ]),
        STORED.map(({ d, strokeColor, strokeWidth }) => [
          d,
          strokeColor,
          'currentColor',
          String(strokeWidth),
          'none',
          'round',
          'round',
          null,
        ]),
      );
      assert.dom('[role="status"]').hasText('');
      assert.true(document.title.startsWith('team-planning'), document.title);
    });

    test('the board and its paths load at the same time', async function (assert) {
      const slow = new Deferred<ApiAnswer>();
      stub().respond((request) =>
        request.call === READ ? slow.promise : answer(request),
      );
      const visited = visit('/team-planning');
      await waitUntil(() => stub().calls.includes(LIST));

      assert.strictEqual(stub().inFlight, 1, 'the board is still being read');
      slow.resolve({ status: 200, json: BOARD });
      await visited;
      assert.strictEqual(paths().length, 2);
    });

    test('the paths are listed once the board’s changes are connected', async function (assert) {
      testChanges().autoOpen = false;
      const visited = visit('/team-planning');
      await waitUntil(() => stub().calls.includes(READ));
      await aMoment();
      assert.deepEqual(stub().calls, [READ], 'not before');
      assert.true(
        testChanges().socket.url.endsWith(
          `/api/whiteboards/${BOARD.slug}/changes?clientId=${CLIENT_ID}`,
        ),
      );

      testChanges().socket.open();
      await visited;
      assert.deepEqual(stub().calls, [READ, LIST], 'listed once');
      assert.strictEqual(paths().length, 2);
    });

    test('the paths are listed anyway if the changes do not connect in time, and again once they do', async function (assert) {
      testChanges().autoOpen = false;
      const visited = visit('/team-planning');
      await waitUntil(() => stub().calls.includes(READ));

      testChanges().fire(OPEN_TIMEOUT);
      await visited;
      assert.deepEqual(stub().calls, [READ, LIST]);
      assert.strictEqual(paths().length, 2);

      testChanges().socket.open();
      await settled();
      assert.deepEqual(stub().calls, [READ, LIST, LIST]);
    });

    test('a slug is encoded in URLs', async function (assert) {
      await visit('/a%2Fb%3F');

      assert.deepEqual(stub().calls, [
        'GET /api/whiteboards/a%2Fb%3F',
        'GET /api/whiteboards/a%2Fb%3F/paths',
      ]);
    });

    test('an unknown slug shows a page with a link to a new whiteboard, creating nothing', async function (assert) {
      await visit('/unknown');
      assert.true(testChanges().socket.isClosed, 'its changes are closed');

      assert.strictEqual(currentURL(), '/unknown');
      assert.dom('h1').hasText('This whiteboard doesn’t exist');
      assert.dom('[aria-label="Drawing canvas"]').doesNotExist();
      assert.false(stub().calls.some((call) => call.startsWith('POST')));

      await click('main a');
      assert.strictEqual(currentURL(), '/team-planning');
      assert.dom('[aria-label="Drawing canvas"]').exists();
    });

    for (const failed of [READ, LIST]) {
      test(`a failed ${failed} shows an error, and can be tried again`, async function (assert) {
        stub().respond((request) =>
          request.call === failed ? { status: 500 } : answer(request),
        );
        await visit('/team-planning');

        assert
          .dom('[role="alert"]')
          .hasText('The whiteboard couldn’t be loaded.');
        assert.deepEqual(stub().calls, [READ, LIST], 'it is not retried');

        await click('main button');
        assert.dom('[role="alert"]').exists('it failed again');

        stub().respond(answer);
        await click('main button');
        assert.dom('[role="alert"]').doesNotExist();
        assert.strictEqual(paths().length, 2);
        assert.strictEqual(currentURL(), '/team-planning');
      });
    }

    test('a failed create shows an error, and can be tried again', async function (assert) {
      stub().respond(() => 'offline');
      await visit('/');

      assert.strictEqual(currentURL(), '/');
      assert
        .dom('[role="alert"]')
        .hasText('A new whiteboard couldn’t be created.');
      assert.strictEqual(stub().calls.length, 1, 'it is not retried');

      stub().respond(answer);
      const { pushed, replaced } = spyOnHistory();
      await click('main button');
      assert.strictEqual(currentURL(), '/team-planning');
      assert.deepEqual(pushed, [], 'Back creates no other whiteboard');
      assert.deepEqual(replaced, ['/team-planning']);
      assert.strictEqual(paths().length, 2);
    });

    test('another whiteboard gets a page of its own', async function (assert) {
      await visit('/team-planning');
      stub().respond(({ call }) =>
        call === 'GET /api/whiteboards/other'
          ? { status: 200, json: { id: 'other-id', slug: 'other' } }
          : call === 'GET /api/whiteboards/other/paths'
            ? { status: 200, json: [] }
            : { status: 201, json: {} },
      );
      await visit('/other');
      assert.strictEqual(paths().length, 0);

      await drag([10, 10]);
      assert.strictEqual(
        (stub().requests.at(-1)?.body as StoredPath).whiteboardId,
        'other-id',
      );
    });

    test('each whiteboard opens on the view it was left on', async function (assert) {
      /**
       * @returns the area shown
       */
      const view = () => find('svg[data-drawing]')?.getAttribute('viewBox');
      stub().respond((request) =>
        request.call === 'GET /api/whiteboards/other'
          ? { status: 200, json: { id: 'other-id', slug: 'other' } }
          : request.call === 'GET /api/whiteboards/other/paths'
            ? { status: 200, json: [] }
            : answer(request),
      );
      await visit('/team-planning');
      assert.strictEqual(view(), '0 0 1600 900');
      await click('[aria-label="Pan"]');
      await drag([600, 350], [800, 450]);
      await wheel([400, 300], { deltaY: -100 });
      const left = present(view(), 'the view');
      const [x, , width] = left.split(' ').map(Number);
      assert.notStrictEqual(x, 0, 'panned');
      assert.true((width ?? 0) < 1600, 'zoomed in');
      assert.notStrictEqual(
        window.localStorage.getItem(`${VIEW_KEY_PREFIX}team-planning`),
        null,
        'kept by its slug',
      );

      await visit('/other');
      assert.strictEqual(view(), '0 0 1600 900', 'another has its own');
      await wheel([400, 300], { deltaY: 100 });
      const otherLeft = view();
      assert.notStrictEqual(otherLeft, '0 0 1600 900', 'zoomed out');

      await visit('/team-planning');
      const reopened = present(view(), 'the view').split(' ').map(Number);
      left.split(' ').forEach((value, index) => {
        // The zoom is kept, not the size, so it may be a float error off.
        assert.true(
          Math.abs((reopened[index] ?? NaN) - Number(value)) < 1e-6,
          `${reopened[index]} is ${value}`,
        );
      });
    });
  });

  module('saving', function () {
    test('a stroke is sent once, when it ends, smoothed, with the chosen style', async function (assert) {
      await visit('/team-planning');
      await select('[aria-label="Color"]', 'text-success-500');
      await select('[aria-label="Size"]', '16');
      const [first, ...rest] = lShape();
      const p = await press(present(first, 'a point'));
      for (const [x, y] of rest) await p.move(x, y);
      assert.deepEqual(writes(), [], 'nothing is sent while drawing');
      await p.up();

      assert.strictEqual(writes().length, 1);
      const [call, body] = present(writes()[0], 'the create');
      const { id, d, ...others } = body as StoredPath;
      assert.strictEqual(call, 'POST /api/paths');
      assert.true(UUID.test(id), id);
      assert.true(D.test(d), d);
      assert.strictEqual(d, drawn()[2], 'what is shown is sent');
      assert.true(/^M\S+ \S+L\S+ \S+L\S+ \S+$/.test(d), 'an L of two lines');
      assert.deepEqual(others, {
        whiteboardId: BOARD.id,
        strokeColor: 'text-success-500',
        strokeWidth: 16,
      });
    });

    test('choosing tools, selecting and marquees send nothing', async function (assert) {
      await visit('/team-planning');
      await select('[aria-label="Color"]', 'text-danger-500');
      await select('[aria-label="Size"]', '2');
      await click('[aria-label="Select"]');
      await drag(path(0), [200, 100]);
      await drag(path(1), SHIFT, [200, 300]);
      await drag([0, 0], [700, 400]);
      await drag([700, 700]);
      await click('[aria-label="Marker"]');

      assert.deepEqual(writes(), []);
    });

    test('a selection’s edits send one request per path they change', async function (assert) {
      const [a, b] = STORED.map(({ id }) => `/api/paths/${id}`);
      await visit('/team-planning');
      stub().mostInFlight = 0;
      await click('[aria-label="Select"]');
      await drag([50, 50], [700, 400]);

      await select('[aria-label="Color"]', 'text-primary-500');
      await select('[aria-label="Size"]', '8');
      await drag(path(0), [200, 100], [210, 120], [200, 100]);
      assert.deepEqual(writes(), [
        [`PATCH ${a}`, { strokeColor: 'text-primary-500' }],
        [`PATCH ${a}`, { strokeWidth: 8 }],
      ]);

      await drag(path(0), [200, 100], [210, 120]);
      assert.deepEqual(writes().slice(2), [
        [`PATCH ${a}`, { d: 'M110 120L310 120' }],
        [`PATCH ${b}`, { d: 'M110 320L310 320' }],
      ]);

      await triggerKeyEvent('[role="application"]', 'keydown', 'Delete');
      assert.deepEqual(writes().slice(4), [[`DELETE ${a}`], [`DELETE ${b}`]]);
      assert.strictEqual(stub().mostInFlight, 1, 'one at a time');
    });

    test('undo and redo are saved like any other edit', async function (assert) {
      const [a, b] = STORED.map(({ id }) => `/api/paths/${id}`);
      const first = present(STORED[0], 'the first path');
      const second = present(STORED[1], 'the second path');
      await visit('/team-planning');
      await drag(...lShape());
      const [, created] = present(writes()[0], 'the create') as [
        string,
        StoredPath,
      ];

      await click('[aria-label="Undo"]');
      await click('[aria-label="Redo"]');
      assert.deepEqual(writes().slice(1), [
        [`DELETE /api/paths/${created.id}`],
        ['POST /api/paths', created],
      ]);

      await click('[aria-label="Select"]');
      await drag([50, 50], [700, 400]);
      await triggerKeyEvent('[role="application"]', 'keydown', 'Delete');
      await click('[aria-label="Undo"]');
      assert.deepEqual(writes().slice(3), [
        [`DELETE ${a}`],
        [`DELETE ${b}`],
        [`DELETE /api/paths/${created.id}`],
        ['POST /api/paths', first],
        ['POST /api/paths', second],
        ['POST /api/paths', created],
      ]);
      assert.deepEqual(
        paths().map((element) => element.dataset['id']),
        [first.id, second.id, created.id],
      );
    });

    test('a shape is sent as the shape, and its two undo steps as edits', async function (assert) {
      await visit('/team-planning');
      await drag(...circle(400, 300, 120));
      assert.strictEqual(writes().length, 1, 'one request');
      const [call, created] = present(writes()[0], 'the create') as [
        string,
        StoredPath,
      ];
      const url = `/api/paths/${created.id}`;
      assert.strictEqual(call, 'POST /api/paths');
      assert.true(created.d.endsWith('Z'), `the shape: ${created.d}`);
      assert.strictEqual(created.d, drawn()[2], 'what is shown is sent');

      await click('[aria-label="Undo"]');
      const freehand = drawn()[2] ?? '';
      assert.false(freehand.includes('Z'), `the stroke: ${freehand}`);
      assert.true(D.test(freehand), freehand);
      assert.deepEqual(writes().slice(1), [[`PATCH ${url}`, { d: freehand }]]);

      await click('[aria-label="Undo"]');
      assert.strictEqual(paths().length, 2, 'gone');
      assert.deepEqual(writes().slice(2), [[`DELETE ${url}`]]);

      await click('[aria-label="Redo"]');
      assert.strictEqual(drawn()[2], freehand);
      assert.deepEqual(writes().slice(3), [
        ['POST /api/paths', { ...created, d: freehand }],
      ]);

      await click('[aria-label="Redo"]');
      assert.strictEqual(drawn()[2], created.d);
      assert.deepEqual(writes().slice(4), [[`PATCH ${url}`, { d: created.d }]]);
    });

    test('an arrow is sent as the arrow, and its two undo steps as edits', async function (assert) {
      await visit('/team-planning');
      await drag(...withHead(TAIL, 'retraced', 56));
      assert.strictEqual(writes().length, 1, 'one request');
      const [call, created] = present(writes()[0], 'the create') as [
        string,
        StoredPath,
      ];
      const url = `/api/paths/${created.id}`;
      assert.strictEqual(call, 'POST /api/paths');
      assert.true(D.test(created.d), `the arrow: ${created.d}`);
      assert.strictEqual(created.d.match(/M/g)?.length, 2, 'tail and head');
      assert.strictEqual(created.d, drawn()[2], 'what is shown is sent');

      await click('[aria-label="Undo"]');
      const freehand = drawn()[2] ?? '';
      assert.strictEqual(freehand.match(/M/g)?.length, 1, 'the stroke');
      assert.deepEqual(writes().slice(1), [[`PATCH ${url}`, { d: freehand }]]);

      await click('[aria-label="Undo"]');
      assert.strictEqual(paths().length, 2, 'gone');
      assert.deepEqual(writes().slice(2), [[`DELETE ${url}`]]);

      await click('[aria-label="Redo"]');
      assert.deepEqual(writes().slice(3), [
        ['POST /api/paths', { ...created, d: freehand }],
      ]);

      await click('[aria-label="Redo"]');
      assert.strictEqual(drawn()[2], created.d);
      assert.deepEqual(writes().slice(4), [[`PATCH ${url}`, { d: created.d }]]);
    });

    test('a head joined to the stroke before is sent as that stroke’s change, its own stroke ended cancelled, and its two undo steps as edits', async function (assert) {
      await visit('/team-planning');
      const changes = testChanges();
      const socket = changes.socket;
      await drag(...TAIL);
      const [, tail] = present(writes()[0], 'the create') as [
        string,
        StoredPath,
      ];
      const url = `/api/paths/${tail.id}`;
      socket.sent = [];

      // Drawn as `drag` would, but streamed part way, so others see it.
      const [first, ...rest] = separateHead([664, 404], [1, 0], 56);
      const p = await press(present(first, 'a point'));
      for (const [x, y] of rest.slice(0, 4)) await p.move(x, y);
      changes.fire(SEND_INTERVAL);
      for (const [x, y] of rest.slice(4)) await p.move(x, y);
      await p.up();
      await settled();
      const arrow = drawn()[2] ?? '';
      assert.strictEqual(paths().length, 3, 'no path for the head');
      assert.true(arrow.startsWith(`${tail.d}M`), `the stroke gains a head`);
      assert.deepEqual(writes().slice(1), [[`PATCH ${url}`, { d: arrow }]]);
      const strokes = socket.said.filter(({ type }) => type !== 'cursor');
      const head = (strokes[0] as { pathId: string }).pathId;
      assert.notStrictEqual(head, tail.id);
      assert.deepEqual(strokes.at(-1), {
        type: 'strokeEnd',
        pathId: head,
        cancelled: true,
      });

      await click('[aria-label="Undo"]');
      const freehand = drawn()[3] ?? '';
      const created = { ...tail, id: head, d: freehand };
      assert.deepEqual(writes().slice(2), [
        [`PATCH ${url}`, { d: tail.d }],
        ['POST /api/paths', created],
      ]);

      await click('[aria-label="Undo"]');
      assert.deepEqual(writes().slice(4), [[`DELETE /api/paths/${head}`]]);

      await click('[aria-label="Redo"]');
      assert.deepEqual(writes().slice(5), [['POST /api/paths', created]]);

      await click('[aria-label="Redo"]');
      assert.strictEqual(drawn()[2], arrow);
      assert.deepEqual(writes().slice(6), [
        [`PATCH ${url}`, { d: arrow }],
        [`DELETE /api/paths/${head}`],
      ]);
    });

    test('grouping and ungrouping send each path’s groups, as do their undo and redo, and copies get new groups', async function (assert) {
      const [a, b] = STORED.map(({ id }) => `/api/paths/${id}`);
      const mod = IS_APPLE ? { metaKey: true } : { ctrlKey: true };
      await visit('/team-planning');
      await click('[aria-label="Select"]');
      await drag([50, 50], [700, 400]);

      await triggerKeyEvent(document.body, 'keydown', 'G', mod);
      const [, body] = present(writes()[0], 'the first write');
      const [group] = (body as { groupIds: string[] }).groupIds;
      assert.true(UUID.test(group ?? ''), `${group} is a new ID`);
      assert.deepEqual(writes(), [
        [`PATCH ${a}`, { groupIds: [group] }],
        [`PATCH ${b}`, { groupIds: [group] }],
      ]);

      await triggerKeyEvent(document.body, 'keydown', 'G', {
        ...mod,
        shiftKey: true,
      });
      await click('[aria-label="Undo"]');
      await click('[aria-label="Redo"]');
      await click('[aria-label="Undo"]');
      assert.deepEqual(writes().slice(2), [
        [`PATCH ${a}`, { groupIds: [] }],
        [`PATCH ${b}`, { groupIds: [] }],
        [`PATCH ${a}`, { groupIds: [group] }],
        [`PATCH ${b}`, { groupIds: [group] }],
        [`PATCH ${a}`, { groupIds: [] }],
        [`PATCH ${b}`, { groupIds: [] }],
        [`PATCH ${a}`, { groupIds: [group] }],
        [`PATCH ${b}`, { groupIds: [group] }],
      ]);

      await triggerKeyEvent(document.body, 'keydown', 'D', mod);
      const copies = writes().slice(10);
      assert.deepEqual(
        copies.map(([call]) => call),
        ['POST /api/paths', 'POST /api/paths'],
      );
      const [first, second] = copies.map(
        ([, created]) => (created as StoredPath).groupIds,
      );
      assert.strictEqual(first?.length, 1);
      assert.notDeepEqual(first, [group], 'a new group');
      assert.deepEqual(second, first, 'one group');
    });

    test('a slow create blocks no drawing, and its edits wait for it', async function (assert) {
      const slow = new Deferred<ApiAnswer>();
      let held = true;
      stub().respond((request) =>
        request.call === 'POST /api/paths' && held
          ? slow.promise
          : answer(request),
      );
      await visit('/team-planning');

      dragNow([500, 500], [600, 500]);
      dragNow([500, 600], [600, 600]);
      await aMoment();
      assert.strictEqual(paths().length, 4);
      find('[aria-label="Select"]')?.dispatchEvent(new Event('click'));
      dragNow(path(2), [550, 500], [560, 520]);
      const color = find('[aria-label="Color"]') as HTMLSelectElement;
      color.value = 'text-danger-500';
      color.dispatchEvent(new Event('change'));
      find('[role="application"]')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Delete' }),
      );
      await aMoment();
      assert.strictEqual(paths().length, 3);
      assert.strictEqual(writes().length, 1, 'one in flight');

      held = false;
      slow.resolve({ status: 201, json: {} });
      await settled();

      const id = (writes()[0]?.[1] as StoredPath).id;
      const sent = writes().map(([call]) => call);
      assert.deepEqual(sent, [
        'POST /api/paths',
        'POST /api/paths',
        `PATCH /api/paths/${id}`,
        `PATCH /api/paths/${id}`,
        `DELETE /api/paths/${id}`,
      ]);
      assert.deepEqual(Object.keys(writes()[2]?.[1] as object), ['d']);
      assert.deepEqual(writes()[3]?.[1], { strokeColor: 'text-danger-500' });
    });
  });

  module('failing', function () {
    test('a change that cannot be sent says so, and keeps the drawing, until it can', async function (assert) {
      stub().respond((request) =>
        request.call.startsWith('POST') ? 'offline' : answer(request),
      );
      await visit('/team-planning');
      await drag([500, 500], [600, 500]);
      await drag([500, 600], [600, 600]);

      assert
        .dom('[role="status"]')
        .hasText('Changes aren’t saved yet. Retrying…');
      assert.strictEqual(paths().length, 4, 'editing continues');
      assert.strictEqual(writes().length, 1);

      stub().respond(answer);
      window.dispatchEvent(new Event('online'));
      await settled();

      assert.dom('[role="status"]').hasText('');
      assert.strictEqual(writes().length, 3);
      assert.deepEqual(writes()[1], writes()[0], 'the same one again');
      assert.strictEqual(paths().length, 4);
      assert.strictEqual(stub().calls.filter((c) => c === LIST).length, 1);
    });

    test('a rejected change is dropped and said, and the paths are reloaded', async function (assert) {
      const id = present(STORED[0], 'a path').id;
      const reread = [{ ...STORED[1], d: 'M1 1L2 2' }];
      let reads = 0;
      stub().respond((request) => {
        if (request.call === `PATCH /api/paths/${id}`) return NOT_FOUND;
        if (request.call === LIST && reads++) {
          return { status: 200, json: reread };
        }
        return answer(request);
      });
      await visit('/team-planning');
      await click('[aria-label="Select"]');
      await drag(path(0), [200, 100], [210, 110]);

      assert
        .dom('[role="status"]')
        .includesText('Some changes couldn’t be saved');
      assert.deepEqual(stub().calls, [
        READ,
        LIST,
        `PATCH /api/paths/${id}`,
        LIST,
      ]);
      assert.deepEqual(drawn(), ['M1 1L2 2']);
      assert.dom('[data-selection]').doesNotExist();

      await click('[role="status"] button');
      assert.dom('[role="status"]').hasText('');
    });

    test('a rejection only drops its own path’s changes', async function (assert) {
      const slow = new Deferred<ApiAnswer>();
      stub().respond((request) =>
        request.call === `PATCH /api/paths/${STORED[0]?.id}`
          ? slow.promise
          : answer(request),
      );
      await visit('/team-planning');
      find('[aria-label="Select"]')?.dispatchEvent(new Event('click'));
      dragNow(path(0), [200, 100], [210, 110]);
      dragNow(path(0), [210, 110], [220, 110]);
      dragNow(path(1), [200, 300], [210, 310]);
      slow.resolve(REJECTED);
      await settled();

      assert.deepEqual(
        writes().map(([call]) => call),
        [
          `PATCH /api/paths/${STORED[0]?.id}`,
          `PATCH /api/paths/${STORED[1]?.id}`,
        ],
      );
      assert.strictEqual(stub().calls.at(-1), LIST, 'then they are reloaded');
    });

    test('reloading waits for a drag to end, and for its edit to be saved', async function (assert) {
      const slow = new Deferred<ApiAnswer>();
      let creates = 0;
      stub().respond((request) =>
        request.call === 'POST /api/paths' && creates++ === 0
          ? slow.promise
          : answer(request),
      );
      await visit('/team-planning');
      dragNow([500, 500], [600, 500]);
      const canvas = present(find('svg[data-drawing]'), 'the drawing');
      const event = {
        bubbles: true,
        pointerId: 1,
        clientX: 100,
        clientY: 100,
      };
      canvas.dispatchEvent(new PointerEvent('pointerdown', event));
      slow.resolve(REJECTED);
      await settled();
      assert.strictEqual(stub().calls.filter((c) => c === LIST).length, 1);
      assert.strictEqual(paths().length, 4, 'nothing is redrawn mid-drag');

      canvas.dispatchEvent(new PointerEvent('pointerup', event));
      await settled();
      assert.deepEqual(stub().calls.slice(-2), ['POST /api/paths', LIST]);
      assert.strictEqual(paths().length, 2, 'as the API has them');
    });

    test('paths read while something was edited are read again', async function (assert) {
      const slow = new Deferred<ApiAnswer>();
      let reads = 0;
      let creates = 0;
      stub().respond((request) => {
        if (request.call === LIST && reads++ === 1) return slow.promise;
        if (request.call === 'POST /api/paths' && creates++ === 0) {
          return REJECTED;
        }
        return answer(request);
      });
      await visit('/team-planning');
      dragNow([500, 500], [600, 500]);
      await waitUntil(() => reads === 2);

      // Saved before the read returns, which may not have it.
      dragNow([500, 600], [600, 600]);
      await waitUntil(() => creates === 2);
      await aMoment();
      slow.resolve({ status: 200, json: [] });
      await settled();

      assert.strictEqual(reads, 3);
      assert.strictEqual(paths().length, 2, 'the last read is what shows');
    });

    test('a whiteboard deleted elsewhere shows the not-found page', async function (assert) {
      let gone = false;
      stub().respond((request) => (gone ? NOT_FOUND : answer(request)));
      await visit('/team-planning');
      gone = true;
      await drag([500, 500], [600, 500]);

      assert.dom('h1').hasText('This whiteboard doesn’t exist');
      assert.dom('[aria-label="Drawing canvas"]').doesNotExist();
    });

    test('a failed reload can be tried again', async function (assert) {
      let reads = 0;
      stub().respond((request) => {
        if (request.call === 'POST /api/paths') return REJECTED;
        if (request.call === LIST && reads++ === 1) return { status: 503 };
        return answer(request);
      });
      await visit('/team-planning');
      await drag([500, 500], [600, 500]);

      assert
        .dom('[role="status"]')
        .includesText('The whiteboard couldn’t be reloaded.');
      assert.strictEqual(reads, 2, 'it is not retried');
      assert.strictEqual(paths().length, 3);

      await click('[role="status"] p:last-child button');
      assert.strictEqual(reads, 3);
      assert.strictEqual(paths().length, 2);
      assert
        .dom('[role="status"]')
        .doesNotIncludeText('The whiteboard couldn’t be reloaded.');
    });

    test('leaving a whiteboard loses no edits, and coming back shows them', async function (assert) {
      const router = this.owner.lookup('service:router');
      const queue = this.owner.lookup('service:path-queue') as PathQueueService;
      const slow = new Deferred<ApiAnswer>();
      let stored = STORED;
      stub().respond(async (request) => {
        if (request.call === 'POST /api/paths') {
          await slow.promise;
          stored = [...STORED, request.body as StoredPath];
          return { status: 201, json: {} };
        }
        if (request.call === LIST) return { status: 200, json: stored };
        return answer(request);
      });
      await visit('/team-planning');
      dragNow([500, 500], [600, 500]);

      router.transitionTo('whiteboard', 'unknown');
      await waitFor('h1');
      assert.false(queue.isEmpty);

      router.transitionTo('whiteboard', 'team-planning');
      await waitFor('svg[data-drawing]');
      slow.resolve({ status: 201, json: {} });
      await settled();

      assert.true(queue.isEmpty);
      assert.deepEqual(
        drawn(),
        stored.map(({ d }) => d),
      );
      assert.strictEqual(paths().length, 3);
    });
  });

  module('live changes', function () {
    const ADDED: StoredPath = {
      id: 'c3a1d2e4-5f60-4718-9a2b-3c4d5e6f7081',
      whiteboardId: BOARD.id,
      strokeColor: 'text-success-500',
      strokeWidth: 2,
      d: 'M500 500L600 600',
    };
    const [FIRST, SECOND] = STORED as [StoredPath, StoredPath];

    /**
     * Answers as `answer`, with the stored paths as given.
     *
     * @param stored - every stored path, by ID, bottom to top
     * @returns answers each request
     */
    function storing(
      stored: Map<string, StoredPath>,
    ): (request: ApiRequest) => ApiAnswer {
      return (request) => {
        const { call } = request;
        if (call === LIST) return { status: 200, json: [...stored.values()] };
        if (call.startsWith('GET /api/paths/')) {
          const path = stored.get(call.replace('GET /api/paths/', ''));
          return path ? { status: 200, json: path } : NOT_FOUND;
        }
        return answer(request);
      };
    }

    /**
     * @returns the stored paths, by ID
     */
    function storedPaths(): Map<string, StoredPath> {
      return new Map(STORED.map((path) => [path.id, path]));
    }

    test('a path changed elsewhere is read once, and drawn', async function (assert) {
      const stored = storedPaths();
      stub().respond(storing(stored));
      await visit('/team-planning');

      stored.set(ADDED.id, ADDED);
      stored.set(FIRST.id, { ...FIRST, d: 'M1 1L2 2' });
      testChanges().socket.push({ id: ADDED.id });
      testChanges().socket.push({ id: FIRST.id });
      await settled();

      assert.deepEqual(stub().calls.slice(2), [
        `GET /api/paths/${ADDED.id}`,
        `GET /api/paths/${FIRST.id}`,
      ]);
      assert.deepEqual(drawn(), ['M1 1L2 2', SECOND.d, ADDED.d]);
      assert.dom(path(2)).hasClass('text-success-500');
      assert.dom(path(2)).hasAttribute('stroke-width', '2');
    });

    test('a path deleted elsewhere is removed, with no request', async function (assert) {
      await visit('/team-planning');

      testChanges().socket.push({ id: FIRST.id, deleted: true });
      await settled();

      assert.deepEqual(stub().calls, [READ, LIST]);
      assert.deepEqual(drawn(), [SECOND.d]);
    });

    test('a path changed, then deleted, elsewhere is removed', async function (assert) {
      stub().respond(storing(new Map([[SECOND.id, SECOND]])));
      await visit('/team-planning');

      testChanges().socket.push({ id: FIRST.id });
      await settled();

      assert.deepEqual(drawn(), [SECOND.d], 'a 404 is a delete');
      assert.dom('[role="status"]').hasText('');
    });

    test('own writes say which tab made them, and reads do not', async function (assert) {
      await visit('/team-planning');
      await drag(...lShape());
      await click('[aria-label="Select"]');
      await drag(path(0), [200, 100], [210, 110]);
      await triggerKeyEvent('[role="application"]', 'keydown', 'Delete');

      const { requests } = stub();
      assert.deepEqual(
        requests.map(({ call, clientId }) => [call.split(' ')[0], clientId]),
        [
          ['GET', undefined],
          ['GET', undefined],
          ['POST', CLIENT_ID],
          ['PATCH', CLIENT_ID],
          ['DELETE', CLIENT_ID],
        ],
      );
    });

    test('a change to a path being dragged waits for the drag, and its save', async function (assert) {
      const stored = storedPaths();
      const slow = new Deferred<void>();
      const respond = storing(stored);
      stub().respond(async (request) => {
        if (request.call.startsWith('PATCH')) await slow.promise;
        return respond(request);
      });
      await visit('/team-planning');
      await click('[aria-label="Select"]');

      const p = await press(path(0), [200, 100]);
      await p.move(210, 110);
      stored.set(FIRST.id, { ...FIRST, strokeColor: 'text-danger-500' });
      testChanges().socket.push({ id: FIRST.id });
      await aMoment();
      assert.deepEqual(stub().calls, [READ, LIST], 'held during the drag');

      // Not awaited, as it settles only once the edit is saved.
      const released = p.up();
      await aMoment();
      assert.deepEqual(
        stub().calls.slice(2),
        [`PATCH /api/paths/${FIRST.id}`],
        'and while it is saved',
      );

      // As the API merges them.
      stored.set(FIRST.id, {
        ...FIRST,
        strokeColor: 'text-danger-500',
        d: 'M110 110L310 110',
      });
      slow.resolve();
      await released;
      await settled();
      assert.deepEqual(stub().calls.slice(3), [`GET /api/paths/${FIRST.id}`]);
      assert.dom(path(0)).hasAttribute('d', 'M110 110L310 110');
      assert.dom(path(0)).hasClass('text-danger-500');
    });

    test('a failed read reads the whole board again', async function (assert) {
      let reads = 0;
      stub().respond((request) => {
        if (request.call.startsWith('GET /api/paths/')) return { status: 500 };
        if (request.call === LIST && reads++) {
          return { status: 200, json: [SECOND] };
        }
        return answer(request);
      });
      await visit('/team-planning');
      await drag(...lShape());

      testChanges().socket.push({ id: FIRST.id });
      await settled();

      assert.deepEqual(stub().calls.slice(-2), [
        `GET /api/paths/${FIRST.id}`,
        LIST,
      ]);
      assert.deepEqual(drawn(), [SECOND.d], 'in place');
      assert.dom('[aria-label="Undo"]').isEnabled('keeping the history');
    });

    test('a reconnect lists the paths again, drawn in place, keeping the history and selection', async function (assert) {
      const stored = storedPaths();
      stub().respond((request) => {
        if (request.call === 'POST /api/paths') {
          const created = request.body as StoredPath;
          stored.set(created.id, created);
        }
        return storing(stored)(request);
      });
      await visit('/team-planning');
      await drag(...lShape());
      await click('[aria-label="Select"]');
      await drag(path(1), [200, 300]);
      const [, second, created] = paths();

      // Missed while disconnected.
      stored.delete(FIRST.id);
      stored.set(SECOND.id, { ...SECOND, d: 'M100 350L300 350' });
      stored.set(ADDED.id, ADDED);
      testChanges().socket.drop();
      testChanges().fire();
      await settled();

      assert.strictEqual(testChanges().sockets.length, 2);
      assert.deepEqual(
        stub().calls.filter((call) => call === LIST).length,
        2,
        'listed again',
      );
      assert.deepEqual(paths().slice(0, 2), [second, created], 'in place');
      assert.deepEqual(drawn(), ['M100 350L300 350', drawn()[1], ADDED.d]);
      assert
        .dom('[data-selection] [data-outline]')
        .hasAttribute('d', 'M100 350L300 350');

      await click('[aria-label="Undo"]');
      assert.strictEqual(
        stub().calls.at(-1),
        `DELETE /api/paths/${created?.dataset['id']}`,
      );
    });

    test('a whiteboard deleted elsewhere shows the not-found page, and stops listening', async function (assert) {
      await visit('/team-planning');

      testChanges().socket.drop(GONE);
      await settled();
      window.dispatchEvent(new Event('online'));

      assert.dom('h1').hasText('This whiteboard doesn’t exist');
      assert.dom('[aria-label="Drawing canvas"]').doesNotExist();
      assert.strictEqual(testChanges().sockets.length, 1);
      assert.deepEqual(testChanges().delays, []);
    });

    test('leaving a whiteboard closes its changes', async function (assert) {
      stub().respond((request) =>
        request.call === 'GET /api/whiteboards/other'
          ? { status: 200, json: { id: 'other-id', slug: 'other' } }
          : request.call === 'GET /api/whiteboards/other/paths'
            ? { status: 200, json: [] }
            : answer(request),
      );
      await visit('/team-planning');
      const first = testChanges().socket;

      await visit('/other');
      assert.true(first.isClosed);
      assert.false(testChanges().socket.isClosed);
      assert.true(testChanges().socket.url.includes('/whiteboards/other/'));
    });

    for (const [name, listed] of [
      ['lists them', { status: 200, json: STORED }],
      ['fails', { status: 503 }],
    ] as const) {
      test(`leaving as a reconnect lists the paths again, which then ${name}, is no error`, async function (assert) {
        const slow = new Deferred<ApiAnswer>();
        let lists = 0;
        stub().respond((request) => {
          if (request.call === LIST && lists++ > 0) return slow.promise;
          if (request.call === 'GET /api/whiteboards/other') {
            return { status: 200, json: { id: 'other-id', slug: 'other' } };
          }
          if (request.call === 'GET /api/whiteboards/other/paths') {
            return { status: 200, json: [] };
          }
          return answer(request);
        });
        await visit('/team-planning');
        testChanges().socket.drop();
        testChanges().fire();
        await waitUntil(() => lists === 2);

        // Not `visit`, which would wait for the list.
        this.owner.lookup('service:router').transitionTo('whiteboard', 'other');
        await waitUntil(() => currentURL() === '/other');
        slow.resolve(listed);
        await settled();

        assert.strictEqual(currentURL(), '/other');
        assert.deepEqual(drawn(), []);
        assert
          .dom('[role="status"]')
          .doesNotIncludeText('The whiteboard couldn’t be reloaded.');
      });
    }
  });

  module('others on the board', function () {
    const LIVE: StoredPath = {
      id: '6f9c1b2a-3d4e-4f50-8a61-7b8c9d0e1f23',
      whiteboardId: BOARD.id,
      strokeColor: 'text-danger-500',
      strokeWidth: 8,
      d: 'M500 500C550 520 600 540 650 560',
    };
    const GET_LIVE = `GET /api/paths/${LIVE.id}`;
    const ROSTER = '[role="toolbar"] [role="group"]';
    const PREVIEW = 'svg[data-presence] path[data-preview]';
    const CURSOR = 'svg[data-presence] g[data-cursor]';

    /**
     * @param points - its new points
     * @param from - who's drawing it
     * @returns a `stroke` message, for `LIVE`
     */
    function stroke(
      points: number[],
      from = ALICE.id,
    ): { type: string } & Record<string, unknown> {
      const { id: pathId, strokeColor, strokeWidth } = LIVE;
      return { type: 'stroke', from, pathId, strokeColor, strokeWidth, points };
    }

    /**
     * @returns who the roster shows, by their avatars' titles
     */
    function roster(): (string | null)[] {
      return findAll(`${ROSTER} li[data-person]`).map((person) =>
        person.getAttribute('title'),
      );
    }

    /**
     * Answers as `answer`, and with `LIVE` once it's stored.
     *
     * @param stored - whether it's stored yet
     * @param stored.value - the same
     * @returns answers each request
     */
    function storingLive(stored: {
      value: boolean;
    }): (request: ApiRequest) => ApiAnswer {
      return (request) => {
        if (request.call !== GET_LIVE) return answer(request);
        return stored.value ? { status: 200, json: LIVE } : NOT_FOUND;
      };
    }

    test('it says hello, and shows who’s here, this tab first', async function (assert) {
      await visit('/team-planning');

      assert.deepEqual(testChanges().socket.said, [
        { type: 'hello', ...TEST_IDENTITY },
      ]);
      assert.deepEqual(roster(), ['Test Tab (you)']);
      assert.dom(ROSTER).hasAria('label', '1 person here');
      assert.dom(`${ROSTER} [data-count]`).hasText('1');
      assert.dom(`${ROSTER} li text`).hasText('TT');
      assert
        .dom(`${ROSTER} li circle`)
        .hasAttribute('fill', TEST_IDENTITY.color);

      testChanges().socket.welcome(ALICE);
      testChanges().socket.peer({
        type: 'hello',
        from: BOB.id,
        name: BOB.name,
        color: BOB.color,
      });
      await settled();
      assert.deepEqual(roster(), [
        'Test Tab (you)',
        'Brave Otter',
        'Calm Heron',
      ]);
      assert.dom(ROSTER).hasAria('label', '3 people here');
      assert.dom(`${ROSTER} [data-count]`).hasText('3');

      testChanges().socket.peer({ type: 'bye', from: ALICE.id });
      await settled();
      assert.deepEqual(roster(), ['Test Tab (you)', 'Calm Heron']);
    });

    test('the pointer is sent as it moves, spaced out, and gone as it leaves', async function (assert) {
      await visit('/team-planning');
      const changes = testChanges();
      const socket = changes.socket;
      socket.sent = [];

      await hover([150, 120]);
      await hover([160, 130]);
      await hover([170, 140]);
      assert.deepEqual(socket.said, [{ type: 'cursor', x: 150, y: 120 }]);
      assert.true(changes.delays.includes(SEND_INTERVAL));

      changes.fire(SEND_INTERVAL);
      await triggerEvent('[role="application"]', 'pointerleave');
      changes.fire(SEND_INTERVAL);
      assert.deepEqual(socket.said, [
        { type: 'cursor', x: 150, y: 120 },
        { type: 'cursor', x: 170, y: 140 },
        { type: 'cursorGone' },
      ]);
    });

    test('a stroke is streamed as it’s drawn, new points only, then ended', async function (assert) {
      await visit('/team-planning');
      const changes = testChanges();
      const socket = changes.socket;
      socket.sent = [];

      const p = await press([100, 100]);
      await p.move(110, 100);
      await p.move(120, 105);
      changes.fire(SEND_INTERVAL);
      await p.move(130, 110);
      await p.up();
      await settled();

      const [created] = writes();
      const { id } = present(created?.[1], 'the saved path') as { id: string };
      const strokes = socket.said.filter(({ type }) => type !== 'cursor');
      const sent = {
        pathId: id,
        strokeColor: 'text-foreground' as const,
        strokeWidth: 4 as const,
      };
      assert.deepEqual(strokes, [
        { type: 'stroke', ...sent, points: [100, 100] },
        { type: 'stroke', ...sent, points: [110, 100, 120, 105] },
        { type: 'stroke', ...sent, points: [130, 110] },
        { type: 'strokeEnd', pathId: id, cancelled: false },
      ]);
    });

    test('Escape mid-stroke ends it cancelled', async function (assert) {
      await visit('/team-planning');
      const socket = testChanges().socket;
      socket.sent = [];

      const p = await press([100, 100]);
      await p.move(110, 100);
      await triggerKeyEvent('[role="application"]', 'keydown', 'Escape');
      await p.up();

      assert.deepEqual(
        socket.said
          .filter(({ type }) => type !== 'cursor')
          .map(({ type }) => type),
        ['stroke', 'strokeEnd'],
      );
      assert.deepEqual(socket.said.at(-1), {
        type: 'strokeEnd',
        pathId: (
          socket.said.find(({ type }) => type === 'stroke') as {
            pathId: string;
          }
        ).pathId,
        cancelled: true,
      });
      assert.deepEqual(writes(), [], 'nothing saved');
    });

    test('a preview gives way to its saved path, with no gap and no double', async function (assert) {
      const stored = { value: false };
      stub().respond(storingLive(stored));
      await visit('/team-planning');
      const socket = testChanges().socket;
      socket.welcome(ALICE);

      socket.peer(stroke([500, 500]));
      socket.peer(stroke([550, 520, 650, 560]));
      await settled();
      assert.dom(PREVIEW).hasAttribute('d', 'M500 500L500 500L550 520L650 560');
      assert.dom(PREVIEW).hasClass('text-danger-500');
      assert.dom(PREVIEW).hasAttribute('stroke-width', '8');
      assert.strictEqual(paths().length, 2, 'not in the drawing');

      socket.peer({
        type: 'strokeEnd',
        from: ALICE.id,
        pathId: LIVE.id,
        cancelled: false,
      });
      await settled();
      assert.dom(PREVIEW).exists('shown until its path lands');

      stored.value = true;
      socket.push({ id: LIVE.id });
      // Polled until it lands:  a moment with both, or neither, fails it.
      let frames = 0;
      await waitUntil(() => {
        frames++;
        const previews = findAll(PREVIEW).length;
        const landed = drawn().includes(LIVE.d) ? 1 : 0;
        if (previews + landed !== 1)
          throw new Error(`${previews} and ${landed}`);
        return landed === 1;
      });
      await settled();
      assert.true(frames > 0);
      assert.dom(PREVIEW).doesNotExist();
      assert.deepEqual(drawn(), [...STORED.map(({ d }) => d), LIVE.d]);

      socket.peer(stroke([700, 600]));
      await settled();
      assert.dom(PREVIEW).doesNotExist('anything later is ignored');
    });

    test('a stroke whose saved path came first is never previewed', async function (assert) {
      stub().respond(storingLive({ value: true }));
      await visit('/team-planning');
      const socket = testChanges().socket;
      socket.welcome(ALICE);

      socket.push({ id: LIVE.id });
      await settled();
      socket.peer(stroke([500, 500]));
      socket.peer({
        type: 'strokeEnd',
        from: ALICE.id,
        pathId: LIVE.id,
        cancelled: false,
      });
      await settled();

      assert.dom(PREVIEW).doesNotExist();
      assert.deepEqual(drawn(), [...STORED.map(({ d }) => d), LIVE.d]);
    });

    test('others’ pointers show until gone, and their strokes until cancelled', async function (assert) {
      await visit('/team-planning');
      const socket = testChanges().socket;
      socket.welcome(ALICE, BOB);

      socket.peer({ type: 'cursor', from: ALICE.id, x: 150, y: 120 });
      socket.peer(stroke([500, 500], BOB.id));
      await settled();
      assert.dom(CURSOR).hasAttribute('data-cursor', ALICE.id);
      assert.dom(`${CURSOR} text`).hasText(ALICE.name);
      assert.dom(PREVIEW).exists();

      socket.peer({ type: 'cursorGone', from: ALICE.id });
      socket.peer({
        type: 'strokeEnd',
        from: BOB.id,
        pathId: LIVE.id,
        cancelled: true,
      });
      await settled();
      assert.dom(CURSOR).doesNotExist();
      assert.dom(PREVIEW).doesNotExist();
    });

    test('others’ pointers and strokes go as they leave, or go quiet', async function (assert) {
      await visit('/team-planning');
      const changes = testChanges();
      const socket = changes.socket;
      socket.welcome(ALICE, BOB);

      socket.peer({ type: 'cursor', from: ALICE.id, x: 150, y: 120 });
      socket.peer(stroke([500, 500], ALICE.id));
      socket.peer({ type: 'cursor', from: BOB.id, x: 300, y: 300 });
      socket.peer({ type: 'bye', from: ALICE.id });
      await settled();
      assert.deepEqual(
        findAll(CURSOR).map((cursor) => cursor.getAttribute('data-cursor')),
        [BOB.id],
      );
      assert.dom(PREVIEW).doesNotExist('left');

      changes.fire(SWEEP_INTERVAL);
      await settled();
      assert.dom(CURSOR).exists('not quiet for long enough');
      changes.fire(SWEEP_INTERVAL);
      await settled();
      assert.dom(CURSOR).doesNotExist('quiet');
      assert.deepEqual(roster(), ['Test Tab (you)', 'Calm Heron'], 'but here');
    });

    test('a dropped socket forgets the others, sends nothing, and says hello again', async function (assert) {
      await visit('/team-planning');
      const changes = testChanges();
      const first = changes.socket;
      first.welcome(ALICE);
      first.peer({ type: 'cursor', from: ALICE.id, x: 150, y: 120 });
      first.peer(stroke([500, 500]));
      await settled();
      first.sent = [];

      first.drop();
      await settled();
      assert.deepEqual(roster(), ['Test Tab (you)']);
      assert.dom(CURSOR).doesNotExist();
      assert.dom(PREVIEW).doesNotExist();

      await hover([150, 120]);
      await drag([100, 100], [200, 100]);
      assert.deepEqual(first.sent, [], 'nothing sent');

      changes.fire(RETRY_DELAYS[0]);
      await settled();
      const second = changes.socket;
      assert.notStrictEqual(second, first);
      assert.deepEqual(
        second.said,
        [{ type: 'hello', ...TEST_IDENTITY }],
        'nothing queued',
      );

      second.welcome(ALICE);
      await settled();
      assert.deepEqual(roster(), ['Test Tab (you)', 'Brave Otter']);
    });

    module('edits', function (hooks) {
      const [FIRST, SECOND] = STORED as [StoredPath, StoredPath];
      const EDIT = 'svg[data-presence] g[data-edits] > path';
      const COPY_ID = 'd4e5f6a7-b8c9-4d0e-8f12-3456789abcde';
      const MOVED = 'M100 150L300 150';

      // An arrow from (200, 250) up to the first path, which it follows,
      // and where it goes as the first path moves 50 down (see `MOVED`).
      const ARROW: StoredPath = {
        id: 'e5f6a7b8-c9d0-4e1f-8a23-456789abcdef',
        whiteboardId: BOARD.id,
        strokeColor: 'text-foreground',
        strokeWidth: 4,
        d: 'M200 250L200 100M190 120L200 100L210 120',
      };
      const FOLLOWED = 'M200 250L200 150M190 170L200 150L210 170';

      /**
       * What the API stores, by ID, for this test.
       */
      let stored: Map<string, StoredPath>;

      hooks.beforeEach(function () {
        stored = new Map(STORED.map((path) => [path.id, path]));
        stub().respond((request) => {
          const { call } = request;
          if (call === LIST) {
            return { status: 200, json: [...stored.values()] };
          }
          if (call.startsWith('GET /api/paths/')) {
            const path = stored.get(call.replace('GET /api/paths/', ''));
            return path ? { status: 200, json: path } : NOT_FOUND;
          }
          return answer(request);
        });
      });

      /**
       * @param id - a drawn path's
       * @returns it
       */
      function drawnPath(id: string): Element {
        return present(find(`svg[data-drawing] path[data-id="${id}"]`), id);
      }

      /**
       * @param id - a drawn path's
       * @returns whether it's hidden for someone else's edit
       */
      function isHidden(id: string): boolean {
        return drawnPath(id).getAttribute('opacity') === '0';
      }

      /**
       * @param id - a path's
       * @returns what's shown of it:  someone else's edit of it, if any,
       *          else the drawn path, if it isn't hidden
       */
      function shown(id: string): string[] {
        const edits = findAll(`${EDIT}[data-edit="${id}"]`).map(
          (edit) => edit.getAttribute('d') ?? '',
        );
        const element = find(`svg[data-drawing] path[data-id="${id}"]`);
        const own =
          element && element.getAttribute('opacity') !== '0'
            ? [element.getAttribute('d') ?? '']
            : [];
        return [...own, ...edits];
      }

      /**
       * @param from - who
       * @param matrix - by how much
       */
      function moveFirst(from: string, matrix: number[]): void {
        testChanges().socket.peer({ type: 'transform', from, matrix });
      }

      /**
       * Alice starts moving the first path, 50 units down.
       */
      async function aliceMovesFirst(): Promise<void> {
        const socket = testChanges().socket;
        socket.welcome(ALICE);
        socket.peer({
          type: 'edit',
          from: ALICE.id,
          ids: [FIRST.id],
          copies: [],
        });
        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 50]);
        await settled();
      }

      /**
       * @returns what was sent of edits, in order
       */
      function sentEdits(): ClientMessage[] {
        return testChanges().socket.said.filter(({ type }) =>
          [
            'edit',
            'reshape',
            'follow',
            'transform',
            'erase',
            'editEnd',
          ].includes(type),
        );
      }

      test('a move is sent live:  its paths, then its transform, spaced out, then its end', async function (assert) {
        await visit('/team-planning');
        await click('[aria-label="Select"]');
        const changes = testChanges();

        const p = await press(path(0), [200, 100]);
        await p.move(240, 130);
        await p.move(260, 150);
        changes.fire(SEND_INTERVAL);
        await p.move(280, 190);
        await p.up();
        await settled();

        assert.deepEqual(sentEdits(), [
          { type: 'edit', ids: [FIRST.id], copies: [] },
          // Only the latest of each interval, which the cursor opened.
          { type: 'transform', matrix: [1, 0, 0, 1, 60, 50] },
          { type: 'transform', matrix: [1, 0, 0, 1, 80, 90] },
          { type: 'editEnd', cancelled: false },
        ]);
        assert.deepEqual(writes(), [
          [`PATCH /api/paths/${FIRST.id}`, { d: 'M180 190L380 190' }],
        ]);
      });

      test('a move names the arrows that follow it after its paths, before its transform, and saves them', async function (assert) {
        stored.set(ARROW.id, ARROW);
        await visit('/team-planning');
        await click('[aria-label="Select"]');

        await drag(path(0), [150, 100], [150, 150]);
        await settled();

        assert.deepEqual(sentEdits(), [
          { type: 'edit', ids: [FIRST.id], copies: [] },
          { type: 'follow', ids: [ARROW.id], ends: ['end'] },
          { type: 'transform', matrix: [1, 0, 0, 1, 0, 50] },
          { type: 'editEnd', cancelled: false },
        ]);
        assert.deepEqual(writes(), [
          [`PATCH /api/paths/${FIRST.id}`, { d: MOVED }],
          [`PATCH /api/paths/${ARROW.id}`, { d: FOLLOWED }],
        ]);
      });

      test('a point dragged is sent live, as only that point of its path', async function (assert) {
        stored.set(ARROW.id, ARROW);
        await visit('/team-planning');
        await click('[aria-label="Direct selection"]');

        await drag([300, 100], [300, 180]);
        await settled();

        assert.deepEqual(sentEdits(), [
          { type: 'reshape', id: FIRST.id, anchors: [1], handle: null },
          { type: 'follow', ids: [ARROW.id], ends: ['end'] },
          { type: 'transform', matrix: [1, 0, 0, 1, 0, 80] },
          { type: 'editEnd', cancelled: false },
        ]);
        assert.deepEqual(writes(), [
          [`PATCH /api/paths/${FIRST.id}`, { d: 'M100 100L300 180' }],
          [
            `PATCH /api/paths/${ARROW.id}`,
            { d: 'M200 250L200 140M190 160L200 140L210 160' },
          ],
        ]);
      });

      test('others’ points show moving live, then give way to what’s saved', async function (assert) {
        await visit('/team-planning');
        const socket = testChanges().socket;
        const reshaped = 'M100 100L300 150';
        socket.welcome(ALICE);
        socket.peer({
          type: 'reshape',
          from: ALICE.id,
          id: FIRST.id,
          anchors: [1],
          handle: null,
        });
        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 50]);
        await settled();
        assert.true(isHidden(FIRST.id));
        assert.deepEqual(shown(FIRST.id), [reshaped]);

        socket.peer({ type: 'editEnd', from: ALICE.id, cancelled: false });
        stored.set(FIRST.id, { ...FIRST, d: reshaped });
        socket.push({ id: FIRST.id });
        await settled();
        assert.dom(EDIT).doesNotExist();
        assert.deepEqual(shown(FIRST.id), [reshaped]);
      });

      test('Escape sends a move’s end, cancelled', async function (assert) {
        await visit('/team-planning');
        await click('[aria-label="Select"]');

        const p = await press(path(0), [200, 100]);
        await p.move(210, 110);
        await triggerKeyEvent('[role="application"]', 'keydown', 'Escape');
        await p.up();

        assert.deepEqual(sentEdits().at(-1), {
          type: 'editEnd',
          cancelled: true,
        });
        assert.deepEqual(writes(), []);
      });

      test('an Alt-drag is sent with its copies’ new IDs', async function (assert) {
        await visit('/team-planning');
        await click('[aria-label="Select"]');
        await drag(path(0), { altKey: true }, [200, 100], [250, 150]);

        const [named] = sentEdits();
        const [created] = writes();
        const { id } = present(created?.[1], 'the copy') as { id: string };
        assert.deepEqual(named, {
          type: 'edit',
          ids: [FIRST.id],
          copies: [id],
        });
        assert.deepEqual(sentEdits().slice(1), [
          { type: 'transform', matrix: [1, 0, 0, 1, 50, 50] },
          { type: 'editEnd', cancelled: false },
        ]);
      });

      test('an erase is sent as its sweep, at its scale', async function (assert) {
        await visit('/team-planning');
        await click('[aria-label="Eraser"]');
        await drag([200, 50], [200, 150]);

        const sent = sentEdits();
        const scales = sent.flatMap((message) =>
          message.type === 'erase' ? [message.scale] : [],
        );
        assert.true(scales.every((scale) => scale === scales[0]));
        assert.true((scales[0] ?? 0) > 0, 'its pixels per unit');
        const [scale = 0] = scales;
        assert.deepEqual(sent, [
          { type: 'erase', scale, points: [200, 50] },
          { type: 'erase', scale, points: [200, 150] },
          { type: 'editEnd', cancelled: false },
        ]);
      });

      test('nothing of an edit is sent while the socket is down, nor later', async function (assert) {
        await visit('/team-planning');
        await click('[aria-label="Select"]');
        const changes = testChanges();
        const first = changes.socket;
        first.sent = [];
        first.drop();

        await drag(path(0), [200, 100], [250, 150]);
        changes.fire(SEND_INTERVAL);
        changes.fire(RETRY_DELAYS[0]);
        await settled();

        assert.deepEqual(first.said, []);
        assert.deepEqual(changes.socket.said, [
          { type: 'hello', ...TEST_IDENTITY },
        ]);
      });

      test('others’ moves show live, then give way to what’s saved, with no gap', async function (assert) {
        await visit('/team-planning');
        await aliceMovesFirst();
        assert.true(isHidden(FIRST.id));
        assert.deepEqual(shown(FIRST.id), [MOVED]);
        assert.deepEqual(shown(SECOND.id), [SECOND.d]);

        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 60]);
        await settled();
        assert.deepEqual(shown(FIRST.id), ['M100 160L300 160'], 'as it moves');

        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 50]);
        testChanges().socket.peer({
          type: 'editEnd',
          from: ALICE.id,
          cancelled: false,
        });
        await settled();
        assert.deepEqual(shown(FIRST.id), [MOVED], 'until it’s saved');

        stored.set(FIRST.id, { ...FIRST, d: MOVED });
        testChanges().socket.push({ id: FIRST.id });
        // Polled until it lands:  a moment with both, neither, or the stored
        // path back where it was, fails it.
        await waitUntil(() => {
          const now = shown(FIRST.id);
          if (now.length !== 1 || now[0] !== MOVED) {
            throw new Error(JSON.stringify(now));
          }
          return !isHidden(FIRST.id);
        });
        await settled();
        assert.dom(EDIT).doesNotExist();
        assert.deepEqual(shown(FIRST.id), [MOVED]);
        assert.deepEqual(drawn(), [MOVED, SECOND.d]);
      });

      test('others’ arrows follow their moves live, then give way to what’s saved', async function (assert) {
        stored.set(ARROW.id, ARROW);
        await visit('/team-planning');
        const socket = testChanges().socket;
        socket.welcome(ALICE);
        socket.peer({
          type: 'edit',
          from: ALICE.id,
          ids: [FIRST.id],
          copies: [],
        });
        socket.peer({
          type: 'follow',
          from: ALICE.id,
          ids: [ARROW.id],
          ends: ['end'],
        });
        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 50]);
        await settled();

        assert.true(isHidden(ARROW.id));
        assert.deepEqual(shown(FIRST.id), [MOVED]);
        assert.deepEqual(shown(ARROW.id), [FOLLOWED], 'as it follows');

        socket.peer({ type: 'editEnd', from: ALICE.id, cancelled: false });
        stored.set(FIRST.id, { ...FIRST, d: MOVED });
        stored.set(ARROW.id, { ...ARROW, d: FOLLOWED });
        socket.push({ id: FIRST.id });
        socket.push({ id: ARROW.id });
        await settled();
        assert.dom(EDIT).doesNotExist();
        assert.false(isHidden(ARROW.id));
        assert.deepEqual(drawn(), [MOVED, SECOND.d, FOLLOWED]);
      });

      test('a move saved before its preview ends is never previewed again', async function (assert) {
        await visit('/team-planning');
        await aliceMovesFirst();

        stored.set(FIRST.id, { ...FIRST, d: MOVED });
        testChanges().socket.push({ id: FIRST.id });
        await settled();
        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 50]);
        testChanges().socket.peer({
          type: 'editEnd',
          from: ALICE.id,
          cancelled: false,
        });
        await settled();

        assert.false(isHidden(FIRST.id));
        assert.dom(EDIT).doesNotExist('not moved twice');
        assert.deepEqual(shown(FIRST.id), [MOVED]);
      });

      test('any real change ends a preview, even one putting it back, as an undo or nudge does', async function (assert) {
        await visit('/team-planning');
        await aliceMovesFirst();
        testChanges().socket.peer({
          type: 'editEnd',
          from: ALICE.id,
          cancelled: false,
        });

        // Saved, then undone, before this tab read it:  read as it was.
        testChanges().socket.push({ id: FIRST.id });
        await settled();
        assert.dom(EDIT).doesNotExist('no stale preview');
        assert.deepEqual(shown(FIRST.id), [FIRST.d]);

        // A nudge mid-move, by anyone.
        await aliceMovesFirst();
        stored.set(FIRST.id, { ...FIRST, d: 'M101 100L301 100' });
        testChanges().socket.push({ id: FIRST.id });
        await settled();
        assert.deepEqual(shown(FIRST.id), ['M101 100L301 100']);

        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 70]);
        await settled();
        assert.deepEqual(
          shown(FIRST.id),
          ['M101 100L301 100'],
          'for the rest of that edit',
        );

        stored.delete(FIRST.id);
        testChanges().socket.welcome(ALICE);
        await aliceMovesFirst();
        testChanges().socket.push({ id: FIRST.id, deleted: true });
        await settled();
        assert.dom(EDIT).doesNotExist('nor once it’s deleted');
        assert.deepEqual(drawn(), [SECOND.d]);
      });

      test('a cancel, a leave, a quiet spell and a dropped socket each put the paths back', async function (assert) {
        await visit('/team-planning');
        const changes = testChanges();

        await aliceMovesFirst();
        changes.socket.peer({
          type: 'editEnd',
          from: ALICE.id,
          cancelled: true,
        });
        await settled();
        assert.deepEqual(shown(FIRST.id), [FIRST.d], 'cancelled');
        assert.false(isHidden(FIRST.id));

        await aliceMovesFirst();
        changes.socket.peer({ type: 'bye', from: ALICE.id });
        await settled();
        assert.deepEqual(shown(FIRST.id), [FIRST.d], 'left');

        await aliceMovesFirst();
        changes.fire(SWEEP_INTERVAL);
        changes.fire(SWEEP_INTERVAL);
        await settled();
        assert.deepEqual(shown(FIRST.id), [FIRST.d], 'quiet');

        await aliceMovesFirst();
        changes.socket.drop();
        await settled();
        assert.deepEqual(shown(FIRST.id), [FIRST.d], 'disconnected');
        assert.dom(EDIT).doesNotExist();
      });

      test('others’ Alt-drags show their copies, then give way to them, saved', async function (assert) {
        await visit('/team-planning');
        const socket = testChanges().socket;
        socket.welcome(ALICE);
        socket.peer({
          type: 'edit',
          from: ALICE.id,
          ids: [FIRST.id],
          copies: [COPY_ID],
        });
        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 50]);
        socket.peer({ type: 'editEnd', from: ALICE.id, cancelled: false });
        await settled();

        assert.deepEqual(shown(FIRST.id), [FIRST.d], 'the original stays');
        assert.deepEqual(shown(COPY_ID), [MOVED]);

        stored.set(COPY_ID, { ...FIRST, id: COPY_ID, d: MOVED });
        socket.push({ id: COPY_ID });
        await settled();
        assert.dom(EDIT).doesNotExist();
        assert.deepEqual(drawn(), [FIRST.d, SECOND.d, MOVED]);
      });

      test('others’ erases cut as they sweep, then give way to what’s saved', async function (assert) {
        await visit('/team-planning');
        const socket = testChanges().socket;
        socket.welcome(ALICE);
        socket.peer({
          type: 'erase',
          from: ALICE.id,
          scale: 0.5,
          points: [200, 50, 200, 150],
        });
        await settled();

        assert.true(isHidden(FIRST.id));
        const [cut = ''] = shown(FIRST.id);
        assert.strictEqual((cut.match(/M/g) ?? []).length, 2, 'cut in two');
        assert.deepEqual(shown(SECOND.id), [SECOND.d]);

        socket.peer({
          type: 'erase',
          from: ALICE.id,
          scale: 0.5,
          points: [200, 350],
        });
        socket.peer({ type: 'editEnd', from: ALICE.id, cancelled: false });
        await settled();
        assert.true(isHidden(SECOND.id), 'and on');

        stored.set(FIRST.id, { ...FIRST, d: cut });
        socket.push({ id: FIRST.id });
        socket.push({ id: SECOND.id, deleted: true });
        await settled();
        stored.delete(SECOND.id);
        assert.dom(EDIT).doesNotExist();
        assert.false(isHidden(FIRST.id));
        assert.deepEqual(drawn(), [cut]);
      });

      test('a path hidden for Alice’s edit can’t be clicked until it ends', async function (assert) {
        await visit('/team-planning');
        await click('[aria-label="Select"]');
        await aliceMovesFirst();

        await drag(path(0), [200, 100]);
        assert.dom('[data-selection] [data-outline]').doesNotExist();

        testChanges().socket.peer({
          type: 'editEnd',
          from: ALICE.id,
          cancelled: true,
        });
        await settled();
        await drag(path(0), [200, 100]);
        assert
          .dom('[data-selection] [data-outline]')
          .hasAttribute('d', FIRST.d, 'clicked once it ends');
      });

      test('this tab’s own drag of a previewed path is undisturbed, and theirs shows again after', async function (assert) {
        await visit('/team-planning');
        await click('[aria-label="Select"]');

        // Selected first, as only a selected path is hit where it's stored.
        await drag(path(0), [200, 100]);
        await aliceMovesFirst();
        const p = await press(path(0), [200, 100]);
        await p.move(210, 100);
        moveFirst(ALICE.id, [1, 0, 0, 1, 0, 60]);
        await settled();
        assert.false(isHidden(FIRST.id));
        assert.deepEqual(shown(FIRST.id), ['M110 100L310 100'], 'its own');
        assert
          .dom('[data-selection] [data-outline]')
          .hasAttribute('d', 'M110 100L310 100');

        await p.up();
        await settled();
        assert.deepEqual(
          shown(FIRST.id),
          ['M110 160L310 160'],
          'theirs, from this tab’s',
        );
        assert
          .dom('[data-selection] [data-outline]')
          .hasAttribute('d', 'M110 100L310 100', 'the selection, as stored');
      });
    });
  });
});
