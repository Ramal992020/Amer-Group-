import { branchForAccount, migrateFrontDeskClients } from './frontDesk.ts';
import type { FrontDeskClient } from './frontDesk.ts';

export interface FrontDeskSyncRecord {
  /** Timestamp of the latest change to this client, on the shared server clock. */
  revision: number;
  /** Null is a retained tombstone, so a removed client cannot reappear from an older device. */
  client: FrontDeskClient | null;
}

/** One independently mergeable client record per id. */
export interface FrontDeskSyncSnapshot {
  version: 1;
  /** Hides older records even when a device was offline during "clear all". */
  clearRevision: number;
  records: Record<string, FrontDeskSyncRecord>;
}

export const emptyFrontDeskSyncSnapshot = (): FrontDeskSyncSnapshot => ({
  version: 1,
  clearRevision: 0,
  records: {},
});

/** A distinct account row in walkin_state keeps registration data branch-scoped. */
export const frontDeskSyncAccount = (account: string): string =>
  `FRONTDESK_${branchForAccount(account)}`;

const asObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const validRevision = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

const dateRevision = (value: string | null | undefined): number => {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** Convert the pre-sync local array into mergeable records without changing ids. */
export const frontDeskSnapshotFromClients = (
  value: unknown,
  account: string,
): FrontDeskSyncSnapshot => {
  const clients = migrateFrontDeskClients(value, account);
  const records: Record<string, FrontDeskSyncRecord> = {};
  for (const client of clients) {
    if (!client.id) continue;
    records[client.id] = {
      revision: Math.max(dateRevision(client.createdAt), dateRevision(client.finishedAt)),
      client,
    };
  }
  return { version: 1, clearRevision: 0, records };
};

/** Read either the current format or an older plain client array from the cloud. */
export const normalizeFrontDeskSyncSnapshot = (
  value: unknown,
  account: string,
): FrontDeskSyncSnapshot => {
  if (Array.isArray(value)) return frontDeskSnapshotFromClients(value, account);

  const raw = asObject(value);
  if (!raw || raw.version !== 1) {
    const legacyClients = raw && Array.isArray(raw.clients) ? raw.clients : [];
    return frontDeskSnapshotFromClients(legacyClients, account);
  }

  const rawRecords = asObject(raw.records);
  if (!rawRecords) {
    return { version: 1, clearRevision: validRevision(raw.clearRevision), records: {} };
  }

  const records: Record<string, FrontDeskSyncRecord> = {};
  for (const [id, rawRecord] of Object.entries(rawRecords)) {
    if (!id) continue;
    const record = asObject(rawRecord);
    if (!record) continue;
    const revision = validRevision(record.revision);
    if (record.client === null) {
      records[id] = { revision, client: null };
      continue;
    }
    const rawClient = asObject(record.client);
    if (!rawClient) continue;
    const normalized = migrateFrontDeskClients([{ ...rawClient, id }], account)[0];
    if (normalized?.id) records[id] = { revision, client: normalized };
  }
  return {
    version: 1,
    clearRevision: validRevision(raw.clearRevision),
    records,
  };
};

const stableClientValue = (record: FrontDeskSyncRecord): string =>
  record.client === null ? '' : JSON.stringify(record.client);

const preferredRecord = (
  left: FrontDeskSyncRecord,
  right: FrontDeskSyncRecord,
): FrontDeskSyncRecord => {
  if (left.revision !== right.revision) return left.revision > right.revision ? left : right;
  // If two devices changed the same id in the same millisecond, converge
  // deterministically. A deletion wins ties to avoid resurrecting a removed row.
  if (left.client === null || right.client === null) {
    return left.client === null ? left : right;
  }
  return stableClientValue(left) >= stableClientValue(right) ? left : right;
};

/** Merge two client lists per id; additions on either device are retained. */
export const mergeFrontDeskSnapshots = (
  left: FrontDeskSyncSnapshot,
  right: FrontDeskSyncSnapshot,
): FrontDeskSyncSnapshot => {
  const clearRevision = Math.max(left.clearRevision, right.clearRevision);
  const records: Record<string, FrontDeskSyncRecord> = {};
  const ids = new Set([...Object.keys(left.records), ...Object.keys(right.records)]);
  for (const id of ids) {
    const a = left.records[id];
    const b = right.records[id];
    const record = !a ? b : !b ? a : preferredRecord(a, b);
    // A global clear revision supersedes every older record/tombstone and
    // keeps stale offline copies from repopulating the list.
    if (record.revision > clearRevision) records[id] = record;
  }
  return { version: 1, clearRevision, records };
};

export const clearFrontDeskSnapshot = (
  snapshot: FrontDeskSyncSnapshot,
  revision: number,
): FrontDeskSyncSnapshot => ({
  version: 1,
  clearRevision: Math.max(snapshot.clearRevision, validRevision(revision)),
  records: {},
});

/** Stable comparison used to detect whether the merged list needs uploading. */
export const frontDeskSnapshotKey = (snapshot: FrontDeskSyncSnapshot): string =>
  JSON.stringify([
    snapshot.clearRevision,
    Object.keys(snapshot.records)
      .sort()
      .map((id) => [id, snapshot.records[id].revision, snapshot.records[id].client]),
  ]);

export const frontDeskClientsFromSnapshot = (snapshot: FrontDeskSyncSnapshot): FrontDeskClient[] =>
  Object.values(snapshot.records)
    .filter((record): record is FrontDeskSyncRecord & { client: FrontDeskClient } =>
      record.client !== null && record.revision > snapshot.clearRevision,
    )
    .map((record) => record.client)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

export const putFrontDeskClient = (
  snapshot: FrontDeskSyncSnapshot,
  client: FrontDeskClient,
  revision: number,
): FrontDeskSyncSnapshot => ({
  version: 1,
  clearRevision: snapshot.clearRevision,
  records: {
    ...snapshot.records,
    [client.id]: { revision: validRevision(revision), client },
  },
});

export const removeFrontDeskClient = (
  snapshot: FrontDeskSyncSnapshot,
  id: string,
  revision: number,
): FrontDeskSyncSnapshot => ({
  version: 1,
  clearRevision: snapshot.clearRevision,
  records: {
    ...snapshot.records,
    [id]: { revision: validRevision(revision), client: null },
  },
});

const localStateKey = (account: string): string =>
  `amer-front-desk-sync-v1-${account.trim().toLowerCase()}`;
const localReadyKey = (account: string): string =>
  `amer-front-desk-sync-ready-v1-${account.trim().toLowerCase()}`;
const legacyClientsKey = (account: string): string =>
  `amer-front-desk-clients-${account.trim().toLowerCase()}`;

export interface LoadedFrontDeskSyncState {
  snapshot: FrontDeskSyncSnapshot;
  initialized: boolean;
}

/** Load sync metadata and merge the legacy localStorage array into it safely. */
export const loadFrontDeskSyncState = (account: string): LoadedFrontDeskSyncState => {
  let snapshot = emptyFrontDeskSyncSnapshot();
  let initialized = false;
  try {
    const saved = localStorage.getItem(localStateKey(account));
    if (saved) snapshot = normalizeFrontDeskSyncSnapshot(JSON.parse(saved), account);
  } catch {
    // A corrupt metadata value must not prevent reading the legacy client array.
  }
  try {
    const legacy = localStorage.getItem(legacyClientsKey(account));
    if (legacy) {
      snapshot = mergeFrontDeskSnapshots(
        snapshot,
        frontDeskSnapshotFromClients(JSON.parse(legacy), account),
      );
    }
  } catch {
    // Keep the valid metadata copy if the legacy value is corrupt or unavailable.
  }
  try {
    initialized = localStorage.getItem(localReadyKey(account)) === 'true';
  } catch {
    // Without a ready marker, the idempotent migration will be retried.
  }
  return { snapshot, initialized };
};

/** Persist both the new merge metadata and the old array for compatibility. */
export const persistFrontDeskSyncState = (
  account: string,
  snapshot: FrontDeskSyncSnapshot,
): void => {
  try {
    localStorage.setItem(localStateKey(account), JSON.stringify(snapshot));
    localStorage.setItem(
      legacyClientsKey(account),
      JSON.stringify(frontDeskClientsFromSnapshot(snapshot)),
    );
  } catch {
    // Local storage may be full; the in-memory state and cloud copy remain usable.
  }
};

export const markFrontDeskSyncInitialized = (account: string): void => {
  try {
    localStorage.setItem(localReadyKey(account), 'true');
  } catch {
    /* The next load can safely repeat the idempotent migration. */
  }
};
