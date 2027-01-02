// Export/autosave serialization rounding: 6 decimal places on a
// copy, per-mesh guard against vertex collapse / face degeneracy.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isWatertight, signedVolume } from '../src/model/mesh-data.js';
import {
  createScene, addBox, addReference, groupNodes, duplicateLinkedNode,
  serializeScene, deserializeScene, instanceCount,
} from '../src/model/scene-model.js';

test('serialize rounds float dust in vertices, transforms, reference fields', () => {
  const scene = createScene();
  const boxId = addBox(scene, { position: [0.6561000000000001, 1, -0.0000001] });
  const box = scene.nodes[boxId];
  box.mesh.vertices[0] = [0.6561000000000001, -1, 1];
  box.rotationDeg = [12.34567891, 0, -0.0000001];
  const refId = addReference(scene, {
    aspect: 1.7777777777,
    width: 3.123456789,
    opacity: 0.123456789,
    position: [0.6561000000000001, 2, 0],
  });
  const groupId = groupNodes(scene, [boxId, refId]);
  scene.nodes[groupId].position = [0.6561000000000001, 0, 0];
  scene.nodes[groupId].rotationDeg = [0, 12.34567891, 0];
  // Grouping rewrote child locals; set the dusty values under test.
  box.position = [0.6561000000000001, 1, -0.0000001];
  scene.nodes[refId].position = [0.6561000000000001, 2, 0];

  const json = serializeScene(scene);
  assert.ok(!json.includes('0.6561000000000001'));
  const data = JSON.parse(json);
  const outBox = data.nodes[boxId];
  assert.equal(outBox.mesh, undefined); // geometry in meshes table
  assert.equal(data.meshes[outBox.meshId].mesh.vertices[0][0], 0.6561);
  assert.deepEqual(outBox.position, [0.6561, 1, 0]); // -0 normalized
  assert.deepEqual(outBox.rotationDeg, [12.345679, 0, 0]);
  const outRef = data.nodes[refId];
  assert.equal(outRef.width, 3.123457);
  assert.equal(outRef.aspect, 1.7777777777); // exact ratio, unrounded
  assert.deepEqual(data.nodes[groupId].position, [0.6561, 0, 0]);
  assert.deepEqual(data.nodes[groupId].rotationDeg, [0, 12.345679, 0]);
  assert.equal(outRef.opacity, 0.123457);
  assert.deepEqual(outRef.position, [0.6561, 2, 0]);
});

test('serialize does not mutate the live scene', () => {
  const scene = createScene();
  const id = addBox(scene, { position: [0.6561000000000001, 1, 0] });
  scene.nodes[id].mesh.vertices[0][0] = 0.6561000000000001;
  const before = structuredClone(scene);
  serializeScene(scene);
  assert.deepEqual(scene, before);
  assert.equal(scene.nodes[id].mesh.vertices[0][0], 0.6561000000000001);
});

test('rounded round-trip stays watertight with volume preserved', () => {
  const scene = createScene();
  const id = addBox(scene);
  // Dust on every vertex, as cleave/CSG arithmetic leaves behind.
  scene.nodes[id].mesh.vertices = scene.nodes[id].mesh.vertices
    .map((v) => v.map((c) => c + 0.0000000001));
  const restored = deserializeScene(serializeScene(scene));
  const mesh = restored.nodes[id].mesh;
  assert.ok(isWatertight(mesh));
  assert.ok(Math.abs(signedVolume(mesh) - 8) < 1e-9);
});

test('guard: sub-micron sliver mesh serializes unrounded, neighbour still rounds', () => {
  const scene = createScene();
  const goodId = addBox(scene, { position: [0.6561000000000001, 1, 0] });
  // Two distinct vertices 0.4 microns apart would collapse to one
  // point at 6 decimals; the face would degenerate with them.
  scene.nodes.sliver = {
    id: 'sliver',
    kind: 'object',
    name: 'Sliver',
    color: '#ffffff',
    mesh: {
      vertices: [[0, 0, 0], [1, 0, 0], [0.5, 0.0000004, 0]],
      faces: [[0, 1, 2]],
    },
    position: [0.6561000000000001, 0, 0],
    rotationDeg: [0, 0, 0],
    maskFor: null,
  };
  scene.roots.push('sliver');

  const data = JSON.parse(serializeScene(scene));
  // Guarded mesh: vertices byte-identical to the live ones...
  assert.deepEqual(
    data.meshes[data.nodes.sliver.meshId].mesh.vertices,
    [[0, 0, 0], [1, 0, 0], [0.5, 0.0000004, 0]],
  );
  // ...while its transform and the other object still round.
  assert.equal(data.nodes.sliver.position[0], 0.6561);
  assert.equal(data.nodes[goodId].position[0], 0.6561);
});

test('guard: face flattening to zero area falls back even without vertex collapse', () => {
  const scene = createScene();
  scene.nodes.flat = {
    id: 'flat',
    kind: 'object',
    name: 'Flat',
    color: '#ffffff',
    mesh: {
      // Apex height 0.4 microns rounds to the base line; all three
      // rounded vertices stay distinct, but the face area hits 0.
      vertices: [[0, 0, 0], [2, 0, 0], [1, 0.0000004, 0]],
      faces: [[0, 1, 2]],
    },
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    maskFor: null,
  };
  scene.roots.push('flat');
  const data = JSON.parse(serializeScene(scene));
  assert.equal(data.meshes[data.nodes.flat.meshId].mesh.vertices[2][1], 0.0000004);
});

test('mesh dedupe: shared mesh written once in meshes table, nodes reference it', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 1, 0] });
  const b = duplicateLinkedNode(scene, a, [3, 0, 0]);
  const c = duplicateLinkedNode(scene, a, [6, 0, 0]);
  const json = serializeScene(scene);
  const data = JSON.parse(json);
  // One table entry for the three instances; no inline geometry.
  assert.equal(Object.keys(data.meshes).length, 1);
  for (const id of [a, b, c]) {
    assert.equal(data.nodes[id].mesh, undefined);
    assert.equal(data.nodes[id].meshId, scene.nodes[a].meshId);
  }
  // Round-trip: shared reference reconstructed, edits propagate.
  const restored = deserializeScene(json);
  assert.equal(instanceCount(restored, a), 3);
  assert.equal(restored.nodes[a].mesh, restored.nodes[b].mesh);
  assert.equal(restored.nodes[b].mesh, restored.nodes[c].mesh);
  // Re-serializing the restored scene stays deduped and stable.
  assert.equal(serializeScene(restored), json);
  restored.nodes[a].mesh.vertices[0][0] = 42;
  assert.equal(restored.nodes[c].mesh.vertices[0][0], 42);
});

test('mesh dedupe: distinct meshes each get a table entry', () => {
  const scene = createScene();
  addBox(scene);
  addBox(scene, { position: [4, 1, 0] });
  const data = JSON.parse(serializeScene(scene));
  assert.equal(Object.keys(data.meshes).length, 2);
});

test('backward compatible: pre-1.82 inline-mesh file imports and re-shares', () => {
  const mesh = {
    vertices: [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
      [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
    faces: [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6],
      [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]],
  };
  const node = (id, x) => ({
    id, kind: 'object', name: id, color: '#4f8ff7', meshId: 'mesh-1',
    mesh: JSON.parse(JSON.stringify(mesh)),
    position: [x, 1, 0], rotationDeg: [0, 0, 0],
    maskFor: null, intersectFor: null, locked: false,
    visibility: 'on', visible: true,
  });
  const legacy = JSON.stringify({
    version: 1,
    nodes: { n1: node('n1', 0), n2: node('n2', 3) },
    roots: ['n1', 'n2'], nextId: 3, materials: {}, nextMaterialId: 1,
  });
  const restored = deserializeScene(legacy);
  assert.equal(restored.nodes.n1.mesh.vertices.length, 8);
  assert.equal(restored.nodes.n1.mesh, restored.nodes.n2.mesh);
  assert.equal(instanceCount(restored, 'n1'), 2);
  // And it re-exports in the deduped format.
  const data = JSON.parse(serializeScene(restored));
  assert.equal(Object.keys(data.meshes).length, 1);
  assert.equal(data.nodes.n1.mesh, undefined);
});
