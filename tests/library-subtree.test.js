// Library subtree visibility: hidden by default in outliner,
// explicit per-instance flag, auto-expand preference.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  addBox, createScene, deserializeScene, groupNodes, serializeScene,
} from '../src/model/scene-model.js';
import {
  createLibraryItem, placeLibraryItem,
} from '../src/model/library-item.js';
import {
  filteredOutlinerDisplayTree, flattenOutlinerDisplayTree,
  isLibrarySubtreeShown,
} from '../src/view/outliner-state.js';
import { buildOutlinerContextMenu } from '../src/components/outliner-menu-model.js';
import { normalizeLayout } from '../src/view/layout.js';
import { Store } from '../src/app/store.js';

const placed = () => {
  const src = createScene();
  const a = addBox(src, { name: 'Leaf' });
  const b = addBox(src, { name: 'Knob' });
  const g = groupNodes(src, [a, b]);
  src.nodes[g].name = 'Door';
  const item = createLibraryItem(src, g, { name: 'Door' },
    { variantName: 'Closed', now: '2027-01-01T00:00:00.000Z' });
  const scene = createScene();
  const id = placeLibraryItem(scene, item, {});
  return { scene, id, item };
};
const names = (scene, options = {}) => flattenOutlinerDisplayTree(
  filteredOutlinerDisplayTree(scene, options).tree,
).map((e) => scene.nodes[e.id].name);

test('hidden by default: one row, search matches instance only', () => {
  const { scene, id } = placed();
  assert.deepEqual(names(scene), ['Door']);
  const entry = filteredOutlinerDisplayTree(scene, {}).tree[0];
  assert.equal(entry.librarySubtreeHidden, true);
  assert.deepEqual(entry.displayChildren, []);
  // Internal name: no match, counts exclude internals.
  const leaf = filteredOutlinerDisplayTree(scene, { filterQuery: 'leaf' });
  assert.equal(leaf.matchCount, 0);
  assert.equal(leaf.totalCount, 1);
  assert.deepEqual(names(scene, { filterQuery: 'door' }), ['Door']);
  assert.equal(isLibrarySubtreeShown(scene.nodes[id]), false);
});

test('explicit show, auto-expand, explicit hide wins over pref', () => {
  const { scene, id } = placed();
  assert.deepEqual(
    names(scene, { autoExpandLibrarySubtrees: true }),
    ['Door', 'Door', 'Leaf', 'Knob'],
  );
  scene.nodes[id].showLibrarySubtree = false;
  assert.deepEqual(names(scene, { autoExpandLibrarySubtrees: true }), ['Door']);
  scene.nodes[id].showLibrarySubtree = true;
  assert.deepEqual(names(scene), ['Door', 'Door', 'Leaf', 'Knob']);
  assert.deepEqual(names(scene, { filterQuery: 'leaf' }),
    ['Door', 'Door', 'Leaf']);
});

test('flag roundtrips scene JSON; junk dropped on import', () => {
  const { scene, id } = placed();
  scene.nodes[id].showLibrarySubtree = true;
  const back = deserializeScene(serializeScene(scene));
  assert.equal(back.nodes[id].showLibrarySubtree, true);
  const data = JSON.parse(serializeScene(scene));
  data.nodes[id].showLibrarySubtree = 'yes';
  assert.equal(
    deserializeScene(JSON.stringify(data)).nodes[id].showLibrarySubtree,
    undefined,
  );
});

test('store toggle explicit + undo; pref default off, layout persists', () => {
  const store = new Store();
  assert.equal(store.autoExpandLibrarySubtrees, false);
  const { item } = placed();
  const [id] = store.importLibraryItems([item]);
  assert.equal(store.scene.nodes[id].showLibrarySubtree, undefined);
  store.setShowLibrarySubtree(id, true);
  assert.equal(store.scene.nodes[id].showLibrarySubtree, true);
  store.undo();
  assert.equal(store.scene.nodes[id].showLibrarySubtree, undefined);
  store.setAutoExpandLibrarySubtrees(true);
  assert.equal(store.autoExpandLibrarySubtrees, true);
  assert.equal(normalizeLayout({}).autoExpandLibrarySubtrees, false);
  assert.equal(normalizeLayout(
    { autoExpandLibrarySubtrees: true }).autoExpandLibrarySubtrees, true);
});

test('context menu Show/Hide Subtree only for library instance', () => {
  const base = {
    selectionCount: 1, rootCount: 1, visibility: 'on',
    siblingIndex: 0, siblingCount: 1, moveTargets: [],
  };
  const show = buildOutlinerContextMenu(
    { ...base, isLibraryInstance: true, librarySubtreeShown: false });
  assert.ok(show.some((i) => i.id === 'toggle-library-subtree'
    && i.label === 'Show Subtree'));
  const hide = buildOutlinerContextMenu(
    { ...base, isLibraryInstance: true, librarySubtreeShown: true, locked: true });
  assert.ok(hide.some((i) => i.label === 'Hide Subtree'));
  assert.ok(!buildOutlinerContextMenu(base)
    .some((i) => i.id === 'toggle-library-subtree'));
});

test('wiring: preference checkbox, no chevron when hidden', () => {
  const prefs = fs.readFileSync(
    new URL('../src/components/preferences-dialog.js', import.meta.url), 'utf8');
  assert.match(prefs, /Auto-expand Library Subtrees/);
  assert.match(prefs, /data-auto-expand-library/);
  const outliner = fs.readFileSync(
    new URL('../src/components/scene-outliner.js', import.meta.url), 'utf8');
  assert.match(outliner, /!libraryHidden/);
  assert.match(outliner, /toggle-library-subtree/);
});
