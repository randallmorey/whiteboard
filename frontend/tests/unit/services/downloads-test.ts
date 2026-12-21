import { module, test } from 'qunit';
import { replaceProperty, setupTest } from 'whiteboard-frontend/tests/helpers';
import type DownloadsService from 'whiteboard-frontend/services/downloads';

module('Unit | Service | downloads', function (hooks) {
  setupTest(hooks);

  test('it saves a file through a link to its contents, then lets them go', function (assert) {
    const downloads = this.owner.lookup(
      'service:downloads',
    ) as DownloadsService;
    const blob = new Blob(['<svg/>'], { type: 'image/svg+xml' });
    const events: string[] = [];
    const later: (() => void)[] = [];
    const restores = [
      replaceProperty(URL, 'createObjectURL', {
        /**
         * @param object - what to link to
         * @returns a made-up URL for it
         */
        value: (object: Blob) => {
          assert.strictEqual(object, blob);
          return 'blob:made';
        },
      }),
      replaceProperty(URL, 'revokeObjectURL', {
        /**
         * @param url - what to let go
         */
        value: (url: string) => {
          events.push(`revoke ${url}`);
        },
      }),
      replaceProperty(HTMLAnchorElement.prototype, 'click', {
        /**
         * Records where the link goes, instead of following it.
         *
         * @param this - the link
         */
        value: function (this: HTMLAnchorElement) {
          events.push(`click ${this.href} as ${this.download}`);
        },
      }),
      replaceProperty(window, 'setTimeout', {
        /**
         * @param callback - kept, to call by hand
         * @returns no timer
         */
        value: (callback: () => void) => {
          later.push(callback);
          return 0;
        },
      }),
    ];
    try {
      downloads.start(blob, 'board.svg');
      assert.deepEqual(events, ['click blob:made as board.svg']);

      for (const callback of later) callback();
      assert.deepEqual(events, [
        'click blob:made as board.svg',
        'revoke blob:made',
      ]);
    } finally {
      for (const restore of restores) restore();
    }
  });
});
