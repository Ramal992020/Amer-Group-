import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  REMINDER_GRACE_MINUTES,
  clockLabel,
  defaultReminderLog,
  defaultReminderSettings,
  describeGap,
  dueReminders,
  loadReminderLog,
  loadReminderSettings,
  localDateKey,
  markReminderFired,
  minutesOfDay,
  nextReminder,
  saveReminderLog,
  saveReminderSettings,
  snoozeReminder,
} from './reminders.ts';

/** Local dates on purpose — the reminders are device-local, never UTC. */
const at = (hour: number, minute: number, second = 0): Date =>
  new Date(2026, 10, 29, hour, minute, second);

test('the two reminders use the 11:55 AM / 6:55 PM clock labels', () => {
  assert.equal(clockLabel(11, 55), '11:55 AM');
  assert.equal(clockLabel(18, 55), '6:55 PM');
  assert.equal(clockLabel(0, 5), '12:05 AM');
  assert.equal(clockLabel(12, 0), '12:00 PM');
  assert.equal(REMINDER_GRACE_MINUTES > 0, true);
});

test('localDay and minutes of day are local, not UTC', () => {
  const date = at(23, 30);
  assert.equal(localDateKey(date), '2026-11-29');
  assert.equal(minutesOfDay(date), 23 * 60 + 30);
});

test('each reminder fires exactly at its minute, and not one minute early', () => {
  const settings = defaultReminderSettings();
  const log = defaultReminderLog();
  assert.deepEqual(dueReminders(at(11, 54), settings, log), []);
  assert.deepEqual(dueReminders(at(11, 55), settings, log).map((r) => r.id), ['attendance-email']);
  assert.deepEqual(dueReminders(at(18, 54), settings, log), []);
  assert.deepEqual(dueReminders(at(18, 55), settings, log).map((r) => r.id), ['walkin-email']);
});

test('a fired reminder never repeats on the same local day, but does the next day', () => {
  const settings = defaultReminderSettings();
  const now = at(11, 55);
  const log = markReminderFired(defaultReminderLog(), 'attendance-email', now);
  assert.deepEqual(dueReminders(at(11, 56), settings, log), []);
  assert.deepEqual(dueReminders(at(12, 10), settings, log), []);
  assert.deepEqual(
    dueReminders(new Date(2026, 10, 30, 11, 55), settings, log).map((r) => r.id),
    ['attendance-email'],
  );
});

test('a late tick is caught inside the grace window but not hours later', () => {
  const settings = defaultReminderSettings();
  const log = defaultReminderLog();
  assert.deepEqual(dueReminders(at(12, 5), settings, log).map((r) => r.id), ['attendance-email']);
  assert.deepEqual(dueReminders(at(12, 15), settings, log), []);
  assert.deepEqual(dueReminders(at(13, 0), settings, log), []);
});

test('disabled reminders never fire — globally or one by one', () => {
  const settings = defaultReminderSettings();
  assert.deepEqual(dueReminders(at(11, 55), { ...settings, enabled: false }, defaultReminderLog()), []);
  assert.deepEqual(
    dueReminders(
      at(11, 55),
      { ...settings, items: { ...settings.items, 'attendance-email': false } },
      defaultReminderLog(),
    ),
    [],
  );
  assert.deepEqual(
    dueReminders(
      at(18, 55),
      { ...settings, items: { ...settings.items, 'walkin-email': false } },
      defaultReminderLog(),
    ),
    [],
  );
});

test('snoozing postpones the reminder and fires it once the delay passes', () => {
  const settings = defaultReminderSettings();
  const now = at(11, 55);
  const log = snoozeReminder(defaultReminderLog(), 'attendance-email', now, 5);
  assert.deepEqual(dueReminders(at(11, 58), settings, log), []);
  assert.deepEqual(dueReminders(at(12, 0), settings, log).map((r) => r.id), ['attendance-email']);
  // A stale snooze (here 35 minutes old) must not pop up later in the day.
  assert.deepEqual(dueReminders(at(12, 40), settings, log), []);
});

test('the next reminder is today when it is still ahead, tomorrow otherwise', () => {
  const settings = defaultReminderSettings();
  const morning = nextReminder(at(9, 0), settings);
  assert.equal(morning?.def.id, 'attendance-email');
  assert.equal(morning?.at.getDate(), 29);
  assert.equal(morning?.at.getHours(), 11);
  assert.equal(morning?.at.getMinutes(), 55);

  const afterBoth = nextReminder(at(19, 0), settings);
  assert.equal(afterBoth?.def.id, 'attendance-email');
  assert.equal(afterBoth?.at.getDate(), 30);

  assert.equal(nextReminder(at(19, 0), { ...settings, enabled: false }), null);
});

test('describeGap prints a short Arabic countdown', () => {
  assert.equal(describeGap(0), 'الآن');
  assert.equal(describeGap(1), 'بعد دقيقة');
  assert.equal(describeGap(5), 'بعد 5 دقايق');
  assert.equal(describeGap(45), 'بعد 45 دقيقة');
  assert.equal(describeGap(60), 'بعد ساعة');
  assert.equal(describeGap(125), 'بعد 2 س 5 د');
});

test('storage helpers are DOM-safe: defaults are enabled and a missing log is empty', () => {
  const settings = loadReminderSettings();
  assert.equal(settings.enabled, true);
  assert.equal(settings.sound, true);
  assert.equal(settings.voice, true);
  assert.deepEqual(settings.items, { 'attendance-email': true, 'walkin-email': true });
  assert.deepEqual(loadReminderLog(), { fired: {}, snoozeUntil: {} });
  // No localStorage in Node — both must be silent no-ops, never throw.
  saveReminderSettings(settings);
  saveReminderLog(defaultReminderLog());
});
