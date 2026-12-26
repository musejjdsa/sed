// Bake Mask (v1.5.0): a mask becomes permanent — target mesh
// replaced in place by the CSG difference, mask removed — plus the
// triangle-soup welding helper and element-kind pluralization.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import { subtractMeshes, meshFromTriangles } from '../src/model/csg.js';
import {
  createBoxMesh, createSphereMesh, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import {
  createScene, addBox, addSphere, groupNodes, bakeMask, bakeAllMasks,
  elementKindPlural, masksApplyingTo, mergeAndWeld, deserializeScene,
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

// Regression (v1.39.1): a target joined from overlapping shells
// (Merge & Weld) has a signed volume that double-counts the
// overlaps, and the raw CSG result measured larger than it, so
// bake misread a real cut as no-intersection and deleted the
// mask with the target restored. Bake now splits the target
// back into shells and self-unions them before subtracting.
// Fixture is a trimmed scene: joined target (28v/24f, two edges
// shared by four faces, signed volume ~0.71) + box mask.
test('bake joined overlapping shells: cut bakes, one undo', () => {
  const fixture = JSON.parse(readFileSync(fileURLToPath(
    new URL('./fixtures/bake-joined-shells.json', import.meta.url),
  ), 'utf8'));
  const store = new Store();
  store.scene = deserializeScene(fixture);
  const target = store.scene.nodes.n57;
  assert.equal(target.mesh.vertices.length, 28);
  assert.equal(target.mesh.faces.length, 24);
  assert.ok(close(signedVolume(target.mesh), 0.7106, 1e-3),
    'signed volume double-counts the shell overlaps');
  const undoDepth = store.undoStack.length;
  const result = store.bakeMask('n59');
  assert.equal(result.outcome, 'baked');
  assert.deepEqual(result.cleanedIds, ['n57']);
  assert.equal(store.undoStack.length, undoDepth + 1, 'one undo step');
  assert.equal(store.scene.nodes.n59, undefined, 'mask removed');
  assert.match(store.status, /Baked Mask into Joined target/);
  const baked = store.scene.nodes.n57;
  assert.ok(isWatertight(baked.mesh), 'baked result is a closed manifold');
  // Cleaned target volume ~0.681; the mask cuts ~0.106 of it.
  assert.ok(close(signedVolume(baked.mesh), 0.5751, 1e-3),
    `baked volume ${signedVolume(baked.mesh)}`);
  store.undo();
  assert.ok(store.scene.nodes.n59, 'undo restores the mask');
  assert.equal(store.scene.nodes.n57.mesh.faces.length, 24,
    'undo restores the joined target');
});

test('bake overlapping joined boxes: internal faces resolved', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A', position: [0, 0, 0] });
  const b = addBox(scene, { name: 'B', position: [1, 0, 0] });
  mergeAndWeld(scene, [a, b]);
  assert.ok(close(signedVolume(scene.nodes[a].mesh), 16, 1e-9),
    'signed volume counts the overlap twice');
  const mask = addBox(scene, {
    name: 'Mask', position: [0.5, 0, 0], size: [1, 1, 1],
  });
  scene.nodes[mask].maskFor = a;
  const result = bakeMask(scene, mask);
  assert.equal(result.outcome, 'baked');
  assert.deepEqual(result.cleanedIds, [a]);
  // Union volume 12 minus the 1m mask cube in the overlap.
  assert.ok(close(signedVolume(scene.nodes[a].mesh), 11, 1e-6),
    `baked volume ${signedVolume(scene.nodes[a].mesh)}`);
  assert.ok(isWatertight(scene.nodes[a].mesh));
});

test('bake joined shells, mask misses: target mesh exactly untouched', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A', position: [0, 0, 0] });
  const b = addBox(scene, { name: 'B', position: [1, 0, 0] });
  mergeAndWeld(scene, [a, b]);
  const meshBefore = JSON.stringify(scene.nodes[a].mesh);
  const mask = addBox(scene, { name: 'Far', position: [10, 0, 0] });
  scene.nodes[mask].maskFor = a;
  const result = bakeMask(scene, mask);
  assert.equal(result.outcome, 'no-intersection');
  assert.equal(JSON.stringify(scene.nodes[a].mesh), meshBefore,
    'cleaning never rewrites an untouched target');
});
