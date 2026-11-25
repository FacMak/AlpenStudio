import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, isUuid, uuidv7Time } from '../../src/library/ids.ts';

test('uuidv7 format, version, variant, time', () => {
  const t = Date.now();
  const id = uuidv7(t);
  assert.ok(isUuid(id), id);
  assert.equal(id[14], '7');
  assert.equal(uuidv7Time(id), t);
});

test('uuidv7: 200k unique and monotonically sortable', () => {
  const ids = Array.from({ length: 200_000 }, () => uuidv7());
  assert.equal(new Set(ids).size, ids.length);
  const sorted = [...ids].sort();
  assert.deepEqual(sorted, ids);
});
