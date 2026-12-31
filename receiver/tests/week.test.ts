import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptedWeeks, isoWeek, oldestKeptWeek } from '../src/week.ts';

const at = (time: string) => Date.parse(time);

test('weeks at the turn of a year', () => {
  const cases: Array<[string, string]> = [
    ['2025-12-28T23:59:59.999Z', '2025-W52'],
    ['2025-12-29T00:00:00Z', '2026-W01'],
    ['2026-01-01T00:00:00Z', '2026-W01'],
    ['2026-12-27T23:59:59.999Z', '2026-W52'],
    ['2026-12-28T00:00:00Z', '2026-W53'],
    ['2027-01-03T23:59:59.999Z', '2026-W53'],
    ['2027-01-04T00:00:00Z', '2027-W01'],
    ['2028-01-02T12:00:00Z', '2027-W52'],
    ['2024-12-30T00:00:00Z', '2025-W01'],
  ];
  for (const [time, week] of cases) assert.equal(isoWeek(at(time)), week, time);
});

test('only Monday accepts the week before the last one', () => {
  assert.deepEqual(acceptedWeeks(at('2027-01-03T23:59:59.999Z')), ['2026-W52']);
  assert.deepEqual(acceptedWeeks(at('2027-01-04T00:00:00Z')), ['2026-W53', '2026-W52']);
  assert.deepEqual(acceptedWeeks(at('2027-01-04T23:59:59.999Z')), ['2026-W53', '2026-W52']);
  assert.deepEqual(acceptedWeeks(at('2027-01-05T00:00:00Z')), ['2026-W53']);
  assert.deepEqual(acceptedWeeks(at('2027-01-11T00:00:00Z')), ['2027-W01', '2026-W53']);
});

test('a week is kept until 90 days after it ends', () => {
  // 2026-W53 ends at 2027-01-04T00:00Z; 90 days later is 2027-04-04T00:00Z.
  assert.equal(oldestKeptWeek(at('2027-04-03T23:59:59.999Z')), '2026-W53');
  assert.equal(oldestKeptWeek(at('2027-04-04T00:00:00Z')), '2027-W01');
});
