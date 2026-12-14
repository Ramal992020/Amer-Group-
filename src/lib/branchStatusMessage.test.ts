import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  branchStatusName,
  buildBranchStatusMessage,
  localTimeInputValue,
} from './branchStatusMessage.ts';

test('opening message uses the Site branch label and requested name', () => {
  assert.equal(
    buildBranchStatusMessage('Opening', 'SITE', '09:05'),
    'Opening\nName : Mohamed El-Ramal\nBranch : Site\nTime : 09:05',
  );
});

test('close message uses the Resta branch label and selected time', () => {
  assert.equal(
    buildBranchStatusMessage('Close', 'RESTA', '18:40'),
    'Close\nName : Mohamed El-Ramal\nBranch : Resta\nTime : 18:40',
  );
});

test('branch matching ignores surrounding whitespace and letter case', () => {
  assert.equal(branchStatusName(' resta '), 'Resta');
  assert.equal(branchStatusName(' site '), 'Site');
});

test('time input value uses local hours and minutes with leading zeroes', () => {
  assert.equal(localTimeInputValue(new Date(2026, 11, 14, 7, 4)), '07:04');
});
