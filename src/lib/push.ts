// ─── Amer Group · Web Push (real push notifications) ───
//
// The browser side of the reminders that keep working when the app is closed:
//   1. register /push-sw.js (push-only worker, no caching),
//   2. request Notification permission and subscribe with the VAPID key,
//   3. store the subscription + this device's timezone in Supabase
//      (`push_subscriptions`, via SECURITY DEFINER RPCs),
//   4. pg_cron invokes the `push-reminders` edge function every minute; at
//      11:55 / 18:55 local it pushes «ابعت ميل شيت الحضور» / «ميل الـ Walk in».
//
// Nothing here is needed for the in-app reminder — the two paths are
// independent, so the app still reminds you when it is open even offline.

import { supabase } from './supabase';
import {
  VAPID_PUBLIC_KEY,
  deviceTimeZone,
  urlBase64ToUint8Array,
} from './pushUtils';

export const PUSH_SW_URL = '/push-sw.js';

export interface PushSupport {
  supported: boolean;
  reason?: 'insecure' | 'unsupported';
}

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { supported: false, reason: 'unsupported' };
  }
  if (!window.isSecureContext) return { supported: false, reason: 'insecure' };
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { supported: false, reason: 'unsupported' };
  }
  return { supported: true };
}

export type EnablePushResult =
  | { ok: true; endpoint: string }
  | {
      ok: false;
      reason: 'insecure' | 'unsupported' | 'denied' | 'default' | 'error';
      detail?: string;
    };

export interface PushFlags {
  attendance: boolean;
  walkin: boolean;
}

const workerOf = (
  registration: ServiceWorkerRegistration | undefined,
): ServiceWorker | null =>
  registration?.active ?? registration?.waiting ?? registration?.installing ?? null;

const isPushWorker = (registration: ServiceWorkerRegistration | undefined): boolean =>
  Boolean(workerOf(registration)?.scriptURL.endsWith(PUSH_SW_URL));

/** Resolve once the worker is activated (10s guard — `serviceWorker.ready` can hang). */
function waitForActivation(registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.active) return Promise.resolve();
  const worker = workerOf(registration);
  if (!worker) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      worker.removeEventListener('statechange', onChange);
      reject(new Error('service worker activation timeout'));
    }, 10000);
    const onChange = () => {
      if (worker.state === 'activated') {
        window.clearTimeout(timer);
        worker.removeEventListener('statechange', onChange);
        resolve();
      }
    };
    worker.addEventListener('statechange', onChange);
  });
}

export async function registerPushWorker(): Promise<ServiceWorkerRegistration> {
  const registration = await navigator.serviceWorker.register(PUSH_SW_URL, { scope: '/' });
  await waitForActivation(registration);
  return registration;
}

export async function findPushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupport().supported) return null;
  try {
    const direct = await navigator.serviceWorker.getRegistration(PUSH_SW_URL);
    if (isPushWorker(direct)) return direct ?? null;
    const all = await navigator.serviceWorker.getRegistrations();
    return all.find(isPushWorker) ?? null;
  } catch {
    return null;
  }
}

/** The current browser subscription endpoint, or null. */
export async function getPushEndpoint(): Promise<string | null> {
  const registration = await findPushRegistration();
  if (!registration) return null;
  try {
    const subscription = await registration.pushManager.getSubscription();
    return subscription?.endpoint ?? null;
  } catch {
    return null;
  }
}

/**
 * Ask for permission, subscribe this browser and store the subscription in
 * Supabase. Must be called from a user tap (permission prompt + iOS rule).
 */
export async function enablePush(flags: PushFlags): Promise<EnablePushResult> {
  const support = pushSupport();
  if (!support.supported) return { ok: false, reason: support.reason ?? 'unsupported' };

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return { ok: false, reason: permission === 'denied' ? 'denied' : 'default' };
    }

    const registration = await registerPushWorker();
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }

    const json = subscription.toJSON();
    const p256dh = json.keys?.p256dh ?? '';
    const auth = json.keys?.auth ?? '';
    if (!p256dh || !auth) {
      return { ok: false, reason: 'error', detail: 'missing subscription keys' };
    }

    const { error } = await supabase.rpc('register_push_subscription', {
      p_endpoint: subscription.endpoint,
      p_p256dh: p256dh,
      p_auth: auth,
      p_timezone: deviceTimeZone(),
      p_attendance: flags.attendance,
      p_walkin: flags.walkin,
    });
    if (error) return { ok: false, reason: 'error', detail: error.message };

    return { ok: true, endpoint: subscription.endpoint };
  } catch (error) {
    return {
      ok: false,
      reason: 'error',
      detail: (error as Error)?.message ?? String(error),
    };
  }
}

/** Push the reminder switches / timezone to the server. */
export async function syncPushSettings(
  endpoint: string,
  settings: { enabled: boolean } & PushFlags,
): Promise<boolean> {
  const { error } = await supabase.rpc('update_push_subscription', {
    p_endpoint: endpoint,
    p_timezone: deviceTimeZone(),
    p_enabled: settings.enabled,
    p_attendance: settings.attendance,
    p_walkin: settings.walkin,
  });
  return !error;
}

/** Remove the server row and unsubscribe this browser. */
export async function disablePush(): Promise<boolean> {
  if (!pushSupport().supported) return true;
  try {
    const registration = await findPushRegistration();
    if (!registration) return true;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      await supabase.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
      await subscription.unsubscribe();
    }
    return true;
  } catch {
    return false;
  }
}

/** «جرّب إشعار» — the edge function pushes to this user's devices only. */
export async function sendTestPush(): Promise<{ ok: boolean; detail?: string }> {
  try {
    const { data, error } = await supabase.functions.invoke('push-reminders', {
      body: { test: true },
    });
    if (error) {
      let detail = error.message;
      try {
        const context = (error as { context?: Response }).context;
        if (context) {
          const body = (await context.json()) as { error?: string };
          detail = body?.error ?? detail;
        }
      } catch {
        /* keep the generic message */
      }
      return { ok: false, detail };
    }
    const payload = data as { ok?: boolean; error?: string } | null;
    return { ok: Boolean(payload?.ok), detail: payload?.error };
  } catch (error) {
    return { ok: false, detail: (error as Error)?.message ?? String(error) };
  }
}
