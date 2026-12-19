// Inspector element transforms (v1.3.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import { faceCenter, signedVolume } from '../src/model/mesh-data.js';
import {
  createScene, addBox, groupNodes, elementCentroidWorld, moveElementWorld,
  scaleElementWorld, scaleNodeWorld, nodeCentroidWorld,
} from '../src/model/scene-model.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => close(c, b[i], eps));

// Box faces: 0 front (+z), 4 top (+y). Box is 2x2x2 at position.
const sceneWithBox = (position = [0, 1, 0], rotationDeg = [0, 0, 0]) => {
  const scene = createScene();
  const id = addBox(scene, { position });
  scene.nodes[id].rotationDeg = rotationDeg;
  return { scene, id };
};

test('element centroid is world-space (face, edge, vertex)', () => {
  const { scene, id } = sceneWithBox([10, 1, -2]);
  assert.ok(closeVec(
    elementCentroidWorld(scene, { kind: 'face', nodeId: id, index: 4 }),
    [10, 2, -2],
  ));
  assert.ok(closeVec(
    elementCentroidWorld(scene, { kind: 'vertex', nodeId: id, index: 6 }),
    [11, 2, -1],
  ));
  assert.ok(closeVec(
    elementCentroidWorld(scene, { kind: 'edge', nodeId: id, a: 6, b: 7 }),
    [10, 2, -1],
  ));
});

test('move element by world delta under a rotated node', () => {
  // Rotate 90° about Y: local +x now points along world -z.
  const { scene, id } = sceneWithBox([0, 1, 0], [0, 90, 0]);
  const face = { kind: 'face', nodeId: id, index: 0 }; // local front
  const before = elementCentroidWorld(scene, face);
  assert.ok(closeVec(before, [1, 1, 0])); // front normal now +x world
  moveElementWorld(scene, face, [0, 0.5, 0]);
  assert.ok(closeVec(elementCentroidWorld(scene, face), [1, 1.5, 0]));
  // Shared vertices: the top face followed the moved front-top edge.
  const top = faceCenter(scene.nodes[id].mesh, 4);
  assert.ok(close(top[1], 1.25));
});

test('scale face about centroid: in-plane area scales by factor^2', () => {
  const { scene, id } = sceneWithBox();
  const face = { kind: 'face', nodeId: id, index: 4 }; // top, 2x2 in xz
  const ring = () => scene.nodes[id].mesh.faces[4]
    .map((vi) => scene.nodes[id].mesh.vertices[vi]);
  const area = () => {
    const pts = ring();
    const xs = pts.map((p) => p[0]);
    const zs = pts.map((p) => p[2]);
    return (Math.max(...xs) - Math.min(...xs))
      * (Math.max(...zs) - Math.min(...zs));
  };
  assert.ok(close(area(), 4));
  assert.ok(scaleElementWorld(scene, face, 0, 0.5));
  assert.ok(scaleElementWorld(scene, face, 2, 0.5));
  assert.ok(close(area(), 1)); // 4 * 0.5^2
  // Centroid unmoved; bottom face untouched.
  assert.ok(closeVec(elementCentroidWorld(scene, face), [0, 2, 0]));
  assert.ok(closeVec(
    elementCentroidWorld(scene, { kind: 'face', nodeId: id, index: 5 }),
    [0, 0, 0],
  ));
});

test('scale guards: zero/negative/non-finite rejected, scene untouched', () => {
  const { scene, id } = sceneWithBox();
  const before = JSON.stringify(scene.nodes[id].mesh);
  for (const factor of [0, -1, NaN, Infinity]) {
    assert.equal(
      scaleElementWorld(scene, { kind: 'face', nodeId: id, index: 4 }, 0, factor),
      false,
    );
    assert.equal(scaleNodeWorld(scene, id, 0, factor), false);
  }
  assert.equal(JSON.stringify(scene.nodes[id].mesh), before);
});

test('scale object bakes into vertices about its centroid', () => {
  const { scene, id } = sceneWithBox([3, 1, 0]);
  assert.ok(scaleNodeWorld(scene, id, 1, 0.5));
  assert.ok(close(signedVolume(scene.nodes[id].mesh), 4)); // 8 * 0.5
  assert.ok(closeVec(nodeCentroidWorld(scene, id), [3, 1, 0]));
  assert.ok(closeVec(scene.nodes[id].position, [3, 1, 0])); // origin kept
});

test('scale group scales descendant meshes about the group centroid', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-2, 1, 0] });
  const b = addBox(scene, { position: [2, 1, 0] });
  const group = groupNodes(scene, [a, b]);
  assert.ok(scaleNodeWorld(scene, group, 0, 0.5));
  // Each box halved in x and pulled toward x=0: centroids at -1/+1.
  assert.ok(close(nodeCentroidWorld(scene, a)[0], -1));
  assert.ok(close(nodeCentroidWorld(scene, b)[0], 1));
  assert.ok(close(signedVolume(scene.nodes[a].mesh), 4));
});

test('store: inspector element position + scale are undoable', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  store.selectElement('face', { nodeId: boxA, index: 4 }); // top face
  assert.deepEqual(store.selectedElement(), { kind: 'face', nodeId: boxA, index: 4 });
  // Top centroid y=2 -> set 3.
  assert.ok(store.setElementPositionAxis(1, 3));
  assert.ok(closeVec(
    elementCentroidWorld(store.scene, store.selectedElement()),
    [-1.75, 3, 0],
  ));
  assert.ok(store.scaleSelectedAxis(0, 0.5));
  assert.equal(store.scaleSelectedAxis(0, 0), false);
  assert.equal(store.scaleSelectedAxis(0, -2), false);
  store.undo(); // un-scale
  store.undo(); // un-move
  assert.ok(closeVec(
    elementCentroidWorld(store.scene, store.selectedElement()),
    [-1.75, 2, 0],
  ));
});

test('store: Move Up moves the selected element, not the object', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  store.selectElement('face', { nodeId: boxA, index: 4 });
  store.moveSelectedWorld([0, 1, 0]);
  assert.ok(closeVec(
    elementCentroidWorld(store.scene, store.selectedElement()),
    [-1.75, 3, 0],
  ));
  assert.ok(closeVec(store.scene.nodes[boxA].position, [-1.75, 1, 0]));
});

test('store: scale with no element scales the selected object', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  store.selectNodes([boxA]);
  assert.ok(store.scaleSelectedAxis(0, 2));
  assert.ok(close(signedVolume(store.scene.nodes[boxA].mesh), 16));
  store.undo();
  assert.ok(close(signedVolume(store.scene.nodes[boxA].mesh), 8));
});
