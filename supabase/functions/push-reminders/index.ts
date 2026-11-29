// ─── Amer Group · push-reminders (Supabase Edge Function) ───
//
// Invoked every minute by pg_cron (see docs/PUSH_SETUP.md). At 11:55 and 18:55
// in each subscriber's own timezone it sends a real Web Push notification:
//   • 11:55 → «ابعت ميل شيت الحضور»
//   • 18:55 → «ابعت ميل الـ Walk in اليومي»
//
// Auth:
//   • cron → header «x-cron-secret» = PUSH_CRON_SECRET (set via create_secrets)
//   • app  → «Authorization: Bearer <user JWT>» with body { "test": true }
//            (the «جرّب الإشعار» button) — sends only to that user's devices.
//
// This file is NOT part of the Vite bundle; it is deployed to Supabase.

import { createClient } from 'npm:@supabase/supabase-js@2';
// web-push ships without types in the npm package.
// @ts-ignore
import webpush from 'npm:web-push@3.6.7';

interface SlotConfig {
  slot: 'attendance' | 'walkin';
  hour: number;
  minute: number;
  flag: 'attendance_enabled' | 'walkin_enabled';
  title: string;
  body: string;
  tag: string;
}

const SLOTS: SlotConfig[] = [
  {
    slot: 'attendance',
    hour: 11,
    minute: 55,
    flag: 'attendance_enabled',
    title: 'ابعت ميل شيت الحضور',
    body: 'الساعة 11:55 صباحاً — وقت إرسال شيت الحضور.',
    tag: 'amer-attendance-email',
  },
  {
    slot: 'walkin',
    hour: 18,
    minute: 55,
    flag: 'walkin_enabled',
    title: 'ابعت ميل الـ Walk in اليومي',
    body: 'الساعة 6:55 مساءً — وقت إرسال تقرير الـ Walk in اليومي.',
    tag: 'amer-walkin-email',
  },
];

/** Still fire if the cron/invocation lands a few minutes late (cold starts). */
const WINDOW_MINUTES = 5;
const DEFAULT_TIMEZONE = 'Africa/Cairo';

interface Row {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  timezone: string | null;
  enabled: boolean;
  attendance_enabled: boolean;
  walkin_enabled: boolean;
}

interface LocalTime {
  hour: number;
  minute: number;
  /** Local calendar day (YYYY-MM-DD) — the once-per-day dedupe key. */
  date: string;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

const safeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

/* ═══════════════ Local time per subscriber ═══════════════ */

function localTime(timeZone: string | null, at: Date): LocalTime {
  let zone = timeZone?.trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(at);
  } catch {
    zone = DEFAULT_TIMEZONE;
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);
  const value = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  const year = value('year');
  const month = value('month');
  const day = value('day');
  return {
    hour: value('hour') % 24,
    minute: value('minute'),
    date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

const dueFor = (slot: SlotConfig, local: LocalTime): boolean =>
  local.hour === slot.hour &&
  local.minute >= slot.minute &&
  local.minute < slot.minute + WINDOW_MINUTES;

/* ═══════════════ VAPID + Supabase admin ═══════════════ */

const VAPID_PUBLIC_KEY = Deno.env.get('VAPID_PUBLIC_KEY') ?? '';
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY') ?? '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@amergroup.com';

let vapidReady = false;
try {
  if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    vapidReady = true;
  }
} catch (error) {
  console.error('Invalid VAPID configuration', error);
}

const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
);

/* ═══════════════ Sending ═══════════════ */

type SendResult = 'ok' | 'gone' | 'failed';

async function pushTo(row: Row, payload: Record<string, unknown>): Promise<SendResult> {
  try {
    // Encrypt + sign locally, then POST with fetch (Deno's fetch is reliable;
    // web-push's own https transport is not needed).
    const details = webpush.generateRequestDetails(
      { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
      JSON.stringify(payload),
      { TTL: 6 * 60 * 60, urgency: 'high' },
    );
    const headers: Record<string, string> = { ...details.headers };
    delete headers['Content-Length'];
    delete headers['content-length'];
    const response = await fetch(details.endpoint, {
      method: details.method || 'POST',
      headers,
      body: details.body,
    });
    if (response.ok) return 'ok';
    if (response.status === 404 || response.status === 410) return 'gone';
    console.error('push rejected', response.status, await response.text().catch(() => ''));
    return 'failed';
  } catch (error) {
    console.error('push error', (error as Error)?.message ?? error);
    return 'failed';
  }
}

/* ═══════════════ Scheduled run (pg_cron) ═══════════════ */

async function runScheduled(url: URL): Promise<Response> {
  const now = new Date();
  const dryRun = url.searchParams.get('dryRun') === '1';

  const { data, error } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth, timezone, enabled, attendance_enabled, walkin_enabled')
    .eq('enabled', true);
  if (error) return json({ error: 'read-failed', detail: error.message }, 500);

  const rows = (data ?? []) as Row[];
  const due: { row: Row; slot: SlotConfig; local: LocalTime }[] = [];
  for (const row of rows) {
    const local = localTime(row.timezone, now);
    for (const slot of SLOTS) {
      if (!row[slot.flag]) continue;
      if (dueFor(slot, local)) due.push({ row, slot, local });
    }
  }

  if (dryRun) {
    return json({
      ok: true,
      mode: 'dryRun',
      now: now.toISOString(),
      subscriptions: rows.length,
      due: due.map(({ row, slot, local }) => ({
        id: row.id,
        slot: slot.slot,
        timezone: row.timezone || DEFAULT_TIMEZONE,
        localTime: `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`,
        localDate: local.date,
      })),
    });
  }

  let sent = 0;
  let failed = 0;
  let removed = 0;

  for (const { row, slot, local } of due) {
    // Atomic once-per-local-day claim, so a retried invocation cannot double-send.
    const { data: claimed, error: claimError } = await admin.rpc('claim_push_slot', {
      p_id: row.id,
      p_slot: slot.slot,
      p_day: local.date,
    });
    if (claimError) {
      console.error('claim failed', claimError.message);
      failed += 1;
      continue;
    }
    if (claimed !== true) continue;

    const result = await pushTo(row, {
      title: slot.title,
      body: slot.body,
      tag: slot.tag,
      url: '/',
    });
    if (result === 'ok') {
      sent += 1;
      continue;
    }
    if (result === 'gone') {
      removed += 1;
      await admin.from('push_subscriptions').delete().eq('id', row.id);
      continue;
    }
    failed += 1;
    // Allow the next minute inside the window to retry.
    await admin.rpc('release_push_slot', { p_id: row.id, p_slot: slot.slot });
  }

  return json({ ok: true, mode: 'scheduled', checked: rows.length, due: due.length, sent, failed, removed });
}

/* ═══════════════ Self test (cron secret) ═══════════════ */
//
// `?selfTest=1` encrypts + VAPID-signs a throwaway payload without sending it.
// Used to verify the VAPID keys and the web-push runtime after deployment.

async function runSelfTest(): Promise<Response> {
  try {
    const pair = (await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    )) as CryptoKeyPair;
    const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    const auth = new Uint8Array(16);
    crypto.getRandomValues(auth);
    const b64u = (bytes: Uint8Array): string =>
      btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const details = webpush.generateRequestDetails(
      {
        endpoint: 'https://example.invalid/push/self-test',
        keys: { p256dh: b64u(publicKey), auth: b64u(auth) },
      },
      JSON.stringify({ title: 'self test' }),
      { TTL: 60 },
    );
    return json({
      ok: true,
      mode: 'selfTest',
      encrypted: Boolean(details?.body?.length),
      payloadBytes: details?.body?.length ?? 0,
      headers: Object.keys(details?.headers ?? {}),
    });
  } catch (error) {
    return json(
      { ok: false, mode: 'selfTest', error: (error as Error)?.message ?? String(error) },
      500,
    );
  }
}

/* ═══════════════ Test push (signed-in user) ═══════════════ */

async function runTest(request: Request, body: Record<string, unknown>): Promise<Response> {
  if (body.test !== true) return json({ error: 'bad-request' }, 400);

  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return json({ error: 'not-signed-in' }, 401);
  const { data: userData, error: userError } = await admin.auth.getUser(token);
  if (userError || !userData?.user) return json({ error: 'not-signed-in' }, 401);

  const { data, error } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth, timezone, enabled, attendance_enabled, walkin_enabled')
    .eq('user_id', userData.user.id)
    .eq('enabled', true);
  if (error) return json({ error: 'read-failed', detail: error.message }, 500);

  const rows = (data ?? []) as Row[];
  if (!rows.length) return json({ ok: false, error: 'no-subscription' }, 404);

  const results: SendResult[] = [];
  for (const row of rows) {
    const result = await pushTo(row, {
      title: '🔔 إشعارات Web Push شغالة',
      body: 'ده إشعار تجربة من Amer Group — التذكيرات هتوصلك في مواعيدها حتى لو التطبيق مقفول.',
      tag: 'amer-test',
      url: '/',
    });
    if (result === 'gone') await admin.from('push_subscriptions').delete().eq('id', row.id);
    results.push(result);
  }

  return json({
    ok: results.includes('ok'),
    sent: results.filter((result) => result === 'ok').length,
    total: rows.length,
  });
}

/* ═══════════════ Entry point ═══════════════ */

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (request.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
  if (!vapidReady) return json({ error: 'vapid-not-configured' }, 500);

  const cronSecret = Deno.env.get('PUSH_CRON_SECRET') ?? '';
  const supplied = request.headers.get('x-cron-secret') ?? '';
  const isCron = cronSecret.length > 0 && safeEqual(supplied, cronSecret);

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    /* cron sends no body */
  }

  const url = new URL(request.url);

  try {
    if (isCron) {
      if (url.searchParams.get('selfTest') === '1') return await runSelfTest();
      return await runScheduled(url);
    }
    return await runTest(request, body);
  } catch (error) {
    console.error('push-reminders failed', error);
    return json({ error: 'internal', detail: (error as Error)?.message ?? String(error) }, 500);
  }
});
