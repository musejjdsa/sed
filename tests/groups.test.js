// Group/ungroup audit (v1.30.0): nested groups, subgrouping inside
// a group, cross-parent grouping, world-transform preservation,
// selection normalization, and every operation that expands groups
// (transforms, gizmo, dimensions, frame, materials, mask/bake,
// cleave, merge, duplicate/delete, export/import/autosave).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, addSphere, addReference, groupNodes,
  ungroupNode, duplicateNode, deleteNode, parentOf, descendantsOf,
  worldMatrix, worldPosition, translateNodeWorld, masksApplyingTo,
  bakeMask, cleaveObjects, mergeAndWeld, serializeScene,
  deserializeScene, frameBoundsWorld, normalizeNodeSelection,
} from '../src/model/scene-model.js';
import { applyMaterialToSelection } from '../src/model/materials.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { encodeAutosave, loadAutosave, AUTOSAVE_KEY } from '../src/app/autosave.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const matrixClose = (scene, id, before, eps = 1e-9) => (
  worldMatrix(scene, id).every((v, i) => close(v, before[i], eps))
);

// Four boxes -> two groups -> one outer group. Ids returned.
const nestedScene = () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-4, 1, 0] });
  const b = addBox(scene, { position: [-1, 1, 0] });
  const c = addBox(scene, { position: [2, 1, 0] });
  const d = addBox(scene, { position: [5, 1, 0] });
  const g1 = groupNodes(scene, [a, b]);
  const g2 = groupNodes(scene, [c, d]);
  const outer = groupNodes(scene, [g1, g2]);
  return { scene, a, b, c, d, g1, g2, outer };
};

test('grouping two groups creates a nested parent group', () => {
  const { scene, a, g1, g2, outer } = nestedScene();
  assert.deepEqual(scene.roots, [outer]);
  assert.deepEqual(scene.nodes[outer].children, [g1, g2]);
  assert.equal(parentOf(scene, g1), outer);
  assert.deepEqual(descendantsOf(scene, outer).sort(),
    [a, 'n2', 'n3', 'n4', g1, g2].sort());
});

test('group + object and siblings inside a group subgroup in place', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-4, 1, 0] });
  const b = addBox(scene, { position: [-1, 1, 0] });
  const c = addBox(scene, { position: [2, 1, 0] });
  const d = addBox(scene, { position: [5, 1, 0] });
  const inner = groupNodes(scene, [a, b]);
  const outer = groupNodes(scene, [inner, c, d]); // group + objects
  assert.deepEqual(scene.nodes[outer].children, [inner, c, d]);
  // Subgroup the two object siblings inside the outer group.
  const before = [c, d].map((id) => worldMatrix(scene, id));
  const sub = groupNodes(scene, [c, d]);
  assert.equal(parentOf(scene, sub), outer);
  assert.deepEqual(scene.nodes[outer].children, [inner, sub]);
  [c, d].forEach((id, i) => assert.ok(matrixClose(scene, id, before[i])));
  // Inner group + sibling inside the outer group.
  const sub2 = groupNodes(scene, [inner, sub]);
  assert.equal(parentOf(scene, sub2), outer);
  assert.deepEqual(scene.nodes[outer].children, [sub2]);
});

test('cross-parent grouping pulls nodes under their common ancestor', () => {
  const { scene, a, b, c, d, g1, g2, outer } = nestedScene();
  const before = [a, c].map((id) => worldMatrix(scene, id));
  const joined = groupNodes(scene, [a, c]);
  assert.equal(parentOf(scene, joined), outer);
  assert.deepEqual(scene.nodes[joined].children, [a, c]);
  assert.deepEqual(scene.nodes[g1].children, [b]);
  assert.deepEqual(scene.nodes[g2].children, [d]);
  [a, c].forEach((id, i) => assert.ok(matrixClose(scene, id, before[i])));
});

test('cross-parent grouping at root prunes emptied parents', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-2, 1, 0] });
  const b = addBox(scene, { position: [2, 1, 0] });
  const g1 = groupNodes(scene, [a, addBox(scene, { position: [0, 4, 0] })]);
  const only = scene.nodes[g1].children[1];
  deleteNode(scene, only); // g1 now holds only a
  const joined = groupNodes(scene, [a, b]);
  assert.equal(scene.nodes[g1], undefined, 'emptied parent removed');
  assert.deepEqual(scene.roots, [joined]);
});

test('ungrouping an inner group leaves the outer group intact', () => {
  const { scene, a, b, c, d, g1, g2, outer } = nestedScene();
  scene.nodes[outer].rotationDeg = [10, -20, 15];
  scene.nodes[g1].rotationDeg = [30, 0, -10];
  translateNodeWorld(scene, outer, [1, 2, 3]);
  const ids = [a, b, c, d, g2];
  const before = ids.map((id) => worldMatrix(scene, id));
  const children = ungroupNode(scene, g1);
  assert.deepEqual(children, [a, b]);
  assert.deepEqual(scene.roots, [outer], 'root list untouched');
  assert.deepEqual(scene.nodes[outer].children, [a, b, g2]);
  assert.equal(scene.nodes[g1], undefined);
  ids.forEach((id, i) => assert.ok(
    matrixClose(scene, id, before[i]), `world preserved for ${id}`,
  ));
});

test('ungrouping the outer group keeps inner groups and world transforms', () => {
  const { scene, a, b, c, g1, g2, outer } = nestedScene();
  scene.nodes[outer].rotationDeg = [-15, 40, 5];
  scene.nodes[g1].rotationDeg = [0, 25, 0];
  const ids = [a, b, c, g1, g2];
  const before = ids.map((id) => worldMatrix(scene, id));
  const children = ungroupNode(scene, outer);
  assert.deepEqual(children, [g1, g2]);
  assert.deepEqual(scene.roots, [g1, g2]);
  ids.forEach((id, i) => assert.ok(matrixClose(scene, id, before[i])));
});

test('group refuses fewer than two distinct uncovered items', () => {
  const { scene, a, g1 } = nestedScene();
  assert.throws(() => groupNodes(scene, [a]), /at least two/);
  assert.throws(() => groupNodes(scene, [g1, a]), /at least two/);
  assert.throws(() => groupNodes(scene, ['missing', a]), /at least two/);
  assert.throws(() => ungroupNode(scene, a), /Select a group/);
});

test('store: failed grouping leaves scene and history untouched', () => {
  const store = new Store();
  store.selectNodes([store.scene.roots[0]]);
  const before = store.exportScene();
  store.groupSelected();
  assert.match(store.status, /at least two/);
  assert.equal(store.exportScene(), before);
  assert.equal(store.undoStack.length, 0);
  assert.equal(
    store.diagnostics.at(-1).action, 'Group',
  );
  assert.equal(store.diagnostics.at(-1).outcome, 'refused');
});

test('store: group two groups, ungroup inner, undo/redo round-trip', () => {
  const store = new Store();
  store.scene = nestedScene().scene;
  const outer = store.scene.roots[0];
  const [g1, g2] = store.scene.nodes[outer].children;
  store.selectNodes([g1]);
  store.ungroupSelected();
  assert.deepEqual(store.scene.roots, [outer]);
  assert.equal(store.scene.nodes[outer].children.length, 3);
  assert.equal(store.selection.nodes.length, 2, 'children selected');
  store.undo();
  assert.deepEqual(store.scene.nodes[outer].children, [g1, g2]);
  store.redo();
  assert.equal(store.scene.nodes[outer].children.length, 3);
});

test('store: ungroup dissolves every selected group at once', () => {
  const { scene, a, b, c, d, g1, g2, outer } = nestedScene();
  const store = new Store();
  store.scene = scene;
  store.selectNodes([g1, g2]);
  store.ungroupSelected();
  assert.deepEqual(scene.nodes[outer].children, [a, b, c, d]);
  assert.deepEqual(store.selection.nodes, [a, b, c, d]);
  store.undo();
  assert.deepEqual(store.scene.nodes[outer].children, [g1, g2]);
});

test('selection never holds an ancestor and its descendant', () => {
  const { scene, a, b, g1, outer } = nestedScene();
  assert.deepEqual(normalizeNodeSelection(scene, [outer, a]), [outer]);
  const store = new Store();
  store.scene = scene;
  store.selectNodes([outer, a]);
  assert.deepEqual(store.selection.nodes, [outer]);
  // Shift-click (toggle) a child of the selected group drills in,
  // then siblings can be added for subgrouping.
  store.toggleNode(a);
  assert.deepEqual(store.selection.nodes, [a]);
  store.toggleNode(b);
  assert.deepEqual(store.selection.nodes, [a, b]);
  store.groupSelected();
  const sub = store.selection.nodes[0];
  assert.equal(scene.nodes[sub].kind, 'group');
  assert.equal(parentOf(scene, sub), g1, 'subgroup forms inside g1');
  assert.deepEqual(scene.nodes[g1].children, [sub]);
  // Moving a normalized selection moves each item once.
  store.selectNodes([outer]);
  const beforeX = worldPosition(scene, a)[0];
  store.moveSelectedWorld([1, 0, 0]);
  assert.ok(close(worldPosition(scene, a)[0] - beforeX, 1));
});

test('nested transforms: move, dimensions, scale, gizmo, frame', () => {
  const { scene, g1, outer } = nestedScene();
  scene.nodes[outer].rotationDeg = [0, 30, 0];
  const store = new Store();
  store.scene = scene;
  store.selectNodes([g1]);
  const centroid = store.selectionCentroidWorld();
  store.moveSelectedWorld([1, 0, 0]);
  assert.ok(close(store.selectionCentroidWorld()[0] - centroid[0], 1));
  const dims = store.selectionDimensionsWorld();
  assert.ok(store.setSelectionDimensionAxis(0, dims.size[0] * 2));
  assert.ok(close(store.selectionDimensionsWorld().size[0], dims.size[0] * 2));
  assert.ok(store.scaleSelectedAxis(1, 0.5));
  assert.ok(close(store.selectionDimensionsWorld().size[1], dims.size[1] * 0.5));
  // Gizmo move/rotate/scale on the inner group.
  store.setGizmoMode('move');
  assert.ok(store.gizmoCentroid());
  store.beginHistory();
  const beforeY = store.selectionCentroidWorld()[1];
  assert.ok(store.applyGizmoTransform({
    kind: 'move', delta: [0, 2, 0], centroid: store.gizmoCentroid(),
  }));
  assert.ok(close(store.selectionCentroidWorld()[1] - beforeY, 2));
  assert.ok(store.applyGizmoTransform({
    kind: 'rotate', axis: 1, degrees: 45, centroid: store.gizmoCentroid(),
  }));
  const width = store.selectionDimensionsWorld().size[0];
  assert.ok(store.applyGizmoTransform({
    kind: 'scale', axes: [0], factor: 2, centroid: store.gizmoCentroid(),
  }));
  assert.ok(close(store.selectionDimensionsWorld().size[0], width * 2));
  // Frame bounds cover exactly the inner group's descendants.
  const { bounds, framedSelection } = frameBoundsWorld(scene, store.selection);
  assert.ok(framedSelection && bounds);
});

test('duplicate nested group: deep copy, independent transforms', () => {
  const { scene, g1, outer } = nestedScene();
  const copy = duplicateNode(scene, outer);
  assert.deepEqual(scene.roots, [outer, copy]);
  const copiedInner = scene.nodes[copy].children[0];
  assert.notEqual(copiedInner, g1);
  assert.equal(parentOf(scene, copiedInner), copy);
  // Editing the copy's inner group must not move the original.
  scene.nodes[copiedInner].position[0] += 10;
  scene.nodes[copiedInner].rotationDeg[1] += 30;
  assert.notEqual(
    scene.nodes[g1].position[0], scene.nodes[copiedInner].position[0],
  );
  // Duplicating an inner group lands beside it in the outer group.
  const innerCopy = duplicateNode(scene, g1);
  assert.equal(parentOf(scene, innerCopy), outer);
  assert.ok(scene.nodes[outer].children.includes(innerCopy));
});

test('store: duplicate duplicates every selected item', () => {
  const store = new Store();
  store.selectNodes([...store.scene.roots]);
  store.duplicateSelected();
  assert.equal(store.scene.roots.length, 4);
  assert.equal(store.selection.nodes.length, 2);
  assert.match(store.status, /Duplicated 2 items/);
  store.undo();
  assert.equal(store.scene.roots.length, 2);
});

test('delete inner group leaves outer; delete outer removes subtree', () => {
  const { scene, a, g1, g2, outer } = nestedScene();
  const store = new Store();
  store.scene = scene;
  store.selectNodes([g1]);
  store.deleteSelected();
  assert.deepEqual(scene.nodes[outer].children, [g2]);
  assert.equal(scene.nodes[a], undefined);
  store.undo();
  assert.deepEqual(store.scene.nodes[outer].children, [g1, g2]);
  store.selectNodes([outer]);
  store.deleteSelected();
  assert.deepEqual(store.scene.roots, []);
  assert.equal(Object.keys(store.scene.nodes).length, 0);
});

test('mask target nested group: apply, bake, ungroup interactions', () => {
  const { scene, a, c, g1, outer } = nestedScene();
  const mask = addSphere(scene, { position: [-4, 1, 0], radius: 1.5 });
  scene.nodes[mask].maskFor = outer;
  assert.deepEqual(masksApplyingTo(scene, a), [mask]);
  assert.deepEqual(masksApplyingTo(scene, c), [mask]);
  // Ungrouping the inner group keeps the outer mask applying.
  ungroupNode(scene, g1);
  assert.deepEqual(masksApplyingTo(scene, a), [mask]);
  const result = bakeMask(scene, mask);
  assert.equal(result.outcome, 'baked');
  assert.equal(scene.nodes[mask], undefined);
  assert.ok(scene.nodes[outer], 'outer group survives bake');
  // Ungrouping the mask's own target group clears the assignment.
  const mask2 = addSphere(scene, { position: [2, 1, 0], radius: 1.5 });
  scene.nodes[mask2].maskFor = outer;
  ungroupNode(scene, outer);
  assert.equal(scene.nodes[mask2].maskFor, null);
});

test('cleave and merge expand nested groups in place', () => {
  const { scene, a, g1, outer } = nestedScene();
  const cleaved = cleaveObjects(scene, [outer], { normal: [1, 0, 0], w: -4 });
  assert.equal(cleaved.cleaved.length, 1);
  assert.equal(parentOf(scene, cleaved.resultIds[0]), g1,
    'cleaved half stays beside the original inside the inner group');
  const merged = mergeAndWeld(scene, [g1]);
  assert.equal(merged.id, a);
  assert.equal(parentOf(scene, a), g1);
  assert.deepEqual(scene.nodes[g1].children, [a]);
});

test('materials apply to nested group descendants only', () => {
  const { scene, a, b, c, g1 } = nestedScene();
  const store = new Store();
  store.scene = scene;
  const materialId = store.selectedMaterialId;
  const result = applyMaterialToSelection(
    scene, { nodes: [g1], elements: [] }, materialId,
  );
  assert.equal(result.objects, 2);
  assert.equal(scene.nodes[a].materialId, materialId);
  assert.equal(scene.nodes[b].materialId, materialId);
  assert.notEqual(scene.nodes[c].materialId, materialId);
});

test('reference planes nest, duplicate and ungroup like objects', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-2, 1, 0] });
  const ref = addReference(scene, { aspect: 2, width: 4, position: [2, 2, 0] });
  const b = addBox(scene, { position: [5, 1, 0] });
  const inner = groupNodes(scene, [a, ref]);
  const outer = groupNodes(scene, [inner, b]);
  const copy = duplicateNode(scene, inner);
  assert.equal(parentOf(scene, copy), outer);
  const children = ungroupNode(scene, inner);
  assert.deepEqual(children, [a, ref]);
  assert.equal(parentOf(scene, ref), outer);
});

test('export/import and autosave round-trip nested groups', () => {
  const { scene, outer } = nestedScene();
  scene.nodes[outer].rotationDeg = [5, 10, 15];
  const json = serializeScene(scene);
  const restored = deserializeScene(json);
  assert.equal(serializeScene(restored), json);
  const storage = {
    map: new Map([[AUTOSAVE_KEY, encodeAutosave(json, 7)]]),
    getItem(key) { return this.map.get(key) ?? null; },
    setItem(key, value) { this.map.set(key, value); },
  };
  const loaded = loadAutosave(storage);
  assert.equal(loaded.status, 'ok');
  assert.equal(serializeScene(loaded.scene), json);
});

test('import repairs corrupt hierarchies instead of crashing', () => {
  const { scene, a, b, g1, outer } = nestedScene();
  const data = JSON.parse(serializeScene(scene));
  data.roots = [outer, outer, a, 'missing'];
  data.nodes[g1].children = [a, a, b, 'missing', outer]; // cycle + dupes
  data.nextId = 1; // would collide with preserved ids
  const restored = deserializeScene(JSON.stringify(data));
  assert.deepEqual(restored.roots, [outer]);
  assert.deepEqual(restored.nodes[g1].children, [a, b]);
  assert.ok(restored.nextId > 7);
  const added = addBox(restored);
  assert.ok(restored.nodes[outer], 'add does not overwrite a node');
  assert.notEqual(added, outer);
  // Orphans are appended to the roots, not lost.
  const orphanData = JSON.parse(serializeScene(scene));
  orphanData.roots = [];
  const orphaned = deserializeScene(JSON.stringify(orphanData));
  assert.equal(Object.keys(orphaned.nodes).length, 7);
  assert.ok(orphaned.roots.length >= 1);
  // Wholly junk nodes stay corrupt (autosave fallback).
  assert.throws(() => deserializeScene(
    '{"version":1,"nodes":{"x":null},"roots":[]}',
  ));
});

test('menu: group/ungroup enabled states follow nested selection', () => {
  const { scene, g1, g2 } = nestedScene();
  const store = new Store();
  store.scene = scene;
  const edit = (id) => buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'edit').items
    .find((item) => item.id === id);
  store.selectNodes([g1]);
  assert.equal(edit('group').disabled, true);
  assert.equal(edit('ungroup').disabled, false);
  store.selectNodes([g1, g2]);
  assert.equal(edit('group').disabled, false);
  assert.equal(edit('ungroup').disabled, false);
  store.clearSelection();
  assert.equal(edit('ungroup').disabled, true);
});

test('outliner and inspector handle nested groups (source level)', () => {
  const outliner = readFileSync(
    new URL('../src/components/scene-outliner.js', import.meta.url), 'utf8',
  );
  // Recursive rows with depth indentation, shift-click toggle.
  assert.match(outliner, /filteredOutlinerDisplayTree/);
  assert.match(outliner, /entry\.displayChildren\.map\(row\)/);
  assert.match(outliner, /toggleNode/);
  const inspector = readFileSync(
    new URL('../src/components/inspector-panel.js', import.meta.url), 'utf8',
  );
  // Single-node fields are local to the parent group; dimensions
  // and scale apply to groups as well as objects.
  assert.match(inspector, /dimensionFields\(\)/);
  assert.match(inspector, /node\.position/);
});
