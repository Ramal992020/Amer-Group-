import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  currentBusinessDayStart,
  DAILY_RESET_HOUR,
  nextBusinessDayStart,
  shouldAutoResetAtFour,
} from './dayRollover.ts';

const localTime = (day: number, hour: number, minute = 0, second = 0): Date =>
  new Date(2026, 11, day, hour, minute, second, 0);

test('business day starts at exactly 4:00 AM local time', () => {
  const before = localTime(14, 3, 59, 59);
  const at = localTime(14, DAILY_RESET_HOUR);

  assert.equal(currentBusinessDayStart(before).getDate(), 13);
  assert.equal(currentBusinessDayStart(before).getHours(), DAILY_RESET_HOUR);
  assert.equal(currentBusinessDayStart(at).getDate(), 14);
  assert.equal(currentBusinessDayStart(at).getHours(), DAILY_RESET_HOUR);
});

test('the next scheduled boundary is today before 4 AM and tomorrow after it', () => {
  assert.equal(nextBusinessDayStart(localTime(14, 3, 59)).getDate(), 14);
  assert.equal(nextBusinessDayStart(localTime(14, 3, 59)).getHours(), DAILY_RESET_HOUR);
  assert.equal(nextBusinessDayStart(localTime(14, 4)).getDate(), 15);
});

test('auto reset becomes due once the 4 AM boundary has passed', () => {
  const lastReset = localTime(13, 4).toISOString();

  assert.equal(shouldAutoResetAtFour(localTime(13, 23), lastReset), false);
  assert.equal(shouldAutoResetAtFour(localTime(14, 3, 59, 59), lastReset), false);
  assert.equal(shouldAutoResetAtFour(localTime(14, 4), lastReset), true);
  assert.equal(shouldAutoResetAtFour(localTime(14, 10), localTime(14, 4).toISOString()), false);
});

test('a manual reset before 4 AM still allows the scheduled 4 AM reset', () => {
  const beforeBoundary = localTime(14, 3, 30).toISOString();

  assert.equal(shouldAutoResetAtFour(localTime(14, 3, 59), beforeBoundary), false);
  assert.equal(shouldAutoResetAtFour(localTime(14, 4), beforeBoundary), true);
});

test('missing or invalid reset timestamps are left for safe bootstrap, not treated as due', () => {
  assert.equal(shouldAutoResetAtFour(localTime(14, 5), null), false);
  assert.equal(shouldAutoResetAtFour(localTime(14, 5), 'not-a-date'), false);
});
