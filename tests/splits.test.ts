import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import './helpers';

const { equalShares } = await import('../src/lib/wallet/splits');

describe('equalShares', () => {
  test('splits evenly', () => {
    assert.deepEqual(equalShares(90000, 3), [30000, 30000, 30000]);
    assert.deepEqual(equalShares(120000, 4), [30000, 30000, 30000, 30000]);
  });
  test('one person keeps the whole amount', () => {
    assert.deepEqual(equalShares(4550, 1), [4550]);
  });
  test('needs at least one participant', () => {
    assert.throws(() => equalShares(100, 0));
  });
});
