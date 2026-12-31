// Isolate Selection (v1.46.0): View menu / Alt+I hides
// everything except the selected subtrees (render + picking),
// frames the active pane, banner exit, and exit restores the
// pre-isolation pane cameras/layout exactly (app snapshot).
// The set is fixed at entry; Re-isolate replaces it; nodes
// created while isolated join it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, groupNodes,
} from '../src/model/scene-model.js';
import {
  createIsolation, isolatedNodeIds, isolationDisplayVisibility,
  isolationRootIds, restoreCameraRig, snapshotCameraRig,
} from '../src/model/isolation.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const sceneWithGroup = () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 1, 0] });
  const b = addBox(scene, { position: [3, 1, 0] });
  const outside = addBox(scene, { position: [8, 1, 0] });
  const group = groupNodes(scene, [a, b]);
  return { scene, a, b, outside, group };
};

test('roots: group expands to descendants, outside excluded', () => {
  const { scene, a, b, outside, group } = sceneWithGroup();
  const isolation = createIsolation(scene, { nodes: [group], elements: [] });
  assert.deepEqual(isolation.rootIds, [group]);
  assert.deepEqual(
    [...isolatedNodeIds(scene, isolation)].sort(),
    [a, b, group].sort(),
  );
  assert.equal(isolatedNodeIds(scene, isolation).has(outside), false);
});

test('roots: selected face isolates its whole object', () => {
  const { scene, a, outside } = sceneWithGroup();
  const selection = {
    nodes: [a],
    elements: [{ kind: 'face', nodeId: a, index: 0 }],
  };
  assert.deepEqual(isolationRootIds(scene, selection), [a]);
  const isolation = createIsolation(scene, selection);
  assert.deepEqual([...isolatedNodeIds(scene, isolation)], [a]);
  assert.equal(isolatedNodeIds(scene, isolation).has(outside), false);
  // Element-only selection shape (owner not mirrored) also works.
  assert.deepEqual(
    isolationRootIds(scene, { nodes: [], elements: selection.elements }),
    [a],
  );
  assert.equal(createIsolation(scene, { nodes: [], elements: [] }), null);
  assert.equal(
    createIsolation(scene, { nodes: ['missing'], elements: [] }), null,
  );
});

test('display visibility: isolated shows On, others vanish, stored untouched', () => {
  const { scene, a, outside } = sceneWithGroup();
  scene.nodes[a].visibility = 'off';
  scene.nodes[a].visible = false;
  const isolation = createIsolation(scene, { nodes: [a], elements: [] });
  assert.equal(
    isolationDisplayVisibility(scene, isolation, a, 'off'), 'on',
  );
  assert.equal(
    isolationDisplayVisibility(scene, isolation, outside, 'on'), 'off',
  );
  assert.equal(
    isolationDisplayVisibility(scene, null, a, 'off'), 'off',
  );
  // Stored state never mutated by isolation.
  assert.equal(scene.nodes[a].visibility, 'off');
});

test('store: enter fixes the set; selection change does not widen; re-isolate replaces', () => {
  const store = new Store();
  const [first, second] = Object.keys(store.scene.nodes);
  assert.equal(store.canIsolateSelection(), false);
  assert.equal(store.enterIsolation(), false);
  assert.match(store.status, /Isolate refused/);

  store.selectNodes([first]);
  assert.equal(store.enterIsolation(), true);
  assert.deepEqual(store.isolation.rootIds, [first]);
  assert.equal(store.isNodeIsolatedVisible(first), true);
  assert.equal(store.isNodeIsolatedVisible(second), false);

  // Selecting something else while isolated: set stays fixed.
  store.selectNodes([second]);
  assert.deepEqual(store.isolation.rootIds, [first]);
  assert.equal(store.isNodeIsolatedVisible(second), false);

  // Re-isolate replaces the set with the current selection.
  assert.equal(store.enterIsolation(), true);
  assert.deepEqual(store.isolation.rootIds, [second]);
  assert.match(store.status, /Re-isolated/);

  assert.equal(store.toggleIsolation(), true); // Alt+I exits
  assert.equal(store.isolation, null);
  assert.equal(store.isNodeIsolatedVisible(first), true);
  assert.match(store.status, /Exited isolation/);
});

test('store: nodes created while isolated join the set (duplicate/add)', () => {
  const store = new Store();
  const [first] = Object.keys(store.scene.nodes);
  store.selectNodes([first]);
  store.enterIsolation();
  store.duplicateSelected();
  const [copy] = store.selection.nodes;
  assert.notEqual(copy, first);
  assert.equal(store.isNodeIsolatedVisible(copy), true);
  const added = store.addBox();
  assert.equal(store.isNodeIsolatedVisible(added), true);
  // Pre-existing non-isolated nodes stay hidden.
  const others = Object.keys(store.scene.nodes)
    .filter((id) => ![first, copy, added].includes(id));
  for (const id of others) {
    assert.equal(store.isNodeIsolatedVisible(id), false);
  }
});

test('store: New Scene / Import end isolation; export carries none of it', () => {
  const store = new Store();
  const [first] = Object.keys(store.scene.nodes);
  store.selectNodes([first]);
  store.enterIsolation();
  assert.equal(store.exportScene().includes('isolation'), false);
  store.newScene();
  assert.equal(store.isolation, null);

  const [next] = Object.keys(store.scene.nodes);
  store.selectNodes([next]);
  store.enterIsolation();
  store.importScene(store.exportScene());
  assert.equal(store.isolation, null);
});

test('camera snapshot/restore: exact angles, centre, frustum, view', () => {
  const vector = (x, y, z) => ({
    x, y, z,
    toArray() { return [this.x, this.y, this.z]; },
    set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; },
  });
  const rig = {
    view: 'perspective',
    center: vector(1, 2, 3),
    frustumHeight: 7.5,
    orbitTarget: vector(-2, 1, 4),
    orbitRadius: 11.25,
    orbitTheta: 0.7,
    orbitPhi: 1.1,
    updates: 0,
    update() { this.updates += 1; },
  };
  const snapshot = snapshotCameraRig(rig);
  // Simulate framing + orbiting while isolated.
  rig.view = 'front';
  rig.center.set(9, 9, 9);
  rig.frustumHeight = 2;
  rig.orbitTarget.set(0, 0, 0);
  rig.orbitRadius = 3;
  rig.orbitTheta = -2;
  rig.orbitPhi = 0.2;
  restoreCameraRig(rig, snapshot);
  assert.equal(rig.view, 'perspective');
  assert.deepEqual(rig.center.toArray(), [1, 2, 3]);
  assert.equal(rig.frustumHeight, 7.5);
  assert.deepEqual(rig.orbitTarget.toArray(), [-2, 1, 4]);
  assert.equal(rig.orbitRadius, 11.25);
  assert.equal(rig.orbitTheta, 0.7);
  assert.equal(rig.orbitPhi, 1.1);
  assert.equal(rig.updates, 1);
  // Snapshot is plain data (layout-clone safe), not live vectors.
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot);
});

test('menu: Isolate Selection checkbox Alt+I, Re-isolate enablement', () => {
  const store = new Store();
  const viewItems = () => buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'view').items;
  const find = (id) => viewItems().find((item) => item.id === id);
  assert.equal(find('toggle-isolation').shortcut, 'Alt+I');
  assert.equal(find('toggle-isolation').kind, 'checkbox');
  assert.equal(find('toggle-isolation').checked, false);
  assert.equal(find('toggle-isolation').disabled, true); // no selection
  assert.equal(find('re-isolate').disabled, true);

  const [first] = Object.keys(store.scene.nodes);
  store.selectNodes([first]);
  assert.equal(find('toggle-isolation').disabled, false);
  store.enterIsolation();
  assert.equal(find('toggle-isolation').checked, true);
  assert.equal(find('toggle-isolation').disabled, false); // exit always
  assert.equal(find('re-isolate').disabled, false);
});

test('wiring: render/pick filtering, banner, snapshot, Escape order', () => {
  const view = source('../src/view/three-view.js');
  assert.match(view, /isolatedNodeIds\(scene, isolation\)/);
  assert.match(view, /displayVisibility\(id\)/);
  // External masks filtered; isolated mask alone still draws.
  assert.match(view, /applyingMasks/);
  assert.match(view, /!isolated\.has\(booleanModifierTarget\(scene, id\)\)/);
  // Frame bounds use the isolated roots, not the vanished scene.
  assert.match(view, /nodes: isolation\.rootIds/);

  const app = source('../src/components/modeler-app.js');
  assert.match(app, /data-exit-isolation/);
  assert.match(app, /snapshotIsolationView/);
  assert.match(app, /restoreIsolationView/);
  assert.match(app, /onToggleIsolation: \(\) => this\.toggleIsolation\(\)/);
  // Active pane frames on entry; snapshot kept across re-isolate.
  assert.match(app, /activePane\(\)\.controller\.frame\(\{ announce: false \}\)/);

  const controller = source('../src/app/controller.js');
  assert.match(controller, /key === 'i'/);
  assert.match(controller, /onToggleIsolation/);
  // Escape exits isolation only after cleave/tool cancels and
  // before clearing the selection.
  const escape = controller.slice(controller.indexOf("case 'escape':"));
  assert.ok(escape.indexOf('Cleave cancelled')
    < escape.indexOf('exitIsolation'));
  assert.ok(escape.indexOf('exitIsolation')
    < escape.indexOf('clearSelection'));
});
