// Copy Transforms / Paste Transforms (v1.84.0): outliner
// right-click copies one node's local position/rotation/scale
// and pastes onto the selection as one undo step. Scale only
// exists on library instances; ordinary targets keep baked
// geometry. Paste is disabled with an empty clipboard and
// refused on locked / library-internal targets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Store } from '../src/app/store.js';
import {
  addBox, addFigure, addReference, createScene, groupNodes,
} from '../src/model/scene-model.js';
import { builtinLibraryItems } from '../src/model/builtin-library.js';
import { buildOutlinerContextMenu } from '../src/components/outliner-menu-model.js';

const setup = () => {
  const store = new Store();
  store.scene = createScene();
  const source = addBox(store.scene, {
    name: 'Source', position: [1, 2, 3],
  });
  store.scene.nodes[source].rotationDeg = [10, 20, 30];
  const target = addBox(store.scene, {
    name: 'Target', position: [-4, 0, -4],
  });
  return { store, source, target };
};

const menuById = (state) => new Map(
  buildOutlinerContextMenu(state)
    .filter((entry) => entry.id)
    .map((entry) => [entry.id, entry]),
);

test('copy/paste transforms: object to object, one undo', () => {
  const { store, source, target } = setup();
  assert.equal(store.canPasteTransforms(), false);
  assert.equal(store.pasteTransforms([target]), 0);
  store.copyTransforms(source);
  assert.equal(store.canPasteTransforms(), true);
  assert.match(store.status, /Copied transforms from Source/);
  const undoDepth = store.undoStack.length;
  assert.equal(store.pasteTransforms([target]), 1);
  assert.equal(store.undoStack.length, undoDepth + 1);
  assert.deepEqual(store.scene.nodes[target].position, [1, 2, 3]);
  assert.deepEqual(store.scene.nodes[target].rotationDeg, [10, 20, 30]);
  assert.match(store.status, /Pasted transforms from Source onto Target/);
  store.undo();
  assert.deepEqual(store.scene.nodes[target].position, [-4, 0, -4]);
  assert.deepEqual(store.scene.nodes[target].rotationDeg, [0, 0, 0]);
});

test('copy/paste transforms: multi-target paste is one undo; no-op adds none', () => {
  const { store, source, target } = setup();
  const other = addBox(store.scene, { name: 'Other', position: [9, 9, 9] });
  store.copyTransforms(source);
  const undoDepth = store.undoStack.length;
  assert.equal(store.pasteTransforms([target, other]), 2);
  assert.equal(store.undoStack.length, undoDepth + 1);
  assert.deepEqual(store.scene.nodes[other].position, [1, 2, 3]);
  assert.equal(store.pasteTransforms([target, other]), 0);
  assert.equal(store.undoStack.length, undoDepth + 1);
});

test('copy/paste transforms: group, reference and figure targets', () => {
  const { store, source } = setup();
  const child = addBox(store.scene, { name: 'Child', position: [0, 1, 0] });
  const sibling = addBox(store.scene, { name: 'Sibling', position: [2, 1, 0] });
  const group = groupNodes(store.scene, [child, sibling], 'Group');
  const reference = addReference(store.scene, {
    name: 'Ref', image: 'data:image/png;base64,x', aspect: 1,
    position: [5, 5, 5],
  });
  const figure = addFigure(store.scene, {
    name: 'Figure', position: [6, 0, 6],
  });
  store.copyTransforms(source);
  assert.equal(store.pasteTransforms([group, reference, figure]), 3);
  for (const id of [group, reference, figure]) {
    assert.deepEqual(store.scene.nodes[id].position, [1, 2, 3]);
    assert.deepEqual(store.scene.nodes[id].rotationDeg, [10, 20, 30]);
  }
});

test('copy/paste transforms: library instance scale copies and resets', () => {
  const { store, target } = setup();
  const [door] = builtinLibraryItems();
  const [instance] = store.importLibraryItems([door]);
  store.scene.nodes[instance].position = [2, 0, 2];
  store.scene.nodes[instance].rotationDeg = [0, 45, 0];
  store.scene.nodes[instance].scale = [2, 1, 0.5];
  store.copyTransforms(instance);
  const [second] = store.importLibraryItems([door]);
  assert.equal(store.pasteTransforms([second]), 1);
  assert.deepEqual(store.scene.nodes[second].position, [2, 0, 2]);
  assert.deepEqual(store.scene.nodes[second].rotationDeg, [0, 45, 0]);
  assert.deepEqual(store.scene.nodes[second].scale, [2, 1, 0.5]);
  // Non-library target: position/rotation paste, scale skipped.
  assert.equal(store.pasteTransforms([target]), 1);
  assert.deepEqual(store.scene.nodes[target].position, [2, 0, 2]);
  assert.equal(store.scene.nodes[target].scale, undefined);
  assert.match(store.status, /scale skipped/);
  // Copying an ordinary node (no scale) resets instance scale.
  store.copyTransforms(target);
  store.scene.nodes[second].position = [8, 8, 8];
  assert.equal(store.pasteTransforms([second]), 1);
  assert.deepEqual(store.scene.nodes[second].scale, [1, 1, 1]);
});

test('copy/paste transforms: locked target refused, locked copy allowed', () => {
  const { store, source, target } = setup();
  store.scene.nodes[target].locked = true;
  store.copyTransforms(source);
  assert.equal(store.pasteTransforms([target]), 0);
  assert.deepEqual(store.scene.nodes[target].position, [-4, 0, -4]);
  store.copyTransforms(target);
  assert.deepEqual(store.transformClipboard.position, [-4, 0, -4]);
});

test('copy/paste transforms: menu labels and disabled states', () => {
  const base = {
    selectionCount: 1, rootCount: 1, hasGroup: false,
    canMergeWeld: false, locked: false, canMakeSingleUser: false,
    visibility: 'on', siblingIndex: 0, siblingCount: 1,
    isGroup: false, hasAnyGroup: false, moveTargets: [],
    canMoveToRoot: false,
  };
  const empty = menuById({ ...base, hasTransformClipboard: false });
  assert.equal(empty.get('copy-transforms').label, 'Copy Transforms');
  assert.equal(empty.get('paste-transforms').label, 'Paste Transforms');
  assert.equal(empty.get('paste-transforms').disabled, true);
  const ready = menuById({ ...base, hasTransformClipboard: true });
  assert.equal(ready.get('paste-transforms').disabled, false);
  const locked = menuById({
    ...base, locked: true, lockLabel: 'Unlock',
    hasTransformClipboard: true,
  });
  assert.equal(locked.get('copy-transforms').disabled, undefined);
  assert.equal(locked.get('paste-transforms').disabled, true);
});

test('copy/paste transforms: outliner wiring is present', () => {
  const outliner = readFileSync(
    new URL('../src/components/scene-outliner.js', import.meta.url),
    'utf8',
  );
  assert.match(outliner, /hasTransformClipboard: store\.canPasteTransforms\(\)/);
  assert.match(outliner, /action === 'copy-transforms'/);
  assert.match(outliner, /store\.copyTransforms\(id\)/);
  assert.match(outliner, /action === 'paste-transforms'/);
  assert.match(outliner, /store\.pasteTransforms\(/);
});
