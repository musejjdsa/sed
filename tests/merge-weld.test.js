// Merge & Weld: join selected objects into one mesh and weld
// coincident vertices — Sampson's back-to-back open shells become
// a single watertight object.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createBoxMesh, createMesh, edgesOf, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import { weldMesh, WELD_EPSILON } from '../src/model/operations.js';
import {
  addBox, createScene, groupNodes, mergeAndWeld, serializeScene,
} from '../src/model/scene-model.js';
import { Store } from '../src/app/store.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// Open shell: 2x2 square rings at z = 0, 1/3, 2/3, 1 (16 verts),
// three bands of side quads plus the front cap, back face missing
// (13 faces, boundary loop = the z=0 ring). Like Sampson's export.
const openShellMesh = () => {
  const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const vertices = [0, 1 / 3, 2 / 3, 1].flatMap((z) => (
    ring.map(([x, y]) => [x, y, z])
  ));
  const faces = [];
  for (let band = 0; band < 3; band += 1) {
    const a = band * 4;
    const b = (band + 1) * 4;
    // Side quads winding outward (front cap is +z).
    faces.push([a + 0, a + 1, b + 1, b + 0]); // bottom (-y)
    faces.push([a + 1, a + 2, b + 2, b + 1]); // right (+x)
    faces.push([a + 2, a + 3, b + 3, b + 2]); // top (+y)
    faces.push([a + 3, a + 0, b + 0, b + 3]); // left (-x)
  }
  faces.push([12, 13, 14, 15]); // front (+z)
  return createMesh(vertices, faces);
};

test('Sampson case: back-to-back open shells merge watertight', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'Box A', position: [0, 0, 0] });
  const b = addBox(scene, { name: 'Box A copy', position: [0, 0, 0] });
  scene.nodes[a].mesh = openShellMesh();
  scene.nodes[b].mesh = openShellMesh();
  // Copy rotated 180 about Y: its front points -z, boundary loop
  // stays on the z=0 plane, coincident with A's loop.
  scene.nodes[b].rotationDeg = [0, 180, 0];
  assert.equal(scene.nodes[a].mesh.vertices.length, 16);
  assert.equal(scene.nodes[a].mesh.faces.length, 13);
  assert.ok(!isWatertight(scene.nodes[a].mesh));

  const result = mergeAndWeld(scene, [a, b]);
  assert.equal(result.id, a);
  assert.equal(result.mergedObjects, 2);
  assert.equal(result.weldedVertices, 4);
  assert.equal(result.removedFaces, 0);
  assert.equal(scene.nodes[b], undefined);
  assert.deepEqual(scene.roots, [a]);

  const { mesh } = scene.nodes[a];
  assert.equal(mesh.vertices.length, 28); // 16 + 16 - 4 welded
  assert.equal(mesh.faces.length, 26);
  assert.equal(edgesOf(mesh).length, 52);
  assert.equal(mesh.vertices.length - edgesOf(mesh).length + mesh.faces.length, 2);
  assert.ok(isWatertight(mesh));
  // 2 x 2 cross-section, depth 2 (z from -1 to 1).
  assert.ok(close(signedVolume(mesh), 8));
});

test('face-to-face solids: internal coincident faces cancel', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 1] }); // z 0..2
  const b = addBox(scene, { position: [0, 0, -1] }); // z -2..0
  const result = mergeAndWeld(scene, [a, b]);
  assert.equal(result.weldedVertices, 4);
  assert.equal(result.removedDuplicateFaces, 2);
  assert.equal(result.removedFaces, 2);
  const { mesh } = scene.nodes[a];
  assert.equal(mesh.vertices.length, 12);
  assert.equal(mesh.faces.length, 10); // 6 + 6 - 2 internal
  assert.ok(isWatertight(mesh));
  assert.ok(close(signedVolume(mesh), 16));
});

test('same-winding duplicate face keeps one copy', () => {
  const box = createBoxMesh(2, 2, 2);
  box.faces.push([...box.faces[0]]); // duplicate front, same winding
  box.faceMaterials.push('m-dup');
  const result = weldMesh(box);
  assert.equal(result.removedDuplicateFaces, 1);
  assert.equal(result.mesh.faces.length, 6);
  assert.ok(isWatertight(result.mesh));
  // First copy (and its material) is the survivor.
  assert.equal(result.mesh.faceMaterials[0], null);
});

test('epsilon: near-miss beyond tolerance does not weld', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [0, 0, -2.001] });
  // Facing faces sit 0.001 apart — beyond the 0.1mm tolerance.
  assert.ok(0.001 > WELD_EPSILON);
  const result = mergeAndWeld(scene, [a, b]);
  assert.equal(result.weldedVertices, 0);
  assert.equal(result.removedFaces, 0);
  assert.equal(scene.nodes[a].mesh.vertices.length, 16);
  assert.equal(scene.nodes[a].mesh.faces.length, 12);
});

test('epsilon: within tolerance welds to the average position', () => {
  const mesh = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
      [WELD_EPSILON / 2, 0, 0], [2, 0, 0], [2, 1, 0]],
    [[0, 1, 2, 3], [4, 5, 6, 2]],
  );
  const result = weldMesh(mesh);
  assert.equal(result.weldedVertices, 1);
  const welded = result.mesh.vertices[result.mesh.faces[0][0]];
  assert.ok(close(welded[0], WELD_EPSILON / 4));
});

test('degenerate faces after welding are removed, orphans pruned', () => {
  // A sliver triangle whose base vertices coincide welds away.
  const mesh = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 0], [0.5, 0.5, 1]],
    [[0, 1, 2, 3], [0, 4, 5]],
  );
  const result = weldMesh(mesh);
  assert.equal(result.weldedVertices, 1);
  assert.equal(result.removedDegenerateFaces, 1);
  assert.equal(result.mesh.faces.length, 1);
  assert.equal(result.mesh.vertices.length, 4); // apex pruned
});

test('material preservation: defaults pinned, overrides kept', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 1] });
  const b = addBox(scene, { position: [0, 0, -1] });
  const materialA = scene.nodes[a].materialId;
  const materialB = scene.nodes[b].materialId;
  assert.notEqual(materialA, materialB);
  for (const id of ['m-override-a', 'm-override-b']) {
    scene.materials[id] = {
      id, name: id, color: '#123456',
      roughness: 0.5, metalness: 0, opacity: 1, emissive: '#000000',
    };
  }
  scene.nodes[a].mesh.faceMaterials[4] = 'm-override-a'; // top
  scene.nodes[b].mesh.faceMaterials[5] = 'm-override-b'; // bottom
  mergeAndWeld(scene, [a, b]);
  const { mesh } = scene.nodes[a];
  assert.equal(scene.nodes[a].materialId, materialA);
  assert.equal(mesh.faceMaterials.length, mesh.faces.length);
  // Kept object's faces still inherit (null) except its override.
  assert.ok(mesh.faceMaterials.includes(null));
  assert.ok(mesh.faceMaterials.includes('m-override-a'));
  assert.ok(mesh.faceMaterials.includes('m-override-b'));
  // Merged-away object's inheriting faces pin its default instead
  // of silently taking the kept object's.
  assert.ok(mesh.faceMaterials.includes(materialB));
});

test('single object welds in place; nothing to weld is no change', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  // Split a corner: front face uses a coincident duplicate vertex.
  const { mesh } = scene.nodes[a];
  mesh.vertices.push([...mesh.vertices[4]]);
  mesh.faces[0] = [8, 5, 6, 7];
  const result = mergeAndWeld(scene, [a]);
  assert.equal(result.mergedObjects, 1);
  assert.equal(result.changed, true);
  assert.equal(result.weldedVertices, 1);
  assert.equal(scene.nodes[a].mesh.vertices.length, 8);
  assert.ok(isWatertight(scene.nodes[a].mesh));

  const again = mergeAndWeld(scene, [a]);
  assert.equal(again.changed, false);
  assert.equal(again.weldedVertices, 0);
});

test('groups expand; emptied group removed; masks retarget/clear', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'Keep', position: [0, 0, 1] });
  const b = addBox(scene, { name: 'Inside', position: [0, 0, -1] });
  const mask = addBox(scene, { name: 'Mask', position: [5, 0, 0] });
  const group = groupNodes(scene, [b, mask]);
  // External mask pointing at the merged-away object retargets.
  scene.nodes[mask].maskFor = b;
  // Kept object masks the group; merged-away does not: the union
  // is not unanimously a mask, so the assignment clears.
  scene.nodes[a].maskFor = group;

  const result = mergeAndWeld(scene, [a, b]);
  assert.deepEqual(result.retargetedMaskIds, [mask]);
  assert.equal(scene.nodes[mask].maskFor, a);
  assert.deepEqual(result.clearedMaskIds, [a]);
  assert.equal(scene.nodes[a].maskFor, null);
  // Group still holds the mask, so it stays.
  assert.ok(scene.nodes[group]);
  assert.deepEqual(scene.nodes[group].children, [mask]);
});

test('selecting a group merges descendants and removes the empty group', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 3] });
  const b = addBox(scene, { position: [0, 0, 1] });
  const c = addBox(scene, { position: [0, 0, -1] });
  const mask = addBox(scene, { position: [5, 0, 0] });
  const group = groupNodes(scene, [b, c]);
  scene.nodes[mask].maskFor = group;
  const result = mergeAndWeld(scene, [a, group]);
  assert.equal(result.mergedObjects, 3);
  assert.deepEqual(result.removedGroupIds, [group]);
  assert.equal(scene.nodes[group], undefined);
  assert.deepEqual(result.retargetedMaskIds, [mask]);
  assert.equal(scene.nodes[mask].maskFor, a);
  assert.ok(isWatertight(scene.nodes[a].mesh));
});

test('unanimous mask assignment survives the merge', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 1] });
  const b = addBox(scene, { position: [0, 0, -1] });
  const target = addBox(scene, { position: [5, 0, 0] });
  scene.nodes[a].maskFor = target;
  scene.nodes[b].maskFor = target;
  const result = mergeAndWeld(scene, [a, b]);
  assert.equal(scene.nodes[a].maskFor, target);
  assert.deepEqual(result.clearedMaskIds, []);
});

test('store: merge is one undo step, status + selection', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  store.scene.nodes[a].mesh = openShellMesh();
  store.scene.nodes[a].position = [0, 0, 0];
  store.scene.nodes[a].rotationDeg = [0, 0, 0];
  store.scene.nodes[b].mesh = openShellMesh();
  store.scene.nodes[b].position = [0, 0, 0];
  store.scene.nodes[b].rotationDeg = [0, 180, 0];
  const before = serializeScene(store.scene);

  store.selectNodes([a, b]);
  const result = store.mergeAndWeldSelected();
  assert.equal(result.weldedVertices, 4);
  assert.equal(
    store.status,
    'Merged 2 objects, welded 4 vertices, removed 0 faces',
  );
  assert.deepEqual(store.selection.nodes, [a]);
  assert.ok(isWatertight(store.scene.nodes[a].mesh));

  store.undo();
  assert.equal(serializeScene(store.scene), before);
  assert.ok(store.scene.nodes[b]);
  store.redo();
  assert.equal(store.scene.nodes[b], undefined);
  assert.ok(isWatertight(store.scene.nodes[a].mesh));
});

test('store: single-object weld status; no-op adds no history', () => {
  const store = new Store();
  const [a] = store.scene.roots;
  store.selectNodes([a]);
  const historyLength = store.undoStack.length;
  const result = store.mergeAndWeldSelected();
  assert.equal(result.changed, false);
  assert.match(store.status, /No coincident vertices to weld/);
  assert.equal(store.undoStack.length, historyLength);
});
