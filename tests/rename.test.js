// Rename (v1.32.0): outliner double-click/F2/context-menu inline
// edit + inspector Name field. Duplicates allowed, empty refused,
// one undo step, persisted in export/autosave, names escaped.
// Also the outliner context-menu model + viewport clamping.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Store } from '../src/app/store.js';
import {
  serializeScene, deserializeScene, groupNodes, addReference,
} from '../src/model/scene-model.js';
import {
  encodeAutosave, loadAutosave,
} from '../src/app/autosave.js';
import {
  buildOutlinerContextMenu, clampMenuPosition,
} from '../src/components/outliner-menu-model.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('rename: trims, one undo, status + diagnostic, duplicates allowed', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  const before = store.undoStack.length;
  assert.equal(store.renameNode(a, '  Hero Box  '), true);
  assert.equal(store.scene.nodes[a].name, 'Hero Box');
  assert.equal(store.undoStack.length, before + 1);
  assert.match(store.status, /Renamed .* to Hero Box/);
  assert.ok(store.diagnostics.some(
    (d) => d.action === 'Rename' && d.outcome === 'success',
  ));
  // Duplicate names are allowed — ids are the identity.
  assert.equal(store.renameNode(b, 'Hero Box'), true);
  assert.equal(store.scene.nodes[b].name, 'Hero Box');
  store.undo();
  assert.notEqual(store.scene.nodes[b].name, 'Hero Box');
  store.redo();
  assert.equal(store.scene.nodes[b].name, 'Hero Box');
  // Same name is a no-op with no extra undo step.
  const depth = store.undoStack.length;
  assert.equal(store.renameNode(a, 'Hero Box'), true);
  assert.equal(store.undoStack.length, depth);
});

test('rename: empty/whitespace refused, old name + history kept', () => {
  const store = new Store();
  const [a] = store.scene.roots;
  const name = store.scene.nodes[a].name;
  const depth = store.undoStack.length;
  for (const bad of ['', '   ', null, undefined]) {
    assert.equal(store.renameNode(a, bad), false);
    assert.equal(store.scene.nodes[a].name, name);
  }
  assert.equal(store.undoStack.length, depth);
  assert.match(store.status, /Rename refused/);
  assert.ok(store.diagnostics.some(
    (d) => d.action === 'Rename' && d.outcome === 'refused',
  ));
  assert.equal(store.renameNode('missing', 'X'), false);
});

test('rename: group + reference, persists export/import/autosave', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  const group = groupNodes(store.scene, [a, b]);
  const ref = addReference(store.scene, { image: '' });
  assert.equal(store.renameNode(group, 'Tower'), true);
  assert.equal(store.renameNode(ref, 'Front blueprint'), true);
  const restored = deserializeScene(serializeScene(store.scene));
  assert.equal(restored.nodes[group].name, 'Tower');
  assert.equal(restored.nodes[ref].name, 'Front blueprint');
  const loaded = loadAutosave({
    getItem: () => encodeAutosave(serializeScene(store.scene)),
  });
  assert.equal(loaded.status, 'ok');
  assert.equal(loaded.scene.nodes[group].name, 'Tower');
});

test('rename: requestRenameSelected only for a single node', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  let requests = 0;
  store.addEventListener('change', ({ detail }) => {
    if (detail.kind === 'rename-request') requests += 1;
  });
  store.selectNodes([a]);
  assert.equal(store.requestRenameSelected(), true);
  store.selectNodes([a, b]);
  assert.equal(store.requestRenameSelected(), false);
  store.clearSelection();
  assert.equal(store.requestRenameSelected(), false);
  assert.equal(requests, 1);
});

test('context menu model: contextual Group/Ungroup/Merge, visibility checked', () => {
  const ids = (items) => items.filter((i) => !i.separator).map((i) => i.id);
  const single = buildOutlinerContextMenu({
    selectionCount: 1, rootCount: 1, hasGroup: false,
    canMergeWeld: true, visibility: 'ghost',
    siblingIndex: 0, siblingCount: 3,
  });
  assert.deepEqual(ids(single), [
    'rename', 'duplicate', 'duplicate-linked', 'delete', 'toggle-lock',
    'copy-transforms', 'paste-transforms',
    'move-to-group', 'move-to-root', 'frame', 'visibility',
    'move-up', 'move-down', 'bring-to-front', 'send-to-back',
    'merge-weld',
  ]);
  const disabled = Object.fromEntries(
    single.map((i) => [i.id, Boolean(i.disabled)]),
  );
  assert.equal(disabled['move-up'], true); // at top
  assert.equal(disabled['bring-to-front'], true);
  assert.equal(disabled['move-down'], false);
  assert.equal(disabled['send-to-back'], false);
  const submenu = single.find((i) => i.id === 'visibility').submenu;
  assert.deepEqual(submenu.map((i) => [i.id, i.checked]), [
    ['visibility-on', false],
    ['visibility-ghost', true],
    ['visibility-off', false],
  ]);
  const multiGroup = buildOutlinerContextMenu({
    selectionCount: 3, rootCount: 3, hasGroup: true,
    canMergeWeld: false, visibility: 'on',
    siblingIndex: 2, siblingCount: 3,
  });
  assert.deepEqual(ids(multiGroup), [
    'rename', 'duplicate', 'duplicate-linked', 'delete', 'toggle-lock',
    'copy-transforms', 'paste-transforms',
    'group', 'ungroup',
    'move-to-group', 'move-to-root',
    'frame', 'visibility', 'move-up', 'move-down',
    'bring-to-front', 'send-to-back',
  ]); // no Merge & Weld when not applicable
  const multiDisabled = Object.fromEntries(
    multiGroup.map((i) => [i.id, Boolean(i.disabled)]),
  );
  assert.equal(multiDisabled['move-down'], true); // at bottom
  assert.equal(multiDisabled['send-to-back'], true);
  assert.equal(multiDisabled['move-up'], false);
  const loneGroup = buildOutlinerContextMenu({
    selectionCount: 1, rootCount: 1, hasGroup: true,
    canMergeWeld: false, visibility: 'off',
  });
  assert.ok(ids(loneGroup).includes('ungroup'));
  assert.ok(!ids(loneGroup).includes('group'));
});

test('context menu position clamps inside the viewport', () => {
  const viewport = { width: 1000, height: 800 };
  assert.deepEqual(
    clampMenuPosition(100, 100, 230, 300, viewport),
    { left: 100, top: 100 },
  );
  assert.deepEqual(
    clampMenuPosition(990, 790, 230, 300, viewport),
    { left: 762, top: 492 },
  );
  assert.deepEqual(
    clampMenuPosition(-50, -50, 230, 300, viewport),
    { left: 8, top: 8 },
  );
});

test('context actions: visibility-many one undo, delete nodes any mode', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  store.selectNodes([a, b]);
  const depth = store.undoStack.length;
  assert.equal(store.setVisibilityMany([a, b], 'ghost'), 'ghost');
  assert.equal(store.undoStack.length, depth + 1);
  assert.equal(store.scene.nodes[a].visibility, 'ghost');
  assert.equal(store.scene.nodes[b].visibility, 'ghost');
  store.undo();
  assert.notEqual(store.scene.nodes[a].visibility, 'ghost');
  // Delete from the context menu removes nodes even in Face mode.
  store.setMode('face');
  store.selectNodes([a]);
  assert.deepEqual(store.deleteSelectedNodes(), { deleted: 1 });
  assert.equal(store.scene.nodes[a], undefined);
  assert.ok(store.scene.nodes[b]);
});

test('wiring: inline edit, context menu, inspector field, F2, escaping', () => {
  const outliner = source('../src/components/scene-outliner.js');
  assert.match(outliner, /dblclick/);
  assert.match(outliner, /contextmenu/);
  assert.match(outliner, /data-rename-input/);
  assert.match(outliner, /escapeHtml\(node\.name\)/);
  assert.match(outliner, /rename-request/);
  assert.match(outliner, /ArrowDown/);
  assert.match(outliner, /Escape/);
  // Right-click preserves an existing multi-selection.
  assert.match(outliner, /selection\.nodes\.includes\(id\)/);
  const inspector = source('../src/components/inspector-panel.js');
  assert.match(inspector, /data-node-name/);
  assert.match(inspector, /value="\$\{escapeHtml\(node\.name\)\}"/);
  const controller = source('../src/app/controller.js');
  assert.match(controller, /case 'f2'/);
  assert.match(controller, /requestRenameSelected/);
});

test('reorder: sibling order within parent only, undo + diagnostics', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  const group = groupNodes(store.scene, [a, b]);
  const ref = addReference(store.scene, { image: '' });
  // Roots: [group, ref]; children of group: [a, b].
  assert.deepEqual(store.siblingOrder(a),
    { parentId: group, index: 0, count: 2 });
  assert.equal(store.reorderNode(a, 'up'), false); // at top: no-op
  assert.equal(store.reorderNode(a, 'front'), false);
  const depth = store.undoStack.length;
  assert.equal(store.reorderNode(a, 'down'), true);
  assert.deepEqual(store.scene.nodes[group].children, [b, a]);
  assert.equal(store.undoStack.length, depth + 1);
  assert.ok(store.diagnostics.some((d) => d.action === 'Reorder'));
  assert.equal(store.reorderNode(a, 'down'), false); // at bottom
  assert.equal(store.reorderNode(a, 'back'), false);
  store.undo();
  assert.deepEqual(store.scene.nodes[group].children, [a, b]);
  // Root-level front/back.
  assert.equal(store.reorderNode(ref, 'front'), true);
  assert.deepEqual(store.scene.roots, [ref, group]);
  assert.equal(store.reorderNode(ref, 'back'), true);
  assert.deepEqual(store.scene.roots, [group, ref]);
  assert.equal(store.reorderNode('missing', 'up'), false);
  assert.equal(store.siblingOrder('missing'), null);
});
