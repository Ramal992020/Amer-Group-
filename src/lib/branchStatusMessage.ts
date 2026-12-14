export type BranchStatusKind = 'Opening' | 'Close';
export type BranchStatusBranch = 'Site' | 'Resta';

export const branchStatusName = (account: string): BranchStatusBranch =>
  account.trim().toUpperCase() === 'RESTA' ? 'Resta' : 'Site';

/** Current local time in the HH:MM format expected by an HTML time input. */
export const localTimeInputValue = (date = new Date()): string =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

/** Convert the HH:MM value from an HTML time input to a readable 12-hour time. */
export const format12HourTime = (time: string): string => {
  const match = /^(?:([01]\d|2[0-3])):([0-5]\d)$/.exec(time);
  if (!match) return time;

  const hour = Number(match[1]);
  const hour12 = hour % 12 || 12;
  const period = hour >= 12 ? 'PM' : 'AM';
  return `${hour12}:${match[2]} ${period}`;
};

export const buildBranchStatusMessage = (
  kind: BranchStatusKind,
  account: string,
  time: string,
): string =>
  `${kind}\nName : Mohamed El-Ramal\nBranch : ${branchStatusName(account)}\nTime : ${format12HourTime(time)}`;
