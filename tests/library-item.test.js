// Library items: schema roundtrip, variants, material remap,
// pack import, transform-only instances, local library storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  addBox, createScene, deserializeScene, groupNodes,
  serializeScene, worldMatrix,
} from '../src/model/scene-model.js';
import {
  addVariantToLibraryItem, createLibraryItem, libraryPackFile,
  parseLibraryFile, placeLibraryItem, sceneFromLibraryItem,
  switchLibraryVariant,
} from '../src/model/library-item.js';
import {
  effectiveLocked, isLibraryInternal,
} from '../src/model/locking.js';
import { Store } from '../src/app/store.js';
import {
  deleteFromLocalLibrary, filterLocalLibrary,
  loadLocalLibrary, saveToLocalLibrary,
} from '../src/app/library-storage.js';

const NOW = '2027-01-01T12:00:00.000Z';
const LATER = '2027-01-02T12:00:00.000Z';

// A two-box "door" group with its own material colour.
const doorScene = () => {
  const scene = createScene();
  const frame = addBox(scene, { name: 'Frame', position: [0, 1, 0] });
  const leaf = addBox(scene, {
    name: 'Leaf', position: [0.5, 1, 0], size: [1, 2, 0.1],
  });
  const group = groupNodes(scene, [frame, leaf]);
  scene.nodes[group].name = 'Door';
  scene.nodes[group].position = [5, 0, 5];
  return { scene, group, frame, leaf };
};

const doorItem = () => {
  const { scene, group } = doorScene();
  return createLibraryItem(scene, group, {
    name: 'Door', category: 'Doors', tags: 'door, hinged',
    description: 'A door',
  }, { variantName: 'Closed', now: NOW });
};

test('export captures metadata, materials, variant; root zeroed', () => {
  const item = doorItem();
  assert.equal(item.schema, 'sed-library-item');
  assert.equal(item.schemaVersion, 1);
  assert.equal(item.metadata.id, 'door');
  assert.equal(item.metadata.category, 'Doors');
  assert.deepEqual(item.metadata.tags, ['door', 'hinged']);
  assert.equal(item.metadata.createdAt, NOW);
  assert.equal(item.metadata.updatedAt, NOW);
  assert.equal(item.defaultVariant, 'closed');
  assert.equal(item.variants.length, 1);
  assert.equal(item.variants[0].nodes[0].name, 'Door');
  assert.deepEqual(item.variants[0].nodes[0].position, [0, 0, 0]);
  assert.ok(item.materials.length >= 1);
  // JSON roundtrip is stable.
  assert.deepEqual(parseLibraryFile(JSON.stringify(item))[0], item);
});

test('add variant preserves id/createdAt, bumps updatedAt', () => {
  const item = doorItem();
  const { scene, group, leaf } = doorScene();
  scene.nodes[leaf].rotationDeg = [0, -90, 0];
  const next = addVariantToLibraryItem(
    item, scene, group, 'Open Inward', { now: LATER },
  );
  assert.equal(next.metadata.id, 'door');
  assert.equal(next.metadata.createdAt, NOW);
  assert.equal(next.metadata.updatedAt, LATER);
  assert.deepEqual(
    next.variants.map((v) => v.id), ['closed', 'open-inward'],
  );
  assert.equal(next.defaultVariant, 'closed');
});

test('newer schemaVersion refused with a clear message', () => {
  const item = doorItem();
  assert.throws(
    () => parseLibraryFile({ ...item, schemaVersion: 99 }),
    /newer than this SED supports/,
  );
  assert.throws(
    () => parseLibraryFile({
      schema: 'sed-library-pack', schemaVersion: 99, items: [item],
    }),
    /newer than this SED supports/,
  );
  assert.throws(() => parseLibraryFile({ schema: 'nope' }),
    /Not a SED library item/);
});

test('pack file imports en masse', () => {
  const item = doorItem();
  const pack = libraryPackFile([item, {
    ...item,
    metadata: { ...item.metadata, id: 'door-2', name: 'Door 2' },
  }]);
  const items = parseLibraryFile(JSON.stringify(pack));
  assert.equal(items.length, 2);
  assert.equal(items[1].metadata.name, 'Door 2');
});

test('placed instance: transform-only internals, variant switch '
  + 'preserves transform + scale', () => {
  const item = addVariantToLibraryItem(
    doorItem(), ...(() => {
      const { scene, group, leaf } = doorScene();
      scene.nodes[leaf].rotationDeg = [0, 90, 0];
      return [scene, group, 'Open Outward'];
    })(), { now: LATER },
  );
  const scene = createScene();
  const id = placeLibraryItem(scene, item, {
    position: [2, 0, 3], rotationDeg: [0, 45, 0], scale: [2, 1, 1],
  });
  const instance = scene.nodes[id];
  assert.equal(instance.library.variantId, 'closed');
  const childId = instance.children[0];
  assert.equal(isLibraryInternal(scene, childId), true);
  assert.equal(effectiveLocked(scene, childId), true);
  assert.equal(effectiveLocked(scene, id), false);
  // Scale is in the world matrix of a descendant.
  const leafId = scene.nodes[childId].children[1];
  const before = worldMatrix(scene, leafId);
  assert.equal(switchLibraryVariant(scene, id, 'open-outward'), true);
  assert.equal(instance.library.variantId, 'open-outward');
  assert.deepEqual(instance.position, [2, 0, 3]);
  assert.deepEqual(instance.rotationDeg, [0, 45, 0]);
  assert.deepEqual(instance.scale, [2, 1, 1]);
  const newLeafId = scene.nodes[instance.children[0]].children[1];
  const after = worldMatrix(scene, newLeafId);
  assert.notDeepEqual(after, before); // leaf swung open
  assert.equal(switchLibraryVariant(scene, id, 'open-outward'), false);
  // Scene JSON roundtrip keeps stamp + scale.
  const restored = deserializeScene(serializeScene(scene));
  assert.equal(restored.nodes[id].library.variantId, 'open-outward');
  assert.deepEqual(restored.nodes[id].scale, [2, 1, 1]);
  assert.equal(
    isLibraryInternal(restored, restored.nodes[id].children[0]), true,
  );
});

test('material merge: exact reuse, collision numbered', () => {
  const item = doorItem();
  const scene = createScene();
  const [material] = item.materials;
  // Pre-existing different material with the same name.
  scene.materials.m99 = {
    ...material, id: 'm99', color: '#000000',
  };
  scene.nextMaterialId = 100;
  placeLibraryItem(scene, item, {});
  const names = Object.values(scene.materials).map((m) => m.name);
  assert.ok(names.includes(`${material.name} (1)`),
    `expected numbered collision, got ${names}`);
  // Second placement reuses the exact imported material.
  const count = Object.keys(scene.materials).length;
  placeLibraryItem(scene, item, { position: [3, 0, 0] });
  assert.equal(Object.keys(scene.materials).length, count);
});

test('opening item JSON edits variant; re-export preserves', () => {
  const store = new Store();
  const item = doorItem();
  store.importScene(JSON.stringify(item));
  assert.equal(store.scene.librarySource.item.metadata.id, 'door');
  const rootId = store.scene.roots[0];
  store.selectNodes([rootId]);
  const reexported = store.exportLibraryItem(
    { name: 'Door', category: 'Doors' }, 'Closed',
  );
  assert.equal(reexported.metadata.id, 'door');
  assert.equal(reexported.metadata.createdAt, NOW);
  assert.notEqual(reexported.metadata.updatedAt, NOW);
});

test('store: import places in view, variant switch one undo, '
  + 'destructive ops refuse, duplicate keeps library', () => {
  const store = new Store();
  store.activePaneInfo = () => ({ center: [1, 0, 1] });
  const item = addVariantToLibraryItem(
    doorItem(), ...(() => {
      const { scene, group } = doorScene();
      return [scene, group, 'Open Inward'];
    })(), { now: LATER },
  );
  const [id] = store.importLibraryItems([item]);
  assert.deepEqual(store.scene.nodes[id].position, [1, 0, 1]);
  assert.deepEqual(store.selection.nodes, [id]);
  const undoDepth = store.undoStack.length;
  assert.equal(store.setLibraryVariant(id, 'open-inward'), true);
  assert.equal(store.undoStack.length, undoDepth + 1);
  store.undo();
  assert.equal(store.scene.nodes[id].library.variantId, 'closed');
  store.selectNodes([id]);
  // Transform-only: union/cleanup/ungroup/apply refuse.
  assert.equal(store.canUnionSelected(), false);
  assert.equal(store.canCleanupSelected(), false);
  store.ungroupSelected();
  assert.ok(store.scene.nodes[id].library);
  assert.equal(store.applyTransformsSelected('all'), null);
  // Internal nodes cannot be selected or unlocked.
  const childId = store.scene.nodes[id].children[0];
  store.selectNodes([childId]);
  assert.deepEqual(store.selection.nodes, []);
  assert.equal(store.toggleLocked(childId), null);
  store.unlockAll();
  assert.equal(effectiveLocked(store.scene, childId), true);
  // Duplicate keeps the library link and variants.
  store.selectNodes([id]);
  store.duplicateSelected();
  const copyId = store.selection.nodes[0];
  assert.notEqual(copyId, id);
  assert.equal(store.scene.nodes[copyId].library.itemId, 'door');
  assert.equal(store.scene.nodes[copyId].library.variants.length, 2);
  assert.equal(store.setLibraryVariant(copyId, 'open-inward'), true);
  assert.equal(store.scene.nodes[id].library.variantId, 'closed');
  // Scale via inspector path scales the instance, not geometry.
  store.selectNodes([id]);
  const leafBefore = JSON.stringify(
    store.scene.nodes[store.scene.nodes[id].children[0]].children
      .map((child) => store.scene.nodes[child].mesh?.vertices),
  );
  assert.equal(store.scaleSelectedAxis(0, 2), true);
  assert.deepEqual(store.scene.nodes[id].scale, [2, 1, 1]);
  const leafAfter = JSON.stringify(
    store.scene.nodes[store.scene.nodes[id].children[0]].children
      .map((child) => store.scene.nodes[child].mesh?.vertices),
  );
  assert.equal(leafAfter, leafBefore);
});

test('local library storage save/load/delete/filter', () => {
  const backing = new Map();
  const storage = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => backing.set(key, value),
  };
  const item = doorItem();
  saveToLocalLibrary(storage, item);
  assert.equal(loadLocalLibrary(storage).length, 1);
  assert.equal(
    filterLocalLibrary(loadLocalLibrary(storage), 'hinged').length, 1,
  );
  assert.equal(
    filterLocalLibrary(loadLocalLibrary(storage), '', 'Doors').length, 1,
  );
  assert.equal(
    filterLocalLibrary(loadLocalLibrary(storage), 'zzz').length, 0,
  );
  deleteFromLocalLibrary(storage, 'door');
  assert.equal(loadLocalLibrary(storage).length, 0);
  // Corrupt storage degrades to empty.
  backing.set('sed-library-v1', '{nope');
  assert.deepEqual(loadLocalLibrary(storage), []);
});

test('sceneFromLibraryItem is editable (not library-locked)', () => {
  const scene = sceneFromLibraryItem(doorItem());
  const rootId = scene.roots[0];
  assert.equal(isLibraryInternal(scene, rootId), false);
  assert.equal(effectiveLocked(scene, rootId), false);
  assert.equal(scene.librarySource.editingVariantId, 'closed');
});

test('UI wiring: menus, dialog, inspector variant dropdown', () => {
  const read = (path) => fs.readFileSync(
    new URL(path, import.meta.url), 'utf8',
  );
  const menu = read('../src/components/menu-model.js');
  for (const id of ['export-library-item', 'add-library-variant',
    'import-library-items', 'insert-from-library']) {
    assert.match(menu, new RegExp(id));
  }
  const app = read('../src/components/modeler-app.js');
  assert.match(app, /library-dialog/);
  assert.match(app, /saveToLocalLibrary/);
  const inspector = read('../src/components/inspector-panel.js');
  assert.match(inspector, /data-library-variant/);
  assert.match(inspector, /setLibraryVariant/);
});

test('regression v1.78.1: library file listener wired in wire()', () => {
  // The change listener was nested in activate()'s add-reference
  // branch, so Import Library Item(s) clicked an input with no
  // listener and silently did nothing.
  const bar = fs.readFileSync(
    new URL('../src/components/menu-bar.js', import.meta.url), 'utf8',
  );
  const activate = bar.slice(bar.indexOf('  activate(id) {'),
    bar.indexOf('  wire() {'));
  assert.doesNotMatch(activate, /addEventListener\('change'/);
  assert.match(activate, /'import-library-items': \['library'/);
  assert.match(activate, /this\.fileInputs\[key\]\.click\(\)/);
  assert.match(bar, /'import-library-items', true\]/);
  assert.match(bar, /new CustomEvent\(eventName/);
  // Every file input reports stages; the app logs parsed/placed.
  assert.match(bar, /new CustomEvent\('file-stage'/);
  for (const label of ['Import scene', 'Reference image',
    'Import library item']) assert.match(bar, new RegExp(label));
  const app = fs.readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url), 'utf8',
  );
  assert.match(app, /addEventListener\('file-stage'/);
  assert.match(app, /parsed \$\{items\.length\} item/);
  assert.match(app, /Reference image: reading/);
  assert.match(app, /Import scene: parsing/);
  for (const path of ['../src/components/tool-panel.js',
    '../src/components/inspector-panel.js']) {
    const src = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.match(src, /recordDiagnostic\('(Texture|Reference) image'/);
    assert.match(src, /selected \$\{file\.name\}/);
  }
});

test('regression v1.78.2: file inputs persistent across render()', () => {
  // render() rebuilt the file inputs via innerHTML on every
  // store change; a re-render while the OS picker was open
  // detached the input awaiting 'change' and the selection
  // vanished silently (library import still dead live v1.78.1).
  const bar = fs.readFileSync(
    new URL('../src/components/menu-bar.js', import.meta.url), 'utf8',
  );
  const render = bar.slice(bar.indexOf('  render() {'),
    bar.indexOf('  titles() {'));
  // render rewrites only the persistent nav, creates no inputs.
  assert.match(render, /this\._nav\.innerHTML =/);
  assert.doesNotMatch(render, /<input|createElement\('input'\)/);
  assert.doesNotMatch(render, /this\.innerHTML =/);
  // Inputs are created + wired exactly once, in ensureChrome,
  // guarded so repeat renders reuse the same nodes.
  const ensure = bar.slice(bar.indexOf('  ensureChrome() {'),
    bar.indexOf('  stageFile('));
  assert.match(ensure, /if \(this\._nav\) return;/);
  assert.match(ensure, /document\.createElement\('input'\)/);
  assert.match(ensure, /this\.wireFileInput\(input/);
  assert.match(ensure, /this\.append\(nav, \.\.\.Object\.values\(this\.fileInputs\)\)/);
  for (const attr of ['data-import-file', 'data-reference-file',
    'data-library-file']) assert.match(ensure, new RegExp(attr));
  // Change/cancel listeners live in wireFileInput (once), not
  // in wire() (per render) or activate().
  const wireFile = bar.slice(bar.indexOf('  wireFileInput('),
    bar.indexOf('  render() {'));
  assert.match(wireFile, /addEventListener\('change'/);
  assert.match(wireFile, /addEventListener\('cancel'/);
  assert.match(wireFile, /'selected'/);
  const wire = bar.slice(bar.indexOf('  wire() {'));
  assert.doesNotMatch(wire, /addEventListener\('(change|cancel)'/);
  // activate clicks the persistent node and logs picker opening,
  // so 'selected' must follow or the loss is visible.
  const activate = bar.slice(bar.indexOf('  activate(id) {'),
    bar.indexOf('  wire() {'));
  assert.match(activate, /'picker opened'/);
  assert.match(activate, /this\.fileInputs\[key\]\.click\(\)/);
  assert.doesNotMatch(activate, /querySelector\('\[data-/);
});
