import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  DEFAULT_PUSH_TIMEZONE,
  VAPID_PUBLIC_KEY,
  deviceTimeZone,
  normalizeTimeZone,
  urlBase64ToUint8Array,
} from './pushUtils.ts';

test('urlBase64ToUint8Array decodes padding and url-safe characters', () => {
  assert.deepEqual([...urlBase64ToUint8Array('AQID')], [1, 2, 3]);
  assert.deepEqual([...urlBase64ToUint8Array('-_8')], [251, 255]);

  const key = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
  assert.equal(key.length, 65);
  assert.equal(key[0], 4); // uncompressed P-256 point
});

test('timezones are validated and fall back to Cairo', () => {
  assert.equal(DEFAULT_PUSH_TIMEZONE, 'Africa/Cairo');
  assert.equal(normalizeTimeZone('Africa/Cairo'), 'Africa/Cairo');
  assert.equal(normalizeTimeZone(' Europe/London '), 'Europe/London');
  assert.equal(normalizeTimeZone('Mars/Olympus'), DEFAULT_PUSH_TIMEZONE);
  assert.equal(normalizeTimeZone(''), DEFAULT_PUSH_TIMEZONE);
  assert.equal(normalizeTimeZone(null), DEFAULT_PUSH_TIMEZONE);
  assert.ok(deviceTimeZone().length > 0);
});
