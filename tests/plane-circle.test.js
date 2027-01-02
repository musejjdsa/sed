// Plane/Circle primitives (v1.34.0): ground-plane grid/disc
// meshes, parametric segment counts in the inspector, Dimensions
// interaction, and params clearing once vertices/elements edit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createPlaneMesh, createCircleMesh, edgesOf, faceNormal,
} from '../src/model/mesh-data.js';
import {
  createScene, addPlane, addCircle, deleteNode, duplicateNode,
  serializeScene, deserializeScene, isParametricPrimitiveIntact,
  regeneratePrimitive,
} from '../src/model/scene-model.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';

const bounds = (mesh) => ({
  min: [0, 1, 2].map((axis) => Math.min(...mesh.vertices.map((v) => v[axis]))),
  max: [0, 1, 2].map((axis) => Math.max(...mesh.vertices.map((v) => v[axis]))),
});

test('plane mesh: one quad by default, grid counts, normal up', () => {
  const quad = createPlaneMesh();
  assert.equal(quad.vertices.length, 4);
  assert.equal(quad.faces.length, 1);
  assert.equal(edgesOf(quad).length, 4);
  assert.deepEqual(faceNormal(quad, 0), [0, 1, 0]);
  assert.ok(quad.vertices.every((v) => v[1] === 0));
  assert.deepEqual(bounds(quad), { min: [-1, 0, -1], max: [1, 0, 1] });

  const grid = createPlaneMesh(4, 3, 4, 3);
  assert.equal(grid.vertices.length, (4 + 1) * (3 + 1));
  assert.equal(grid.faces.length, 4 * 3);
  assert.ok(grid.faces.every((_, i) => faceNormal(grid, i)[1] === 1));
});

test('circle mesh: centre + ring fan, normal up', () => {
  const disc = createCircleMesh(1, 24);
  assert.equal(disc.vertices.length, 25);
  assert.equal(disc.faces.length, 24);
  assert.ok(disc.vertices.every((v) => v[1] === 0));
  assert.ok(disc.faces.every((_, i) => faceNormal(disc, i)[1] > 0.999));
  assert.deepEqual(bounds(disc).min, [-1, 0, -1]);
  assert.deepEqual(bounds(disc).max, [1, 0, 1]);
});

test('addPlane/addCircle: ground placement, unique names, params, material', () => {
  const scene = createScene();
  const a = addPlane(scene);
  const b = addPlane(scene);
  assert.equal(scene.nodes[a].name, 'Plane 1');
  assert.equal(scene.nodes[b].name, 'Plane 2');
  assert.deepEqual(scene.nodes[a].position, [0, 0, 0]);
  assert.deepEqual(scene.nodes[a].primitive, {
    type: 'plane', widthSegments: 1, depthSegments: 1,
  });
  assert.ok(scene.nodes[a].materialId);
  assert.ok(isParametricPrimitiveIntact(scene.nodes[a]));

  deleteNode(scene, a);
  const c = addPlane(scene);
  assert.equal(scene.nodes[c].name, 'Plane 1'); // first free, no clash

  const circle = addCircle(scene);
  assert.equal(scene.nodes[circle].name, 'Circle 1');
  assert.deepEqual(scene.nodes[circle].position, [0, 0, 0]);
  assert.deepEqual(scene.nodes[circle].primitive, {
    type: 'circle', segments: 24,
  });
  assert.equal(scene.nodes[circle].mesh.faces.length, 24);
});

test('store: add lands on y=0 selected; segment edit regenerates, one undo', () => {
  const store = new Store();
  const id = store.addPlane();
  assert.equal(store.scene.nodes[id].position[1], 0);
  assert.deepEqual(store.selection.nodes, [id]);

  const history = store.undoStack.length;
  assert.equal(store.setPrimitiveSegments(id, { widthSegments: 1 }), false);
  assert.equal(store.undoStack.length, history); // no-change: no history

  assert.equal(store.setPrimitiveSegments(
    id, { widthSegments: 8, depthSegments: 6 }), true);
  const node = store.scene.nodes[id];
  assert.equal(node.mesh.vertices.length, 9 * 7);
  assert.equal(node.mesh.faces.length, 8 * 6);
  assert.match(store.status, /8 × 6 segments/);

  store.undo();
  assert.equal(store.scene.nodes[id].mesh.faces.length, 1);
  assert.deepEqual(store.scene.nodes[id].primitive, {
    type: 'plane', widthSegments: 1, depthSegments: 1,
  });
  store.redo();
  assert.equal(store.scene.nodes[id].mesh.faces.length, 48);

  // Clamp to range; junk refuses without history.
  assert.equal(store.setPrimitiveSegments(id, { widthSegments: 999 }), true);
  assert.equal(store.scene.nodes[id].primitive.widthSegments, 64);
  const before = store.undoStack.length;
  assert.equal(store.setPrimitiveSegments(id, { widthSegments: NaN }), false);
  assert.equal(store.undoStack.length, before);
});

test('circle segments regenerate through the store', () => {
  const store = new Store();
  const id = store.addCircle();
  assert.equal(store.scene.nodes[id].position[1], 0);
  assert.equal(store.setPrimitiveSegments(id, { segments: 8 }), true);
  assert.equal(store.scene.nodes[id].mesh.vertices.length, 9);
  assert.equal(store.scene.nodes[id].mesh.faces.length, 8);
  assert.match(store.status, /8 segments/);
  // Below the 3-segment floor clamps to a triangle fan.
  assert.equal(store.setPrimitiveSegments(id, { segments: 1 }), true);
  assert.equal(store.scene.nodes[id].primitive.segments, 3);
});

test('dimensions resize keeps parametric; regen preserves the size', () => {
  const store = new Store();
  const id = store.addPlane();
  assert.deepEqual(store.selectionDimensionsWorld().size, [2, 0, 2]);
  assert.equal(store.setSelectionDimensionAxis(0, '10m'), true);
  assert.equal(store.setSelectionDimensionAxis(2, '6m'), true);
  // Flat axis refuses like any zero-size dimension.
  assert.equal(store.setSelectionDimensionAxis(1, '3m'), false);
  assert.ok(store.scene.nodes[id].primitive);
  assert.ok(isParametricPrimitiveIntact(store.scene.nodes[id]));

  assert.equal(store.setPrimitiveSegments(
    id, { widthSegments: 4, depthSegments: 2 }), true);
  const size = store.selectionDimensionsWorld().size;
  assert.ok(Math.abs(size[0] - 10) < 1e-9);
  assert.ok(Math.abs(size[2] - 6) < 1e-9);
  assert.equal(store.scene.nodes[id].mesh.vertices.length, 5 * 3);
});

test('vertex/element edit clears params: plain mesh, status, fields gone', () => {
  const store = new Store();
  const id = store.addPlane();
  store.setPrimitiveSegments(id, { widthSegments: 4, depthSegments: 4 });
  // Pull the centre vertex up (terrain), via the element path.
  const centre = 12; // (2,2) of the 5x5 grid
  store.selectElements([{ kind: 'vertex', nodeId: id, index: centre }]);
  store.moveSelectedWorld([0, 0.5, 0]);
  assert.equal(store.scene.nodes[id].primitive, undefined);
  assert.match(store.status, /plain mesh/);
  assert.equal(store.setPrimitiveSegments(id, { widthSegments: 8 }), false);
  // Undo restores the parametric grid exactly.
  store.undo();
  assert.deepEqual(store.scene.nodes[id].primitive, {
    type: 'plane', widthSegments: 4, depthSegments: 4,
  });

  // A transient drag pull clears it too.
  store.mutateTransient((scene) => {
    scene.nodes[id].mesh.vertices[centre][1] += 0.25;
  });
  assert.equal(store.scene.nodes[id].primitive, undefined);
});

test('object move/rotate keeps params; duplicate copies them independently', () => {
  const store = new Store();
  const id = store.addCircle();
  store.moveSelectedWorld([2, 0, -1]);
  assert.ok(store.scene.nodes[id].primitive);
  store.setNodeTransform(id, { rotationDeg: [0, 30, 0] });
  assert.ok(store.scene.nodes[id].primitive);

  const copyId = duplicateNode(store.scene, id);
  assert.deepEqual(store.scene.nodes[copyId].primitive, {
    type: 'circle', segments: 24,
  });
  regeneratePrimitive(store.scene, copyId, { segments: 6 });
  assert.equal(store.scene.nodes[id].primitive.segments, 24);
  assert.equal(store.scene.nodes[copyId].primitive.segments, 6);
});

test('serialization: params round-trip; stale/junk params drop on import', () => {
  const scene = createScene();
  const id = addPlane(scene, { widthSegments: 3, depthSegments: 2 });
  const restored = deserializeScene(serializeScene(scene));
  assert.deepEqual(restored.nodes[id].primitive, {
    type: 'plane', widthSegments: 3, depthSegments: 2,
  });
  assert.ok(isParametricPrimitiveIntact(restored.nodes[id]));

  // Hand-edited vertex: params no longer match, import drops them.
  const data = JSON.parse(serializeScene(scene));
  data.meshes[data.nodes[id].meshId].mesh.vertices[0][1] = 0.5;
  assert.equal(deserializeScene(JSON.stringify(data)).nodes[id].primitive,
    undefined);

  // Junk param shape drops; out-of-range counts clamp when intact.
  const junk = JSON.parse(serializeScene(scene));
  junk.nodes[id].primitive = { type: 'torus', segments: 'many' };
  assert.equal(deserializeScene(JSON.stringify(junk)).nodes[id].primitive,
    undefined);
});

test('menu: Add Plane/Circle in Model with shortcuts; inspector fields wired', () => {
  const menus = buildMenus(menuStateFromStore(new Store()));
  const model = menus.find((m) => m.id === 'model');
  const plane = model.items.find((i) => i.id === 'add-plane');
  const circle = model.items.find((i) => i.id === 'add-circle');
  assert.equal(plane.label, 'Add Plane');
  assert.equal(plane.shortcut, 'L');
  assert.equal(circle.label, 'Add Circle');
  assert.equal(circle.shortcut, 'K');

  const inspector = readFileSync(
    new URL('../src/components/inspector-panel.js', import.meta.url), 'utf8',
  );
  assert.match(inspector, /data-primitive-segments/);
  assert.match(inspector, /setPrimitiveSegments/);
  const controller = readFileSync(
    new URL('../src/app/controller.js', import.meta.url), 'utf8',
  );
  assert.match(controller, /case 'l': store\.addPlane\(\)/);
  assert.match(controller, /case 'k': store\.addCircle\(\)/);
});
