export type BranchStatusKind = 'Opening' | 'Close';
export type BranchStatusBranch = 'Site' | 'Resta';

export const branchStatusName = (account: string): BranchStatusBranch =>
  account.trim().toUpperCase() === 'RESTA' ? 'Resta' : 'Site';

/** Current local time in the HH:MM format expected by an HTML time input. */
export const localTimeInputValue = (date = new Date()): string =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

export const buildBranchStatusMessage = (
  kind: BranchStatusKind,
  account: string,
  time: string,
): string =>
  `${kind}\nName : Mohamed El-Ramal\nBranch : ${branchStatusName(account)}\nTime : ${time}`;
