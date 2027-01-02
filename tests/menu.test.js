// Menu model + New Scene (v1.17.0 UI declutter): menu structure,
// contextual enabled/checked states, Light theme disabled, and
// New Scene resetting to the starter scene undoably.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { Store } from '../src/app/store.js';

const menu = (menus, id) => menus.find((entry) => entry.id === id);
const entry = (menus, menuId, itemId) => menu(menus, menuId).items
  .find((candidate) => candidate.id === itemId);

test('menus: File/Edit/Model/View/Preferences with shortcuts', () => {
  const menus = buildMenus(menuStateFromStore(new Store()));
  assert.deepEqual(menus.map((m) => m.label),
    ['File', 'Edit', 'Model', 'View', 'Preferences']);
  assert.deepEqual(
    menu(menus, 'file').items.filter((i) => i.id).map((i) => i.id),
    ['scenes', 'new-scene', 'import-scene', 'export-scene', 'export-glb',
      'export-library-item', 'add-library-variant',
      'import-library-items', 'insert-from-library'],
  );
  assert.equal(entry(menus, 'edit', 'undo').shortcut, 'Ctrl+Z');
  assert.equal(entry(menus, 'model', 'add-box').shortcut, 'B');
  assert.equal(entry(menus, 'model', 'cleave').shortcut, 'C');
  assert.equal(entry(menus, 'view', 'frame').shortcut, 'F');
});

test('menus: enabled states follow selection/history/mode', () => {
  const store = new Store();
  let menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit', 'undo').disabled, true);
  assert.equal(entry(menus, 'edit', 'duplicate').disabled, true);
  assert.equal(entry(menus, 'edit', 'merge-weld').disabled, true);
  assert.equal(entry(menus, 'model', 'extrude').disabled, true);
  assert.equal(entry(menus, 'model', 'bake-mask').disabled, true);

  const [first, second] = Object.keys(store.scene.nodes);
  store.selectNodes([first, second]);
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit', 'duplicate').disabled, false);
  assert.equal(entry(menus, 'edit', 'group').disabled, false);
  assert.equal(entry(menus, 'edit', 'merge-weld').disabled, false);
  assert.equal(entry(menus, 'model', 'cleave').disabled, false);

  store.addBox(); // history + selection
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit', 'undo').disabled, false);
});

test('menus: View toggles checked; Theme Dark checked, Light disabled', () => {
  const store = new Store();
  store.setShowNormals(true);
  store.setGrid({ show: false, snap: false });
  const menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'view', 'toggle-normals').checked, true);
  assert.equal(entry(menus, 'view', 'toggle-grid').checked, false);
  assert.equal(entry(menus, 'view', 'toggle-snap').checked, false);
  const theme = entry(menus, 'preferences', 'theme').submenu;
  assert.deepEqual(
    theme.map(({ id, checked, disabled }) => [id, checked, Boolean(disabled)]),
    [['theme-dark', true, false], ['theme-light', false, true]],
  );
});

test('menus: bake enabled for a mask or a masked target', () => {
  const store = new Store();
  const [target, mask] = Object.keys(store.scene.nodes);
  store.setMaskFor(mask, target);
  store.selectNodes([mask]);
  assert.equal(
    entry(buildMenus(menuStateFromStore(store)), 'model', 'bake-mask').disabled,
    false,
  );
  store.selectNodes([target]);
  assert.equal(
    entry(buildMenus(menuStateFromStore(store)), 'model', 'bake-mask').disabled,
    false,
  );
});

test('newScene: starter scene, selection cleared, undo restores', () => {
  const store = new Store();
  store.addBox();
  const before = store.exportScene();
  const nodeCount = Object.keys(store.scene.nodes).length;
  store.newScene();
  assert.equal(store.selection.nodes.length, 0);
  assert.ok(Object.keys(store.scene.nodes).length < nodeCount);
  assert.match(store.status, /New scene/);
  store.undo();
  assert.equal(store.exportScene(), before);
  store.redo();
  assert.ok(Object.keys(store.scene.nodes).length < nodeCount);
});
