import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Cloud, CloudOff, Download, Loader2, MessageCircle, Plus, Trash2, Undo2, UserPlus } from 'lucide-react';
import * as XLSX from 'xlsx-js-style';
import { formatTime } from '../lib/walkin';
import {
  branchForAccount,
  buildFrontDeskWorkbook,
  DEFAULT_FRONT_DESK_REASON,
  frontDeskExportFilename,
  isSalesInterviewReason,
  isWalkInReason,
  REASON_OPTIONS,
  RECEPTION_STAFF,
  requiresUnitNumber,
} from '../lib/frontDesk';
import type { FrontDeskBranch, FrontDeskClient } from '../lib/frontDesk';
import { SectionTitle } from './ui';
import { SearchableNameSelect } from './SearchableNameSelect';
import { readDailyWalkins, saveDailyWalkins } from '../lib/dailyWalkin';
import { getSyncConfig, pullRemote, pushRemote, subscribeRemote, supportsAccountScopedRows, syncNow } from '../lib/sync';
import { nextLocalRevision } from '../lib/syncRevision';
import {
  clearFrontDeskSnapshot,
  frontDeskClientsFromSnapshot,
  frontDeskSnapshotKey,
  frontDeskSyncAccount,
  loadFrontDeskSyncState,
  markFrontDeskSyncInitialized,
  mergeFrontDeskSnapshots,
  normalizeFrontDeskSyncSnapshot,
  persistFrontDeskSyncState,
  putFrontDeskClient,
  removeFrontDeskClient,
} from '../lib/frontDeskSync';
import type { FrontDeskSyncSnapshot } from '../lib/frontDeskSync';

/** Shared bridge: a WALK IN registration publishes the name, optional mobile,
 * and arrival time so the Porsaid report form can auto-fill available details. */
export const WALKIN_PREFILL_EVENT = 'amer:walkin-prefill';

export interface WalkInPrefill {
  name: string;
  mobile: string;
  /** Registration time as ISO (single source of truth for Arrival time). */
  createdAt?: string;
  at: number;
  id: string;
}

export const walkinPrefillKey = (account: string) => `amer-last-walkin-${account.toLowerCase()}`;

export const readWalkInPrefill = (account: string): WalkInPrefill | null => {
  try {
    const raw = localStorage.getItem(walkinPrefillKey(account));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WalkInPrefill;
    if (typeof parsed?.name !== 'string' || !parsed.name.trim()) return null;
    return { ...parsed, mobile: typeof parsed.mobile === 'string' ? parsed.mobile : '' };
  } catch {
    return null;
  }
};

export const clearWalkInPrefill = (account: string) => {
  try {
    localStorage.removeItem(walkinPrefillKey(account));
  } catch {
    /* ignore */
  }
};

type ClientSyncStatus = 'connecting' | 'syncing' | 'synced' | 'offline' | 'unsupported';

const FRONT_DESK_POLL_VISIBLE_MS = 15000;
const FRONT_DESK_POLL_HIDDEN_MS = 60000;

/** Normalize a local mobile number to the international WhatsApp format (Egypt +20). */
const waNumber = (mobile: string) => {
  let d = mobile.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = `20${d.slice(1)}`;
  if (!d.startsWith('20')) d = `20${d}`;
  return d;
};

/** The welcome message sent to the customer's WhatsApp with their queue number. */
export const waMessage = (queueNum: number) =>
  'أهلًا بحضرتك 👋\n\n' +
  'شكرًا لزيارتك (Amer Group)\n\n' +
  'تم تسجيل حضورك بنجاح، وحضرتك الآن في انتظار دورك.\n' +
  `رقم حضرتك هو : #${queueNum}\n\n` +
  'شكرًا لثقتك بنا، ونتمنى لك زيارة موفقة 🤝';

/** Different message for walk-in (no queue number) customers. */
export const WALK_IN_WA_MESSAGE =
  'أهلًا بحضرتك 👋\n\n' +
  'شكرًا لزيارتك [Amer Group] 🏢\n\n' +
  'تم تسجيل حضورك، وحضرتك حاليًا في انتظار دورك مع أحد مستشاري المبيعات لدينا.\n\n' +
  'نشكرك على انتظارك، ونسعد دائمًا بخدمتك 🤝';

const Field = ({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) => (
  <div className="min-w-0">
    <label htmlFor={htmlFor} className="field-label">{label}</label>
    {children}
  </div>
);

const initialForm = (account: string) => ({
  name: '',
  mobile: '',
  salesName: '',
  unit: '',
  reasonChoice: DEFAULT_FRONT_DESK_REASON,
  reasonCustom: '',
  staff: RECEPTION_STAFF[0],
  branch: branchForAccount(account),
});

export function ClientRegistration({
  account,
  salesNames,
  syncGeneration = 0,
}: {
  account: string;
  salesNames: string[];
  /** Reconnect the client-list subscription when the app reconnects to Supabase. */
  syncGeneration?: number;
}) {
  const [initialSyncState] = useState(() => loadFrontDeskSyncState(account));
  const [syncSnapshot, setSyncSnapshot] = useState<FrontDeskSyncSnapshot>(initialSyncState.snapshot);
  const syncSnapshotRef = useRef(syncSnapshot);
  const initializedRef = useRef(initialSyncState.initialized);
  const remoteRevisionRef = useRef(0);
  const inFlightRef = useRef(false);
  const rerunRef = useRef(false);
  const dirtyRef = useRef(false);
  const localChangeSeqRef = useRef(0);
  const syncTimerRef = useRef<number | null>(null);
  const syncRef = useRef<() => Promise<void>>(async () => {});
  const scheduleSyncRef = useRef<(delay?: number) => void>(() => {});
  const [clientSyncStatus, setClientSyncStatus] = useState<ClientSyncStatus>('connecting');
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  const remoteAccount = frontDeskSyncAccount(account);
  const clients = useMemo(() => frontDeskClientsFromSnapshot(syncSnapshot), [syncSnapshot]);
  const [form, setForm] = useState(() => initialForm(account));
  const [salesNameQuery, setSalesNameQuery] = useState('');
  const [error, setError] = useState('');
  const [justSaved, setJustSaved] = useState<number | null>(null);
  const [lastSavedHasMobile, setLastSavedHasMobile] = useState(false);
  const [lastWasWalkIn, setLastWasWalkIn] = useState(false);
  const [lastWalkInBranch, setLastWalkInBranch] = useState<FrontDeskBranch>(() => branchForAccount(account));

  scheduleSyncRef.current = (delay = 350) => {
    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      void syncRef.current();
    }, delay);
  };

  const applySnapshot = (next: FrontDeskSyncSnapshot) => {
    syncSnapshotRef.current = next;
    setSyncSnapshot(next);
    persistFrontDeskSyncState(account, next);
  };

  const commitSnapshot = (next: FrontDeskSyncSnapshot) => {
    applySnapshot(next);
    localChangeSeqRef.current += 1;
    dirtyRef.current = true;
    setClientSyncStatus('syncing');
    if (inFlightRef.current) rerunRef.current = true;
    else scheduleSyncRef.current();
  };

  const nextClientRevision = (id?: string) => {
    const snapshot = syncSnapshotRef.current;
    const recordRevision = id
      ? snapshot.records[id]?.revision ?? 0
      : Math.max(0, ...Object.values(snapshot.records).map((record) => record.revision));
    return nextLocalRevision(
      Math.max(remoteRevisionRef.current, snapshot.clearRevision, recordRevision),
      syncNow(),
    );
  };

  const syncClients = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) {
      rerunRef.current = true;
      return;
    }
    const config = getSyncConfig(account);
    if (!supportsAccountScopedRows(config)) {
      setClientSyncStatus('unsupported');
      return;
    }

    inFlightRef.current = true;
    setClientSyncStatus('syncing');
    try {
      // Each row is independently mergeable, so even overlapping registrations
      // survive a revision race instead of one device replacing the other's list.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const remote = await pullRemote(remoteAccount, undefined, config);
        const localSnapshot = syncSnapshotRef.current;
        const changeSeq = localChangeSeqRef.current;

        if (!remote) {
          // No row exists yet (or the read failed). An unsuccessful guarded
          // write is retried by the next poll / foreground event.
          const stamp = nextLocalRevision(remoteRevisionRef.current, syncNow());
          const result = await pushRemote(remoteAccount, localSnapshot, stamp, config);
          if (result === 'stale') continue;
          if (result === 'failed') {
            setClientSyncStatus('offline');
            return;
          }
          remoteRevisionRef.current = stamp;
          persistFrontDeskSyncState(account, localSnapshot);
          if (!initializedRef.current) {
            markFrontDeskSyncInitialized(account);
            initializedRef.current = true;
          }
          if (changeSeq === localChangeSeqRef.current) {
            dirtyRef.current = false;
            setClientSyncStatus('synced');
          } else {
            dirtyRef.current = true;
            rerunRef.current = true;
          }
          return;
        }

        remoteRevisionRef.current = Math.max(remoteRevisionRef.current, remote.updatedAt);
        const remoteSnapshot = normalizeFrontDeskSyncSnapshot(remote.payload, account);
        const merged = mergeFrontDeskSnapshots(localSnapshot, remoteSnapshot);
        const localKey = frontDeskSnapshotKey(localSnapshot);
        const remoteKey = frontDeskSnapshotKey(remoteSnapshot);
        const mergedKey = frontDeskSnapshotKey(merged);

        if (mergedKey !== localKey || !initializedRef.current) applySnapshot(merged);
        if (mergedKey === remoteKey) {
          if (!initializedRef.current) {
            markFrontDeskSyncInitialized(account);
            initializedRef.current = true;
          }
          dirtyRef.current = false;
          setClientSyncStatus('synced');
          return;
        }

        const mergeSeq = localChangeSeqRef.current;
        const stamp = nextLocalRevision(Math.max(remote.updatedAt, remoteRevisionRef.current), syncNow());
        const result = await pushRemote(remoteAccount, merged, stamp, config);
        if (result === 'stale') continue;
        if (result === 'failed') {
          dirtyRef.current = true;
          setClientSyncStatus('offline');
          return;
        }

        remoteRevisionRef.current = stamp;
        persistFrontDeskSyncState(account, merged);
        if (!initializedRef.current) {
          markFrontDeskSyncInitialized(account);
          initializedRef.current = true;
        }
        if (mergeSeq === localChangeSeqRef.current) {
          dirtyRef.current = false;
          setClientSyncStatus('synced');
        } else {
          dirtyRef.current = true;
          rerunRef.current = true;
        }
        return;
      }
      rerunRef.current = true;
    } catch {
      setClientSyncStatus('offline');
    } finally {
      inFlightRef.current = false;
      if (rerunRef.current) {
        rerunRef.current = false;
        scheduleSyncRef.current(500);
      }
    }
  }, [account, remoteAccount]);
  syncRef.current = syncClients;

  useEffect(() => {
    const config = getSyncConfig(account);
    if (!supportsAccountScopedRows(config)) {
      setClientSyncStatus('unsupported');
      return;
    }
    const pullLatest = () => void syncRef.current();
    const unsubscribe = subscribeRemote(remoteAccount, pullLatest, config);
    const onVisible = () => {
      const visible = typeof document === 'undefined' || !document.hidden;
      setPageVisible(visible);
      if (visible) pullLatest();
    };
    const onOnline = () => pullLatest();
    window.addEventListener('focus', onVisible);
    window.addEventListener('pageshow', onVisible);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    pullLatest();
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    };
  }, [account, remoteAccount, syncGeneration]);

  useEffect(() => {
    const timer = window.setInterval(
      () => void syncRef.current(),
      pageVisible ? FRONT_DESK_POLL_VISIBLE_MS : FRONT_DESK_POLL_HIDDEN_MS,
    );
    return () => window.clearInterval(timer);
  }, [pageVisible]);

  const finalReason =
    form.reasonChoice === '__other__' ? form.reasonCustom.trim() : form.reasonChoice;
  const salesInterview = isSalesInterviewReason(finalReason);
  const unitRequired = requiresUnitNumber(finalReason);

  const active = clients.filter((c) => !c.finishedAt);
  const done = clients.filter((c) => !!c.finishedAt);

  useEffect(() => {
    if (justSaved === null) return;
    const t = setTimeout(() => setJustSaved(null), 4000);
    return () => clearTimeout(t);
  }, [justSaved]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const missing: string[] = [];
    if (!form.name.trim()) missing.push('الاسم');
    if (unitRequired && !form.unit.trim()) missing.push('رقم الوحدة');
    if (salesInterview && !salesNames.includes(form.salesName)) {
      missing.push(salesNameQuery.trim() ? 'اختيار اسم السيلز أو المدير من النتائج' : 'اسم السيلز / المدير');
    }
    if (!finalReason) missing.push('سبب المجيء');
    if (missing.length > 0) {
      setError(`أكمل الحقول المطلوبة: ${missing.join('، ')}`);
      return;
    }
    // Queue number = position among active clients only.
    // If the previous client was finished, the queue is empty → new client is #1.
    // If not finished, the new client takes #2 (or the next position).
    const queueNum = active.length + 1;
    const client: FrontDeskClient = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: form.name.trim(),
      mobile: form.mobile.trim(),
      salesName: salesInterview ? form.salesName : '',
      unit: unitRequired ? form.unit.trim() : '',
      reason: finalReason,
      staff: form.staff,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      branch: form.branch,
    };
    if (isWalkInReason(finalReason)) {
      try {
        saveDailyWalkins(client.branch, [...readDailyWalkins(client.branch), {
          id: client.id, name: client.name, mobile: client.mobile, createdAt: client.createdAt, director: '',
        }]);
      } catch {
        setError('تعذر حفظ سجل Walk in على الجهاز');
        return;
      }
    }
    commitSnapshot(putFrontDeskClient(syncSnapshotRef.current, client, nextClientRevision(client.id)));
    setJustSaved(queueNum);
    setLastSavedHasMobile(Boolean(client.mobile));
    const walkIn = isWalkInReason(finalReason);
    setLastWasWalkIn(walkIn);
    setLastWalkInBranch(client.branch);
    if (walkIn) {
      // Publish the name, optional mobile, and registration time in the selected
      // branch so its Porsaid report can auto-fill whichever details are available.
      try {
        localStorage.setItem(
          walkinPrefillKey(client.branch),
          JSON.stringify({
            name: client.name,
            mobile: client.mobile,
            createdAt: client.createdAt,
            at: Date.now(),
            id: client.id,
          }),
        );
      } catch {
        /* ignore */
      }
      window.dispatchEvent(
        new CustomEvent(WALKIN_PREFILL_EVENT, {
          detail: { account: client.branch, name: client.name, mobile: client.mobile, createdAt: client.createdAt },
        }),
      );
    }
    setForm(initialForm(account));
    setSalesNameQuery('');
    setError('');
  };

  const finishClient = (id: string) => {
    const record = syncSnapshotRef.current.records[id];
    if (!record?.client) return;
    commitSnapshot(putFrontDeskClient(
      syncSnapshotRef.current,
      { ...record.client, finishedAt: new Date().toISOString() },
      nextClientRevision(id),
    ));
  };

  const restoreClient = (id: string) => {
    const record = syncSnapshotRef.current.records[id];
    if (!record?.client) return;
    commitSnapshot(putFrontDeskClient(
      syncSnapshotRef.current,
      { ...record.client, finishedAt: null },
      nextClientRevision(id),
    ));
  };

  const removeClient = (id: string) => {
    if (!syncSnapshotRef.current.records[id]?.client) return;
    commitSnapshot(removeFrontDeskClient(syncSnapshotRef.current, id, nextClientRevision(id)));
  };

  const clearAll = () => {
    if (!window.confirm('مسح قائمة عملاء اليوم بالكامل؟')) return;
    if (clients.length === 0) return;
    commitSnapshot(clearFrontDeskSnapshot(syncSnapshotRef.current, nextClientRevision()));
    setJustSaved(null);
  };

  const waLink = (client: FrontDeskClient, queueNum: number) =>
    `https://wa.me/${waNumber(client.mobile)}?text=${encodeURIComponent(
      isWalkInReason(client.reason) ? WALK_IN_WA_MESSAGE : waMessage(queueNum),
    )}`;

  const exportExcel = () => {
    const workbook = buildFrontDeskWorkbook(clients);
    XLSX.writeFile(workbook, frontDeskExportFilename(clients));
  };

  return (
    <section className="surface anim-fade-up box-border w-full min-w-0 max-w-full p-4 sm:p-5" style={{ animationDelay: '0.08s' }}>
      <SectionTitle
        title="تسجيل عميل جديد"
        subtitle="دخول عميل جديد — مكتب الاستقبال"
        icon={<UserPlus className="size-4.5" strokeWidth={2.1} />}
        action={
          <button
            type="button"
            onClick={exportExcel}
            disabled={clients.length === 0}
            className="btn btn-neutral px-2.5 py-1.5 text-[11px]"
          >
            <Download className="size-3.5" />
            Excel
          </button>
        }
      />
      <p
        role="status"
        aria-live="polite"
        className={`mb-3 flex items-center gap-1.5 text-[11px] font-semibold ${
          clientSyncStatus === 'synced'
            ? 'text-emerald-700'
            : clientSyncStatus === 'offline' || clientSyncStatus === 'unsupported'
              ? 'text-amber-700'
              : 'text-ink-400'
        }`}
      >
        {clientSyncStatus === 'synced' ? (
          <Cloud className="size-3.5" />
        ) : clientSyncStatus === 'offline' || clientSyncStatus === 'unsupported' ? (
          <CloudOff className="size-3.5" />
        ) : (
          <Loader2 className="size-3.5 animate-spin" />
        )}
        {clientSyncStatus === 'synced'
          ? 'قائمة العملاء متزامنة بين الأجهزة'
          : clientSyncStatus === 'offline'
            ? 'تعذر الاتصال بالسحابة — الحفظ محلي والمحاولة ستتكرر تلقائياً'
            : clientSyncStatus === 'unsupported'
              ? 'إعداد المزامنة الحالي لا يدعم مزامنة قائمة العملاء'
              : 'جارٍ مزامنة قائمة العملاء بين الأجهزة…'}
      </p>

      <form onSubmit={submit} className="min-w-0 space-y-3">
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="اسم العميل *">
            <input
              className="field"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="الاسم الكامل للعميل"
            />
          </Field>
          <Field label="رقم الموبايل (اختياري)">
            <input
              dir="ltr"
              inputMode="tel"
              className="field text-left"
              value={form.mobile}
              onChange={(e) => setForm((f) => ({ ...f, mobile: e.target.value }))}
              placeholder="01xxxxxxxxx"
            />
          </Field>
          {unitRequired && (
            <Field label="رقم الوحدة *">
              <input
                dir="ltr"
                className="field text-left"
                value={form.unit}
                onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
                placeholder="101"
              />
            </Field>
          )}
          <Field label="سبب المجيء *">
            <select
              className="field"
              value={form.reasonChoice}
              onChange={(e) => setForm((f) => ({ ...f, reasonChoice: e.target.value }))}
            >
              <option value="" disabled>
                اختر سبب المجيء
              </option>
              {REASON_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          {salesInterview && (
            <Field label="اسم السيلز أو المدير *" htmlFor="front-desk-sales-name">
              <SearchableNameSelect
                id="front-desk-sales-name"
                options={salesNames}
                value={form.salesName}
                query={salesNameQuery}
                onQueryChange={(query) => {
                  setSalesNameQuery(query);
                  setForm((current) => current.salesName ? { ...current, salesName: '' } : current);
                  setError('');
                }}
                onSelect={(name) => {
                  setSalesNameQuery(name);
                  setForm((current) => ({ ...current, salesName: name }));
                  setError('');
                }}
              />
            </Field>
          )}
          {form.reasonChoice === '__other__' && (
            <Field label="اكتب السبب *">
              <input
                className="field"
                value={form.reasonCustom}
                onChange={(e) => setForm((f) => ({ ...f, reasonCustom: e.target.value }))}
                placeholder="اكتب سبب المجيء…"
              />
            </Field>
          )}
        </div>
        <Field label="موظف الاستقبال">
          <select
            className="field"
            value={form.staff}
            onChange={(e) => setForm((f) => ({ ...f, staff: e.target.value }))}
          >
            {RECEPTION_STAFF.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>
        <Field label="الفرع *">
          <div role="group" aria-label="اختيار فرع العميل" className="grid w-full min-w-0 grid-cols-2 gap-1.5 rounded-xl bg-ink-100 p-1">
            {(['SITE', 'RESTA'] as const).map((branch) => (
              <button
                key={branch}
                type="button"
                aria-pressed={form.branch === branch}
                onClick={() => setForm((f) => ({ ...f, branch }))}
                className={`min-w-0 rounded-lg py-2.5 text-sm font-black transition ${
                  form.branch === branch ? 'bg-brand-600 text-white' : 'text-ink-500 hover:bg-white'
                }`}
              >
                {branch}
              </button>
            ))}
          </div>
        </Field>

        {error && (
          <p className="rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-[12px] font-bold text-brand-700">
            {error}
          </p>
        )}
        {justSaved !== null && (
          <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] font-bold text-emerald-700">
            {lastSavedHasMobile
              ? 'تم تسجيل العميل بنجاح — رسالة الواتساب جاهزة.'
              : 'تم تسجيل العميل بنجاح — بدون رقم موبايل.'}
            {lastWasWalkIn && lastWalkInBranch === branchForAccount(account) &&
              ` وتم ملء الاسم${lastSavedHasMobile ? ' والموبايل' : ''} ووقت الوصول تلقائياً في تقرير Porsaid.`}
            {lastWasWalkIn && lastWalkInBranch !== branchForAccount(account) &&
              ` وتم حفظه في شيت WALK IN لفرع ${lastWalkInBranch}؛ افتح الفرع نفسه لإكمال تقرير Porsaid.`}
          </p>
        )}

        <button type="submit" className="btn btn-primary w-full py-3">
          <Plus className="size-4.5" />
          تسجيل العميل
        </button>
      </form>

      {clients.length > 0 && (
        <div className="mt-4">
          <div className="flex items-center justify-between">
            <p className="text-[12px] font-extrabold text-ink-700">
              طابور الانتظار ({active.length})
              {done.length > 0 && <span className="font-semibold text-ink-400"> · تم إنهاء {done.length}</span>}
            </p>
            <button type="button" onClick={clearAll} className="btn btn-neutral px-2.5 py-1.5 text-[11px]">
              <Trash2 className="size-3.5" />
              مسح القائمة
            </button>
          </div>

          {active.length > 0 ? (
            (() => {
              let ticketCounter = 0;
              const rows = active.map((c) => {
                const walkIn = isWalkInReason(c.reason);
                const ticket = walkIn ? null : ticketCounter + 1;
                if (!walkIn) ticketCounter += 1;
                return { c, walkIn, ticket };
              });
              const currentId = rows.find((r) => r.ticket === 1)?.c.id ?? null;
              return (
                <ul className="mt-2 max-h-64 min-w-0 space-y-2 overflow-y-auto">
                  {rows.map(({ c, walkIn, ticket }) => {
                    const isCurrent = c.id === currentId;
                    return (
                      <li
                        key={c.id}
                        className={
                          isCurrent
                            ? 'flex min-w-0 items-start justify-between gap-2 rounded-xl border-2 border-brand-200 bg-brand-50/50 p-3'
                            : 'flex min-w-0 items-start justify-between gap-2 rounded-xl border border-ink-100 bg-white p-3'
                        }
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          {walkIn ? (
                            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-ink-300 text-[8px] font-black text-white">
                              WALK IN
                            </span>
                          ) : (
                            <span
                              className={`tnum grid size-8 shrink-0 place-items-center rounded-lg text-[13px] font-black text-white ${
                                isCurrent ? 'bg-brand-600' : 'bg-ink-400'
                              }`}
                            >
                              #{ticket}
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-extrabold text-ink-900">
                              {c.name}
                              {isCurrent && (
                                <span className="mr-1.5 rounded-md bg-brand-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                  الدور الحالي
                                </span>
                              )}
                            </p>
                            <p className="truncate text-[11px] text-ink-400" dir="ltr">
                              {c.mobile}
                              {!walkIn && c.unit ? ` · Unit ${c.unit}` : ''}
                            </p>
                            <p className="truncate text-[11px] text-ink-400">
                              {c.reason} · {c.branch} · {c.staff}
                              {c.salesName ? ` · ${c.salesName}` : ''} · {formatTime(c.createdAt)}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col gap-1.5">
                          <button
                            type="button"
                            onClick={() => finishClient(c.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-extrabold text-white transition hover:brightness-105"
                            title="إنهاء العميل"
                          >
                            <CheckCircle2 className="size-3.5" />
                            إنهاء
                          </button>
                          <div className="flex gap-1.5">
                            {c.mobile.trim() && (
                              <a
                                href={waLink(c, ticket ?? active.length)}
                                target="_blank"
                                rel="noreferrer"
                                className="grid size-8 place-items-center rounded-lg bg-[#25D366] text-white transition hover:brightness-105"
                                title="إرسال رسالة واتساب"
                                aria-label="إرسال رسالة واتساب"
                              >
                                <MessageCircle className="size-4" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => removeClient(c.id)}
                              className="grid size-8 place-items-center rounded-lg text-ink-300 transition hover:bg-brand-50 hover:text-brand-600"
                              aria-label="حذف العميل"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              );
            })()
          ) : (
            <p className="mt-2 rounded-xl bg-ink-50 px-3 py-3 text-center text-[12px] font-semibold text-ink-400">
              لا يوجد عملاء في الانتظار — العميل الجديد سيأخذ الدور #1
            </p>
          )}

          {done.length > 0 && (
            <div className="mt-3">
              <p className="mb-2 text-[12px] font-extrabold text-ink-500">تم إنهاؤهم اليوم ({done.length})</p>
              <ul className="max-h-40 space-y-1.5 overflow-y-auto">
                {done.map((c) => (
                  <li
                    key={c.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-ink-100 bg-ink-50/60 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[12px] font-bold text-ink-500 line-through decoration-ink-300">
                        {c.name}
                      </p>
                      <p className="text-[10px] text-ink-400">
                        انتهى {c.finishedAt ? formatTime(c.finishedAt) : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      <button
                        type="button"
                        onClick={() => restoreClient(c.id)}
                        className="grid size-7 place-items-center rounded-lg text-ink-400 transition hover:bg-white hover:text-emerald-600"
                        title="إرجاع للطابور"
                        aria-label="إرجاع للطابور"
                      >
                        <Undo2 className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeClient(c.id)}
                        className="grid size-7 place-items-center rounded-lg text-ink-300 transition hover:bg-white hover:text-brand-600"
                        aria-label="حذف نهائي"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
