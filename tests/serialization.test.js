// Export/autosave serialization rounding: 6 decimal places on a
// copy, per-mesh guard against vertex collapse / face degeneracy.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isWatertight, signedVolume } from '../src/model/mesh-data.js';
import {
  createScene, addBox, addReference, groupNodes,
  serializeScene, deserializeScene,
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
  assert.equal(outBox.mesh.vertices[0][0], 0.6561);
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
    data.nodes.sliver.mesh.vertices,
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
  assert.equal(data.nodes.flat.mesh.vertices[2][1], 0.0000004);
});

test('double-encoded scene JSON unwraps on import', async () => {
  const { deserializeSceneWithReport } = await import(
    '../src/model/scene-model.js');
  const scene = createScene();
  addBox(scene, { name: 'Box A', position: [0, 1, 0] });
  const json = serializeScene(scene);
  const doubleEncoded = JSON.stringify(json);
  const { scene: back, unwrappedLayers } =
    deserializeSceneWithReport(doubleEncoded);
  assert.equal(unwrappedLayers, 1);
  assert.equal(Object.values(back.nodes)[0].name, 'Box A');
  assert.equal(deserializeSceneWithReport(json).unwrappedLayers, 0);
});
