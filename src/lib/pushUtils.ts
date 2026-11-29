// ─── Amer Group · Web Push helpers that do not touch the DOM ───
//
// Kept separate from push.ts so Node tests can import them without booting
// supabase-js / service workers.

/** Each device stores its own IANA timezone with its subscription. */
export const DEFAULT_PUSH_TIMEZONE = 'Africa/Cairo';

/**
 * VAPID public key — designed to be shipped to browsers. The matching PRIVATE
 * key lives only in Supabase secrets (VAPID_PRIVATE_KEY) and is used by the
 * push-reminders edge function.
 */
export const VAPID_PUBLIC_KEY =
  'BK55-UUJ7EGTV6NoAr5KtgCpzbQ4ogIikAVOvcLOW3HrHi8A4aSwV_IUvFXjmpb4vdX5imK5XwFuBbB4R708yVc';

/** Validate an IANA timezone, falling back to Cairo. */
export function normalizeTimeZone(value: string | null | undefined): string {
  const candidate = value?.trim();
  if (!candidate) return DEFAULT_PUSH_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: candidate }).format(new Date(0));
    return candidate;
  } catch {
    return DEFAULT_PUSH_TIMEZONE;
  }
}

/** The IANA timezone of this device (e.g. «Africa/Cairo»). */
export function deviceTimeZone(): string {
  try {
    return normalizeTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return DEFAULT_PUSH_TIMEZONE;
  }
}

/**
 * VAPID keys and `applicationServerKey` use base64url; the Push API needs the
 * raw bytes.
 */
export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalized);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
