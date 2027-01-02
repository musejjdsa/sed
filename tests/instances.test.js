// Instances (v1.35.0): linked duplicates sharing mesh + face
// materials + default material + primitive params; transform,
// name and visibility stay per-node. Divergent operations
// (object cleave, merge kept object, bake target, apply
// transforms) make the affected node single-user first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, addPlane, duplicateNode, duplicateLinkedNode,
  makeSingleUser, instanceCount, isInstance, deleteNode, groupNodes,
  serializeScene, deserializeScene, moveElementsWorld,
  flipSceneFaces, cleaveObjects, mergeAndWeld, applyTransforms,
  bakeMask, regeneratePrimitive,
} from '../src/model/scene-model.js';
import { signedVolume } from '../src/model/mesh-data.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { buildOutlinerContextMenu } from '../src/components/outliner-menu-model.js';

const linkedPair = () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'Box', position: [0, 1, 0] });
  const b = duplicateLinkedNode(scene, a);
  return { scene, a, b };
};

test('linked duplicate shares mesh/material, own transform/name/visibility', () => {
  const { scene, a, b } = linkedPair();
  assert.equal(scene.nodes[b].name, 'Box (1)');
  assert.equal(scene.nodes[a].meshId, scene.nodes[b].meshId);
  assert.equal(scene.nodes[a].mesh, scene.nodes[b].mesh);
  assert.equal(scene.nodes[a].materialId, scene.nodes[b].materialId);
  assert.notDeepEqual(scene.nodes[a].position, scene.nodes[b].position);
  assert.equal(instanceCount(scene, a), 2);
  assert.ok(isInstance(scene, b));

  // Vertex edit through one instance is visible on the other.
  moveElementsWorld(scene, [{ kind: 'vertex', nodeId: b, index: 0 }], [0, 1, 0]);
  assert.deepEqual(
    scene.nodes[a].mesh.vertices[0], scene.nodes[b].mesh.vertices[0],
  );
  assert.equal(scene.nodes[a].mesh.vertices[0][1], 0);

  // Rename / visibility / move stay per-node.
  scene.nodes[b].name = 'Renamed';
  scene.nodes[b].visibility = 'ghost';
  assert.equal(scene.nodes[a].name, 'Box');
  assert.equal(scene.nodes[a].visibility, 'on');
});

test('store: extrude + material apply on one instance propagate; undo restores', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  store.selectNodes([boxA]);
  store.duplicateLinkedSelected();
  const [instance] = store.selection.nodes;
  assert.ok(isInstance(store.scene, instance));
  assert.match(store.status, /Linked instance/);

  store.setMode('face');
  store.selectElement('face', { nodeId: instance, index: 4 });
  const facesBefore = store.scene.nodes[boxA].mesh.faces.length;
  store.extrudeSelectedFace(0.5);
  assert.equal(store.scene.nodes[boxA].mesh.faces.length, facesBefore + 4);
  assert.equal(
    store.scene.nodes[boxA].mesh, store.scene.nodes[instance].mesh,
  );
  store.undo();
  assert.equal(store.scene.nodes[boxA].mesh.faces.length, facesBefore);
  assert.ok(isInstance(store.scene, boxA));

  // Default material applied to one instance applies to all.
  store.setMode('object');
  store.selectNodes([instance]);
  const materialId = store.createMaterial();
  store.applyMaterial(materialId);
  assert.equal(store.scene.nodes[boxA].materialId, materialId);
  assert.equal(store.scene.nodes[boxA].color, store.scene.nodes[instance].color);
});

test('segments regenerate on every instance; vertex edit clears params for all', () => {
  const scene = createScene();
  const plane = addPlane(scene);
  const copy = duplicateLinkedNode(scene, plane);
  regeneratePrimitive(scene, copy, { widthSegments: 4, depthSegments: 3 });
  assert.equal(scene.nodes[plane].mesh.faces.length, 12);
  assert.deepEqual(scene.nodes[plane].primitive, {
    type: 'plane', widthSegments: 4, depthSegments: 3,
  });
  assert.equal(scene.nodes[plane].mesh, scene.nodes[copy].mesh);
});

test('make single user breaks the link, appearance unchanged', () => {
  const { scene, a, b } = linkedPair();
  const made = makeSingleUser(scene, b);
  assert.deepEqual(made, [b]);
  assert.notEqual(scene.nodes[a].meshId, scene.nodes[b].meshId);
  assert.notEqual(scene.nodes[a].mesh, scene.nodes[b].mesh);
  assert.deepEqual(scene.nodes[a].mesh.vertices, scene.nodes[b].mesh.vertices);
  moveElementsWorld(scene, [{ kind: 'vertex', nodeId: b, index: 0 }], [0, 2, 0]);
  assert.notDeepEqual(
    scene.nodes[a].mesh.vertices[0], scene.nodes[b].mesh.vertices[0],
  );
  assert.deepEqual(makeSingleUser(scene, b), []);
});

test('delete source keeps instance; plain duplicate is independent', () => {
  const { scene, a, b } = linkedPair();
  deleteNode(scene, a);
  assert.ok(scene.nodes[b]);
  assert.equal(instanceCount(scene, b), 1);
  assert.equal(scene.nodes[b].mesh.faces.length, 6);

  const copy = duplicateNode(scene, b);
  assert.notEqual(scene.nodes[copy].meshId, scene.nodes[b].meshId);
  moveElementsWorld(scene, [{ kind: 'vertex', nodeId: copy, index: 0 }], [1, 0, 0]);
  assert.notDeepEqual(
    scene.nodes[copy].mesh.vertices[0], scene.nodes[b].mesh.vertices[0],
  );
});

test('group linked duplicate links children; plain group copy keeps internal sharing', () => {
  const { scene, a, b } = linkedPair();
  const group = groupNodes(scene, [a, b]);
  const linkedGroup = duplicateLinkedNode(scene, group);
  const linkedChildren = scene.nodes[linkedGroup].children;
  assert.equal(instanceCount(scene, a), 4);
  assert.ok(linkedChildren.every((id) => isInstance(scene, id)));

  const plainGroup = duplicateNode(scene, group);
  const plainChildren = scene.nodes[plainGroup].children;
  // Independent from the originals, instances of each other.
  assert.equal(instanceCount(scene, a), 4);
  assert.equal(instanceCount(scene, plainChildren[0]), 2);
  assert.notEqual(
    scene.nodes[plainChildren[0]].meshId, scene.nodes[a].meshId,
  );
});

test('export/import + autosave round-trip preserve sharing identity; legacy migrates', () => {
  const { scene, a, b } = linkedPair();
  const json = serializeScene(scene);
  assert.equal(Object.keys(JSON.parse(json).meshes).length, 1,
    'shared mesh written once in the meshes table');
  const restored = deserializeScene(json);
  assert.equal(restored.nodes[a].meshId, restored.nodes[b].meshId);
  assert.equal(restored.nodes[a].mesh, restored.nodes[b].mesh);
  moveElementsWorld(restored, [{ kind: 'vertex', nodeId: b, index: 1 }], [0, 1, 0]);
  assert.deepEqual(
    restored.nodes[a].mesh.vertices[1], restored.nodes[b].mesh.vertices[1],
  );

  // Legacy scene without meshId: each object its own mesh.
  const legacy = JSON.parse(json);
  for (const node of Object.values(legacy.nodes)) {
    // Pre-1.82 shape: mesh inline on the node, no table/meshId.
    if (node.meshId) node.mesh = legacy.meshes[node.meshId].mesh;
    delete node.meshId;
  }
  delete legacy.meshes;
  delete legacy.nextMeshId;
  const migrated = deserializeScene(JSON.stringify(legacy));
  assert.notEqual(migrated.nodes[a].meshId, migrated.nodes[b].meshId);
  assert.notEqual(migrated.nodes[a].mesh, migrated.nodes[b].mesh);
});

test('flip with both instances selected flips once, not twice', () => {
  const { scene, a, b } = linkedPair();
  const before = signedVolume(scene.nodes[a].mesh);
  const result = flipSceneFaces(scene, [
    { nodeId: a, faceIndices: null },
    { nodeId: b, faceIndices: null },
  ]);
  assert.equal(result.objects, 1);
  assert.equal(signedVolume(scene.nodes[a].mesh), -before);
});

test('object cleave / merge / apply / bake make single user first', () => {
  // Object cleave: sibling keeps the whole box.
  {
    const { scene, a, b } = linkedPair();
    const result = cleaveObjects(scene, [b], {
      normal: [1, 0, 0], w: scene.nodes[b].position[0],
    });
    assert.deepEqual(result.madeSingleUser, ['Box (1)']);
    assert.equal(scene.nodes[a].mesh.faces.length, 6);
    assert.equal(instanceCount(scene, a), 1);
  }
  // Merge kept object.
  {
    const { scene, a, b } = linkedPair();
    const other = addBox(scene, { position: [5, 1, 0] });
    const result = mergeAndWeld(scene, [b, other]);
    assert.deepEqual(result.madeSingleUser, ['Box (1)']);
    assert.equal(scene.nodes[a].mesh.faces.length, 6);
    assert.equal(instanceCount(scene, a), 1);
  }
  // Apply rotation.
  {
    const { scene, a, b } = linkedPair();
    scene.nodes[b].rotationDeg = [0, 45, 0];
    const result = applyTransforms(scene, [b], 'rotation');
    assert.deepEqual(result.madeSingleUser, ['Box (1)']);
    assert.deepEqual(scene.nodes[a].rotationDeg, [0, 0, 0]);
    assert.equal(instanceCount(scene, a), 1);
  }
  // Bake into a shared target.
  {
    const { scene, a, b } = linkedPair();
    const mask = addBox(scene, { position: [...scene.nodes[b].position] });
    scene.nodes[mask].maskFor = b;
    const result = bakeMask(scene, mask);
    assert.deepEqual(result.madeSingleUser, ['Box (1)']);
    assert.equal(scene.nodes[a].mesh.faces.length, 6);
    assert.equal(instanceCount(scene, a), 1);
  }
});

test('menus + outliner badge wiring', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  store.selectNodes([boxA]);
  let menus = buildMenus(menuStateFromStore(store));
  const edit = menus.find((menu) => menu.id === 'edit');
  const entry = (id) => edit.items.find((item) => item.id === id);
  assert.equal(entry('duplicate-linked').shortcut, 'Alt+D');
  assert.equal(entry('duplicate-linked').disabled, false);
  assert.equal(entry('make-single-user').disabled, true);
  store.duplicateLinkedSelected();
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(
    menus.find((menu) => menu.id === 'edit')
      .items.find((item) => item.id === 'make-single-user').disabled,
    false,
  );

  const context = buildOutlinerContextMenu({
    rootCount: 1, hasGroup: false, canMergeWeld: false,
    canMakeSingleUser: true, visibility: 'on',
    siblingIndex: 0, siblingCount: 2,
  });
  assert.ok(context.some((item) => item.id === 'duplicate-linked'));
  assert.ok(context.some((item) => item.id === 'make-single-user'));

  const outliner = readFileSync(
    new URL('../src/components/scene-outliner.js', import.meta.url), 'utf8',
  );
  assert.match(outliner, /instance-badge/);
  assert.match(outliner, /shares mesh\/materials/);
  const controller = readFileSync(
    new URL('../src/app/controller.js', import.meta.url), 'utf8',
  );
  assert.match(controller, /duplicateLinkedSelected/);
});
