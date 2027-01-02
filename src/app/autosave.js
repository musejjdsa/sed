// Autosave: the open scene is written to localStorage after every
// change (debounced), so a browser refresh doesn't lose progress.
// Stored shape: { savedAt, scene } where `scene` is the parsed
// serializeScene() object. Scene only — selection, mode and undo
// history are session state and are not persisted.
//
// Everything here is storage-agnostic (any { getItem, setItem }
// object works) and timer-injectable, so it unit-tests without a DOM.

import {
  deserializeSceneWithReport, hierarchyRepairSummary,
} from '../model/scene-model.js';

export const AUTOSAVE_KEY = 'sed-autosave-v1';
export const AUTOSAVE_DELAY_MS = 300;

// Wrap a serializeScene() JSON string for storage.
export const encodeAutosave = (sceneJson, savedAt) => JSON.stringify({
  savedAt,
  scene: JSON.parse(sceneJson),
});

// Read + validate the stored autosave. Returns one of:
//   { status: 'empty' }                  nothing stored / no storage
//   { status: 'ok', scene, savedAt, repairReport, repairSummary }
//                                        scene is deserialized; a
//                                        corrupt hierarchy is repaired
//                                        and reported, not fatal
//   { status: 'corrupt' }                present but unusable
// Never throws: a bad autosave must not stop the app starting.
export const loadAutosave = (storage) => {
  let raw = null;
  try {
    raw = storage?.getItem(AUTOSAVE_KEY) ?? null;
  } catch {
    return { status: 'empty' }; // storage blocked: behave as no save
  }
  if (!raw) return { status: 'empty' };
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || !('scene' in data)) {
      return { status: 'corrupt' };
    }
    const { scene, repairReport } = deserializeSceneWithReport(data.scene);
    return {
      status: 'ok',
      scene,
      savedAt: data.savedAt ?? null,
      repairReport,
      repairSummary: hierarchyRepairSummary(repairReport),
    };
  } catch {
    return { status: 'corrupt' };
  }
};

const isQuotaError = (error) => error?.name === 'QuotaExceededError'
  || error?.name === 'NS_ERROR_DOM_QUOTA_REACHED'
  || error?.code === 22
  || error?.code === 1014;

// Debounced saver. schedule() after each scene change; the scene is
// serialized only when the save actually runs, so a drag streaming
// transient changes costs one write ~300ms after it settles.
// flush() writes immediately (visibilitychange/beforeunload).
// onError(message) fires once per failure streak — a full storage
// (embedded reference images can exceed the quota) shouldn't spam
// the status bar on every change; the next success re-arms it.
export class Autosaver {
  constructor({
    storage,
    save = null,
    getSceneJson,
    onError = () => {},
    delay = AUTOSAVE_DELAY_MS,
    now = () => Date.now(),
    setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn = (id) => clearTimeout(id),
  }) {
    this.storage = storage ?? null;
    // Optional async save(sceneJson) (IndexedDB scene library);
    // replaces the localStorage write when provided.
    this.save = save;
    this.getSceneJson = getSceneJson;
    this.onError = onError;
    this.delay = delay;
    this.now = now;
    this.setTimeoutFn = setTimeoutFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.timer = null;
    this.pending = false;
    this.failing = false;
  }

  schedule() {
    this.pending = true;
    if (this.timer !== null) this.clearTimeoutFn(this.timer);
    this.timer = this.setTimeoutFn(() => {
      this.timer = null;
      this.flush();
    }, this.delay);
  }

  // Write now if a save is pending. Returns true (sync storage)
  // or a Promise<boolean> (async save) for whether storage holds
  // the current scene afterwards.
  flush() {
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    if (!this.pending) return !this.failing;
    this.pending = false;
    if (!this.storage && !this.save) return false; // session-only
    const fail = (error) => {
      if (!this.failing) {
        this.failing = true;
        this.onError(isQuotaError(error)
          ? 'Autosave failed: storage full'
          : 'Autosave failed');
      }
      return false;
    };
    try {
      const sceneJson = this.getSceneJson();
      if (this.save) {
        return Promise.resolve(this.save(sceneJson)).then(
          () => { this.failing = false; return true; },
          fail,
        );
      }
      this.storage.setItem(
        AUTOSAVE_KEY,
        encodeAutosave(sceneJson, this.now()),
      );
      this.failing = false;
      return true;
    } catch (error) {
      return fail(error);
    }
  }
}
