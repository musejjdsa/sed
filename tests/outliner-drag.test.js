// Outliner drag-and-drop reparenting (v1.41.0): drag a row into
// a group, between siblings, or out to the root; context-menu
// Move to Group / Move to Root is the keyboard alternative.
// World transforms preserved, cycles refused, one undo step.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, addReference, groupNodes, parentOf,
  planReparent, reparentNodes, worldMatrix, translateNodeWorld,
} from '../src/model/scene-model.js';
import { Store } from '../src/app/store.js';
import { buildOutlinerContextMenu } from '../src/components/outliner-menu-model.js';
import { resolveOutlinerDrop } from '../src/components/outliner-drop-model.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const matrixClose = (scene, id, before, eps = 1e-9) => (
  worldMatrix(scene, id).every((v, i) => Math.abs(v - before[i]) < eps)
);

// Two rotated groups + a loose box + a reference plane.
const sceneFixture = () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-4, 1, 0] });
  const b = addBox(scene, { position: [-1, 1, 0] });
  const c = addBox(scene, { position: [2, 1, 0] });
  const d = addBox(scene, { position: [5, 1, 0] });
  const loose = addBox(scene, { position: [0, 4, 0] });
  const g1 = groupNodes(scene, [a, b]);
  const g2 = groupNodes(scene, [c, d]);
  const ref = addReference(scene, { image: '' });
  scene.nodes[g1].rotationDeg = [10, -25, 5];
  scene.nodes[g2].rotationDeg = [-15, 40, 0];
  translateNodeWorld(scene, g1, [1, 2, 3]);
  translateNodeWorld(scene, g2, [-2, 0, 1]);
  scene.nodes[a].rotationDeg = [0, 30, 0];
  return { scene, a, b, c, d, loose, g1, g2, ref };
};

test('reparent into a group preserves world transform exactly', () => {
  const { scene, a, g1, g2 } = sceneFixture();
  const before = worldMatrix(scene, a);
  const plan = reparentNodes(scene, [a], g2);
  assert.equal(plan.ok, true);
  assert.equal(plan.changed, true);
  assert.equal(parentOf(scene, a), g2);
  assert.deepEqual(scene.nodes[g1].children.length, 1);
  assert.ok(matrixClose(scene, a, before));
});

test('reparent out to root preserves world transform; empty group kept', () => {
  const { scene, a, b, g1 } = sceneFixture();
  const beforeA = worldMatrix(scene, a);
  const beforeB = worldMatrix(scene, b);
  assert.equal(reparentNodes(scene, [a], null).changed, true);
  assert.equal(parentOf(scene, a), null);
  assert.ok(scene.roots.includes(a));
  assert.ok(matrixClose(scene, a, beforeA));
  // Dragging the last child out keeps the (now empty) group.
  assert.equal(reparentNodes(scene, [b], null).changed, true);
  assert.ok(scene.nodes[g1], 'empty group survives');
  assert.deepEqual(scene.nodes[g1].children, []);
  assert.ok(matrixClose(scene, b, beforeB));
});

test('reparent a group into another group keeps descendants in place', () => {
  const { scene, a, b, g1, g2 } = sceneFixture();
  const before = [g1, a, b].map((id) => worldMatrix(scene, id));
  assert.equal(reparentNodes(scene, [g1], g2, 0).changed, true);
  assert.equal(parentOf(scene, g1), g2);
  assert.equal(scene.nodes[g2].children[0], g1);
  [g1, a, b].forEach((id, i) => assert.ok(matrixClose(scene, id, before[i])));
});

test('drop between siblings reorders; index is pre-move terms', () => {
  const { scene, a, b, c, d, g1, g2 } = sceneFixture();
  // Within g1: drop a after b (index 2 in pre-move terms).
  assert.equal(reparentNodes(scene, [a], g1, 2).changed, true);
  assert.deepEqual(scene.nodes[g1].children, [b, a]);
  // Across groups: drop a between c and d in g2 (index 1).
  const before = worldMatrix(scene, a);
  assert.equal(reparentNodes(scene, [a], g2, 1).changed, true);
  assert.deepEqual(scene.nodes[g2].children, [c, a, d]);
  assert.ok(matrixClose(scene, a, before));
  // Multi-drag keeps relative order at the insertion point.
  assert.equal(reparentNodes(scene, [c, d], null, 0).changed, true);
  assert.deepEqual(scene.roots.slice(0, 2), [c, d]);
});

test('cycle destinations are refused: itself, descendant, inside descendant', () => {
  const { scene, a, g1, g2 } = sceneFixture();
  const outer = groupNodes(scene, [g1, g2]);
  for (const [ids, parent] of [
    [[outer], outer], // into itself
    [[outer], g1], // into its own descendant
    [[g1], g1],
    [[outer, a], g2], // selection contains the destination's ancestor
  ]) {
    const plan = planReparent(scene, ids, parent);
    assert.equal(plan.ok, false, `${ids} -> ${parent}`);
    assert.match(plan.reason, /itself or its own descendant/);
    assert.equal(reparentNodes(scene, ids, parent).ok, false);
  }
  assert.equal(parentOf(scene, outer), null, 'scene untouched');
  assert.deepEqual(scene.nodes[outer].children, [g1, g2]);
  // Non-group destination and empty move refuse too.
  assert.equal(planReparent(scene, [a], a).ok, false);
  assert.equal(planReparent(scene, [], null).ok, false);
  assert.equal(planReparent(scene, ['missing'], null).ok, false);
});

test('landing where it already sits is an unchanged no-op', () => {
  const { scene, a, b, loose, g1 } = sceneFixture();
  assert.equal(planReparent(scene, [a], g1, 0).changed, false);
  assert.equal(planReparent(scene, [a], g1, 1).changed, false);
  assert.equal(planReparent(scene, [b], g1).changed, false);
  assert.equal(planReparent(scene, [loose], null, 2).changed, false);
  assert.equal(reparentNodes(scene, [a], g1, 0).changed, false);
  assert.deepEqual(scene.nodes[g1].children, [a, b]);
});

test('store: move to group/root, one undo, status + diagnostics', () => {
  const { scene, a, g1, g2 } = sceneFixture();
  const store = new Store();
  store.scene = scene;
  store.selectNodes([a]);
  const depth = store.undoStack.length;
  const result = store.moveNodesToParent([a], g2);
  assert.equal(result.changed, true);
  assert.equal(parentOf(scene, a), g2);
  assert.equal(store.undoStack.length, depth + 1);
  assert.deepEqual(store.selection.nodes, [a]);
  assert.match(store.status, /Moved .* into/);
  assert.ok(store.diagnostics.some(
    (d) => d.action === 'Move to group' && d.outcome === 'success',
  ));
  store.undo();
  assert.equal(parentOf(store.scene, a), g1);
  store.redo();
  assert.equal(parentOf(store.scene, a), g2);
  // Out to root.
  store.moveNodesToParent([a], null);
  assert.equal(parentOf(store.scene, a), null);
  assert.match(store.status, /to root/);
});

test('store: invalid and no-op moves add no history', () => {
  const { scene, a, g1, g2 } = sceneFixture();
  const outer = groupNodes(scene, [g1, g2]);
  const store = new Store();
  store.scene = scene;
  const depth = store.undoStack.length;
  const refused = store.moveNodesToParent([outer], g1);
  assert.equal(refused.ok, false);
  assert.match(store.status, /Move refused/);
  assert.ok(store.diagnostics.some(
    (d) => d.action === 'Move to group' && d.outcome === 'refused',
  ));
  const noop = store.moveNodesToParent([a], g1, 0);
  assert.equal(noop.changed, false);
  assert.equal(store.undoStack.length, depth, 'no phantom undo steps');
});

test('store: Move to Group targets check current, disable cycles', () => {
  const { scene, a, g1, g2 } = sceneFixture();
  const outer = groupNodes(scene, [g1, g2]);
  const store = new Store();
  store.scene = scene;
  store.selectNodes([a]);
  let targets = Object.fromEntries(
    store.moveToGroupTargets().map((t) => [t.id, t]),
  );
  assert.equal(targets[g1].checked, true);
  assert.equal(targets[g1].disabled, true, 'already there');
  assert.equal(targets[g2].disabled, false);
  assert.match(targets[g1].label, / \/ /, 'label carries ancestor path');
  assert.equal(store.canMoveSelectionToRoot(), true);
  // Selecting the outer group disables itself and its descendants.
  store.selectNodes([outer]);
  targets = Object.fromEntries(
    store.moveToGroupTargets().map((t) => [t.id, t]),
  );
  assert.equal(targets[outer].disabled, true);
  assert.equal(targets[g1].disabled, true);
  assert.equal(targets[g2].disabled, true);
  assert.equal(store.canMoveSelectionToRoot(), false);
});

test('context menu model: Move to Group submenu + Move to Root', () => {
  const items = buildOutlinerContextMenu({
    selectionCount: 1, rootCount: 1, hasGroup: false,
    canMergeWeld: false, visibility: 'on',
    siblingIndex: 0, siblingCount: 2,
    moveTargets: [
      { id: 'n9', label: 'Tower', checked: true, disabled: true },
      { id: 'n10', label: 'Tower / Wing', checked: false, disabled: false },
    ],
    canMoveToRoot: true,
  });
  const move = items.find((i) => i.id === 'move-to-group');
  assert.equal(move.disabled, false);
  assert.deepEqual(move.submenu.map((i) => [i.id, i.checked, i.disabled]), [
    ['move-to-group:n9', true, true],
    ['move-to-group:n10', false, false],
  ]);
  assert.equal(items.find((i) => i.id === 'move-to-root').disabled, false);
  // No groups at all: submenu present but disabled, root disabled.
  const bare = buildOutlinerContextMenu({
    selectionCount: 1, rootCount: 1, hasGroup: false,
    canMergeWeld: false, visibility: 'on',
    siblingIndex: 0, siblingCount: 1,
  });
  assert.equal(bare.find((i) => i.id === 'move-to-group').disabled, true);
  assert.equal(bare.find((i) => i.id === 'move-to-root').disabled, true);
});

test('drop resolver: into group middle, before/after edges', () => {
  const rows = [
    { id: 'g', parentId: null, kind: 'group', siblingIndex: 0, top: 0, bottom: 30 },
    { id: 'a', parentId: 'g', kind: 'object', siblingIndex: 0, top: 30, bottom: 60 },
    { id: 'b', parentId: 'g', kind: 'object', siblingIndex: 1, top: 60, bottom: 90 },
    { id: 'loose', parentId: null, kind: 'object', siblingIndex: 1, top: 90, bottom: 120 },
  ];
  assert.deepEqual(resolveOutlinerDrop(rows, 15),
    { kind: 'into', targetId: 'g', parentId: 'g', index: null });
  assert.deepEqual(resolveOutlinerDrop(rows, 2),
    { kind: 'before', targetId: 'g', parentId: null, index: 0 });
  assert.deepEqual(resolveOutlinerDrop(rows, 28),
    { kind: 'after', targetId: 'g', parentId: null, index: 1 });
  assert.deepEqual(resolveOutlinerDrop(rows, 40),
    { kind: 'before', targetId: 'a', parentId: 'g', index: 0 });
  assert.deepEqual(resolveOutlinerDrop(rows, 80),
    { kind: 'after', targetId: 'b', parentId: 'g', index: 2 });
  assert.deepEqual(resolveOutlinerDrop(rows, 100),
    { kind: 'before', targetId: 'loose', parentId: null, index: 1 });
  assert.deepEqual(resolveOutlinerDrop(rows, -5),
    { kind: 'before', targetId: 'g', parentId: null, index: 0 });
  assert.deepEqual(resolveOutlinerDrop(rows, 500),
    { kind: 'after', targetId: 'loose', parentId: null, index: 2 });
  assert.equal(resolveOutlinerDrop([], 10), null);
});

test('wiring: pointer drag, root drop zone, indicator, menu actions', () => {
  const outliner = source('../src/components/scene-outliner.js');
  assert.match(outliner, /pointerdown/);
  assert.match(outliner, /pointermove/);
  assert.match(outliner, /pointerup/);
  assert.match(outliner, /pointercancel/);
  assert.match(outliner, /resolveOutlinerDrop/);
  assert.match(outliner, /planReparent/);
  assert.match(outliner, /data-root-drop/);
  assert.match(outliner, /outliner-drop-indicator/);
  assert.match(outliner, /moveNodesToParent/);
  assert.match(outliner, /move-to-group:/);
  assert.match(outliner, /move-to-root/);
  assert.match(outliner, /Escape/);
  const css = source('../css/style.css');
  assert.match(css, /touch-action: none/);
  assert.match(css, /outliner-root-drop-hot/);
  assert.match(css, /outliner-drop-into/);
});
