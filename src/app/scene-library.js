// Multi-scene library: named scenes in IndexedDB (localStorage
// fallback when IndexedDB is unavailable/blocked), replacing the
// single localStorage autosave slot.
//
// Migration safety (the whole point): on first run the legacy
// localStorage autosave (`sed-autosave-v1`) is copied into the
// library as a named scene, read back and verified byte-for-byte,
// and only then is the legacy key removed. Any failure along the
// way leaves the legacy key untouched and the scene is still
// opened from it, so an existing scene cannot be lost by the
// upgrade. A corrupt legacy autosave is likewise left in place
// (never deleted) and a fresh starter scene is created instead.
//
// Storage is behind a small async adapter interface so tests can
// inject a fake:
//   list() -> [record], get(id) -> record|null, put(record),
//   remove(id), getMeta(key), setMeta(key, value)
// Record: { id, name, createdAt, updatedAt, sceneJson, size }
// sceneJson is the serializeScene() string, stored verbatim.

import { AUTOSAVE_KEY } from './autosave.js';
import {
  deserializeSceneWithReport, hierarchyRepairSummary,
} from '../model/scene-model.js';

export const SCENE_DB_NAME = 'sed-scenes-v1';
export const LOCAL_SCENES_KEY = 'sed-scenes-local-v1';
export const MIGRATED_SCENE_NAME = 'Restored scene';
export const DEFAULT_SCENE_NAME = 'Untitled scene';

const byteLength = (text) => new TextEncoder().encode(text).length;

export const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

// "Name", "Name (2)", "Name (3)"… against existing names.
export const uniqueSceneName = (base, existing) => {
  const taken = new Set(existing.map((name) => name.toLowerCase()));
  const clean = String(base ?? '').trim() || DEFAULT_SCENE_NAME;
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let n = 2; ; n += 1) {
    const candidate = `${clean} (${n})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
};

let idCounter = 0;
export const newSceneId = (now = Date.now()) => {
  idCounter += 1;
  const random = Math.random().toString(36).slice(2, 10);
  return `scene-${now.toString(36)}-${idCounter.toString(36)}-${random}`;
};

export const makeSceneRecord = ({
  id, name, sceneJson, createdAt, updatedAt,
}) => ({
  id: id ?? newSceneId(updatedAt ?? createdAt),
  name: String(name ?? '').trim() || DEFAULT_SCENE_NAME,
  createdAt: createdAt ?? updatedAt ?? Date.now(),
  updatedAt: updatedAt ?? createdAt ?? Date.now(),
  sceneJson,
  size: byteLength(sceneJson),
});

// --- adapters ---------------------------------------------------------------

// In-memory adapter: tests and the local probe.
export const createMemorySceneAdapter = () => {
  const records = new Map();
  const meta = new Map();
  return {
    kind: 'memory',
    list: async () => [...records.values()].map((r) => ({ ...r })),
    get: async (id) => {
      const record = records.get(id);
      return record ? { ...record } : null;
    },
    put: async (record) => { records.set(record.id, { ...record }); },
    remove: async (id) => { records.delete(id); },
    getMeta: async (key) => meta.get(key) ?? null,
    setMeta: async (key, value) => { meta.set(key, value); },
  };
};

// localStorage fallback adapter: same record shape in one JSON
// blob. Subject to the ~5MB quota, but keeps multi-scene working
// where IndexedDB is blocked (private mode, old browser).
export const createLocalStorageSceneAdapter = (storage) => {
  const read = () => {
    try {
      const data = JSON.parse(storage?.getItem(LOCAL_SCENES_KEY));
      if (data && Array.isArray(data.records)) {
        return { records: data.records, meta: data.meta ?? {} };
      }
    } catch { /* corrupt blob: start empty, never throw */ }
    return { records: [], meta: {} };
  };
  const write = (data) => {
    storage.setItem(LOCAL_SCENES_KEY, JSON.stringify(data));
  };
  return {
    kind: 'localStorage',
    list: async () => read().records.map((r) => ({ ...r })),
    get: async (id) => read().records.find((r) => r.id === id) ?? null,
    put: async (record) => {
      const data = read();
      const index = data.records.findIndex((r) => r.id === record.id);
      if (index >= 0) data.records[index] = { ...record };
      else data.records.push({ ...record });
      write(data);
    },
    remove: async (id) => {
      const data = read();
      data.records = data.records.filter((r) => r.id !== id);
      write(data);
    },
    getMeta: async (key) => read().meta[key] ?? null,
    setMeta: async (key, value) => {
      const data = read();
      data.meta[key] = value;
      write(data);
    },
  };
};

// IndexedDB adapter. Opens lazily; open() rejects when IndexedDB
// is missing/blocked so the caller can fall back.
export const createIndexedDbSceneAdapter = (
  indexedDb = globalThis.indexedDB,
) => {
  let dbPromise = null;
  const open = () => {
    if (!indexedDb) return Promise.reject(new Error('IndexedDB unavailable'));
    dbPromise ??= new Promise((resolve, reject) => {
      const request = indexedDb.open(SCENE_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('scenes')) {
          db.createObjectStore('scenes', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error
        ?? new Error('IndexedDB open failed'));
      request.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
    return dbPromise;
  };
  const run = async (storeName, mode, action) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = action(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request?.result ?? null);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB aborted'));
    });
  };
  return {
    kind: 'indexedDB',
    open,
    list: () => run('scenes', 'readonly', (store) => store.getAll()),
    get: async (id) => (await run(
      'scenes', 'readonly', (store) => store.get(id),
    )) ?? null,
    put: (record) => run('scenes', 'readwrite', (store) => store.put(record)),
    remove: (id) => run('scenes', 'readwrite', (store) => store.delete(id)),
    getMeta: async (key) => {
      const row = await run('meta', 'readonly', (store) => store.get(key));
      return row?.value ?? null;
    },
    setMeta: (key, value) => run(
      'meta', 'readwrite', (store) => store.put({ key, value }),
    ),
  };
};

// --- library ----------------------------------------------------------------

const byUpdatedDesc = (a, b) => b.updatedAt - a.updatedAt;

// Parse a stored sceneJson with corrupt-hierarchy repair, the
// same path autosave restore always used. Throws on unusable
// data; callers decide the fallback.
export const decodeSceneRecord = (record) => {
  const { scene, repairReport } = deserializeSceneWithReport(
    record.sceneJson,
  );
  return {
    scene,
    repairReport,
    repairSummary: hierarchyRepairSummary(repairReport),
  };
};

export class SceneLibrary {
  constructor({ adapter, storage = null, now = () => Date.now() }) {
    this.adapter = adapter;
    this.storage = storage;
    this.now = now;
    this.records = []; // metadata cache, newest first
    this.currentId = null;
  }

  get backend() {
    return this.adapter.kind;
  }

  get current() {
    return this.records.find((r) => r.id === this.currentId) ?? null;
  }

  async refresh() {
    const records = await this.adapter.list();
    this.records = records
      .filter((r) => r && r.id && typeof r.sceneJson === 'string')
      .sort(byUpdatedDesc);
    return this.records;
  }

  // First-run setup: migrate the legacy autosave if present,
  // otherwise ensure at least one scene exists, then pick the
  // current scene (remembered, else most recently updated).
  // `starterSceneJson` seeds a brand-new library.
  // Returns { record, migrated, legacyKept, legacyCorrupt }.
  async init({ starterSceneJson }) {
    await this.refresh();
    let migrated = false;
    let legacyKept = false;
    let legacyCorrupt = false;
    const alreadyMigrated = await this.adapter.getMeta('legacyMigrated');
    let legacyRaw = null;
    try {
      legacyRaw = this.storage?.getItem(AUTOSAVE_KEY) ?? null;
    } catch { legacyRaw = null; }

    if (legacyRaw && !alreadyMigrated) {
      const outcome = await this.migrateLegacy(legacyRaw);
      migrated = outcome === 'migrated';
      legacyCorrupt = outcome === 'corrupt';
      legacyKept = !migrated;
    }

    if (!this.records.length) {
      const record = makeSceneRecord({
        name: DEFAULT_SCENE_NAME,
        sceneJson: starterSceneJson,
        createdAt: this.now(),
        updatedAt: this.now(),
      });
      await this.adapter.put(record);
      await this.refresh();
    }

    const remembered = await this.adapter.getMeta('currentSceneId');
    const current = this.records.find((r) => r.id === remembered)
      ?? this.records[0];
    this.currentId = current.id;
    await this.adapter.setMeta('currentSceneId', current.id);
    return {
      record: current, migrated, legacyKept, legacyCorrupt,
    };
  }

  // Copy the legacy autosave into the library. The legacy key is
  // removed ONLY after the stored record reads back with the
  // identical sceneJson. Returns 'migrated' | 'corrupt' | 'failed'.
  async migrateLegacy(legacyRaw) {
    let sceneJson = null;
    let savedAt = null;
    try {
      const data = JSON.parse(legacyRaw);
      if (!data || typeof data !== 'object' || !('scene' in data)) {
        return 'corrupt';
      }
      // Validate (and repair-check) before trusting it; the
      // stored copy keeps the original scene object verbatim so
      // nothing is silently rewritten during migration. Repair
      // happens on open, exactly as autosave restore did.
      deserializeSceneWithReport(data.scene);
      sceneJson = JSON.stringify(data.scene);
      savedAt = Number.isFinite(data.savedAt) ? data.savedAt : null;
    } catch {
      return 'corrupt'; // leave the legacy key untouched
    }
    const record = makeSceneRecord({
      name: uniqueSceneName(
        MIGRATED_SCENE_NAME, this.records.map((r) => r.name),
      ),
      sceneJson,
      createdAt: savedAt ?? this.now(),
      updatedAt: savedAt ?? this.now(),
    });
    try {
      await this.adapter.put(record);
      const verified = await this.adapter.get(record.id);
      if (!verified || verified.sceneJson !== sceneJson) {
        return 'failed'; // legacy key kept; scene still opens from it
      }
      await this.adapter.setMeta('legacyMigrated', true);
      await this.adapter.setMeta('currentSceneId', record.id);
    } catch {
      return 'failed';
    }
    // Verified stored: now, and only now, drop the legacy slot.
    try { this.storage?.removeItem(AUTOSAVE_KEY); } catch { /* kept */ }
    await this.refresh();
    return 'migrated';
  }

  // Open a scene by id (full record + decoded scene). Sets it
  // current only after it decodes, so a corrupt record cannot
  // strand the editor.
  async open(id) {
    const record = await this.adapter.get(id);
    if (!record) throw new Error('Scene not found');
    const decoded = decodeSceneRecord(record);
    this.currentId = id;
    await this.adapter.setMeta('currentSceneId', id);
    await this.refresh();
    return { record: this.current ?? record, ...decoded };
  }

  // Autosave target: overwrite the current record's scene.
  async saveCurrent(sceneJson) {
    const existing = this.current;
    if (!existing) throw new Error('No current scene');
    const record = {
      ...existing,
      sceneJson,
      size: byteLength(sceneJson),
      updatedAt: this.now(),
    };
    await this.adapter.put(record);
    this.records = this.records
      .map((r) => (r.id === record.id ? record : r))
      .sort(byUpdatedDesc);
    return record;
  }

  async create(name, sceneJson) {
    const record = makeSceneRecord({
      name: uniqueSceneName(name, this.records.map((r) => r.name)),
      sceneJson,
      createdAt: this.now(),
      updatedAt: this.now(),
    });
    await this.adapter.put(record);
    await this.refresh();
    return record;
  }

  async duplicate(id) {
    const source = await this.adapter.get(id);
    if (!source) throw new Error('Scene not found');
    return this.create(`${source.name} copy`, source.sceneJson);
  }

  async rename(id, name) {
    const source = await this.adapter.get(id);
    if (!source) throw new Error('Scene not found');
    const clean = String(name ?? '').trim();
    if (!clean) throw new Error('Scene name cannot be empty');
    const others = this.records
      .filter((r) => r.id !== id).map((r) => r.name);
    const record = {
      ...source, name: uniqueSceneName(clean, others),
    };
    await this.adapter.put(record);
    await this.refresh();
    return record;
  }

  async remove(id) {
    await this.adapter.remove(id);
    if (this.currentId === id) this.currentId = null;
    await this.refresh();
    return this.records;
  }

  totalSize() {
    return this.records.reduce((sum, r) => sum + (r.size ?? 0), 0);
  }
}

// Pick the best available backend: IndexedDB first (verified by
// actually opening it, with a timeout so a hung open cannot stall
// startup), localStorage fallback otherwise. `adapter` injection
// wins (tests/probe).
export const openSceneLibrary = async ({
  storage = null,
  adapter = null,
  indexedDb = globalThis.indexedDB,
  now,
  timeoutMs = 3000,
} = {}) => {
  if (adapter) return new SceneLibrary({ adapter, storage, now });
  const idb = createIndexedDbSceneAdapter(indexedDb);
  try {
    await Promise.race([
      idb.open(),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('IndexedDB open timed out')),
          timeoutMs);
      }),
    ]);
    return new SceneLibrary({ adapter: idb, storage, now });
  } catch {
    return new SceneLibrary({
      adapter: createLocalStorageSceneAdapter(storage),
      storage,
      now,
    });
  }
};

// Storage usage for the dialog: navigator.storage.estimate()
// when available, else the sum of scene sizes.
export const storageEstimate = async (library, estimateFn) => {
  const scenesBytes = library.totalSize();
  const estimate = estimateFn
    ?? globalThis.navigator?.storage?.estimate?.bind(
      globalThis.navigator.storage,
    );
  if (estimate) {
    try {
      const { usage, quota } = await estimate();
      if (Number.isFinite(usage)) {
        return { usage, quota: quota ?? null, scenesBytes };
      }
    } catch { /* fall through to scene sum */ }
  }
  return { usage: scenesBytes, quota: null, scenesBytes };
};
