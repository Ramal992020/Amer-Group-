import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  branchForAccount,
  buildFrontDeskWorkbook,
  DEFAULT_FRONT_DESK_REASON,
  migrateFrontDeskClients,
  REASON_OPTIONS,
  requiresUnitNumber,
  type FrontDeskClient,
} from './frontDesk.ts';

const makeClient = (overrides: Partial<FrontDeskClient> = {}): FrontDeskClient => ({
  id: 'client-1',
  name: 'Client One',
  mobile: '01001234567',
  unit: '',
  reason: DEFAULT_FRONT_DESK_REASON,
  staff: 'Amira',
  createdAt: new Date(2026, 11, 16, 13, 17).toISOString(),
  finishedAt: null,
  branch: 'SITE',
  ...overrides,
});

const headerValues = (sheet: Record<string, { v?: unknown }>): string[] => {
  const range = Object.keys(sheet)
    .filter((address) => /^[A-Z]+1$/.test(address))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return range.map((address) => String(sheet[address].v ?? ''));
};

test('sales interview is the default reason and appears first in the options', () => {
  assert.equal(DEFAULT_FRONT_DESK_REASON, 'مقابلة مع موظف مبيعات');
  assert.equal(REASON_OPTIONS[0].value, DEFAULT_FRONT_DESK_REASON);
});

test('unit number is required only for contract and installment reasons', () => {
  assert.equal(requiresUnitNumber('الاستفسار عن عقود'), true);
  assert.equal(requiresUnitNumber('دفع اقساط'), true);
  assert.equal(requiresUnitNumber('استفسار عن عقود و دفع أقساط'), true);
  assert.equal(requiresUnitNumber(DEFAULT_FRONT_DESK_REASON), false);
  assert.equal(requiresUnitNumber('WALK IN'), false);
  assert.equal(requiresUnitNumber('سبب آخر'), false);
});

test('front-desk workbook omits Unit Number when no client needs it and exports each selected branch', () => {
  const workbook = buildFrontDeskWorkbook([
    makeClient({ id: 'site-client', branch: 'SITE' }),
    makeClient({ id: 'resta-client', branch: 'RESTA', name: 'Client Two' }),
  ]);
  const sheet = workbook.Sheets['Clients'] as Record<string, { v?: unknown }>;
  const headers = headerValues(sheet);

  assert.equal(headers.includes('Unit Number'), false);
  assert.equal(sheet[`${String.fromCharCode(65 + headers.indexOf('Branch'))}2`].v, 'SITE');
  assert.equal(sheet[`${String.fromCharCode(65 + headers.indexOf('Branch'))}3`].v, 'RESTA');
});

test('installment-only clients do not add Unit Number to the workbook', () => {
  const workbook = buildFrontDeskWorkbook([
    makeClient({ id: 'payment-client', unit: '00101', reason: 'دفع اقساط' }),
  ]);
  const sheet = workbook.Sheets['Clients'] as Record<string, { v?: unknown }>;

  assert.equal(headerValues(sheet).includes('Unit Number'), false);
});

test('a contract enquiry adds Unit Number and exports it only for contract-enquiry clients', () => {
  const workbook = buildFrontDeskWorkbook([
    makeClient({ id: 'contract-client', unit: '00023', reason: 'الاستفسار عن عقود' }),
    makeClient({ id: 'payment-client', unit: '00101', reason: 'دفع اقساط' }),
    makeClient({ id: 'interview-client', name: 'Client Three', reason: DEFAULT_FRONT_DESK_REASON }),
  ]);
  const sheet = workbook.Sheets['Clients'] as Record<string, { v?: unknown; t?: string }>;
  const headers = headerValues(sheet);
  const unitColumnIndex = headers.indexOf('Unit Number');
  const unitColumn = String.fromCharCode(65 + unitColumnIndex);

  assert.ok(unitColumnIndex >= 0);
  assert.equal(sheet[`${unitColumn}2`].v, '00023');
  assert.equal(sheet[`${unitColumn}2`].t, 's');
  assert.equal(sheet[`${unitColumn}3`].v, '');
  assert.equal(sheet[`${unitColumn}4`].v, '');
});

test('older front-desk rows inherit their workspace branch while explicit branch choices remain', () => {
  const migrated = migrateFrontDeskClients([
    { id: 'old', name: 'Old Client', mobile: '0100', reason: 'WALK IN' },
    { id: 'new', name: 'New Client', mobile: '0101', reason: 'WALK IN', branch: 'SITE' },
  ], 'RESTA');

  assert.equal(migrated[0].branch, 'RESTA');
  assert.equal(migrated[1].branch, 'SITE');
  assert.equal(branchForAccount(' site '), 'SITE');
  assert.equal(branchForAccount('RESTA'), 'RESTA');
});
