// Unit tests for the pure model layer. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compose, multiply, invert, decompose, transformPoint } from '../src/model/mat4.js';
import {
  createBoxMesh, edgesOf, signedVolume, isWatertight, faceNormal,
} from '../src/model/mesh-data.js';
import { snapValue, snapInPlane, splitFace, extrudeFace, moveVertices } from '../src/model/operations.js';
import {
  createScene, createStarterScene, addBox, addReference, groupNodes,
  ungroupNode, duplicateNode, deleteNode, activeVertexObjectIds,
  worldMatrix, translateNodeWorld, serializeScene, deserializeScene,
} from '../src/model/scene-model.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => close(c, b[i], eps));

test('box factory: 8 shared vertices, 6 quads, watertight, volume = w*h*d', () => {
  const box = createBoxMesh(2, 3, 4);
  assert.equal(box.vertices.length, 8);
  assert.equal(box.faces.length, 6);
  assert.equal(edgesOf(box).length, 12);
  assert.ok(isWatertight(box));
  assert.ok(close(signedVolume(box), 24));
});

test('face normals point outward', () => {
  const box = createBoxMesh(2, 2, 2);
  assert.ok(closeVec(faceNormal(box, 0), [0, 0, 1])); // front
  assert.ok(closeVec(faceNormal(box, 4), [0, 1, 0])); // top
});

test('snap math: values land on grid lines, depth axis untouched', () => {
  assert.equal(snapValue(1.4, 1), 1);
  assert.equal(snapValue(1.6, 1), 2);
  assert.equal(snapValue(-0.24, 0.5), 0);
  assert.equal(snapValue(3.3, 0), 3.3); // cell 0 = snapping off
  assert.deepEqual(snapInPlane([1.4, 2.6, 9.9], [0, 1], 1), [1, 3, 9.9]);
});

test('split face: quad -> two faces, midpoints propagate, stays watertight', () => {
  const box = createBoxMesh(2, 2, 2);
  const { mesh, newFaceIndices } = splitFace(box, 0); // front face
  assert.equal(mesh.faces.length, 7);
  assert.equal(mesh.vertices.length, 10); // two new midpoints
  assert.ok(isWatertight(mesh));
  assert.ok(close(signedVolume(mesh), 8)); // splitting changes no volume
  const [a, b] = newFaceIndices.map((i) => mesh.faces[i]);
  assert.equal(a.length, 4);
  assert.equal(b.length, 4);
  // The halves share the new cut edge (two common vertices).
  assert.equal(a.filter((v) => b.includes(v)).length, 2);
  // Neighbouring faces that shared the split edges gained a vertex.
  assert.ok(mesh.faces.some((f) => f.length === 5));
});

test('split then pull a new vertex: volume changes, mesh stays watertight', () => {
  const { mesh } = splitFace(createBoxMesh(2, 2, 2), 0);
  const pulled = moveVertices(mesh, [8], [0, 0, 1]); // first midpoint, outward
  assert.ok(isWatertight(pulled));
  assert.ok(signedVolume(pulled) > 8);
});

test('split works on an n-gon face (pentagon cap from a previous split)', () => {
  const { mesh } = splitFace(createBoxMesh(2, 2, 2), 0);
  const pentagon = mesh.faces.findIndex((f) => f.length === 5);
  const again = splitFace(mesh, pentagon);
  assert.ok(isWatertight(again.mesh));
  assert.ok(close(signedVolume(again.mesh), 8));
});

test('extrude face: cap + side walls, volume grows by area * distance', () => {
  const box = createBoxMesh(2, 2, 2);
  const { mesh, capFaceIndex } = extrudeFace(box, 0, 1); // front, +1m
  assert.equal(mesh.faces.length, 6 - 1 + 1 + 4);
  assert.equal(mesh.vertices.length, 12);
  assert.ok(isWatertight(mesh));
  assert.ok(close(signedVolume(mesh), 8 + 4 * 1));
  assert.ok(mesh.faces[capFaceIndex].every((vi) => close(mesh.vertices[vi][2], 2)));
});

test('extrude with negative distance pushes inward', () => {
  const { mesh } = extrudeFace(createBoxMesh(2, 2, 2), 4, -0.5); // top down
  assert.ok(isWatertight(mesh));
  assert.ok(close(signedVolume(mesh), 8 - 4 * 0.5));
});

test('mat4 compose/decompose round-trips, invert undoes compose', () => {
  const m = compose([1, 2, 3], [30, -45, 60]);
  const { position, rotationDeg } = decompose(m);
  assert.ok(closeVec(position, [1, 2, 3]));
  assert.ok(closeVec(rotationDeg, [30, -45, 60], 1e-6));
  const p = [0.5, -1, 2];
  assert.ok(closeVec(transformPoint(multiply(invert(m), m), p), p));
});

test('group/ungroup preserves world transforms, even after group rotation', () => {
  const scene = createStarterScene();
  const [a, b] = scene.roots;
  scene.nodes[a].rotationDeg = [0, 30, 0];
  const beforeA = worldMatrix(scene, a);
  const groupId = groupNodes(scene, [a, b]);
  assert.ok(worldMatrix(scene, a).every((v, i) => close(v, beforeA[i])));
  scene.nodes[groupId].rotationDeg = [15, 40, -10];
  translateNodeWorld(scene, groupId, [1, 2, 0]);
  const rotatedA = worldMatrix(scene, a);
  const children = ungroupNode(scene, groupId);
  assert.deepEqual(children.sort(), [a, b].sort());
  assert.ok(worldMatrix(scene, a).every((v, i) => close(v, rotatedA[i], 1e-9)));
  assert.equal(scene.nodes[groupId], undefined);
});

test('moving a grouped child in world space respects the group transform', () => {
  const scene = createStarterScene();
  const [a, b] = scene.roots;
  const groupId = groupNodes(scene, [a, b]);
  scene.nodes[groupId].rotationDeg = [0, 90, 0];
  const before = worldMatrix(scene, a);
  translateNodeWorld(scene, a, [0, 3, 0]);
  const after = worldMatrix(scene, a);
  assert.ok(close(after[13] - before[13], 3));
  assert.ok(close(after[12], before[12]) && close(after[14], before[14]));
});

test('duplicate + delete keep the scene consistent', () => {
  const scene = createStarterScene();
  const copyId = duplicateNode(scene, scene.roots[0]);
  assert.equal(scene.roots.length, 3);
  scene.nodes[copyId].mesh.vertices[0][0] = 99; // copy is independent
  assert.notEqual(scene.nodes[scene.roots[0]].mesh.vertices[0][0], 99);
  deleteNode(scene, copyId);
  assert.equal(scene.roots.length, 2);
  assert.equal(scene.nodes[copyId], undefined);
});

test('addBox names/colours cycle and scene serialization round-trips', () => {
  const scene = createStarterScene();
  const id = addBox(scene, { position: [0, 3, 0] });
  groupNodes(scene, [scene.roots[0], id]);
  const restored = deserializeScene(serializeScene(scene));
  assert.deepEqual(restored, scene);
  assert.throws(() => deserializeScene('{"version":99}'));
});

test('activeVertexObjectIds: only selected objects are vertex-editable', () => {
  const scene = createScene();
  const a = addBox(scene);
  const b = addBox(scene);
  const c = addBox(scene);
  const ref = addReference(scene, { aspect: 1, width: 2 });

  // Single / multiple selected objects, selection order kept.
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [b] }), [b]);
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [c, a] }), [c, a]);
  // Duplicates in the selection collapse.
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [a, a] }), [a]);

  // A selected group expands to its descendant objects (nested too),
  // and selecting both a group and its child lists the child once.
  const inner = groupNodes(scene, [a, b]);
  const outer = groupNodes(scene, [inner, c]);
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [inner] }), [a, b]);
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [outer] }), [a, b, c]);
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [outer, b] }), [a, b, c]);

  // Reference-only, empty, and missing selections activate nothing;
  // stale/deleted ids are ignored rather than throwing.
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [ref] }), []);
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [ref, a] }), [a]);
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [] }), []);
  assert.deepEqual(activeVertexObjectIds(scene, null), []);
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: ['gone', a] }), [a]);
  deleteNode(scene, c);
  assert.deepEqual(activeVertexObjectIds(scene, { nodes: [outer] }), [a, b]);
});
