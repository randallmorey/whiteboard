import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  MAX_COORDINATE,
  MAX_EDIT_PATHS,
  MAX_ERASE_SCALE,
  MAX_NAME_LENGTH,
  MAX_POINT_INDEX,
  MAX_RESHAPE_POINTS,
  MAX_STROKE_POINTS,
  MIN_ERASE_SCALE,
  parseClientMessage,
} from './presence.js';

/**
 * Serializes a message as a client sends it, with the current version.
 *
 * @param message the message, without `v`
 * @returns its text
 */
function sent(message: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, ...message });
}

const pathId = randomUUID();

const VALID = {
  hello: { type: 'hello', name: 'Brave Otter', color: '#0e7490' },
  cursor: { type: 'cursor', x: -12.5, y: 300 },
  cursorGone: { type: 'cursorGone' },
  stroke: {
    type: 'stroke',
    pathId,
    strokeColor: 'text-danger-500',
    strokeWidth: 8,
    points: [0, 0, 10.25, -20],
  },
  strokeEnd: { type: 'strokeEnd', pathId, cancelled: false },
  edit: { type: 'edit', ids: [pathId], copies: [] },
  reshape: { type: 'reshape', id: pathId, anchors: [2, 3], handle: null },
  follow: { type: 'follow', ids: [pathId], ends: ['end'] },
  transform: { type: 'transform', matrix: [1, 0, 0, 1, 10.5, -20] },
  erase: { type: 'erase', scale: 0.5, points: [0, 0, 10.25, -20] },
  editEnd: { type: 'editEnd', cancelled: false },
};

test('each message type parses, without its version', () => {
  for (const message of Object.values(VALID)) {
    assert.deepEqual(parseClientMessage(sent(message)), message);
  }

  assert.deepEqual(
    parseClientMessage(sent({ ...VALID.strokeEnd, cancelled: true })),
    { ...VALID.strokeEnd, cancelled: true },
  );
});

test('a message must be a JSON object with the current version and a known type', () => {
  for (const data of [
    '',
    'not json',
    'null',
    '42',
    '"hello"',
    JSON.stringify([VALID.cursor]),
    JSON.stringify(VALID.cursor),
    JSON.stringify({ v: 2, ...VALID.cursor }),
    JSON.stringify({ v: '1', ...VALID.cursor }),
    sent({ type: 'welcome', peers: [] }),
    sent({ type: 'bye' }),
    sent({ type: 'toString' }),
    sent({ type: 'constructor' }),
    sent({}),
  ]) {
    assert.equal(parseClientMessage(data), undefined, data);
  }
});

test('a message must have exactly its fields', () => {
  for (const message of [
    { ...VALID.cursor, from: randomUUID() },
    { ...VALID.cursorGone, x: 1 },
    { type: 'cursor', x: 1 },
    { type: 'hello', name: 'Brave Otter' },
    { ...VALID.strokeEnd, extra: null },
    { type: 'follow', ids: [pathId] },
    { ...VALID.follow, copies: [] },
  ]) {
    assert.equal(parseClientMessage(sent(message)), undefined);
  }
});

test('a name is 1 to 40 characters, trimmed, with no control characters', () => {
  const longest = 'é'.repeat(MAX_NAME_LENGTH);

  assert.ok(parseClientMessage(sent({ ...VALID.hello, name: longest })));
  assert.ok(
    parseClientMessage(sent({ ...VALID.hello, name: '🦦'.repeat(40) })),
  );

  for (const name of [
    '',
    ' ',
    ' Otter',
    'Otter ',
    `${longest}e`,
    'Brave\nOtter',
    'Brave\u0000Otter',
    42,
    null,
  ]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.hello, name })),
      undefined,
      JSON.stringify(name),
    );
  }
});

test('a color is #rrggbb in lowercase', () => {
  for (const color of ['#0E7490', '#0e749', '0e7490', 'red', '#0e7490ff', 1]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.hello, color })),
      undefined,
      String(color),
    );
  }
});

test('coordinates are numbers within the range of path data', () => {
  assert.ok(
    parseClientMessage(
      sent({ type: 'cursor', x: MAX_COORDINATE, y: -MAX_COORDINATE }),
    ),
  );

  for (const x of [MAX_COORDINATE + 0.01, -1e21, '1', null, true]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.cursor, x })),
      undefined,
      String(x),
    );
  }
});

test('a stroke has a path ID, an allowed style and 1 to 128 points', () => {
  const most = Array.from({ length: MAX_STROKE_POINTS * 2 }, (_, i) => i);

  assert.ok(parseClientMessage(sent({ ...VALID.stroke, points: most })));
  assert.ok(parseClientMessage(sent({ ...VALID.stroke, points: [1, 2] })));

  for (const fields of [
    { pathId: pathId.toUpperCase() },
    { pathId: 'not-a-uuid' },
    { strokeColor: 'text-pink-500' },
    { strokeWidth: 3 },
    { strokeWidth: '4' },
    { points: [] },
    { points: [1] },
    { points: [1, 2, 3] },
    { points: [...most, 1, 2] },
    { points: [1, '2'] },
    { points: [1, MAX_COORDINATE + 1] },
    { points: { 0: 1, 1: 2, length: 2 } },
  ]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.stroke, ...fields })),
      undefined,
      JSON.stringify(fields),
    );
  }

  for (const fields of [{ cancelled: 'yes' }, { pathId: 'x' }]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.strokeEnd, ...fields })),
      undefined,
    );
  }
});

test('an edit names 1 to 40 distinct paths, and as many distinct copies or none', () => {
  /**
   * @param count how many
   * @returns that many new IDs
   */
  const ids = (count: number) => Array.from({ length: count }, randomUUID);
  const most = ids(MAX_EDIT_PATHS);

  assert.ok(parseClientMessage(sent({ ...VALID.edit, ids: most })));
  assert.ok(
    parseClientMessage(
      sent({ ...VALID.edit, ids: most, copies: ids(MAX_EDIT_PATHS) }),
    ),
  );
  assert.ok(
    sent({ ...VALID.edit, ids: most, copies: ids(MAX_EDIT_PATHS) }).length <
      4096,
    'the most fit in a frame',
  );

  for (const fields of [
    { ids: [] },
    { ids: [...most, randomUUID()] },
    { ids: [pathId, pathId] },
    { ids: ['not-a-uuid'] },
    { ids: [pathId.toUpperCase()] },
    { ids: pathId },
    { copies: ids(2) },
    { copies: [pathId] },
    { copies: ['x'] },
    { copies: null },
  ]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.edit, ...fields })),
      undefined,
      JSON.stringify(fields),
    );
  }
});

test('a reshape names a path and 1 to 512 distinct points, or a handle of one', () => {
  const most = Array.from(
    { length: MAX_RESHAPE_POINTS },
    (_, index) => MAX_POINT_INDEX - index,
  );

  for (const fields of [
    { anchors: most },
    { anchors: [0] },
    { anchors: [7], handle: 'in' },
    { anchors: [7], handle: 'out' },
  ]) {
    const message = { ...VALID.reshape, ...fields };

    assert.deepEqual(parseClientMessage(sent(message)), message);
    assert.ok(sent(message).length < 4096, 'the most fit in a frame');
  }

  for (const fields of [
    { id: 'not-a-uuid' },
    { id: [pathId] },
    { anchors: [] },
    { anchors: [...most, 0] },
    { anchors: [1, 1] },
    { anchors: [-1] },
    { anchors: [1.5] },
    { anchors: [MAX_POINT_INDEX + 1] },
    { anchors: ['1'] },
    { anchors: 1 },
    { anchors: [1], handle: 'both' },
    { anchors: [1, 2], handle: 'in' },
  ]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.reshape, ...fields })),
      undefined,
      JSON.stringify(fields),
    );
  }
});

test('a follow names 1 to 40 distinct arrows, and an end of each', () => {
  /**
   * @param count how many
   * @returns that many new IDs
   */
  const ids = (count: number) => Array.from({ length: count }, randomUUID);
  const most = ids(MAX_EDIT_PATHS);
  const ends = most.map((_, index) => ['start', 'end', 'both'][index % 3]);

  assert.deepEqual(
    parseClientMessage(sent({ ...VALID.follow, ids: most, ends })),
    { type: 'follow', ids: most, ends },
  );
  assert.ok(
    sent({ ...VALID.follow, ids: most, ends }).length < 4096,
    'the most fit in a frame',
  );

  for (const fields of [
    { ids: [], ends: [] },
    { ids: [...most, randomUUID()], ends: [...ends, 'end'] },
    { ids: [pathId, pathId], ends: ['end', 'end'] },
    { ids: ['not-a-uuid'] },
    { ids: pathId },
    { ends: [] },
    { ends: ['end', 'end'] },
    { ends: ['tip'] },
    { ends: ['End'] },
    { ends: [null] },
    { ends: 'end' },
  ]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.follow, ...fields })),
      undefined,
      JSON.stringify(fields),
    );
  }
});

test('a transform is six numbers within the range of path data', () => {
  for (const matrix of [
    [1, 0, 0, 1, 0],
    [1, 0, 0, 1, 0, 0, 0],
    [1, 0, 0, 1, 0, '0'],
    [1, 0, 0, 1, 0, MAX_COORDINATE + 1],
    [1, 0, 0, 1, 0, null],
    { a: 1 },
  ]) {
    assert.equal(
      parseClientMessage(sent({ type: 'transform', matrix })),
      undefined,
      JSON.stringify(matrix),
    );
  }
});

test('an erase has a scale in range and 1 to 128 points', () => {
  for (const scale of [MIN_ERASE_SCALE, MAX_ERASE_SCALE]) {
    assert.ok(parseClientMessage(sent({ ...VALID.erase, scale })));
  }

  for (const fields of [
    { scale: 0 },
    { scale: -1 },
    { scale: MAX_ERASE_SCALE + 1 },
    { scale: '1' },
    { points: [] },
    { points: [1, 2, 3] },
    { points: Array.from({ length: MAX_STROKE_POINTS * 2 + 2 }, () => 1) },
  ]) {
    assert.equal(
      parseClientMessage(sent({ ...VALID.erase, ...fields })),
      undefined,
      JSON.stringify(fields),
    );
  }

  assert.equal(
    parseClientMessage(sent({ ...VALID.editEnd, cancelled: 1 })),
    undefined,
  );
});
