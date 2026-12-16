// ─── Amer Group · مركز تذكيرات الميل ───
//
// One provider (mounted once, inside <ToastProvider>) runs the clock, the
// chime, the Arabic voice and the browser notification for both reminders:
//   11:55 AM → ميل شيت الحضور     06:55 PM → ميل الـ Walk in اليومي
//
// The bell in the header and the card in «الهيكل» only read the same context,
// so there is exactly one scheduler and a reminder can never fire twice.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import {
  Bell,
  BellRing,
  CalendarClock,
  ChevronDown,
  Check,
  Clock,
  Mic,
  MicOff,
  Play,
  Send,
  Smartphone,
  Volume2,
  X,
} from 'lucide-react';
import {
  REMINDERS,
  REMINDER_CHECK_MS,
  REMINDER_GRACE_MINUTES,
  askReminderPermission,
  clockLabel,
  describeGap,
  dueReminders,
  loadReminderLog,
  loadReminderSettings,
  localDateKey,
  markReminderFired,
  nextReminder,
  playReminderChime,
  reminderClock,
  reminderPermission,
  saveReminderLog,
  saveReminderSettings,
  showReminderNotification,
  snoozeReminder,
  speakReminder,
  unlockReminderAudio,
} from '../lib/reminders';
import type {
  ReminderDef,
  ReminderLog,
  ReminderPermission,
  ReminderSettings,
} from '../lib/reminders';
import {
  disablePush,
  enablePush,
  getPushEndpoint,
  pushSupport,
  registerPushWorker,
  sendTestPush,
  syncPushSettings,
} from '../lib/push';
import type { EnablePushResult } from '../lib/push';
import { Modal } from './ui';
import { cn } from '../utils/cn';

interface ActiveReminder {
  def: ReminderDef;
  /** «جرّب» from the settings — shown but not recorded as today's reminder. */
  preview: boolean;
}

interface PushUiState {
  supported: boolean;
  insecure: boolean;
  endpoint: string | null;
  busy: boolean;
  error: string | null;
  test: 'idle' | 'sending' | 'sent' | 'failed';
}

const pushErrorText = (result: Extract<EnablePushResult, { ok: false }>): string => {
  switch (result.reason) {
    case 'insecure':
      return 'الإشعارات محتاجة HTTPS — افتح التطبيق على رابطه الرسمي.';
    case 'unsupported':
      return 'المتصفح ده مش بيدعم Web Push. جرّب Chrome/Edge، أو Safari مع التطبيق مثبّت على الشاشة.';
    case 'denied':
      return 'الإشعارات مقفولة من إعدادات المتصفح/الجهاز — اسمح بيها وبعدين جرّب تاني.';
    case 'default':
      return 'لازم توافق على الإشعارات عشان نفعّلها.';
    default:
      return `تعذّر التفعيل: ${result.detail ?? 'خطأ غير معروف'}`;
  }
};

interface ReminderCenterValue {
  settings: ReminderSettings;
  setSettings: Dispatch<SetStateAction<ReminderSettings>>;
  permission: ReminderPermission;
  settingsOpen: boolean;
  openSettings: () => void;
  closeSettings: () => void;
  requestPermission: () => void;
  preview: (def: ReminderDef) => void;
  next: { def: ReminderDef; at: Date } | null;
  now: number;
}

const ReminderCtx = createContext<ReminderCenterValue | null>(null);

// Audio is only allowed after a user gesture, and ReminderProvider mounts only
// after login — so unlock it on the very first gesture of the session (the
// Google sign-in click included) from module scope.
if (typeof document !== 'undefined') {
  const unlockOnce = () => unlockReminderAudio();
  document.addEventListener('pointerdown', unlockOnce, { once: true, capture: true });
  document.addEventListener('keydown', unlockOnce, { once: true, capture: true });
}

export function useReminderCenter(): ReminderCenterValue {
  const value = useContext(ReminderCtx);
  if (!value) throw new Error('useReminderCenter must be used inside <ReminderProvider>');
  return value;
}

export function ReminderProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<ReminderSettings>(loadReminderSettings);
  const [log, setLog] = useState<ReminderLog>(loadReminderLog);
  const [active, setActive] = useState<ActiveReminder | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [permission, setPermission] = useState<ReminderPermission>(reminderPermission);
  const [now, setNow] = useState(() => Date.now());
  const [push, setPush] = useState<PushUiState>(() => {
    const support = pushSupport();
    return {
      supported: support.supported,
      insecure: support.reason === 'insecure',
      endpoint: null,
      busy: false,
      error: null,
      test: 'idle',
    };
  });

  /** `${id}:${localDay}` already handled — survives StrictMode double effects. */
  const firedKeyRef = useRef('');
  const speechTimerRef = useRef<number | null>(null);

  useEffect(() => saveReminderSettings(settings), [settings]);
  useEffect(() => saveReminderLog(log), [log]);

  useEffect(
    () => () => {
      if (speechTimerRef.current) window.clearTimeout(speechTimerRef.current);
    },
    [],
  );

  // A 15s look at the clock. Background tabs are throttled (~1 min), so the
  // grace window in dueReminders() is what keeps the alert reliable.
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, REMINDER_CHECK_MS);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, []);

  // Permission can change outside the app (browser site settings).
  useEffect(() => {
    const sync = () => setPermission(reminderPermission());
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  // Web Push: register the worker (when already allowed) and read the endpoint.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!pushSupport().supported) return;
      try {
        if (Notification.permission === 'granted') await registerPushWorker();
      } catch {
        /* registration is retried when the user enables push */
      }
      const endpoint = await getPushEndpoint();
      if (!cancelled) setPush((current) => ({ ...current, endpoint }));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep the server copy of the switches / timezone in step with the local UI.
  useEffect(() => {
    const endpoint = push.endpoint;
    if (!endpoint) return;
    const timer = window.setTimeout(() => {
      void syncPushSettings(endpoint, {
        enabled: settings.enabled,
        attendance: settings.items['attendance-email'],
        walkin: settings.items['walkin-email'],
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [push.endpoint, settings.enabled, settings.items]);

  const enablePushNow = useCallback(async () => {
    setPush((current) => ({ ...current, busy: true, error: null, test: 'idle' }));
    const result = await enablePush({
      attendance: settings.items['attendance-email'],
      walkin: settings.items['walkin-email'],
    });
    if (!result.ok) {
      setPush((current) => ({ ...current, busy: false, error: pushErrorText(result) }));
      return;
    }
    setPush((current) => ({ ...current, busy: false, endpoint: result.endpoint, error: null }));
    // The server now sends the OS notification — turn the duplicate local one off.
    setSettings((current) => ({ ...current, systemNotifications: false }));
  }, [settings.items, setSettings]);

  const disablePushNow = useCallback(async () => {
    setPush((current) => ({ ...current, busy: true, error: null, test: 'idle' }));
    const ok = await disablePush();
    setPush((current) => ({
      ...current,
      busy: false,
      endpoint: ok ? null : current.endpoint,
      error: ok ? null : 'تعذّر إيقاف الإشعارات — جرّب تاني.',
    }));
  }, []);

  const testPushNow = useCallback(async () => {
    setPush((current) => ({ ...current, test: 'sending', error: null }));
    const result = await sendTestPush();
    const detail =
      result.detail === 'no-subscription'
        ? 'مفيش اشتراك محفوظ على السيرفر — أوقف التفعيل وفعّله تاني.'
        : result.detail;
    setPush((current) => ({
      ...current,
      test: result.ok ? 'sent' : 'failed',
      error: result.ok ? null : `تعذّر إرسال إشعار التجربة${detail ? ` (${detail})` : ''}.`,
    }));
  }, []);

  const announce = useCallback(
    (def: ReminderDef) => {
      if (settings.sound) playReminderChime();
      if (settings.voice) {
        if (speechTimerRef.current) window.clearTimeout(speechTimerRef.current);
        // Let the chime land first, then speak the reminder.
        speechTimerRef.current = window.setTimeout(
          () => speakReminder(def.speech),
          settings.sound ? 1100 : 0,
        );
      }
      if (settings.systemNotifications) showReminderNotification(def);
    },
    [settings.sound, settings.voice, settings.systemNotifications],
  );

  // The scheduler: at most one reminder per local day, never twice.
  useEffect(() => {
    if (active) return;
    const nowDate = new Date(now);
    const [def] = dueReminders(nowDate, settings, log);
    if (!def) return;
    const key = `${def.id}:${localDateKey(nowDate)}`;
    if (firedKeyRef.current === key) return;
    firedKeyRef.current = key;
    setLog((current) => markReminderFired(current, def.id, nowDate));
    setActive({ def, preview: false });
    announce(def);
  }, [now, settings, log, active, announce]);

  const dismiss = useCallback(() => setActive(null), []);

  const snooze = useCallback(() => {
    if (!active) return;
    if (!active.preview) {
      setLog((current) => snoozeReminder(current, active.def.id, new Date(), settings.snoozeMinutes));
      // Allow the snoozed reminder to fire again.
      firedKeyRef.current = '';
    }
    setActive(null);
  }, [active, settings.snoozeMinutes]);

  const replay = useCallback(() => {
    if (active) announce(active.def);
  }, [active, announce]);

  const requestPermission = useCallback(() => {
    unlockReminderAudio();
    void askReminderPermission().then((result) => {
      setPermission(result);
      if (result === 'granted') setSettings((s) => ({ ...s, systemNotifications: true }));
      if (result === 'denied') setSettings((s) => ({ ...s, systemNotifications: false }));
    });
  }, []);

  const preview = useCallback(
    (def: ReminderDef) => {
      unlockReminderAudio();
      if (speechTimerRef.current) window.clearTimeout(speechTimerRef.current);
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* ignore */
      }
      setSettingsOpen(false);
      setActive({ def, preview: true });
      announce(def);
    },
    [announce],
  );

  const openSettings = useCallback(() => {
    unlockReminderAudio();
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const next = useMemo(() => nextReminder(new Date(now), settings), [now, settings]);

  const value = useMemo<ReminderCenterValue>(
    () => ({
      settings,
      setSettings,
      permission,
      settingsOpen,
      openSettings,
      closeSettings,
      requestPermission,
      preview,
      next,
      now,
    }),
    [settings, permission, settingsOpen, openSettings, closeSettings, requestPermission, preview, next, now],
  );

  return (
    <ReminderCtx.Provider value={value}>
      {children}
      {active && (
        <ReminderAlert
          active={active}
          snoozeMinutes={settings.snoozeMinutes}
          onDismiss={dismiss}
          onSnooze={snooze}
          onReplay={replay}
        />
      )}
      <ReminderSettingsModal
        open={settingsOpen}
        onClose={closeSettings}
        settings={settings}
        setSettings={setSettings}
        permission={permission}
        requestPermission={requestPermission}
        preview={preview}
        push={push}
        onEnablePush={enablePushNow}
        onDisablePush={disablePushNow}
        onTestPush={testPushNow}
      />
    </ReminderCtx.Provider>
  );
}

/* ═══════════════ Bell (header) ═══════════════ */

export function ReminderBell({ className }: { className?: string }) {
  const { settings, openSettings, next } = useReminderCenter();
  const title =
    settings.enabled && next
      ? `تذكيرات الميل — القادم ${reminderClock(next.def)} (${next.def.label})`
      : 'تذكيرات الميل';
  return (
    <button
      type="button"
      onClick={openSettings}
      title={title}
      aria-label={title}
      className={cn(
        'relative grid size-9 shrink-0 place-items-center rounded-xl border border-ink-200 text-ink-500 transition hover:bg-ink-50',
        className,
      )}
    >
      <BellRing className="size-4" />
      <span
        aria-hidden
        className={cn(
          'absolute -right-0.5 -top-0.5 size-2 rounded-full ring-2 ring-white',
          settings.enabled ? 'bg-emerald-500' : 'bg-ink-300',
        )}
      />
    </button>
  );
}

/* ═══════════════ Card (الهيكل tab) ═══════════════ */

export function ReminderSettingsCard({ className }: { className?: string }) {
  const { settings, openSettings, next, now } = useReminderCenter();
  const [expanded, setExpanded] = useState(true);
  const gap = next ? describeGap(Math.max(1, Math.round((next.at.getTime() - now) / 60000))) : '';

  return (
    <section className={cn('surface overflow-hidden', className)}>
      <div className="flex flex-wrap items-start gap-3 p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600">
          <BellRing className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-[15px] font-extrabold text-ink-900">تذكيرات الميل</h2>
            {settings.enabled ? (
              <span className="badge badge-green">
                <Volume2 className="size-3" /> مفعّلة
              </span>
            ) : (
              <span className="badge badge-gray">متوقفة</span>
            )}
          </div>
          {expanded && (
            <>
              <p className="mt-1 text-[12px] font-semibold leading-relaxed text-ink-500">
                تذكير بصوت الساعة <b className="text-ink-900">{clockLabel(11, 55)}</b> لميل شيت الحضور،
                والساعة <b className="text-ink-900">{clockLabel(18, 55)}</b> لميل الـ Walk in اليومي.
              </p>
              {settings.enabled && next ? (
                <p className="mt-2 inline-flex flex-wrap items-center gap-1.5 rounded-full bg-ink-50 px-2.5 py-1 text-[11px] font-bold text-ink-500">
                  <Clock className="size-3.5 text-brand-600" />
                  التذكير القادم: {reminderClock(next.def)} — {next.def.label} · {gap}
                </p>
              ) : (
                <p className="mt-2 text-[11px] font-bold text-ink-400">
                  فعّل التذكيرات عشان يوصلك تنبيه في الميعاد.
                </p>
              )}
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {expanded && (
            <button
              type="button"
              onClick={openSettings}
              className="btn btn-secondary text-[12px]"
            >
              <CalendarClock className="size-4" />
              إعداد التذكيرات
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((open) => !open)}
            aria-expanded={expanded}
            aria-label={expanded ? 'طي تذكيرات الميل' : 'فتح تذكيرات الميل'}
            className="grid size-9 place-items-center rounded-lg text-ink-400 transition hover:bg-ink-100 hover:text-ink-700"
          >
            <ChevronDown className={cn('size-4 transition', expanded && 'rotate-180')} />
          </button>
        </div>
      </div>
    </section>
  );
}

/* ═══════════════ Alert (in-app reminder) ═══════════════ */

function ReminderAlert({
  active,
  snoozeMinutes,
  onDismiss,
  onSnooze,
  onReplay,
}: {
  active: ActiveReminder;
  snoozeMinutes: number;
  onDismiss: () => void;
  onSnooze: () => void;
  onReplay: () => void;
}) {
  const { def, preview } = active;
  return (
    <div
      dir="rtl"
      role="alertdialog"
      aria-live="assertive"
      aria-label={def.title}
      className="anim-fade fixed inset-x-3 bottom-24 z-[105] mx-auto max-w-md sm:bottom-6"
    >
      <div className="anim-scale-in surface overflow-hidden border-brand-200 shadow-2xl">
        <div className="brand-bar h-1" />
        <div className="flex items-start gap-3 p-4">
          <span className="pulse-ring grid size-11 shrink-0 place-items-center rounded-2xl bg-brand-600 text-white">
            <BellRing className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[10.5px] font-extrabold tracking-wide text-brand-600">
              {preview ? 'تجربة التذكير' : 'تذكير بالميل'} · {reminderClock(def)}
            </p>
            <h3 className="mt-0.5 font-display text-[16px] font-extrabold leading-snug text-ink-900">
              {def.title}
            </h3>
            <p className="mt-1 text-[12.5px] font-semibold leading-relaxed text-ink-500">
              {def.message}
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="إغلاق"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-400 transition hover:bg-ink-100 hover:text-ink-900"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex gap-2 border-t border-ink-100 p-3">
          <button type="button" onClick={onDismiss} className="btn btn-primary flex-1 text-[12.5px]">
            <Check className="size-4" />
            تم
          </button>
          <button type="button" onClick={onSnooze} className="btn btn-neutral flex-1 text-[12.5px]">
            <Clock className="size-4" />
            بعد {snoozeMinutes} دقايق
          </button>
          <button
            type="button"
            onClick={onReplay}
            aria-label="إعادة الصوت"
            title="إعادة الصوت"
            className="btn btn-neutral !px-3"
          >
            <Volume2 className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ═══════════════ Settings modal ═══════════════ */

function ReminderSettingsModal({
  open,
  onClose,
  settings,
  setSettings,
  permission,
  requestPermission,
  preview,
  push,
  onEnablePush,
  onDisablePush,
  onTestPush,
}: {
  open: boolean;
  onClose: () => void;
  settings: ReminderSettings;
  setSettings: Dispatch<SetStateAction<ReminderSettings>>;
  permission: ReminderPermission;
  requestPermission: () => void;
  preview: (def: ReminderDef) => void;
  push: PushUiState;
  onEnablePush: () => void;
  onDisablePush: () => void;
  onTestPush: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="تذكيرات الميل"
      subtitle="تنبيه بصوت في المواعيد المحددة"
    >
      <div className="space-y-3 p-4">
        <div className="rounded-2xl border border-ink-100">
          <SwitchRow
            icon={<Bell className="size-5" />}
            title="تشغيل التذكيرات"
            subtitle="تذكير يومي في المواعيد المحددة"
            checked={settings.enabled}
            onChange={(value) => setSettings((s) => ({ ...s, enabled: value }))}
          />
        </div>

        <div className="divide-y divide-ink-100 overflow-hidden rounded-2xl border border-ink-100">
          {REMINDERS.map((def) => (
            <div
              key={def.id}
              className={cn(
                'flex items-center gap-3 p-4 transition',
                !settings.enabled && 'opacity-60',
              )}
            >
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600">
                <CalendarClock className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-extrabold text-ink-900">{def.label}</p>
                <p className="mt-0.5 text-[11px] font-semibold text-ink-400">
                  {reminderClock(def)} كل يوم
                </p>
              </div>
              <Switch
                checked={settings.items[def.id]}
                disabled={!settings.enabled}
                label={def.label}
                onChange={(value) =>
                  setSettings((s) => ({ ...s, items: { ...s.items, [def.id]: value } }))
                }
              />
            </div>
          ))}
        </div>

        <div className="divide-y divide-ink-100 overflow-hidden rounded-2xl border border-ink-100">
          <SwitchRow
            icon={<Volume2 className="size-5" />}
            title="نغمة التذكير"
            subtitle="نغمة قصيرة في ميعاد التذكير"
            checked={settings.sound}
            disabled={!settings.enabled}
            onChange={(value) => setSettings((s) => ({ ...s, sound: value }))}
          />
          <SwitchRow
            icon={settings.voice ? <Mic className="size-5" /> : <MicOff className="size-5" />}
            title="التذكير بصوت عربي"
            subtitle="رسالة صوتية بجانب النغمة (لو الجهاز بيدعم صوت عربي)"
            checked={settings.voice}
            disabled={!settings.enabled}
            onChange={(value) => setSettings((s) => ({ ...s, voice: value }))}
          />
        </div>

        <div className="rounded-2xl border border-ink-100 p-4">
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink-50 text-ink-500">
              <BellRing className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-extrabold text-ink-900">إشعار المتصفح</p>
              <p className="mt-0.5 text-[11px] font-semibold leading-snug text-ink-400">
                {permission === 'granted'
                  ? 'مفعّل — هيظهر إشعار برّه صفحة التطبيق كمان.'
                  : permission === 'denied'
                    ? 'مقفول من إعدادات المتصفح — افتح إعدادات الموقع واسمح بالإشعارات.'
                    : permission === 'unsupported'
                      ? 'المتصفح ده مش بيدعم إشعارات النظام — التنبيه هيظهر جوه التطبيق.'
                      : 'اسمح بالإشعارات عشان يظهر تنبيه حتى لو على تاب تاني.'}
              </p>
            </div>
            {permission === 'granted' ? (
              <span className="badge badge-green shrink-0">مفعّل</span>
            ) : permission === 'denied' ? (
              <span className="badge badge-red shrink-0">مقفول</span>
            ) : permission === 'unsupported' ? (
              <span className="badge badge-gray shrink-0">غير متاح</span>
            ) : (
              <button
                type="button"
                onClick={requestPermission}
                className="btn btn-secondary shrink-0 !px-3 !py-2 !text-[12px]"
              >
                <Send className="size-3.5" />
                تفعيل
              </button>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-ink-100 p-4">
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600">
              <Smartphone className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-extrabold text-ink-900">
                إشعارات Web Push
                <span className="badge badge-blue">والتطبيق مقفول</span>
              </p>
              <p className="mt-0.5 text-[11px] font-semibold leading-snug text-ink-400">
                {!push.supported
                  ? push.insecure
                    ? 'محتاجة HTTPS — افتح التطبيق على رابطه الرسمي.'
                    : 'المتصفح ده مش بيدعم Web Push. جرّب Chrome/Edge، أو Safari مع التطبيق مثبّت على الشاشة.'
                  : push.endpoint
                    ? 'مفعّلة على الجهاز ده — السيرفر بيبعت التذكير في ميعاده حتى لو التطبيق مقفول.'
                    : 'فعّلها عشان يوصلك إشعار على الموبايل/الكمبيوتر في الميعاد حتى لو التطبيق مقفول.'}
              </p>
            </div>
            {push.endpoint ? (
              <button
                type="button"
                onClick={onDisablePush}
                disabled={push.busy}
                className="btn btn-neutral shrink-0 !px-3 !py-2 !text-[12px]"
              >
                إيقاف
              </button>
            ) : (
              <button
                type="button"
                onClick={onEnablePush}
                disabled={!push.supported || push.busy}
                className="btn btn-primary shrink-0 !px-3 !py-2 !text-[12px]"
              >
                {push.busy ? 'جارٍ التفعيل…' : 'تفعيل'}
              </button>
            )}
          </div>
          {push.endpoint && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onTestPush}
                disabled={push.test === 'sending'}
                className="btn btn-neutral !py-2 !text-[12px]"
              >
                <BellRing className="size-3.5" />
                {push.test === 'sending' ? 'جارٍ الإرسال…' : 'جرّب إشعار Web Push'}
              </button>
              {push.test === 'sent' && <span className="badge badge-green">اتبعت — استنى الإشعار</span>}
              {push.test === 'failed' && <span className="badge badge-red">فشل الإرسال</span>}
            </div>
          )}
          {push.error && (
            <p className="mt-2 text-[11px] font-bold leading-snug text-brand-600">{push.error}</p>
          )}
          <p className="mt-2 text-[10.5px] font-semibold leading-relaxed text-ink-400">
            آيفون: لازم تضيف التطبيق للشاشة الرئيسية (iOS 16.4+) الأول. أندرويد وكروم بيشتغلوا
            مباشرة. التذكير بيتبعت من السيرفر كل دقيقة ومرة واحدة بس في اليوم لكل تذكير.
          </p>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {REMINDERS.map((def) => (
            <button
              key={def.id}
              type="button"
              onClick={() => preview(def)}
              className="btn btn-neutral text-[12px]"
            >
              <Play className="size-3.5" />
              جرّب صوت: {def.label}
            </button>
          ))}
        </div>

        <p className="rounded-xl bg-ink-50 px-3 py-2.5 text-[11px] font-semibold leading-relaxed text-ink-400">
          التذكير الجوه التطبيق بيشتغل والتطبيق مفتوح (تاب في المتصفح أو التطبيق مثبّت على الشاشة)،
          ولو فتحت التطبيق بعد الميعاد خلال {REMINDER_GRACE_MINUTES} دقيقة هيظهر فوراً. Web Push
          بيكمّل لما التطبيق يكون مقفول: السيرفر بيبعت الإشعار في ميعاده. الصوت محتاج أول لمسة في
          التطبيق عشان المتصفح يسمح بالتشغيل.
        </p>
      </div>
    </Modal>
  );
}

function SwitchRow({
  icon,
  title,
  subtitle,
  checked,
  onChange,
  disabled,
}: {
  icon: ReactNode;
  title: string;
  subtitle?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className={cn('flex items-center gap-3 p-4 transition', disabled && 'opacity-60')}>
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink-50 text-ink-500">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-extrabold text-ink-900">{title}</p>
        {subtitle && (
          <p className="mt-0.5 text-[11px] font-semibold leading-snug text-ink-400">{subtitle}</p>
        )}
      </div>
      <Switch checked={checked} onChange={onChange} disabled={disabled} label={title} />
    </div>
  );
}

function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <label
      className={cn(
        'relative inline-flex shrink-0 items-center',
        disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
      )}
    >
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        aria-label={label}
      />
      <span
        aria-hidden
        className={cn(
          'relative h-6 w-11 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-focus-visible:ring-offset-2',
          checked ? 'bg-brand-600' : 'bg-ink-200',
        )}
      >
        <span
          className={cn(
            'absolute top-1 size-4 rounded-full bg-white shadow transition-all',
            checked ? 'start-1' : 'end-1',
          )}
        />
      </span>
    </label>
  );
}
