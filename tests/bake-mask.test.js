// Bake Mask (v1.5.0): a mask becomes permanent — target mesh
// replaced in place by the CSG difference, mask removed — plus the
// triangle-soup welding helper and element-kind pluralization.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import { subtractMeshes, meshFromTriangles } from '../src/model/csg.js';
import {
  createBoxMesh, createSphereMesh, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import {
  createScene, addBox, addSphere, groupNodes, bakeMask, bakeAllMasks,
  elementKindPlural, masksApplyingTo,
} from '../src/model/scene-model.js';

const close = (a, b, tol) => Math.abs(a - b) <= tol;

test('meshFromTriangles welds coincident points, drops degenerates/dupes', () => {
  // Two triangles sharing an edge, soup-style duplicated points,
  // plus a degenerate and an exact duplicate.
  const mesh = meshFromTriangles([
    { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] },
    { points: [[0, 0, 0], [1, 1, 0], [0, 1, 0]] },
    { points: [[0, 0, 0], [0, 0, 0], [1, 0, 0]] },
    { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] },
  ]);
  assert.equal(mesh.vertices.length, 4, 'shared corners welded');
  assert.equal(mesh.faces.length, 2);
  // Points a hair apart (within epsilon) weld too.
  const near = meshFromTriangles([
    [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    [[1e-6, 0, 0], [1, 1, 0], [0, 1, 0]],
  ]);
  assert.equal(near.vertices.length, 4);
});

test('bake sphere-in-cube: volume, mask gone, target identity kept, welded', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [2, 1, 0] });
  scene.nodes[cube].rotationDeg = [0, 30, 0];
  const color = scene.nodes[cube].color;
  const sphere = addSphere(scene, { name: 'Ball', position: [2, 1, 0] });
  scene.nodes[sphere].mesh = createSphereMesh(0.9);
  scene.nodes[sphere].maskFor = cube;
  // A second, live mask on the same target must survive the bake.
  const other = addBox(scene, { name: 'Other', position: [2, 3, 0] });
  scene.nodes[other].maskFor = cube;

  const result = bakeMask(scene, sphere);
  assert.equal(result.outcome, 'baked');
  assert.deepEqual(result.bakedIds, [cube]);
  assert.equal(scene.nodes[sphere], undefined, 'mask removed');
  const baked = scene.nodes[cube];
  assert.ok(baked, 'target keeps its id');
  assert.equal(baked.name, 'Cube');
  assert.equal(baked.color, color);
  assert.deepEqual(baked.position, [2, 1, 0], 'transform preserved');
  assert.deepEqual(baked.rotationDeg, [0, 30, 0]);
  const expected = 8 - signedVolume(createSphereMesh(0.9));
  assert.ok(close(signedVolume(baked.mesh), expected, 0.05),
    `volume ${signedVolume(baked.mesh)}, expected ~${expected}`);
  assert.ok(signedVolume(baked.mesh) > 0, 'winds outward');
  assert.ok(baked.mesh.faces.every((face) => face.length === 3),
    'baked faces are triangulated');
  const soupPoints = baked.mesh.faces.length * 3;
  assert.ok(baked.mesh.vertices.length < soupPoints,
    `welded: ${baked.mesh.vertices.length} vertices for ${soupPoints} soup points`);
  assert.deepEqual(masksApplyingTo(scene, cube), [other],
    'other mask still live');
});

test('bake protruding sphere: watertight result', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const sphere = addSphere(scene, { name: 'Ball', position: [1, 1, 0] });
  scene.nodes[sphere].maskFor = cube;
  const result = bakeMask(scene, sphere);
  assert.equal(result.outcome, 'baked');
  const expected = 8 - signedVolume(createSphereMesh(1)) / 2;
  assert.ok(close(signedVolume(scene.nodes[cube].mesh), expected, 0.15),
    `volume ${signedVolume(scene.nodes[cube].mesh)}, expected ~${expected}`);
  assert.ok(isWatertight(scene.nodes[cube].mesh),
    'welded bake is a closed manifold');
});

test('bake group target cuts every descendant object', () => {
  const scene = createScene();
  const left = addBox(scene, { name: 'Left', position: [-1, 1, 0] });
  const right = addBox(scene, { name: 'Right', position: [1, 1, 0] });
  const group = groupNodes(scene, [left, right]);
  // Slab covering the right half of Left and left half of Right.
  const slab = addBox(scene, { name: 'Slab', position: [0, 1, 0], size: [2, 2, 2] });
  scene.nodes[slab].maskFor = group;
  const result = bakeMask(scene, slab);
  assert.equal(result.outcome, 'baked');
  assert.deepEqual(new Set(result.bakedIds), new Set([left, right]));
  assert.equal(scene.nodes[slab], undefined);
  assert.ok(scene.nodes[group], 'group survives');
  for (const id of [left, right]) {
    assert.ok(close(signedVolume(scene.nodes[id].mesh), 4, 1e-6),
      `${scene.nodes[id].name} halved: ${signedVolume(scene.nodes[id].mesh)}`);
  }
});

test('bake no-intersection: mask removed, target mesh untouched', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const meshBefore = JSON.stringify(scene.nodes[cube].mesh);
  const sphere = addSphere(scene, { name: 'Far', position: [10, 1, 0] });
  scene.nodes[sphere].maskFor = cube;
  const result = bakeMask(scene, sphere);
  assert.equal(result.outcome, 'no-intersection');
  assert.deepEqual(result.untouchedIds, [cube]);
  assert.equal(scene.nodes[sphere], undefined);
  assert.equal(JSON.stringify(scene.nodes[cube].mesh), meshBefore,
    'no needless triangulation');
});

test('bake swallowed target: target and mask both removed', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const sphere = addSphere(scene, { name: 'Big', position: [0, 1, 0] });
  scene.nodes[sphere].mesh = createSphereMesh(3);
  scene.nodes[sphere].maskFor = cube;
  const result = bakeMask(scene, sphere);
  assert.equal(result.outcome, 'swallowed');
  assert.deepEqual(result.swallowedIds, [cube]);
  assert.equal(scene.nodes[cube], undefined);
  assert.equal(scene.nodes[sphere], undefined);
});

test('bakeAllMasks applies every direct mask at once', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const left = addBox(scene, { name: 'L', position: [-0.5, 1, 0], size: [1, 2, 2] });
  const right = addBox(scene, { name: 'R', position: [0.5, 1, 0], size: [1, 2, 2] });
  scene.nodes[left].maskFor = cube;
  scene.nodes[right].maskFor = cube;
  // Together they cover the cube exactly.
  const result = bakeAllMasks(scene, cube);
  assert.equal(result.outcome, 'swallowed');
  assert.equal(scene.nodes[cube], undefined);
  assert.equal(scene.nodes[left], undefined);
  assert.equal(scene.nodes[right], undefined);
  assert.equal(bakeAllMasks(scene, cube), null, 'nothing left to bake');
  assert.equal(bakeMask(scene, left), null, 'gone mask is not a mask');
});

test('store bakeMask: selection lands on target, one undo restores all', () => {
  const store = new Store();
  const cube = addBox(store.scene, { name: 'Cube', position: [0, 1, 0] });
  const sphere = addSphere(store.scene, { name: 'Ball', position: [0, 1, 0] });
  store.scene.nodes[sphere].mesh = createSphereMesh(0.9);
  store.setMaskFor(sphere, cube);
  store.selectNodes([sphere]);
  const undoDepth = store.undoStack.length;
  const result = store.bakeMask(sphere);
  assert.equal(result.outcome, 'baked');
  assert.equal(store.undoStack.length, undoDepth + 1, 'one undo step');
  assert.deepEqual(store.selection.nodes, [cube], 'selection on baked target');
  assert.match(store.status, /Baked Ball into Cube/);
  store.undo();
  assert.ok(store.scene.nodes[sphere], 'mask restored');
  assert.equal(store.scene.nodes[sphere].maskFor, cube);
  assert.ok(close(signedVolume(store.scene.nodes[cube].mesh), 8, 1e-9),
    'original cube mesh restored');
  store.redo();
  assert.equal(store.scene.nodes[sphere], undefined, 'redo re-bakes');
});

test('store bakeMask no-intersection and swallowed status + selection', () => {
  const store = new Store();
  const cube = addBox(store.scene, { name: 'Cube', position: [0, 1, 0] });
  const far = addSphere(store.scene, { name: 'Far', position: [10, 1, 0] });
  store.setMaskFor(far, cube);
  store.bakeMask(far);
  assert.match(store.status, /did not intersect Cube/);
  assert.deepEqual(store.selection.nodes, [cube]);

  const big = addSphere(store.scene, { name: 'Big', position: [0, 1, 0] });
  store.scene.nodes[big].mesh = createSphereMesh(3);
  store.setMaskFor(big, cube);
  store.bakeMask(big);
  assert.match(store.status, /swallowed Cube; both removed/);
  assert.deepEqual(store.selection.nodes, [], 'nothing left to select');
  store.undo();
  assert.ok(store.scene.nodes[cube] && store.scene.nodes[big],
    'undo restores swallowed target and mask');
});

test('element kind plurals', () => {
  assert.equal(elementKindPlural('vertex'), 'vertices');
  assert.equal(elementKindPlural('edge'), 'edges');
  assert.equal(elementKindPlural('face'), 'faces');
  assert.equal(elementKindPlural('mixed'), 'elements');
});

// Sanity: the welded bake matches the render-time CSG volume.
test('baked volume matches subtractMeshes volume', () => {
  const cube = createBoxMesh(2, 2, 2);
  const sphere = createSphereMesh(1.2);
  const rendered = subtractMeshes(cube, [sphere]);
  const baked = meshFromTriangles(rendered.triangles);
  assert.ok(close(signedVolume(baked), rendered.volume, 1e-9));
  assert.ok(baked.vertices.length < rendered.triangles.length * 3);
});
