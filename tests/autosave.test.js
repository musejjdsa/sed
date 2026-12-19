// Autosave: round-trip, corrupt fallback, quota handling, debounce.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AUTOSAVE_KEY, Autosaver, encodeAutosave, loadAutosave,
} from '../src/app/autosave.js';
import {
  createStarterScene, addBox, serializeScene,
} from '../src/model/scene-model.js';

const fakeStorage = () => {
  const map = new Map();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
  };
};

// Manual timers: schedule() registers, fire() runs what's pending.
const fakeTimers = () => {
  let nextId = 1;
  const pending = new Map();
  return {
    setTimeoutFn: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeoutFn: (id) => pending.delete(id),
    fireAll: () => {
      const fns = [...pending.values()].map(({ fn }) => fn);
      pending.clear();
      fns.forEach((fn) => fn());
    },
    get size() { return pending.size; },
    get delays() { return [...pending.values()].map(({ ms }) => ms); },
  };
};

test('autosave round-trip: saved scene loads back identical', () => {
  const storage = fakeStorage();
  const scene = createStarterScene();
  addBox(scene, { name: 'Extra', position: [0, 3, 0] });
  const saver = new Autosaver({
    storage,
    getSceneJson: () => serializeScene(scene),
    now: () => 1234567890,
    ...fakeTimers(),
  });
  saver.schedule();
  assert.equal(saver.flush(), true);

  const stored = JSON.parse(storage.map.get(AUTOSAVE_KEY));
  assert.equal(stored.savedAt, 1234567890);
  assert.equal(stored.scene.version, 1);

  const loaded = loadAutosave(storage);
  assert.equal(loaded.status, 'ok');
  assert.equal(loaded.savedAt, 1234567890);
  assert.deepEqual(
    Object.values(loaded.scene.nodes).map((n) => n.name).sort(),
    ['Box A', 'Box B', 'Extra'],
  );
  assert.equal(serializeScene(loaded.scene), serializeScene(scene));
});

test('loadAutosave: empty, missing and blocked storage are not corrupt', () => {
  assert.deepEqual(loadAutosave(fakeStorage()), { status: 'empty' });
  assert.deepEqual(loadAutosave(null), { status: 'empty' });
  const blocked = { getItem: () => { throw new Error('denied'); } };
  assert.deepEqual(loadAutosave(blocked), { status: 'empty' });
});

test('loadAutosave: corrupt payloads fall back, never throw', () => {
  const cases = [
    'not json at all',
    '{"savedAt":1}', // no scene
    '{"scene":42}',
    '{"scene":{"version":99,"nodes":{},"roots":[]}}',
    '{"scene":{"version":1,"nodes":{"x":null},"roots":[]}}',
    '[]',
    'null',
  ];
  for (const raw of cases) {
    const storage = fakeStorage();
    storage.map.set(AUTOSAVE_KEY, raw);
    assert.equal(loadAutosave(storage).status, 'corrupt', raw);
  }
});

test('encodeAutosave wraps { savedAt, scene }', () => {
  const scene = createStarterScene();
  const data = JSON.parse(encodeAutosave(serializeScene(scene), 42));
  assert.equal(data.savedAt, 42);
  assert.deepEqual(data.scene, JSON.parse(serializeScene(scene)));
});

test('debounce: rapid changes collapse into one write of the latest scene', () => {
  const storage = fakeStorage();
  const timers = fakeTimers();
  let writes = 0;
  const counting = {
    getItem: storage.getItem,
    setItem: (key, value) => { writes += 1; storage.setItem(key, value); },
  };
  const scene = createStarterScene();
  const saver = new Autosaver({
    storage: counting,
    getSceneJson: () => serializeScene(scene),
    ...timers,
  });
  saver.schedule();
  addBox(scene, { name: 'Later', position: [0, 3, 0] });
  saver.schedule();
  saver.schedule();
  assert.equal(timers.size, 1); // earlier timers cancelled
  assert.deepEqual(timers.delays, [300]);
  assert.equal(writes, 0); // nothing written before the delay
  timers.fireAll();
  assert.equal(writes, 1);
  const loaded = loadAutosave(storage);
  assert.equal(loaded.status, 'ok');
  assert.ok(Object.values(loaded.scene.nodes).some((n) => n.name === 'Later'));
});

test('flush writes immediately and is a no-op when nothing pending', () => {
  const storage = fakeStorage();
  const timers = fakeTimers();
  const saver = new Autosaver({
    storage,
    getSceneJson: () => serializeScene(createStarterScene()),
    ...timers,
  });
  assert.equal(saver.flush(), true); // nothing pending, not failing
  assert.equal(storage.map.size, 0);
  saver.schedule();
  assert.equal(saver.flush(), true);
  assert.equal(timers.size, 0); // pending timer cancelled
  assert.equal(loadAutosave(storage).status, 'ok');
  timers.fireAll(); // stale timer must not rewrite
  assert.equal(saver.pending, false);
});

test('quota failure: status once per streak, retries on next change', () => {
  const timers = fakeTimers();
  const errors = [];
  let full = true;
  const storage = {
    getItem: () => null,
    setItem: () => {
      if (full) {
        const error = new Error('quota');
        error.name = 'QuotaExceededError';
        throw error;
      }
    },
  };
  const saver = new Autosaver({
    storage,
    getSceneJson: () => serializeScene(createStarterScene()),
    onError: (message) => errors.push(message),
    ...timers,
  });
  saver.schedule();
  assert.equal(saver.flush(), false);
  saver.schedule();
  assert.equal(saver.flush(), false);
  assert.deepEqual(errors, ['Autosave failed: storage full']); // once

  full = false; // space freed: next change saves and re-arms the warning
  saver.schedule();
  assert.equal(saver.flush(), true);
  full = true;
  saver.schedule();
  assert.equal(saver.flush(), false);
  assert.equal(errors.length, 2);
});

test('non-quota failure and missing storage degrade quietly', () => {
  const errors = [];
  const saver = new Autosaver({
    storage: {
      getItem: () => null,
      setItem: () => { throw new Error('blocked'); },
    },
    getSceneJson: () => serializeScene(createStarterScene()),
    onError: (message) => errors.push(message),
    ...fakeTimers(),
  });
  saver.schedule();
  assert.equal(saver.flush(), false);
  assert.deepEqual(errors, ['Autosave failed']);

  const noStorage = new Autosaver({
    storage: null,
    getSceneJson: () => serializeScene(createStarterScene()),
    onError: (message) => errors.push(message),
    ...fakeTimers(),
  });
  noStorage.schedule();
  assert.equal(noStorage.flush(), false);
  assert.equal(errors.length, 1); // no extra status spam
});
