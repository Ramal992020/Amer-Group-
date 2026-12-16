import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearFrontDeskSnapshot,
  emptyFrontDeskSyncSnapshot,
  frontDeskClientsFromSnapshot,
  frontDeskSnapshotFromClients,
  frontDeskSnapshotKey,
  frontDeskSyncAccount,
  loadFrontDeskSyncState,
  markFrontDeskSyncInitialized,
  mergeFrontDeskSnapshots,
  normalizeFrontDeskSyncSnapshot,
  persistFrontDeskSyncState,
  putFrontDeskClient,
  removeFrontDeskClient,
} from './frontDeskSync.ts';
import { DEFAULT_FRONT_DESK_REASON } from './frontDesk.ts';
import type { FrontDeskClient } from './frontDesk.ts';

const makeClient = (id: string, overrides: Partial<FrontDeskClient> = {}): FrontDeskClient => ({
  id,
  name: `Client ${id}`,
  mobile: '01001234567',
  salesName: '',
  unit: '',
  reason: DEFAULT_FRONT_DESK_REASON,
  staff: 'Amira',
  createdAt: '2026-12-01T10:00:00.000Z',
  finishedAt: null,
  branch: 'SITE',
  ...overrides,
});

function withMemoryLocalStorage<T>(run: (storage: Storage) => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  const storage = {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => { values.delete(key); },
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
  } as Storage;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    return run(storage);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

test('front-desk sync accounts stay separate by workspace', () => {
  assert.equal(frontDeskSyncAccount('SITE'), 'FRONTDESK_SITE');
  assert.equal(frontDeskSyncAccount('RESTA'), 'FRONTDESK_RESTA');
});

test('legacy client arrays become versioned records and retain client data', () => {
  const client = makeClient('legacy-1', { branch: 'RESTA' });
  const snapshot = frontDeskSnapshotFromClients([client], 'SITE');

  assert.deepEqual(frontDeskClientsFromSnapshot(snapshot), [client]);
  assert.equal(snapshot.records['legacy-1'].revision, Date.parse(client.createdAt));
});

test('local loading migrates the old key once and preserves sync metadata across reloads', () => {
  withMemoryLocalStorage((storage) => {
    storage.setItem('amer-front-desk-clients-site', JSON.stringify([makeClient('stored')]));
    const legacy = loadFrontDeskSyncState('SITE');
    assert.equal(legacy.initialized, false);
    assert.equal(frontDeskClientsFromSnapshot(legacy.snapshot)[0].id, 'stored');

    const removed = removeFrontDeskClient(legacy.snapshot, 'stored', 50);
    persistFrontDeskSyncState('SITE', removed);
    markFrontDeskSyncInitialized('SITE');
    const reloaded = loadFrontDeskSyncState('SITE');
    assert.equal(reloaded.initialized, true);
    assert.deepEqual(frontDeskClientsFromSnapshot(reloaded.snapshot), []);
    assert.equal(reloaded.snapshot.records.stored.client, null);
  });
});

test('remote additions from either device are preserved by a deterministic merge', () => {
  const site = putFrontDeskClient(emptyFrontDeskSyncSnapshot(), makeClient('site-1'), 10);
  const resta = putFrontDeskClient(emptyFrontDeskSyncSnapshot(), makeClient('resta-1'), 11);
  const merged = mergeFrontDeskSnapshots(site, resta);

  assert.deepEqual(frontDeskClientsFromSnapshot(merged).map((client) => client.id), ['resta-1', 'site-1']);
  assert.equal(frontDeskSnapshotKey(mergeFrontDeskSnapshots(site, resta)), frontDeskSnapshotKey(mergeFrontDeskSnapshots(resta, site)));
  assert.equal(frontDeskSnapshotKey(mergeFrontDeskSnapshots(merged, merged)), frontDeskSnapshotKey(merged));
});

test('the newest per-client change wins when two devices update the same client', () => {
  const original = putFrontDeskClient(emptyFrontDeskSyncSnapshot(), makeClient('shared'), 10);
  const oldEdit = putFrontDeskClient(original, makeClient('shared', { finishedAt: '2026-12-01T11:00:00.000Z' }), 20);
  const newEdit = putFrontDeskClient(original, makeClient('shared', { finishedAt: null, name: 'Updated name' }), 30);

  const merged = mergeFrontDeskSnapshots(oldEdit, newEdit);
  assert.equal(frontDeskClientsFromSnapshot(merged)[0].name, 'Updated name');
  assert.equal(frontDeskClientsFromSnapshot(merged)[0].finishedAt, null);
});

test('a removal tombstone prevents an older device from restoring a deleted client', () => {
  const active = putFrontDeskClient(emptyFrontDeskSyncSnapshot(), makeClient('deleted'), 10);
  const removed = removeFrontDeskClient(active, 'deleted', 20);
  const staleDevice = putFrontDeskClient(emptyFrontDeskSyncSnapshot(), makeClient('deleted'), 10);

  const merged = mergeFrontDeskSnapshots(removed, staleDevice);
  assert.deepEqual(frontDeskClientsFromSnapshot(merged), []);
  assert.equal(merged.records.deleted.client, null);
});

test('clear all suppresses unseen stale records but keeps clients added after the clear', () => {
  const clear = clearFrontDeskSnapshot(emptyFrontDeskSyncSnapshot(), 20);
  const offline = putFrontDeskClient(
    putFrontDeskClient(emptyFrontDeskSyncSnapshot(), makeClient('old'), 19),
    makeClient('new', { createdAt: '2026-12-01T10:01:00.000Z' }),
    21,
  );
  const merged = mergeFrontDeskSnapshots(clear, offline);

  assert.deepEqual(frontDeskClientsFromSnapshot(merged).map((client) => client.id), ['new']);
  assert.equal(merged.clearRevision, 20);
});

test('equal-revision conflicts converge and prefer a deletion', () => {
  const active = putFrontDeskClient(emptyFrontDeskSyncSnapshot(), makeClient('tie'), 10);
  const removed = removeFrontDeskClient(emptyFrontDeskSyncSnapshot(), 'tie', 10);

  assert.equal(mergeFrontDeskSnapshots(active, removed).records.tie.client, null);
  assert.equal(
    frontDeskSnapshotKey(mergeFrontDeskSnapshots(active, removed)),
    frontDeskSnapshotKey(mergeFrontDeskSnapshots(removed, active)),
  );
});

test('the remote normalizer accepts legacy arrays and ignores malformed records', () => {
  const legacy = normalizeFrontDeskSyncSnapshot([makeClient('legacy')], 'SITE');
  const malformed = normalizeFrontDeskSyncSnapshot(
    { version: 1, records: { bad: { revision: 'later', client: 'not a client' } } },
    'SITE',
  );

  assert.equal(frontDeskClientsFromSnapshot(legacy)[0].id, 'legacy');
  assert.deepEqual(frontDeskClientsFromSnapshot(malformed), []);
});
