// Selection locks (v1.69.0): own flag per node, group-effective,
// locked nodes unselectable by every route (store selection,
// elements, marquee result), viewport picking exclusion,
// persistence, undo, Edit/context menus. Reference planes keep
// their pre-existing locked flag, now unified.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, addReference, groupNodes, serializeScene,
  deserializeScene,
} from '../src/model/scene-model.js';
import {
  effectiveLocked, lockChainOf, lockingNodeId, nodeLocked,
  setNodeLocked,
} from '../src/model/locking.js';
import { isReferencePickable } from '../src/model/reference.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { buildOutlinerContextMenu } from '../src/components/outliner-menu-model.js';
import { encodeAutosave, loadAutosave } from '../src/app/autosave.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('effective: group lock covers subtree, own flags preserved', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-3, 1, 0] });
  const b = addBox(scene, { position: [0, 1, 0] });
  const c = addBox(scene, { position: [3, 1, 0] });
  const inner = groupNodes(scene, [a, b]);
  const outer = groupNodes(scene, [inner, c]);
  assert.equal(scene.nodes[a].locked, false);
  setNodeLocked(scene.nodes[b], true);
  setNodeLocked(scene.nodes[inner], true);
  assert.equal(effectiveLocked(scene, a), true); // via inner
  assert.equal(effectiveLocked(scene, b), true); // own + inner
  assert.equal(effectiveLocked(scene, inner), true);
  assert.equal(effectiveLocked(scene, c), false);
  assert.equal(lockingNodeId(scene, a), inner);
  assert.equal(lockingNodeId(scene, b), b);
  assert.deepEqual(lockChainOf(scene, a), [a, inner, outer]);
  setNodeLocked(scene.nodes[inner], false);
  assert.equal(effectiveLocked(scene, a), false);
  assert.equal(effectiveLocked(scene, b), true); // own stays
  assert.equal(effectiveLocked(scene, 'missing'), false);
});

test('store: locking deselects; locked cannot re-enter selection', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  store.selectNodes([a, b]);
  assert.equal(store.setLocked(a, true), true);
  assert.deepEqual(store.selection.nodes, [b]); // a pruned
  store.selectNodes([a]);
  assert.deepEqual(store.selection.nodes, []); // refused, clears
  store.selectNodes([b]);
  store.selectNodes([a], { additive: true });
  assert.deepEqual(store.selection.nodes, [b]); // additive skips
  store.toggleNode(a);
  assert.deepEqual(store.selection.nodes, [b]);
  store.addNodeToSelection(a);
  assert.deepEqual(store.selection.nodes, [b]);
  // Element selection on a locked object is refused too.
  store.selectElements([{ kind: 'face', nodeId: a, index: 0 }]);
  assert.deepEqual(store.selection.elements, []);
  assert.deepEqual(store.selection.nodes, []);
  // Marquee result naming a locked node (view filters first;
  // store is the second gate) selects only the unlocked part.
  store.applyMarquee({ nodeIds: [a, b] });
  assert.deepEqual(store.selection.nodes, [b]);
  store.applyMarquee({
    elements: [
      { kind: 'vertex', nodeId: a, index: 0 },
      { kind: 'vertex', nodeId: b, index: 0 },
    ],
  });
  assert.deepEqual(
    store.selection.elements.map((el) => el.nodeId), [b],
  );
});

test('store: group lock blocks descendants; toggle unlocks chain', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  store.selectNodes([a, b]);
  store.groupSelected();
  const [group] = store.selection.nodes;
  store.setLocked(group, true);
  assert.deepEqual(store.selection.nodes, []);
  store.selectNodes([a]);
  assert.deepEqual(store.selection.nodes, []);
  assert.match(store.status, /locked/);
  // Padlock on the child unlocks the group (chain clear).
  assert.equal(store.toggleLocked(a), false);
  assert.equal(nodeLocked(store.scene.nodes[group]), false);
  store.selectNodes([a]);
  assert.deepEqual(store.selection.nodes, [a]);
});

test('store: lock selection / unlock all, one undo each', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  assert.equal(store.lockSelection(), false); // nothing selected
  assert.equal(store.unlockAll(), false); // nothing locked
  store.selectNodes([a, b]);
  const historyBefore = store.undoStack.length;
  assert.equal(store.lockSelection(), true);
  assert.equal(store.undoStack.length, historyBefore + 1);
  assert.deepEqual(store.selection.nodes, []);
  assert.equal(store.hasLockedNodes(), true);
  store.undo();
  assert.equal(store.hasLockedNodes(), false);
  store.redo();
  assert.equal(store.hasLockedNodes(), true);
  // Redo re-locking prunes a selection made while unlocked.
  store.undo();
  store.selectNodes([a]);
  store.redo();
  assert.deepEqual(store.selection.nodes, []);
  assert.equal(store.unlockAll(), true);
  assert.equal(store.hasLockedNodes(), false);
  store.selectNodes([a, b]);
  assert.deepEqual(store.selection.nodes, [a, b]);
  assert.ok(store.diagnostics.some((d) => d.action === 'Lock'));
});

test('persistence: JSON + autosave round-trip, legacy defaults', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-2, 1, 0] });
  const b = addBox(scene, { position: [2, 1, 0] });
  const ref = addReference(scene, { image: '' });
  const group = groupNodes(scene, [a, b]);
  setNodeLocked(scene.nodes[a], true);
  setNodeLocked(scene.nodes[group], true);
  setNodeLocked(scene.nodes[ref], true);
  const restored = deserializeScene(serializeScene(scene));
  assert.equal(restored.nodes[a].locked, true);
  assert.equal(restored.nodes[b].locked, false);
  assert.equal(effectiveLocked(restored, b), true); // via group
  assert.equal(restored.nodes[ref].locked, true);
  // Autosave carries the same serialized scene.
  const storage = {
    value: null,
    setItem(key, value) { this.value = value; },
    getItem() { return this.value; },
  };
  storage.setItem('sed-autosave-v1', encodeAutosave(serializeScene(scene), 1));
  const loaded = loadAutosave(storage);
  assert.equal(loaded.scene.nodes[a].locked, true);
  // Legacy scene: no locked field on objects/groups (reference
  // planes already had it) defaults unlocked; junk coerces.
  const legacy = JSON.parse(serializeScene(scene));
  for (const node of Object.values(legacy.nodes)) delete node.locked;
  legacy.nodes[b].locked = 'yes';
  const migrated = deserializeScene(JSON.stringify(legacy));
  assert.equal(migrated.nodes[a].locked, false);
  assert.equal(migrated.nodes[b].locked, false);
  assert.equal(migrated.nodes[group].locked, false);
});

test('reference: own lock and locked-group lock both unpickable', () => {
  const scene = createScene();
  const ref = addReference(scene, { image: '' });
  const node = scene.nodes[ref];
  assert.equal(isReferencePickable(node, {}), true);
  assert.equal(isReferencePickable(node, { locked: true }), false);
  setNodeLocked(node, true);
  assert.equal(isReferencePickable(node, {}), false);
  assert.equal(isReferencePickable(node, { locked: false }), true);
});

test('menus: Edit Lock Selection / Unlock All enabled states', () => {
  const store = new Store();
  const entry = (menus, id) => menus.find((m) => m.id === 'edit').items
    .find((candidate) => candidate.id === id);
  let menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'lock-selection').disabled, true);
  assert.equal(entry(menus, 'unlock-all').disabled, true);
  const [a] = store.scene.roots;
  store.selectNodes([a]);
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'lock-selection').disabled, false);
  store.lockSelection();
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'lock-selection').disabled, true);
  assert.equal(entry(menus, 'unlock-all').disabled, false);
});

test('context menu: locked row is row-local, unlocked offers Lock', () => {
  const base = {
    selectionCount: 1, rootCount: 1, hasGroup: false,
    canMergeWeld: false, canMakeSingleUser: false,
    visibility: 'on', siblingIndex: 0, siblingCount: 2,
    isGroup: false, groupCollapsed: false, hasAnyGroup: false,
    anyGroupCollapsed: false, anyGroupExpanded: false,
    isInstanceParent: false, instancesCollapsed: false,
    hasAnyInstanceParent: false, anyInstancesCollapsed: false,
    anyInstancesExpanded: false, moveTargets: [],
    canMoveToRoot: false, filtering: false,
  };
  const lockedIds = buildOutlinerContextMenu({
    ...base, locked: true, lockLabel: 'Unlock (locked via Walls)',
  }).filter((i) => i.id).map((i) => i.id);
  assert.deepEqual(lockedIds, [
    'rename', 'toggle-lock', 'copy-transforms', 'paste-transforms',
    'move-up', 'move-down',
    'bring-to-front', 'send-to-back',
  ]);
  const unlocked = buildOutlinerContextMenu({
    ...base, locked: false, lockLabel: 'Lock',
  });
  assert.ok(unlocked.some((i) => i.id === 'toggle-lock'
    && i.label === 'Lock'));
  assert.ok(unlocked.some((i) => i.id === 'delete'));
});

test('wiring: picking/marquee/hover skip locked; padlock every row', () => {
  const view = source('../src/view/three-view.js');
  // pickableObjectIds (vertex/edge/face candidates + marquee +
  // cleave/alignment sources all read it) excludes locked.
  const pickableBody = view.slice(
    view.indexOf('pickableObjectIds()'),
    view.indexOf('activeVertexObjectIds()'),
  );
  assert.match(pickableBody, /effectiveLocked/);
  // Face raycast set: ordinary + boolean-result meshes.
  assert.equal(
    (view.match(/effectiveLocked\(scene, id\)\) this\.pickMeshes/g) ?? [])
      .length, 1,
  );
  assert.match(view, /effectiveLocked\(this\.store\.scene, id\)/);
  // Reference + figure pick + marquee pass effective lock.
  assert.equal(
    (view.match(/locked: effectiveLocked/g) ?? []).length, 4,
  );
  // Whole-item hover never outlines a locked item.
  assert.match(view, /hover\?\.kind === 'object'\s*\n\s*&& !effectiveLocked/);
  const outliner = source('../src/components/scene-outliner.js');
  assert.match(outliner, /data-locked=/);
  assert.match(outliner, /locked-badge/);
  assert.match(outliner, /store\.toggleLocked/);
  assert.doesNotMatch(outliner, /data-ref-locked/);
  const inspector = source('../src/components/inspector-panel.js');
  assert.match(inspector, /data-node-locked/);
  assert.doesNotMatch(inspector, /data-ref-locked/);
  const controller = source('../src/app/controller.js');
  assert.match(controller, /effectiveLocked\(this\.store\.scene, element\.nodeId\)/);
});

test('regression v1.69.1: outliner row lock consts precede title (TDZ)', () => {
  // The row title template interpolates locked/lockedVia; in
  // v1.69.0 their const declarations sat below the title, so
  // rendering any outliner row threw a TDZ ReferenceError.
  const outliner = source('../src/components/scene-outliner.js');
  const row = outliner.slice(
    outliner.indexOf('const collapsed = entry.groupCollapsed'),
    outliner.indexOf('const eyeTitle'),
  );
  const titleAt = row.indexOf('const title =');
  assert.ok(titleAt > 0);
  for (const decl of [
    'const ownLocked = nodeLocked(node);',
    'const locked = effectiveLocked(store.scene, id);',
    'const lockedViaId = lockingNodeId(store.scene, id);',
    'const lockedVia =',
  ]) {
    const at = row.indexOf(decl);
    assert.ok(at >= 0, `missing ${decl}`);
    assert.ok(at < titleAt, `${decl} must precede the title template`);
    // Declared exactly once in the row builder.
    assert.equal(row.indexOf(decl, at + 1), -1, `duplicate ${decl}`);
  }
  // The title still reports the lock state it now can read.
  assert.match(row.slice(titleAt), /lockedVia \? ` via \$\{lockedVia\}`/);
});
