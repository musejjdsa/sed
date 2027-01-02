// Multi-scene library: migration safety first — the legacy
// localStorage autosave must survive every failure path and be
// removed only after the copy verifies in the new store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  AUTOSAVE_KEY, Autosaver, encodeAutosave,
} from '../src/app/autosave.js';
import {
  LOCAL_SCENES_KEY, MIGRATED_SCENE_NAME, SceneLibrary,
  createLocalStorageSceneAdapter, createMemorySceneAdapter,
  decodeSceneRecord, formatBytes, openSceneLibrary,
  storageEstimate, uniqueSceneName,
} from '../src/app/scene-library.js';
import {
  addBox, createStarterScene, serializeScene,
} from '../src/model/scene-model.js';

const fakeStorage = () => {
  const map = new Map();
  const calls = [];
  return {
    map,
    calls,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      calls.push(['setItem', key]);
      map.set(key, String(value));
    },
    removeItem: (key) => {
      calls.push(['removeItem', key]);
      map.delete(key);
    },
  };
};

const starterJson = () => serializeScene(createStarterScene());

const legacySceneJson = () => {
  const scene = createStarterScene();
  addBox(scene, { name: 'Precious', position: [0, 3, 0] });
  return serializeScene(scene);
};

test('migration: legacy autosave copied, verified, then removed', async () => {
  const storage = fakeStorage();
  const sceneJson = legacySceneJson();
  storage.map.set(AUTOSAVE_KEY, encodeAutosave(sceneJson, 111));
  const adapter = createMemorySceneAdapter();
  const order = [];
  const put = adapter.put;
  adapter.put = async (record) => {
    order.push('put');
    return put(record);
  };
  const removeItem = storage.removeItem;
  storage.removeItem = (key) => {
    order.push('removeItem');
    return removeItem(key);
  };
  const library = new SceneLibrary({
    adapter, storage, now: () => 222,
  });
  const init = await library.init({ starterSceneJson: starterJson() });
  assert.equal(init.migrated, true);
  assert.equal(init.legacyKept, false);
  assert.equal(init.record.name, MIGRATED_SCENE_NAME);
  assert.equal(init.record.sceneJson, sceneJson);
  assert.equal(init.record.updatedAt, 111); // legacy savedAt kept
  assert.equal(library.currentId, init.record.id);
  assert.equal(storage.map.has(AUTOSAVE_KEY), false);
  assert.deepEqual(order, ['put', 'removeItem']); // verify before delete
  const decoded = decodeSceneRecord(init.record);
  assert.ok(Object.values(decoded.scene.nodes)
    .some((n) => n.name === 'Precious'));
});

test('migration: verify failure keeps the legacy key untouched', async () => {
  const storage = fakeStorage();
  const raw = encodeAutosave(legacySceneJson(), 111);
  storage.map.set(AUTOSAVE_KEY, raw);
  const adapter = createMemorySceneAdapter();
  adapter.get = async () => null; // read-back never verifies
  const library = new SceneLibrary({ adapter, storage, now: () => 222 });
  const init = await library.init({ starterSceneJson: starterJson() });
  assert.equal(init.migrated, false);
  assert.equal(init.legacyKept, true);
  assert.equal(storage.map.get(AUTOSAVE_KEY), raw);
});

test('migration: adapter write failure keeps the legacy key', async () => {
  const storage = fakeStorage();
  const raw = encodeAutosave(legacySceneJson(), 111);
  storage.map.set(AUTOSAVE_KEY, raw);
  const adapter = createMemorySceneAdapter();
  const put = adapter.put;
  let first = true;
  adapter.put = async (record) => {
    if (first) { first = false; throw new Error('quota'); }
    return put(record);
  };
  const library = new SceneLibrary({ adapter, storage, now: () => 222 });
  const init = await library.init({ starterSceneJson: starterJson() });
  assert.equal(init.migrated, false);
  assert.equal(init.legacyKept, true);
  assert.equal(storage.map.get(AUTOSAVE_KEY), raw);
});

test('migration: corrupt legacy autosave kept, starter created', async () => {
  const storage = fakeStorage();
  storage.map.set(AUTOSAVE_KEY, '{"scene":42}');
  const library = new SceneLibrary({
    adapter: createMemorySceneAdapter(), storage, now: () => 222,
  });
  const init = await library.init({ starterSceneJson: starterJson() });
  assert.equal(init.migrated, false);
  assert.equal(init.legacyCorrupt, true);
  assert.equal(init.legacyKept, true);
  assert.equal(storage.map.get(AUTOSAVE_KEY), '{"scene":42}');
  assert.equal(init.record.name, 'Untitled scene');
});

test('migration: corrupt hierarchy migrates verbatim, repairs on open', async () => {
  const scene = JSON.parse(legacySceneJson());
  scene.roots.push('missing-node-id'); // corrupt hierarchy
  const storage = fakeStorage();
  storage.map.set(AUTOSAVE_KEY, JSON.stringify({
    savedAt: 111, scene,
  }));
  const library = new SceneLibrary({
    adapter: createMemorySceneAdapter(), storage, now: () => 222,
  });
  const init = await library.init({ starterSceneJson: starterJson() });
  assert.equal(init.migrated, true);
  assert.equal(init.record.sceneJson, JSON.stringify(scene));
  const opened = await library.open(init.record.id);
  assert.ok(opened.repairSummary); // repaired + reported, not fatal
  assert.ok(Object.values(opened.scene.nodes)
    .some((n) => n.name === 'Precious'));
});

test('no legacy: starter scene created, remembered current restored', async () => {
  const adapter = createMemorySceneAdapter();
  const first = new SceneLibrary({
    adapter, storage: fakeStorage(), now: () => 100,
  });
  const init = await first.init({ starterSceneJson: starterJson() });
  assert.equal(init.migrated, false);
  assert.equal(first.records.length, 1);
  const second = await first.create('Second', starterJson());
  await first.open(second.id);
  // Fresh library over the same adapter = browser restart.
  const restarted = new SceneLibrary({
    adapter, storage: fakeStorage(), now: () => 200,
  });
  const reinit = await restarted.init({
    starterSceneJson: starterJson(),
  });
  assert.equal(reinit.record.id, second.id);
  assert.equal(restarted.records.length, 2);
});

test('CRUD: create/duplicate/rename/delete/saveCurrent, unique names', async () => {
  let tick = 0;
  const library = new SceneLibrary({
    adapter: createMemorySceneAdapter(),
    storage: fakeStorage(),
    now: () => { tick += 1; return tick; },
  });
  await library.init({ starterSceneJson: starterJson() });
  const a = await library.create('Room', starterJson());
  const b = await library.create('Room', starterJson());
  assert.equal(b.name, 'Room (2)');
  const copy = await library.duplicate(a.id);
  assert.equal(copy.name, 'Room copy');
  const renamed = await library.rename(copy.id, 'Room');
  assert.equal(renamed.name, 'Room (3)');
  await assert.rejects(() => library.rename(a.id, '  '));
  await library.open(a.id);
  const saved = await library.saveCurrent(legacySceneJson());
  assert.equal(saved.sceneJson, legacySceneJson());
  assert.equal(saved.size, new TextEncoder()
    .encode(legacySceneJson()).length);
  assert.equal(library.records[0].id, a.id); // newest first
  await library.remove(b.id);
  assert.ok(!library.records.some((r) => r.id === b.id));
  assert.equal(uniqueSceneName('x', ['X', 'x (2)']), 'x (3)');
});

test('open: corrupt record throws and does not become current', async () => {
  const library = new SceneLibrary({
    adapter: createMemorySceneAdapter(),
    storage: fakeStorage(),
    now: () => 100,
  });
  const init = await library.init({ starterSceneJson: starterJson() });
  const bad = await library.create('Bad', '{"version":99}');
  await assert.rejects(() => library.open(bad.id));
  assert.equal(library.currentId, init.record.id);
});

test('fallback: no IndexedDB -> localStorage adapter, migration works', async () => {
  const storage = fakeStorage();
  storage.map.set(
    AUTOSAVE_KEY, encodeAutosave(legacySceneJson(), 111),
  );
  const library = await openSceneLibrary({
    storage, indexedDb: null, now: () => 222,
  });
  assert.equal(library.backend, 'localStorage');
  const init = await library.init({ starterSceneJson: starterJson() });
  assert.equal(init.migrated, true);
  assert.equal(storage.map.has(AUTOSAVE_KEY), false);
  assert.ok(storage.map.has(LOCAL_SCENES_KEY));
  // Restart over the same localStorage keeps the scene.
  const restarted = await openSceneLibrary({
    storage, indexedDb: null, now: () => 333,
  });
  const reinit = await restarted.init({
    starterSceneJson: starterJson(),
  });
  assert.equal(reinit.record.name, MIGRATED_SCENE_NAME);
  assert.equal(restarted.records.length, 1);
});

test('fallback: IndexedDB open failure -> localStorage adapter', async () => {
  const brokenIdb = {
    open: () => {
      const request = {};
      queueMicrotask(() => {
        request.error = new Error('blocked');
        request.onerror?.();
      });
      return request;
    },
  };
  const library = await openSceneLibrary({
    storage: fakeStorage(), indexedDb: brokenIdb,
  });
  assert.equal(library.backend, 'localStorage');
});

test('localStorage adapter round-trips records and meta', async () => {
  const storage = fakeStorage();
  const adapter = createLocalStorageSceneAdapter(storage);
  await adapter.put({
    id: 'a', name: 'A', createdAt: 1, updatedAt: 2,
    sceneJson: '{}', size: 2,
  });
  await adapter.setMeta('currentSceneId', 'a');
  assert.equal((await adapter.get('a')).name, 'A');
  assert.equal(await adapter.getMeta('currentSceneId'), 'a');
  await adapter.remove('a');
  assert.equal(await adapter.get('a'), null);
});

test('storageEstimate: navigator estimate and scene-sum fallback', async () => {
  const library = new SceneLibrary({
    adapter: createMemorySceneAdapter(),
    storage: fakeStorage(),
    now: () => 100,
  });
  await library.init({ starterSceneJson: starterJson() });
  const withQuota = await storageEstimate(
    library, async () => ({ usage: 5000, quota: 100000 }),
  );
  assert.equal(withQuota.usage, 5000);
  assert.equal(withQuota.quota, 100000);
  assert.ok(withQuota.scenesBytes > 0);
  const fallback = await storageEstimate(library, async () => {
    throw new Error('nope');
  });
  assert.equal(fallback.usage, fallback.scenesBytes);
  assert.equal(fallback.quota, null);
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MB');
});

test('autosaver: async save callback (IndexedDB path)', async () => {
  const saved = [];
  const saver = new Autosaver({
    save: async (json) => { saved.push(json); },
    getSceneJson: () => starterJson(),
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
  });
  saver.schedule();
  assert.equal(await saver.flush(), true);
  assert.deepEqual(saved, [starterJson()]);

  const errors = [];
  const failing = new Autosaver({
    save: async () => { throw new Error('idb gone'); },
    getSceneJson: () => starterJson(),
    onError: (message) => errors.push(message),
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
  });
  failing.schedule();
  assert.equal(await failing.flush(), false);
  assert.deepEqual(errors, ['Autosave failed']);
});

test('wiring: menu, dialog, header label, switch saves first', () => {
  const app = readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url), 'utf8',
  );
  assert.match(app, /openSceneLibrary/);
  assert.match(app, /data-current-scene/);
  assert.match(app, /<scenes-dialog><\/scenes-dialog>/);
  assert.match(app, /scenes: \(\) => this\.openScenesDialog\(\)/);
  // Switch/new/import all save the current scene first.
  assert.match(app, /switchToScene\(id\) \{\s+if \(id ===[^\n]+\n\s+if \(!await this\.saveCurrentScene\(\)\) return;/);
  assert.match(app, /newSceneInLibrary\(\) \{\s+if \(!await this\.saveCurrentScene\(\)\) return;/);
  assert.match(app, /importSceneAsNew\(\{ text, name \}\) \{\s+if \(!await this\.saveCurrentScene\(\)\) return;/);
  const dialog = readFileSync(
    new URL('../src/components/scenes-dialog.js', import.meta.url), 'utf8',
  );
  for (const label of ['Open', 'Duplicate', 'Rename', 'Export…',
    'New Scene']) {
    assert.ok(dialog.includes(label), label);
  }
  assert.match(dialog, /formatBytes\(record\.size\)/);
  assert.match(dialog, /usageText/);
});
