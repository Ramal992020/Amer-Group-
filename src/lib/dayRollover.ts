export const DAILY_RESET_HOUR = 4;

/** The most recent local 4:00 AM boundary (the start of the current business day). */
export const currentBusinessDayStart = (now: Date): Date => {
  const start = new Date(now);
  start.setHours(DAILY_RESET_HOUR, 0, 0, 0);
  if (now.getTime() < start.getTime()) start.setDate(start.getDate() - 1);
  return start;
};

/** The next local 4:00 AM boundary after `now`. */
export const nextBusinessDayStart = (now: Date): Date => {
  const next = currentBusinessDayStart(now);
  next.setDate(next.getDate() + 1);
  return next;
};

/**
 * Whether this browser has crossed into a new business day since its last reset.
 * A missing/invalid timestamp is bootstrapped separately to avoid clearing an
 * existing board the first time this feature is released.
 */
export const shouldAutoResetAtFour = (now: Date, lastResetAt: string | null): boolean => {
  if (!lastResetAt) return false;
  const lastReset = new Date(lastResetAt);
  if (Number.isNaN(lastReset.getTime())) return false;
  return currentBusinessDayStart(now).getTime() > currentBusinessDayStart(lastReset).getTime();
};
