// ─── Amer Group · تذكيرات الميل اليومية (شيت الحضور + الـ Walk in) ───
//
// Two fixed local-time reminders:
//   • 11:55 AM → «ابعت ميل شيت الحضور»
//   • 06:55 PM → «ابعت ميل الـ Walk in اليومي»
//
// The pure scheduling helpers live here (and are unit-tested); the browser
// bits — chime, Arabic speech, system notification, localStorage — sit at the
// bottom so the module can be imported in Node without a DOM.

export type ReminderId = 'attendance-email' | 'walkin-email';

export interface ReminderDef {
  id: ReminderId;
  /** Local hour, 0–23. */
  hour: number;
  minute: number;
  /** Short label used in the settings list. */
  label: string;
  /** Notification title. */
  title: string;
  /** One-line body shown in the app and in the system notification. */
  message: string;
  /** Spoken line (Egyptian Arabic) for speech synthesis. */
  speech: string;
}

export interface ReminderSettings {
  enabled: boolean;
  /** Play the three-note chime. */
  sound: boolean;
  /** Speak the reminder in Arabic (falls back to the chime when unsupported). */
  voice: boolean;
  /** Show an OS-level browser notification as well as the in-app card. */
  systemNotifications: boolean;
  items: Record<ReminderId, boolean>;
  snoozeMinutes: number;
}

export interface ReminderLog {
  /** Local day (YYYY-MM-DD) each reminder last fired on — daily dedupe. */
  fired: Partial<Record<ReminderId, string>>;
  /** Epoch ms until which a reminder is postponed («فكّرني بعد 5 دقايق»). */
  snoozeUntil: Partial<Record<ReminderId, number>>;
}

/** How late a reminder may still fire (e.g. the tab was asleep at the exact minute). */
export const REMINDER_GRACE_MINUTES = 20;
/** How often the scheduler looks at the clock. */
export const REMINDER_CHECK_MS = 15000;
export const REMINDER_STORAGE_KEY = 'amer_reminder_settings_v1';
export const REMINDER_LOG_KEY = 'amer_reminder_log_v1';
const DEFAULT_SNOOZE_MINUTES = 5;

export const REMINDERS: ReminderDef[] = [
  {
    id: 'attendance-email',
    hour: 11,
    minute: 55,
    label: 'ميل شيت الحضور',
    title: 'ابعت ميل شيت الحضور',
    message: 'الساعة 11:55 صباحاً — وقت إرسال شيت الحضور.',
    speech:
      'تذكير من أمير جروب. الساعة اتناشر إلا خمس دقايق. متنساش تبعت ميل شيت الحضور.',
  },
  {
    id: 'walkin-email',
    hour: 18,
    minute: 55,
    label: 'ميل الـ Walk in اليومي',
    title: 'ابعت ميل الـ Walk in اليومي',
    message: 'الساعة 6:55 مساءً — وقت إرسال تقرير الـ Walk in اليومي.',
    speech:
      'تذكير من أمير جروب. الساعة سبعة إلا خمس دقايق. متنساش تبعت ميل الووك إن اليومي.',
  },
];

export const defaultReminderSettings = (): ReminderSettings => ({
  enabled: true,
  sound: true,
  voice: true,
  systemNotifications: true,
  items: { 'attendance-email': true, 'walkin-email': true },
  snoozeMinutes: DEFAULT_SNOOZE_MINUTES,
});

export const defaultReminderLog = (): ReminderLog => ({ fired: {}, snoozeUntil: {} });

/* ═══════════════ Pure scheduling helpers ═══════════════ */

const pad2 = (n: number): string => (n < 10 ? `0${n}` : `${n}`);

/** Local calendar day, e.g. 2026-11-29 (never UTC — the times are local). */
export const localDateKey = (date: Date): string =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

export const minutesOfDay = (date: Date): number => date.getHours() * 60 + date.getMinutes();

/** «11:55 AM» / «6:55 PM» — the same clock notation the reminder is set with. */
export const clockLabel = (hour: number, minute: number): string => {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}:${pad2(minute)} ${hour < 12 ? 'AM' : 'PM'}`;
};

export const reminderClock = (def: ReminderDef): string => clockLabel(def.hour, def.minute);

/** «بعد ساعتين و5 دقايق» — used by the settings card. */
export const describeGap = (minutes: number): string => {
  if (minutes <= 0) return 'الآن';
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours && mins) return `بعد ${hours} س ${mins} د`;
  if (hours) {
    if (hours === 1) return 'بعد ساعة';
    if (hours === 2) return 'بعد ساعتين';
    return hours <= 10 ? `بعد ${hours} ساعات` : `بعد ${hours} ساعة`;
  }
  if (mins === 1) return 'بعد دقيقة';
  return mins <= 10 ? `بعد ${mins} دقايق` : `بعد ${mins} دقيقة`;
};

const isBefore = (a: Date, b: Date): boolean => a.getTime() < b.getTime();

/**
 * The reminders that should fire right now.
 *
 * Rules:
 *  • disabled (globally or per reminder) → never;
 *  • already fired today → never (one alert per reminder per local day);
 *  • snoozed → only once the snooze delay has passed (and not hours later);
 *  • otherwise → from the exact minute until `graceMinutes` after it, so a
 *    throttled background timer or a tab opened a few minutes late still
 *    catches the reminder without it popping up hours afterwards.
 */
export function dueReminders(
  now: Date,
  settings: ReminderSettings,
  log: ReminderLog,
  graceMinutes: number = REMINDER_GRACE_MINUTES,
): ReminderDef[] {
  if (!settings.enabled) return [];
  const today = localDateKey(now);
  const nowMin = minutesOfDay(now);
  const nowMs = now.getTime();
  const graceMs = graceMinutes * 60000;

  return REMINDERS.filter((def) => {
    if (!settings.items[def.id]) return false;
    if (log.fired[def.id] === today) return false;

    const snoozedUntil = log.snoozeUntil[def.id];
    if (typeof snoozedUntil === 'number') {
      if (snoozedUntil > nowMs) return false;
      // A stale snooze (from earlier today) must not fire at midnight.
      if (nowMs - snoozedUntil <= graceMs) return true;
    }

    const target = def.hour * 60 + def.minute;
    return nowMin >= target && nowMin < target + graceMinutes;
  });
}

/** Record that a reminder fired today (and drop any pending snooze). */
export function markReminderFired(log: ReminderLog, id: ReminderId, now: Date): ReminderLog {
  const snoozeUntil = { ...log.snoozeUntil };
  delete snoozeUntil[id];
  return { fired: { ...log.fired, [id]: localDateKey(now) }, snoozeUntil };
}

/** Postpone a reminder: it will fire again after `minutes`. */
export function snoozeReminder(
  log: ReminderLog,
  id: ReminderId,
  now: Date,
  minutes: number,
): ReminderLog {
  const fired = { ...log.fired };
  delete fired[id];
  return {
    fired,
    snoozeUntil: { ...log.snoozeUntil, [id]: now.getTime() + Math.max(1, minutes) * 60000 },
  };
}

/** The next enabled reminder after `now` (today, otherwise tomorrow). */
export function nextReminder(
  now: Date,
  settings: ReminderSettings,
): { def: ReminderDef; at: Date } | null {
  if (!settings.enabled) return null;
  let best: { def: ReminderDef; at: Date } | null = null;
  for (const def of REMINDERS) {
    if (!settings.items[def.id]) continue;
    for (const dayOffset of [0, 1]) {
      const at = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + dayOffset,
        def.hour,
        def.minute,
        0,
        0,
      );
      if (isBefore(now, at)) {
        if (!best || isBefore(at, best.at)) best = { def, at };
        break;
      }
    }
  }
  return best;
}

/* ═══════════════ Persistence (localStorage, optional in tests) ═══════════════ */

const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function loadReminderSettings(): ReminderSettings {
  const defaults = defaultReminderSettings();
  const raw = storage()?.getItem(REMINDER_STORAGE_KEY);
  if (!raw) return defaults;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return defaults;
    const items = isRecord(parsed.items) ? parsed.items : {};
    const flag = (key: keyof ReminderSettings): boolean =>
      typeof parsed[key] === 'boolean' ? (parsed[key] as boolean) : (defaults[key] as boolean);
    const snooze = typeof parsed.snoozeMinutes === 'number' ? parsed.snoozeMinutes : defaults.snoozeMinutes;
    return {
      enabled: flag('enabled'),
      sound: flag('sound'),
      voice: flag('voice'),
      systemNotifications: flag('systemNotifications'),
      items: {
        'attendance-email':
          typeof items['attendance-email'] === 'boolean'
            ? (items['attendance-email'] as boolean)
            : true,
        'walkin-email':
          typeof items['walkin-email'] === 'boolean' ? (items['walkin-email'] as boolean) : true,
      },
      snoozeMinutes: Math.min(30, Math.max(2, Math.round(snooze))),
    };
  } catch {
    return defaults;
  }
}

export function saveReminderSettings(settings: ReminderSettings): void {
  try {
    storage()?.setItem(REMINDER_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* quota / private mode — reminders still work for this session */
  }
}

export function loadReminderLog(): ReminderLog {
  const empty = defaultReminderLog();
  const raw = storage()?.getItem(REMINDER_LOG_KEY);
  if (!raw) return empty;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return empty;
    const fired = isRecord(parsed.fired) ? parsed.fired : {};
    const snoozeUntil = isRecord(parsed.snoozeUntil) ? parsed.snoozeUntil : {};
    return {
      fired: {
        ...(typeof fired['attendance-email'] === 'string'
          ? { 'attendance-email': fired['attendance-email'] as string }
          : {}),
        ...(typeof fired['walkin-email'] === 'string'
          ? { 'walkin-email': fired['walkin-email'] as string }
          : {}),
      },
      snoozeUntil: {
        ...(typeof snoozeUntil['attendance-email'] === 'number'
          ? { 'attendance-email': snoozeUntil['attendance-email'] as number }
          : {}),
        ...(typeof snoozeUntil['walkin-email'] === 'number'
          ? { 'walkin-email': snoozeUntil['walkin-email'] as number }
          : {}),
      },
    };
  } catch {
    return empty;
  }
}

export function saveReminderLog(log: ReminderLog): void {
  try {
    storage()?.setItem(REMINDER_LOG_KEY, JSON.stringify(log));
  } catch {
    /* ignore */
  }
}

/* ═══════════════ Chime (Web Audio) ═══════════════ */

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };
let audioCtx: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return audioCtx;
}

/**
 * Browsers only allow audio after a user gesture. Called on the first tap or
 * key press anywhere in the app, so the 11:55 chime is not blocked.
 */
export function unlockReminderAudio(): void {
  const ctx = audioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') void ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.02);
  } catch {
    /* ignore */
  }
}

/** Soft three-note doorbell (A5 · C#6 · E6), played twice. */
export function playReminderChime(): boolean {
  const ctx = audioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') void ctx.resume();
    const start = ctx.currentTime + 0.06;
    const notes = [880, 1108.73, 1318.51, 0, 880, 1108.73, 1318.51];
    notes.forEach((freq, index) => {
      if (!freq) return;
      const at = start + index * 0.26;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.22, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.1);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 1.15);
    });
    return true;
  } catch {
    return false;
  }
}

/* ═══════════════ Arabic speech ═══════════════ */

export function hasSpeechSynthesis(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function arabicVoice(): SpeechSynthesisVoice | null {
  if (!hasSpeechSynthesis()) return null;
  try {
    return window.speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith('ar')) ?? null;
  } catch {
    return null;
  }
}

/** Speak the reminder in Arabic. Returns false when the device cannot. */
export function speakReminder(text: string): boolean {
  if (!hasSpeechSynthesis()) return false;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'ar-EG';
    const voice = arabicVoice();
    if (voice) utterance.voice = voice;
    utterance.rate = 0.92;
    utterance.pitch = 1.02;
    utterance.volume = 1;
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

/* ═══════════════ System notification ═══════════════ */

export type ReminderPermission = 'unsupported' | 'default' | 'granted' | 'denied';

export function reminderPermission(): ReminderPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function askReminderPermission(): Promise<ReminderPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function showReminderNotification(def: ReminderDef): boolean {
  if (reminderPermission() !== 'granted') return false;
  try {
    const note = new Notification(def.title, {
      body: def.message,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: `amer-${def.id}`,
      lang: 'ar',
      requireInteraction: true,
    });
    note.onclick = () => {
      try {
        window.focus();
        note.close();
      } catch {
        /* ignore */
      }
    };
    return true;
  } catch {
    return false;
  }
}
