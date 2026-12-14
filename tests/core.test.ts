import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { formatINR, percentOf, toPaise } from '../src/lib/core/money';
import { addMonthsToMonth, monthBounds, monthsEndingAt, todayIn } from '../src/lib/core/time';
import { parse, v } from '../src/lib/core/validate';
import { decodeCursor, encodeCursor } from '../src/lib/core/cursor';

describe('money', () => {
  test('formats paise in Indian grouping', () => {
    assert.equal(formatINR(12345678), '₹1,23,456.78');
  });
  test('converts rupees to paise', () => {
    assert.equal(toPaise(12.5), 1250);
    assert.equal(toPaise(1999), 199900);
  });
  test('percentOf handles zero budgets', () => {
    assert.equal(percentOf(500, 0), 0);
    assert.equal(percentOf(250, 1000), 25);
  });
});

describe('time', () => {
  test('month bounds include leap days', () => {
    assert.deepEqual(monthBounds('2028-02'), { first: '2028-02-01', last: '2028-02-29' });
    assert.deepEqual(monthBounds('2026-12'), { first: '2026-12-01', last: '2026-12-31' });
  });
  test('shifts months across years', () => {
    assert.equal(addMonthsToMonth('2026-11', 3), '2027-02');
    assert.deepEqual(monthsEndingAt('2027-01', 3), ['2026-11', '2026-12', '2027-01']);
  });
  test('today is computed in the team timezone', () => {
    const lateEvening = new Date('2026-12-31T20:00:00Z'); // 1:30 AM IST on Jan 1
    assert.equal(todayIn('Asia/Kolkata', lateEvening), '2027-01-01');
  });
});

describe('validate', () => {
  const schema = v.object({ name: v.string({ min: 2 }), age: v.number({ integer: true }).optional() });
  test('parses valid input', () => {
    assert.deepEqual(parse(schema, { name: '  Asha ', age: '30' }), { name: 'Asha', age: 30 });
  });
  test('collects every issue', () => {
    assert.throws(() => parse(schema, { name: 'A', age: 1.5 }), (err: { details: unknown[] }) => err.details.length === 2);
  });
  test('rejects impossible dates', () => {
    assert.throws(() => parse(v.date(), '2026-02-30'));
  });
});

describe('cursor', () => {
  test('round-trips', () => {
    assert.deepEqual(decodeCursor(encodeCursor(['2026-12-01', 42]), 2), ['2026-12-01', 42]);
  });
});
