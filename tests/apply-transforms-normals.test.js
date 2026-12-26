// Apply Transforms (rotation/position/all) + normals tooling
// (Flip Faces / Recalculate Outside), v1.33.0. The invariant
// under test: applying transforms never moves anything in the
// world — vertices and reference corners are compared in world
// space before/after, nested groups included.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createScene, addBox, addReference, groupNodes, duplicateNode,
  worldMatrix, applyTransforms, applyTransformsWouldChange,
  flipSceneFaces, recalculateSceneOutside,
  serializeScene, deserializeScene,
} from '../src/model/scene-model.js';
import {
  createBoxMesh, createMesh, signedVolume, faceNormal, faceCenter,
  isWatertight, planRecalculateOutside,
} from '../src/model/mesh-data.js';
import { referenceCorners } from '../src/model/reference.js';
import { transformPoint } from '../src/model/mat4.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';

const EPS = 1e-9;
const closeVec = (a, b, eps = EPS) => a.every(
  (c, axis) => Math.abs(c - b[axis]) < eps,
);
const assertVecClose = (a, b, label) => assert.ok(
  closeVec(a, b), `${label}: ${a} vs ${b}`,
);

const worldVertices = (scene, id) => {
  const matrix = worldMatrix(scene, id);
  return scene.nodes[id].mesh.vertices
    .map((vertex) => transformPoint(matrix, vertex));
};
const worldCorners = (scene, id) => {
  const matrix = worldMatrix(scene, id);
  return referenceCorners(scene.nodes[id])
    .map((corner) => transformPoint(matrix, corner));
};
const assertWorldSame = (before, after, label) => {
  assert.equal(after.length, before.length, label);
  before.forEach((point, index) => assertVecClose(
    after[index], point, `${label} point ${index}`,
  ));
};

test('apply rotation: vertices baked, rotation zero, world identical', () => {
  const scene = createScene();
  const box = addBox(scene, { position: [2, 3, -1] });
  scene.nodes[box].rotationDeg = [20, -35, 50];
  const before = worldVertices(scene, box);
  assert.equal(applyTransformsWouldChange(scene, [box], 'rotation'), true);
  const result = applyTransforms(scene, [box], 'rotation');
  assert.deepEqual(result, {
    nodes: 1, objects: 1, groups: 0, references: 0, vertices: 8,
    madeSingleUser: [],
  });
  assert.deepEqual(scene.nodes[box].rotationDeg, [0, 0, 0]);
  assert.deepEqual(scene.nodes[box].position, [2, 3, -1]);
  assertWorldSame(before, worldVertices(scene, box), 'rotation');
  assert.equal(applyTransformsWouldChange(scene, [box], 'rotation'), false);
});

test('apply position: origin to zero, rotation kept, world identical', () => {
  const scene = createScene();
  const box = addBox(scene, { position: [-4, 0.5, 7] });
  scene.nodes[box].rotationDeg = [0, 90, 30];
  const before = worldVertices(scene, box);
  applyTransforms(scene, [box], 'position');
  assert.deepEqual(scene.nodes[box].position, [0, 0, 0]);
  assert.deepEqual(scene.nodes[box].rotationDeg, [0, 90, 30]);
  assertWorldSame(before, worldVertices(scene, box), 'position');
});

test('apply all: position and rotation zero, world identical', () => {
  const scene = createScene();
  const box = addBox(scene, { position: [1, 2, 3] });
  scene.nodes[box].rotationDeg = [-15, 40, 75];
  const before = worldVertices(scene, box);
  applyTransforms(scene, [box], 'all');
  assert.deepEqual(scene.nodes[box].position, [0, 0, 0]);
  assert.deepEqual(scene.nodes[box].rotationDeg, [0, 0, 0]);
  assertWorldSame(before, worldVertices(scene, box), 'all');
  assert.ok(Math.abs(signedVolume(scene.nodes[box].mesh) - 8) < 1e-9);
});

test('apply all: nested groups + reference, every node zeroed, world identical', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 1, 0] });
  const b = addBox(scene, { position: [5, 1, 2] });
  const ref = addReference(scene, {
    image: '', aspect: 2, width: 6, position: [-3, 2, -4],
    rotationDeg: [0, 90, 0],
  });
  const inner = groupNodes(scene, [a, ref]);
  const outer = groupNodes(scene, [inner, b]);
  // Local transforms at every level of the nest.
  scene.nodes[outer].position = [10, -2, 3];
  scene.nodes[outer].rotationDeg = [10, 20, -30];
  scene.nodes[inner].position = [-1, 4, 0.5];
  scene.nodes[inner].rotationDeg = [0, -45, 15];
  scene.nodes[a].rotationDeg = [30, 0, 60];
  scene.nodes[b].rotationDeg = [-20, 10, 0];
  scene.nodes[ref].rotationDeg = [5, 80, -10];

  const beforeA = worldVertices(scene, a);
  const beforeB = worldVertices(scene, b);
  const beforeRef = worldCorners(scene, ref);
  const result = applyTransforms(scene, [outer], 'all');
  assert.equal(result.nodes, 5);
  assert.equal(result.groups, 2);
  assert.equal(result.objects, 2);
  assert.equal(result.references, 1);
  for (const id of [outer, inner, a, b, ref]) {
    assert.deepEqual(scene.nodes[id].position, [0, 0, 0], `${id} position`);
    assert.deepEqual(scene.nodes[id].rotationDeg, [0, 0, 0], `${id} rotation`);
  }
  assertWorldSame(beforeA, worldVertices(scene, a), 'nested a');
  assertWorldSame(beforeB, worldVertices(scene, b), 'nested b');
  assertWorldSame(beforeRef, worldCorners(scene, ref), 'nested reference');
});

test('apply rotation on a group only: children keep world, group position kept', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 1, 0] });
  const b = addBox(scene, { position: [4, 1, 0] });
  const group = groupNodes(scene, [a, b]);
  scene.nodes[group].rotationDeg = [0, 0, 33];
  const groupPosition = [...scene.nodes[group].position];
  const beforeA = worldVertices(scene, a);
  const beforeB = worldVertices(scene, b);
  // Selecting the group applies descendants too; the children's
  // own (zero) rotations then have nothing left to bake.
  applyTransforms(scene, [group], 'rotation');
  assert.deepEqual(scene.nodes[group].rotationDeg, [0, 0, 0]);
  assert.deepEqual(scene.nodes[group].position, groupPosition);
  assertWorldSame(beforeA, worldVertices(scene, a), 'group rotation a');
  assertWorldSame(beforeB, worldVertices(scene, b), 'group rotation b');
});

test('reference plane: apply bakes into quad, survives export/import + duplicate', () => {
  const scene = createScene();
  const ref = addReference(scene, {
    image: '', aspect: 1.5, width: 3, position: [2, -1, 5],
    rotationDeg: [-90, 0, 20],
  });
  const before = worldCorners(scene, ref);
  applyTransforms(scene, [ref], 'all');
  assert.deepEqual(scene.nodes[ref].position, [0, 0, 0]);
  assert.deepEqual(scene.nodes[ref].rotationDeg, [0, 0, 0]);
  assertWorldSame(before, worldCorners(scene, ref), 'reference apply');

  const restored = deserializeScene(serializeScene(scene));
  assertWorldSame(before, worldCorners(restored, ref), 'reference round-trip');

  const copy = duplicateNode(scene, ref, [0, 0, 0]);
  assertWorldSame(before, worldCorners(scene, copy), 'reference duplicate');
  scene.nodes[copy].bakedPosition[0] += 100;
  assertWorldSame(before, worldCorners(scene, ref), 'duplicate arrays unshared');
});

test('store: apply is one undo step; no-op apply adds no history', () => {
  const store = new Store();
  const [box] = Object.keys(store.scene.nodes);
  store.selectNodes([box]);
  // Starter box has position but zero rotation.
  const history = store.undoStack.length;
  const noop = store.applyTransformsSelected('rotation');
  assert.equal(noop.nodes, 0);
  assert.equal(store.undoStack.length, history);
  assert.match(store.status, /nothing to bake/);

  store.scene.nodes[box].rotationDeg = [0, 45, 0];
  const before = worldVertices(store.scene, box);
  store.applyTransformsSelected('all');
  assert.equal(store.undoStack.length, history + 1);
  assert.deepEqual(store.scene.nodes[box].position, [0, 0, 0]);
  assert.deepEqual(store.scene.nodes[box].rotationDeg, [0, 0, 0]);
  assertWorldSame(before, worldVertices(store.scene, box), 'store apply');
  assert.ok(store.diagnostics.some(
    (entry) => entry.action === 'Apply All' && entry.outcome === 'success',
  ));

  store.undo();
  assert.deepEqual(store.scene.nodes[box].rotationDeg, [0, 45, 0]);
  store.redo();
  assert.deepEqual(store.scene.nodes[box].rotationDeg, [0, 0, 0]);
});

test('flip faces: selected face reverses; recalculate flips exactly it back', () => {
  const store = new Store();
  const [box] = Object.keys(store.scene.nodes);
  store.setMode('face');
  store.selectElement('face', { nodeId: box, index: 0 });
  const ringBefore = [...store.scene.nodes[box].mesh.faces[0]];
  const result = store.flipFacesSelected();
  assert.deepEqual(result, { objects: 1, faces: 1 });
  assert.deepEqual(
    store.scene.nodes[box].mesh.faces[0], [...ringBefore].reverse(),
  );
  assert.ok(signedVolume(store.scene.nodes[box].mesh) < 8);

  const plan = recalculateSceneOutside(store.scene, [box], { dryRun: true });
  assert.equal(plan.facesFlipped, 1);
  assert.equal(plan.components, 1);
  assert.equal(plan.openComponents, 0);
  store.recalculateOutsideSelected();
  assert.deepEqual(store.scene.nodes[box].mesh.faces[0], ringBefore);
  assert.ok(Math.abs(signedVolume(store.scene.nodes[box].mesh) - 8) < 1e-9);
  assert.ok(isWatertight(store.scene.nodes[box].mesh));
});

test('flip object: volume sign flips; recalculate restores outward, one undo', () => {
  const store = new Store();
  const [box] = Object.keys(store.scene.nodes);
  store.selectNodes([box]);
  store.flipFacesSelected();
  assert.ok(Math.abs(signedVolume(store.scene.nodes[box].mesh) + 8) < 1e-9);
  const history = store.undoStack.length;
  const result = store.recalculateOutsideSelected();
  assert.equal(result.facesFlipped, 6);
  assert.equal(store.undoStack.length, history + 1);
  assert.ok(Math.abs(signedVolume(store.scene.nodes[box].mesh) - 8) < 1e-9);
  // Already outward: no-op, no extra history.
  const again = store.recalculateOutsideSelected();
  assert.equal(again.facesFlipped, 0);
  assert.equal(store.undoStack.length, history + 1);
  assert.match(store.status, /already point outside/);
  store.undo();
  assert.ok(Math.abs(signedVolume(store.scene.nodes[box].mesh) + 8) < 1e-9);
});

test('recalculate: group selection expands to descendant objects', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 1, 0] });
  const b = addBox(scene, { position: [4, 1, 0] });
  const group = groupNodes(scene, [a, b]);
  flipSceneFaces(scene, [{ nodeId: a, faceIndices: null }]);
  const result = recalculateSceneOutside(scene, [group]);
  assert.equal(result.objects, 2);
  assert.equal(result.facesFlipped, 6);
  assert.ok(signedVolume(scene.nodes[a].mesh) > 0);
  assert.ok(signedVolume(scene.nodes[b].mesh) > 0);
});

test('recalculate: disjoint components orient independently', () => {
  const first = createBoxMesh(2, 2, 2);
  const second = createBoxMesh(2, 2, 2);
  const mesh = createMesh(
    [...first.vertices, ...second.vertices.map(([x, y, z]) => [x + 10, y, z])],
    [
      ...first.faces,
      // Second solid wound inward.
      ...second.faces.map((face) => face.map((vi) => vi + 8).reverse()),
    ],
  );
  const plan = planRecalculateOutside(mesh);
  assert.equal(plan.components, 2);
  assert.equal(plan.flipIndices.length, 6);
  assert.ok(plan.flipIndices.every((index) => index >= 6));
});

test('recalculate: open mesh is best-effort and reported', () => {
  const box = createBoxMesh(2, 2, 2);
  // Drop the top face (index 4) and wind the rest inward.
  const mesh = createMesh(
    box.vertices,
    box.faces.filter((_, index) => index !== 4)
      .map((face) => [...face].reverse()),
  );
  const scene = createScene();
  const id = addBox(scene, { position: [0, 1, 0] });
  scene.nodes[id].mesh = mesh;
  const result = recalculateSceneOutside(scene, [id]);
  assert.equal(result.openComponents, 1);
  assert.equal(result.facesFlipped, 5);
  mesh.faces.forEach((_, index) => {
    const normal = faceNormal(mesh, index);
    const center = faceCenter(mesh, index);
    const dot = normal.reduce((sum, c, axis) => sum + c * center[axis], 0);
    assert.ok(dot > 0, `face ${index} points outward`);
  });
});

test('recalculate: flat sheet is ambiguous, left alone', () => {
  const mesh = createMesh(
    [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]],
    [[0, 1, 2, 3]],
  );
  const plan = planRecalculateOutside(mesh);
  assert.equal(plan.openComponents, 1);
  assert.equal(plan.ambiguous, 1);
  assert.deepEqual(plan.flipIndices, []);
});

test('menus: apply submenu + normals items follow selection', () => {
  const store = new Store();
  const model = () => buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'model').items;
  const find = (items, id) => items.find((entry) => entry.id === id);
  let items = model();
  assert.equal(find(items, 'apply-transforms').disabled, true);
  assert.deepEqual(
    find(items, 'apply-transforms').submenu.map((entry) => entry.id),
    ['apply-rotation', 'apply-position', 'apply-all'],
  );
  assert.equal(find(items, 'flip-faces').disabled, true);
  assert.equal(find(items, 'flip-faces').shortcut, 'Shift+N');
  assert.equal(find(items, 'recalculate-outside').disabled, true);
  assert.equal(find(items, 'recalculate-outside').shortcut, 'N');

  const [box] = Object.keys(store.scene.nodes);
  store.selectNodes([box]);
  items = model();
  assert.equal(find(items, 'apply-transforms').disabled, false);
  assert.equal(find(items, 'flip-faces').disabled, false);
  assert.equal(find(items, 'recalculate-outside').disabled, false);
});

test('flipped winding survives export/import and autosave-style restore', () => {
  const store = new Store();
  const [box] = Object.keys(store.scene.nodes);
  store.selectNodes([box]);
  store.flipFacesSelected();
  const restored = deserializeScene(store.exportScene());
  assert.ok(signedVolume(restored.nodes[box].mesh) < 0);
});
