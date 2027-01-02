// Linked groups (v1.83.0): Duplicate Linked on a group shares
// structure as well as meshes — add/remove/rename/reparent inside
// one copy propagates to the others; root name/transform stay
// per-copy. Make Single User unlinks a copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, groupNodes, duplicateNode, duplicateLinkedNode,
  makeSingleUser, deleteNode, descendantsOf, linkedGroupCount,
  isLinkedGroupRoot, serializeScene, deserializeScene,
} from '../src/model/scene-model.js';
import { Store } from '../src/app/store.js';

const bagScene = () => {
  const scene = createScene();
  const body = addBox(scene, { name: 'Body', position: [0, 1, 0] });
  const strap = addBox(scene, { name: 'Strap', position: [0, 2.2, 0] });
  const bag = groupNodes(scene, [body, strap]);
  scene.nodes[bag].name = 'Bag';
  return { scene, bag, body, strap };
};

const childNamed = (scene, rootId, name) => descendantsOf(scene, rootId)
  .map((id) => scene.nodes[id]).find((node) => node.name === name);

test('duplicate linked group: shared identity, internal names kept, root numbered', () => {
  const { scene, bag } = bagScene();
  const copy = duplicateLinkedNode(scene, bag, [3, 0, 0]);
  assert.equal(scene.nodes[copy].name, 'Bag (1)');
  assert.ok(isLinkedGroupRoot(scene, bag));
  assert.ok(isLinkedGroupRoot(scene, copy));
  assert.equal(linkedGroupCount(scene, bag), 2);
  assert.equal(
    scene.nodes[bag].linkedGroupId, scene.nodes[copy].linkedGroupId,
  );
  const bodyA = childNamed(scene, bag, 'Body');
  const bodyB = childNamed(scene, copy, 'Body');
  assert.ok(bodyB, 'internal name not numbered');
  assert.equal(bodyA.linkKey, bodyB.linkKey);
  assert.equal(bodyA.meshId, bodyB.meshId);
  assert.equal(bodyA.mesh, bodyB.mesh);
  // Third copy joins the same set.
  const copy2 = duplicateLinkedNode(scene, copy, [3, 0, 0]);
  assert.equal(linkedGroupCount(scene, bag), 3);
  assert.ok(childNamed(scene, copy2, 'Strap'));
});

test('store: structural edits propagate; root transform/name per-copy; undo', () => {
  const store = new Store();
  const [boxA, boxB] = store.scene.roots;
  store.scene.nodes[boxA].name = 'Body';
  store.scene.nodes[boxB].name = 'Strap';
  store.selectNodes([boxA, boxB]);
  store.groupSelected();
  const [bag] = store.selection.nodes;
  store.scene.nodes[bag].name = 'Bag';
  store.selectNodes([bag]);
  store.duplicateLinkedSelected();
  const [copy] = store.selection.nodes;
  assert.equal(linkedGroupCount(store.scene, bag), 2);

  // Add a part inside copy A -> appears in copy B, mesh shared.
  const added = store.mutate((scene) => {
    const id = addBox(scene, { name: 'Patch', position: [0, 0.5, 0] });
    scene.roots = scene.roots.filter((root) => root !== id);
    scene.nodes[bag].children.push(id);
    return id;
  });
  const patchB = childNamed(store.scene, copy, 'Patch');
  assert.ok(patchB, 'added part cloned into other copy');
  assert.equal(patchB.meshId, store.scene.nodes[added].meshId);
  assert.equal(patchB.mesh, store.scene.nodes[added].mesh);

  // Rename + move an internal part in copy B -> propagates to A.
  store.mutate((scene) => {
    patchB.name = 'Logo Patch';
    patchB.position = [0.25, 0.5, 0];
  });
  const patchA = childNamed(store.scene, bag, 'Logo Patch');
  assert.ok(patchA);
  assert.deepEqual(patchA.position, [0.25, 0.5, 0]);

  // Reparent internal part into a new subgroup in A -> B follows.
  store.mutate((scene) => {
    const bead = addBox(scene, { name: 'Bead', position: [0, 0.2, 0] });
    const sub = groupNodes(scene, [patchA.id, bead]);
    scene.nodes[sub].name = 'Details';
    // groupNodes roots the subgroup; move it inside the bag copy.
    scene.roots = scene.roots.filter((root) => root !== sub);
    scene.nodes[bag].children.push(sub);
  });
  const detailsB = childNamed(store.scene, copy, 'Details');
  assert.ok(detailsB, 'subgroup propagated');
  assert.ok(childNamed(store.scene, detailsB.id, 'Logo Patch'));

  // Delete an internal part in A -> gone from B.
  const strapA = childNamed(store.scene, bag, 'Strap');
  store.mutate((scene) => deleteNode(scene, strapA.id));
  assert.equal(childNamed(store.scene, copy, 'Strap'), undefined);

  // Root rename/move stay per-copy.
  const copyPos = [...store.scene.nodes[copy].position];
  store.mutate((scene) => {
    scene.nodes[bag].name = 'Bag Left';
    scene.nodes[bag].position = [9, 0, 9];
  });
  assert.equal(store.scene.nodes[copy].name, 'Bag (1)');
  assert.deepEqual(store.scene.nodes[copy].position, copyPos);
  assert.ok(childNamed(store.scene, copy, 'Body'), 'structure intact');

  // Undo steps back through the structural edits, link intact.
  store.undo(); // root rename/move
  store.undo(); // strap delete
  assert.ok(childNamed(store.scene, copy, 'Strap'), 'undo restored both');
  assert.equal(linkedGroupCount(store.scene, bag), 2);
});

test('make single user unlinks a copy: structure and meshes independent', () => {
  const store = new Store();
  const [boxA, boxB] = store.scene.roots;
  store.selectNodes([boxA, boxB]);
  store.groupSelected();
  const [bag] = store.selection.nodes;
  store.selectNodes([bag]);
  store.duplicateLinkedSelected();
  const [copy] = store.selection.nodes;
  assert.ok(store.canMakeSingleUser());
  store.makeSingleUserSelected();
  assert.equal(store.scene.nodes[copy].linkedGroupId, undefined);
  assert.equal(linkedGroupCount(store.scene, bag), 0);
  const bodyA = store.scene.nodes[bag].children
    .map((id) => store.scene.nodes[id])[0];
  const bodyB = store.scene.nodes[copy].children
    .map((id) => store.scene.nodes[id])[0];
  assert.notEqual(bodyA.meshId, bodyB.meshId);
  assert.notEqual(bodyA.mesh, bodyB.mesh);
  // Structural edit in the former copy no longer propagates.
  store.mutate((scene) => {
    const id = addBox(scene, { name: 'Only Here' });
    scene.roots = scene.roots.filter((root) => root !== id);
    scene.nodes[copy].children.push(id);
  });
  assert.equal(childNamed(store.scene, bag, 'Only Here'), undefined);
});

test('plain duplicate of a linked group is independent', () => {
  const { scene, bag } = bagScene();
  const copy = duplicateLinkedNode(scene, bag, [3, 0, 0]);
  const plain = duplicateNode(scene, copy, [3, 0, 0]);
  assert.equal(scene.nodes[plain].linkedGroupId, undefined);
  assert.equal(linkedGroupCount(scene, bag), 2);
  const bodyPlain = descendantsOf(scene, plain)
    .map((id) => scene.nodes[id])[0];
  const bodyA = childNamed(scene, bag, 'Body');
  assert.notEqual(bodyPlain.meshId, bodyA.meshId);
});

test('deleting one of two copies unlinks the survivor', () => {
  const store = new Store();
  const [boxA, boxB] = store.scene.roots;
  store.selectNodes([boxA, boxB]);
  store.groupSelected();
  const [bag] = store.selection.nodes;
  store.selectNodes([bag]);
  store.duplicateLinkedSelected();
  const [copy] = store.selection.nodes;
  store.selectNodes([copy]);
  store.deleteSelectedNodes();
  assert.equal(store.scene.nodes[bag].linkedGroupId, undefined);
  assert.equal(linkedGroupCount(store.scene, bag), 0);
});

test('persistence: linked identity survives serialize/deserialize', () => {
  const { scene, bag } = bagScene();
  const copy = duplicateLinkedNode(scene, bag, [3, 0, 0]);
  const restored = deserializeScene(serializeScene(scene));
  assert.equal(linkedGroupCount(restored, bag), 2);
  assert.equal(
    restored.nodes[bag].linkedGroupId,
    restored.nodes[copy].linkedGroupId,
  );
  const bodyA = childNamed(restored, bag, 'Body');
  const bodyB = childNamed(restored, copy, 'Body');
  assert.equal(bodyA.linkKey, bodyB.linkKey);
  assert.equal(bodyA.mesh, bodyB.mesh);
  // Allocators advanced: a fresh linked group gets a new id.
  const extraA = addBox(restored, { name: 'Extra A' });
  const extraB = addBox(restored, { name: 'Extra B' });
  const other = groupNodes(restored, [extraA, extraB]);
  const otherCopy = duplicateLinkedNode(restored, other, [5, 0, 0]);
  assert.notEqual(
    restored.nodes[other].linkedGroupId,
    restored.nodes[bag].linkedGroupId,
  );
  assert.ok(otherCopy);
});

test('makeSingleUser model: node inside a copy unlinks the whole copy', () => {
  const { scene, bag, body } = bagScene();
  const copy = duplicateLinkedNode(scene, bag, [3, 0, 0]);
  const made = makeSingleUser(scene, body);
  assert.ok(made.includes(bag));
  assert.equal(scene.nodes[bag].linkedGroupId, undefined);
  assert.ok(scene.nodes[copy].linkedGroupId, 'other copy untouched');
});

test('outliner badge wiring for linked groups', () => {
  const source = readFileSync(
    new URL('../src/components/scene-outliner.js', import.meta.url), 'utf8',
  );
  assert.match(source, /linked-group-badge/);
  assert.match(source, /linkedGroupCount/);
});
