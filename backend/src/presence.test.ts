import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  MAX_COORDINATE,
  MAX_NAME_LENGTH,
  MAX_STROKE_POINTS,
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
