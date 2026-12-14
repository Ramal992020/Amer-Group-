import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  branchStatusName,
  buildBranchStatusMessage,
  format12HourTime,
  localTimeInputValue,
} from './branchStatusMessage.ts';

test('opening message uses the Site branch label and a 12-hour time', () => {
  assert.equal(
    buildBranchStatusMessage('Opening', 'SITE', '09:05'),
    'Opening\nName : Mohamed El-Ramal\nBranch : Site\nTime : 9:05 AM',
  );
});

test('close message uses the Resta branch label and a 12-hour time', () => {
  assert.equal(
    buildBranchStatusMessage('Close', 'RESTA', '18:40'),
    'Close\nName : Mohamed El-Ramal\nBranch : Resta\nTime : 6:40 PM',
  );
});

test('12-hour conversion handles midnight, noon, and afternoon values', () => {
  assert.equal(format12HourTime('00:00'), '12:00 AM');
  assert.equal(format12HourTime('12:00'), '12:00 PM');
  assert.equal(format12HourTime('13:05'), '1:05 PM');
  assert.equal(format12HourTime('23:59'), '11:59 PM');
});

test('invalid time strings are left unchanged', () => {
  assert.equal(format12HourTime('25:90'), '25:90');
});

test('branch matching ignores surrounding whitespace and letter case', () => {
  assert.equal(branchStatusName(' resta '), 'Resta');
  assert.equal(branchStatusName(' site '), 'Site');
});

test('time input value uses local hours and minutes with leading zeroes', () => {
  assert.equal(localTimeInputValue(new Date(2026, 11, 14, 7, 4)), '07:04');
});
