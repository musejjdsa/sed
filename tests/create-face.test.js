// Create Face / Fill: surface between selected vertices (any
// order) or a selected closed edge loop, auto-oriented by shared
// edges or toward the camera, with refusal diagnostics.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createBoxMesh, createMesh, faceNormal, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import { createFace, deleteFaces } from '../src/model/operations.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';

// Box with the front face (index 0, ring 4-5-6-7) deleted: a
// four-vertex hole whose boundary edges run opposite to the
// missing face's winding.
const boxWithHole = () => deleteFaces(createBoxMesh(2, 2, 2), [0]).mesh;

test('vertex fill closes a hole watertight, marquee order irrelevant', () => {
  const holed = boxWithHole();
  assert.equal(isWatertight(holed), false);
  // Shuffled (marquee) order, camera looking from behind: shared
  // edges must still force the outward (+z) winding.
  const result = createFace(holed, {
    vertexIndices: [6, 4, 7, 5],
    cameraDirection: [0, 0, -1],
  });
  assert.equal(result.error, undefined);
  assert.equal(result.sharedEdges, 4);
  assert.deepEqual([...result.ring].sort((a, b) => a - b), [4, 5, 6, 7]);
  assert.ok(isWatertight(result.mesh));
  assert.ok(Math.abs(signedVolume(result.mesh) - 8) < 1e-9);
  const normal = faceNormal(result.mesh, result.faceIndex);
  assert.ok(normal[2] > 0.99, `normal ${normal} should face +z`);
  // Object-default material, input mesh untouched.
  assert.equal(result.mesh.faceMaterials[result.faceIndex], null);
  assert.equal(holed.faces.length, 5);
});

test('edge loop fill orders the loop and orients by neighbours', () => {
  const result = createFace(boxWithHole(), {
    edges: [[6, 7], [4, 5], [7, 4], [5, 6]], // shuffled loop
    cameraDirection: [0, 0, -1],
  });
  assert.equal(result.error, undefined);
  assert.ok(isWatertight(result.mesh));
  assert.ok(faceNormal(result.mesh, result.faceIndex)[2] > 0.99);
});

test('free face faces the camera', () => {
  const bare = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
    [],
  );
  const front = createFace(bare, {
    vertexIndices: [2, 0, 3, 1],
    cameraDirection: [0, 0, 1],
  });
  assert.ok(faceNormal(front.mesh, front.faceIndex)[2] > 0.99);
  const back = createFace(bare, {
    vertexIndices: [2, 0, 3, 1],
    cameraDirection: [0, 0, -1],
  });
  assert.ok(faceNormal(back.mesh, back.faceIndex)[2] < -0.99);
});

test('refusals: duplicate, open loop, collinear, too few', () => {
  const box = createBoxMesh(2, 2, 2);
  assert.match(
    createFace(box, { vertexIndices: [4, 5, 6, 7] }).error,
    /already exists/,
  );
  assert.match(
    createFace(boxWithHole(), { edges: [[4, 5], [5, 6], [6, 7]] }).error,
    /closed loop/,
  );
  const line = createMesh([[0, 0, 0], [1, 0, 0], [2, 0, 0]], []);
  assert.match(
    createFace(line, { vertexIndices: [0, 1, 2] }).error,
    /collinear/,
  );
  assert.match(
    createFace(box, { vertexIndices: [4, 5] }).error,
    /at least 3/,
  );
});

test('non-planar loop is allowed and noted', () => {
  const warped = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0.4], [0, 1, 0]],
    [],
  );
  const result = createFace(warped, {
    vertexIndices: [0, 1, 2, 3],
    cameraDirection: [0, 0, 1],
  });
  assert.equal(result.error, undefined);
  assert.equal(result.nonPlanar, true);
});

test('store: fill selects the new face, one undo, diagnostics', () => {
  const store = new Store();
  const [boxId] = Object.keys(store.scene.nodes)
    .filter((id) => store.scene.nodes[id].kind === 'object');
  const node = store.scene.nodes[boxId];
  node.mesh = boxWithHole();
  store.setMode('vertex');
  store.selectElements([6, 4, 7, 5].map((index) => ({
    kind: 'vertex', nodeId: boxId, index,
  })));
  const undoBefore = store.undoStack.length;
  const result = store.createFaceFromSelection();
  assert.ok(result && !result.error);
  assert.ok(isWatertight(store.scene.nodes[boxId].mesh));
  assert.equal(store.selection.elements.length, 1);
  assert.equal(store.selection.elements[0].kind, 'face');
  assert.equal(store.undoStack.length, undoBefore + 1);
  assert.match(store.status, /Created a 4-sided face/);
  assert.ok(store.diagnostics.some(
    (entry) => entry.action === 'Create face' && entry.outcome === 'success',
  ));
  store.undo();
  assert.equal(isWatertight(store.scene.nodes[boxId].mesh), false);
});

test('store refusals: too few, multi-object, wrong mode', () => {
  const store = new Store();
  const objectIds = Object.keys(store.scene.nodes)
    .filter((id) => store.scene.nodes[id].kind === 'object');
  assert.ok(objectIds.length >= 2);
  store.setMode('vertex');
  store.selectElements([
    { kind: 'vertex', nodeId: objectIds[0], index: 0 },
    { kind: 'vertex', nodeId: objectIds[0], index: 1 },
  ]);
  assert.equal(store.createFaceFromSelection(), null);
  assert.match(store.status, /at least 3/);
  store.selectElements([
    { kind: 'vertex', nodeId: objectIds[0], index: 0 },
    { kind: 'vertex', nodeId: objectIds[0], index: 1 },
    { kind: 'vertex', nodeId: objectIds[1], index: 0 },
  ]);
  assert.equal(store.createFaceFromSelection(), null);
  assert.match(store.status, /multiple objects/);
  assert.equal(store.undoStack.length, 0); // refusals add no history
  assert.ok(store.diagnostics.filter(
    (entry) => entry.action === 'Create face' && entry.outcome === 'refused',
  ).length >= 2);
  store.setMode('face');
  assert.equal(store.createFaceFromSelection(), null);
  assert.match(store.status, /Vertex or Edge mode/);
});

test('menu: Create Face in Model with Shift+F, enabled by selection', () => {
  const store = new Store();
  const model = () => buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'model');
  const item = () => model().items.find((entry) => entry.id === 'create-face');
  assert.equal(item().label, 'Create Face');
  assert.equal(item().shortcut, 'Shift+F');
  assert.equal(item().disabled, true);
  const [boxId] = Object.keys(store.scene.nodes)
    .filter((id) => store.scene.nodes[id].kind === 'object');
  store.setMode('edge');
  store.selectElements([[4, 5], [5, 6], [6, 7], [7, 4]].map(([a, b]) => ({
    kind: 'edge', nodeId: boxId, a, b,
  })));
  assert.equal(item().disabled, false);
});
