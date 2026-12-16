import XLSX from 'xlsx-js-style';
import { formatTime } from './walkin.ts';

export type FrontDeskBranch = 'SITE' | 'RESTA';

export interface FrontDeskClient {
  id: string;
  name: string;
  mobile: string;
  salesName: string;
  unit: string;
  reason: string;
  staff: string;
  createdAt: string;
  finishedAt: string | null;
  branch: FrontDeskBranch;
}

export const RECEPTION_STAFF = ['Mohamed Elramal', 'Amira Emad', 'Aya Dahab', 'Mohamed Kassem'];
export const DEFAULT_FRONT_DESK_REASON = 'مقابلة مع موظف مبيعات';

/** The fixed reason options; selecting "سبب آخر" enables free text. */
export const REASON_OPTIONS = [
  { value: DEFAULT_FRONT_DESK_REASON, label: DEFAULT_FRONT_DESK_REASON },
  { value: 'دفع اقساط', label: 'دفع اقساط' },
  { value: 'الاستفسار عن عقود', label: 'الاستفسار عن عقود' },
  { value: 'WALK IN', label: 'WALK IN' },
  { value: '__other__', label: 'سبب آخر' },
] as const;

export const branchForAccount = (account: string): FrontDeskBranch =>
  account.trim().toUpperCase() === 'RESTA' ? 'RESTA' : 'SITE';

export const isFrontDeskBranch = (value: unknown): value is FrontDeskBranch =>
  value === 'SITE' || value === 'RESTA';

const normalizeReason = (reason: string): string =>
  reason
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .toUpperCase();

export const isWalkInReason = (reason: string): boolean =>
  normalizeReason(reason) === 'WALK IN';

export const isSalesInterviewReason = (reason: string): boolean =>
  normalizeReason(reason) === normalizeReason(DEFAULT_FRONT_DESK_REASON);

/** Unit numbers are relevant only for contract enquiries and installment payments. */
export const requiresUnitNumber = (reason: string): boolean => {
  const normalized = normalizeReason(reason);
  return [
    'دفع اقساط',
    'الاستفسار عن عقود',
    'استفسار عن عقود',
    'الاستفسار عن عقود و دفع اقساط',
    'الاستفسار عن عقود ودفع اقساط',
    'استفسار عن عقود و دفع اقساط',
    'استفسار عن عقود ودفع اقساط',
  ].includes(normalized);
};

/** The Excel Unit Number column is triggered by contract enquiries only. */
export const isContractInquiryReason = (reason: string): boolean =>
  ['الاستفسار عن عقود', 'استفسار عن عقود'].includes(normalizeReason(reason));

/** Add the selected branch to old local records, which predate the branch picker. */
export const migrateFrontDeskClients = (value: unknown, account: string): FrontDeskClient[] => {
  if (!Array.isArray(value)) return [];
  const fallbackBranch = branchForAccount(account);

  return value
    .filter((client): client is Record<string, unknown> => typeof client === 'object' && client !== null)
    .map((client) => ({
      id: typeof client.id === 'string' ? client.id : '',
      name: typeof client.name === 'string' ? client.name : '',
      mobile: typeof client.mobile === 'string' ? client.mobile : '',
      salesName: typeof client.salesName === 'string' ? client.salesName : '',
      unit: typeof client.unit === 'string' ? client.unit : '',
      reason: typeof client.reason === 'string' ? client.reason : '',
      staff: typeof client.staff === 'string' ? client.staff : '',
      createdAt: typeof client.createdAt === 'string' ? client.createdAt : '',
      finishedAt: typeof client.finishedAt === 'string' ? client.finishedAt : null,
      branch: isFrontDeskBranch(client.branch) ? client.branch : fallbackBranch,
    }));
};

const formatDateISO = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/** Name sales-interview-only exports as a daily sales meetings report. */
export const frontDeskExportFilename = (clients: FrontDeskClient[], date = new Date()): string => {
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const salesMeetingsOnly = clients.length > 0 && clients.every((client) => isSalesInterviewReason(client.reason));
  return salesMeetingsOnly
    ? `Daily Sales Meetings ${stamp}.xlsx`
    : `Amer-Group-FrontDesk-${stamp}.xlsx`;
};

/** Build the front-desk export with conditional Sales Name and Unit Number columns. */
export const buildFrontDeskWorkbook = (clients: FrontDeskClient[]): XLSX.WorkBook => {
  const includeSalesName = clients.some((client) => isSalesInterviewReason(client.reason));
  const includeUnitNumber = clients.some((client) => isContractInquiryReason(client.reason));
  const headers = [
    '#',
    'Client Name',
    'Mobile',
    ...(includeSalesName ? ['Sales Name'] : []),
    'Date',
    'Arrival time',
    ...(includeUnitNumber ? ['Unit Number'] : []),
    'Front Desk Admin',
    'Branch',
  ];
  const body = clients.map((client, index) => [
    index + 1,
    client.name,
    client.mobile,
    ...(includeSalesName ? [isSalesInterviewReason(client.reason) ? client.salesName : ''] : []),
    formatDateISO(client.createdAt),
    formatTime(client.createdAt),
    ...(includeUnitNumber ? [isContractInquiryReason(client.reason) ? client.unit : ''] : []),
    client.staff,
    client.branch,
  ]);

  const worksheet = XLSX.utils.aoa_to_sheet([headers, ...body]);
  const thin = { style: 'thin' as const, color: { rgb: 'FF000000' } };
  const box = { top: thin, bottom: thin, left: thin, right: thin };
  const arrivalTimeColumnIndex = headers.indexOf('Arrival time');
  const unitColumnIndex = headers.indexOf('Unit Number');
  const range = worksheet['!ref']
    ? XLSX.utils.decode_range(worksheet['!ref'])
    : { s: { r: 0, c: 0 }, e: { r: 0, c: headers.length - 1 } };

  for (let row = range.s.r; row <= range.e.r; row++) {
    for (let column = range.s.c; column <= range.e.c; column++) {
      const address = XLSX.utils.encode_cell({ r: row, c: column });
      const cell = (worksheet[address] ?? (worksheet[address] = { t: 's' as const, v: '' })) as Record<string, unknown>;
      const isHeader = row === 0;
      const unitColumn = unitColumnIndex >= 0 && column === unitColumnIndex;
      if (!isHeader && (column === 2 || unitColumn)) {
        cell.t = 's';
        cell.v = String(cell.v ?? '');
      }
      const style = {
        border: box,
        font: isHeader
          ? { name: 'Arial', sz: 11, bold: true, color: { rgb: 'FFFFFFFF' } }
          : { name: 'Arial', sz: 11, bold: false, color: { rgb: 'FF000000' } },
        ...(isHeader ? { fill: { patternType: 'solid', fgColor: { rgb: 'FFFF0000' } } } : {}),
        alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
      } as Record<string, unknown>;
      if (!isHeader && column === arrivalTimeColumnIndex) (style as { numFmt?: string }).numFmt = 'h:mm AM/PM';
      cell.s = style;
    }
  }

  worksheet['!cols'] = [
    { wch: 6 },
    { wch: 24 },
    { wch: 16 },
    ...(includeSalesName ? [{ wch: 24 }] : []),
    { wch: 14 },
    { wch: 14 },
    ...(includeUnitNumber ? [{ wch: 14 }] : []),
    { wch: 18 },
    { wch: 12 },
  ];
  worksheet['!rows'] = [
    { hpt: 30 },
    ...Array.from({ length: body.length }, () => ({ hpt: 22 })),
  ];
  worksheet['!freeze'] = { xSplit: 0, ySplit: 1, topLeftCell: 'A2', activePane: 'bottomLeft', state: 'frozen' };
  worksheet['!autofilter'] = {
    ref: `A1:${XLSX.utils.encode_cell({ r: body.length, c: headers.length - 1 })}`,
  };

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Clients');
  return workbook;
};
