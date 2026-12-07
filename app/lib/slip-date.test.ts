import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatSlipDate, SLIP_TIME_ZONE } from './slip-date';

test('the slip uses Eastern time (Indianapolis)', () => {
  assert.equal(SLIP_TIME_ZONE, 'America/Indianapolis');
});

test('order 25-15502-39647: sold 7:55 PM ET Dec 6 (00:55 UTC Dec 7) shows Dec 6', () => {
  assert.equal(formatSlipDate('2026-12-07T00:55:48Z'), 'Dec 6, 2026');
});

test('11:59 PM ET is still that day, 12:01 AM ET is the next day (winter, UTC-5)', () => {
  assert.equal(formatSlipDate('2026-12-07T04:59:00Z'), 'Dec 6, 2026'); // 11:59 PM ET Dec 6
  assert.equal(formatSlipDate('2026-12-07T05:01:00Z'), 'Dec 7, 2026'); // 12:01 AM ET Dec 7
  assert.equal(formatSlipDate('2026-12-07T04:59:59Z'), 'Dec 6, 2026'); // last second of Dec 6
  assert.equal(formatSlipDate('2026-12-07T05:00:00Z'), 'Dec 7, 2026'); // first second of Dec 7
});

test('summer time (UTC-4) moves the boundary to 04:00 UTC', () => {
  assert.equal(formatSlipDate('2026-07-04T03:59:00Z'), 'Jul 3, 2026'); // 11:59 PM EDT Jul 3
  assert.equal(formatSlipDate('2026-07-04T04:01:00Z'), 'Jul 4, 2026'); // 12:01 AM EDT Jul 4
});

test('every sale after 7 PM ET (past midnight UTC) keeps the ET date', () => {
  for (const hourEt of [19, 20, 21, 22, 23]) {
    const utc = new Date(Date.UTC(2026, 11, 6, hourEt + 5, 30)).toISOString();
    assert.equal(formatSlipDate(utc), 'Dec 6, 2026', `${hourEt}:30 ET`);
  }
});

test('the result does not depend on the machine time zone (Vercel is UTC, the Pi is local)', () => {
  const saved = process.env.TZ;
  try {
    for (const tz of ['UTC', 'America/Indianapolis', 'Pacific/Auckland', 'Asia/Tokyo']) {
      process.env.TZ = tz;
      assert.equal(formatSlipDate('2026-12-07T00:55:48Z'), 'Dec 6, 2026', tz);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});

test('missing or unreadable dates give null, not "Invalid Date"', () => {
  assert.equal(formatSlipDate(null), null);
  assert.equal(formatSlipDate(''), null);
  assert.equal(formatSlipDate('not a date'), null);
});
