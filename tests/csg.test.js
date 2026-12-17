// Unit tests for mask CSG (src/model/csg.js), sphere/cylinder
// primitives, and mask assignments in the scene model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBoxMesh, createSphereMesh, createCylinderMesh,
  isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import { subtractMeshes } from '../src/model/csg.js';
import {
  createScene, addBox, addSphere, groupNodes, ungroupNode, deleteNode,
  duplicateNode, masksApplyingTo, isMask, serializeScene, deserializeScene,
} from '../src/model/scene-model.js';

const shift = (mesh, dx, dy, dz) => ({
  vertices: mesh.vertices.map(([x, y, z]) => [x + dx, y + dy, z + dz]),
  faces: mesh.faces,
});
const close = (a, b, tol) => Math.abs(a - b) <= tol;

test('sphere primitive: watertight, outward, volume near 4/3πr³', () => {
  const sphere = createSphereMesh(1);
  assert.ok(isWatertight(sphere));
  assert.ok(close(signedVolume(sphere), (4 / 3) * Math.PI, 0.2),
    `volume ${signedVolume(sphere)}`);
  const big = createSphereMesh(2, 20, 14);
  assert.ok(isWatertight(big));
  assert.ok(close(signedVolume(big), (4 / 3) * Math.PI * 8, 1.6));
});

test('cylinder primitive: watertight, outward, volume near πr²h', () => {
  const cylinder = createCylinderMesh(1, 2);
  assert.ok(isWatertight(cylinder));
  assert.ok(close(signedVolume(cylinder), Math.PI * 2, 0.15),
    `volume ${signedVolume(cylinder)}`);
});

test('cube minus sphere inside: corners remain, cavity surface present', () => {
  const cube = createBoxMesh(2, 2, 2);
  const result = subtractMeshes(cube, [createSphereMesh(0.9)]);
  const expected = 8 - signedVolume(createSphereMesh(0.9));
  assert.ok(close(result.volume, expected, 0.05),
    `volume ${result.volume}, expected ~${expected}`);
  assert.ok(result.triangles.some((t) => t.faceIndex === -1),
    'cavity triangles from the mask');
  assert.ok(result.triangles.some((t) => t.faceIndex >= 0),
    'target surface triangles remain');
  assert.equal(result.edges.length, 12, 'cube edges survive unclipped');
});

test('mask protruding through a face cuts correctly', () => {
  const cube = createBoxMesh(2, 2, 2);
  const result = subtractMeshes(cube, [shift(createSphereMesh(1), 1, 0, 0)]);
  // Half the sphere (faceted) is inside the cube.
  const expected = 8 - signedVolume(createSphereMesh(1)) / 2;
  assert.ok(close(result.volume, expected, 0.15),
    `volume ${result.volume}, expected ~${expected}`);
});

test('box mask overlapping half the cube: exact remaining volume', () => {
  const cube = createBoxMesh(2, 2, 2);
  const result = subtractMeshes(cube, [shift(createBoxMesh(2, 2, 2), 1, 0, 0)]);
  assert.ok(close(result.volume, 4, 1e-6), `volume ${result.volume}`);
});

test('disjoint mask changes nothing; containing mask removes everything', () => {
  const cube = createBoxMesh(2, 2, 2);
  const disjoint = subtractMeshes(cube, [shift(createSphereMesh(0.5), 5, 0, 0)]);
  assert.ok(close(disjoint.volume, 8, 1e-9));
  assert.equal(disjoint.edges.length, 12);
  const contained = subtractMeshes(cube, [createSphereMesh(3)]);
  assert.equal(contained.triangles.length, 0);
  assert.ok(close(contained.volume, 0, 1e-9));
});

test('multiple masks subtract sequentially', () => {
  const cube = createBoxMesh(2, 2, 2);
  const left = shift(createBoxMesh(1, 2, 2), -0.5, 0, 0);
  const right = shift(createBoxMesh(1, 2, 2), 0.5, 0, 0);
  const result = subtractMeshes(cube, [left, right]);
  assert.ok(close(result.volume, 0, 1e-6), `volume ${result.volume}`);
  const oneSide = subtractMeshes(cube, [left]);
  assert.ok(close(oneSide.volume, 4, 1e-6));
});

test('mask assignments: apply, group target, delete/ungroup clearing', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube' });
  const other = addBox(scene, { name: 'Other', position: [4, 1, 0] });
  const sphere = addSphere(scene, { name: 'Sphere' });
  scene.nodes[sphere].maskFor = cube;
  assert.deepEqual(masksApplyingTo(scene, cube), [sphere]);
  assert.deepEqual(masksApplyingTo(scene, other), []);
  assert.ok(isMask(scene, sphere));

  // Group target: mask applies to every object in the group.
  const group = groupNodes(scene, [cube, other]);
  scene.nodes[sphere].maskFor = group;
  assert.deepEqual(masksApplyingTo(scene, cube), [sphere]);
  assert.deepEqual(masksApplyingTo(scene, other), [sphere]);
  // Ungrouping dissolves the target: mask becomes a normal object.
  ungroupNode(scene, group);
  assert.equal(scene.nodes[sphere].maskFor, null);

  // Deleting the target clears the assignment.
  scene.nodes[sphere].maskFor = cube;
  deleteNode(scene, cube);
  assert.equal(scene.nodes[sphere].maskFor, null);
  assert.ok(!isMask(scene, sphere));
});

test('mask assignments survive serialization; dangling ones normalize', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube' });
  const sphere = addSphere(scene, { name: 'Sphere' });
  scene.nodes[sphere].maskFor = cube;
  const restored = deserializeScene(serializeScene(scene));
  assert.equal(restored.nodes[sphere].maskFor, cube);

  const dangling = deserializeScene(JSON.stringify({
    version: 1,
    roots: [sphere],
    nextId: 9,
    nodes: {
      [sphere]: { ...scene.nodes[sphere], maskFor: 'missing' },
    },
  }));
  assert.equal(dangling.nodes[sphere].maskFor, null);
});

test('duplicating a mask keeps its target; duplicating both remaps', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube' });
  const sphere = addSphere(scene, { name: 'Sphere' });
  scene.nodes[sphere].maskFor = cube;
  const sphereCopy = duplicateNode(scene, sphere);
  assert.equal(scene.nodes[sphereCopy].maskFor, cube);

  const group = groupNodes(scene, [cube, sphere]);
  const groupCopy = duplicateNode(scene, group);
  const copiedChildren = scene.nodes[groupCopy].children;
  const copiedSphere = copiedChildren
    .find((id) => scene.nodes[id].name.startsWith('Sphere'));
  const copiedCube = copiedChildren
    .find((id) => scene.nodes[id].name.startsWith('Cube'));
  assert.equal(scene.nodes[copiedSphere].maskFor, copiedCube);
});
