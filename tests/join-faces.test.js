// Join Faces (v1.68.0): Face-mode merge of selected adjacent
// coplanar faces of one object into one n-gon — scoped Cleanup
// seam dissolving, first-selected material wins, refusals with
// reasons, instances propagate, one undo step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import {
  createBoxMesh, createMesh, createPlaneMesh, triangulatePolygon,
} from '../src/model/mesh-data.js';
import { joinFaces } from '../src/model/operations.js';
import {
  addBox, addPlane, createScene, duplicateLinkedNode,
} from '../src/model/scene-model.js';

// Two unit quads side by side in z=0, CCW seen from +Z.
const strip = (faceMaterials = [null, null]) => createMesh(
  [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0]],
  [[0, 1, 4, 3], [1, 2, 5, 4]],
  faceMaterials,
);

const ringArea = (mesh, ring) => triangulatePolygon(
  ring.map((vi) => mesh.vertices[vi]),
).reduce((sum, triangle) => {
  const [a, b, c] = triangle.map((i) => mesh.vertices[ring[i]]);
  const ux = b[0] - a[0]; const uy = b[1] - a[1]; const uz = b[2] - a[2];
  const vx = c[0] - a[0]; const vy = c[1] - a[1]; const vz = c[2] - a[2];
  return sum + Math.hypot(
    uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx,
  ) / 2;
}, 0);

test('join: two quads merge, seam + collinear outline vertices go', () => {
  const mesh = strip();
  const result = joinFaces(mesh, [0, 1]);
  assert.equal(result.error, undefined);
  assert.equal(result.joinedFaces, 2);
  assert.equal(result.dissolvedEdges, 1);
  assert.equal(result.collinearVertices, 2);
  assert.equal(result.removedVertices, 2);
  assert.equal(result.mesh.faces.length, 1);
  assert.equal(result.ring.length, 4);
  assert.equal(result.mesh.vertices.length, 4);
  assert.equal(ringArea(result.mesh, result.ring), 2);
  // Pure: input untouched.
  assert.equal(mesh.faces.length, 2);
  assert.equal(mesh.vertices.length, 6);
});

test('join: multi-face chain and interior grid point prune', () => {
  const result = joinFaces(createPlaneMesh(2, 2, 2, 2), [3, 0, 2, 1]);
  assert.equal(result.error, undefined);
  assert.equal(result.joinedFaces, 4);
  assert.equal(result.dissolvedEdges, 4);
  assert.equal(result.ring.length, 4);
  // 4 outline midpoints (collinear) + centre grid point.
  assert.equal(result.removedVertices, 5);
  assert.equal(result.mesh.vertices.length, 4);
  assert.equal(ringArea(result.mesh, result.ring), 4);
});

test('join: U-shape stays a concave octagon, notch not filled', () => {
  // Five unit squares: bottom-left, bottom-right, and a full
  // top row — a U opening downward in the middle-bottom.
  const vertices = [];
  for (let y = 0; y <= 2; y += 1) {
    for (let x = 0; x <= 3; x += 1) vertices.push([x, y, 0]);
  }
  const cell = (x, y) => {
    const a = y * 4 + x;
    return [a, a + 1, a + 5, a + 4];
  };
  const mesh = createMesh(vertices, [
    cell(0, 0), cell(2, 0), cell(0, 1), cell(1, 1), cell(2, 1),
  ]);
  const result = joinFaces(mesh, [0, 1, 2, 3, 4]);
  assert.equal(result.error, undefined);
  assert.equal(result.mesh.faces.length, 1);
  assert.equal(result.ring.length, 8);
  assert.equal(ringArea(result.mesh, result.ring), 5);
});

test('join: T-junction partial edges dissolve', () => {
  // One tall quad on the left, two stacked quads on the right:
  // the tall edge cancels against two short edges.
  const mesh = createMesh(
    [[0, 0, 0], [1, 0, 0], [2, 0, 0], [1, 1, 0],
      [0, 2, 0], [1, 2, 0], [2, 2, 0], [2, 1, 0]],
    [[0, 1, 5, 4], [1, 2, 7, 3], [3, 7, 6, 5]],
  );
  const result = joinFaces(mesh, [0, 1, 2]);
  assert.equal(result.error, undefined);
  assert.equal(result.dissolvedEdges, 3);
  assert.equal(result.ring.length, 4);
  assert.equal(result.mesh.vertices.length, 4);
  assert.equal(ringArea(result.mesh, result.ring), 4);
});

test('join: collinear vertex another face needs is kept', () => {
  const mesh = strip();
  // Unselected triangle hanging off the bottom midpoint (1).
  mesh.vertices.push([1, -1, 0]);
  mesh.faces.push([2, 1, 6]);
  mesh.faceMaterials.push(null);
  const result = joinFaces(mesh, [0, 1]);
  assert.equal(result.error, undefined);
  // Top midpoint removed, bottom midpoint kept for the triangle.
  assert.equal(result.collinearVertices, 1);
  assert.equal(result.ring.length, 5);
  assert.equal(result.mesh.faces.length, 2);
  assert.ok(result.mesh.faces[1].some(
    (vi) => result.mesh.vertices[vi].join() === '1,0,0',
  ));
});

test('join: first selected material wins and is reported', () => {
  const result = joinFaces(strip(['m2', 'm1']), [1, 0]);
  assert.equal(result.error, undefined);
  assert.equal(result.materialId, 'm1');
  assert.equal(result.materialOverride, 'm1');
  assert.equal(result.materialsDiffer, true);
  assert.deepEqual(result.discardedMaterialIds, ['m2']);
  assert.deepEqual(result.mesh.faceMaterials, ['m1']);

  // Null inherits the object default; matching explicit material
  // is not a difference, and the override stays null.
  const inherited = joinFaces(strip([null, 'm1']), [0, 1], {
    defaultMaterialId: 'm1',
  });
  assert.equal(inherited.materialsDiffer, false);
  assert.equal(inherited.materialOverride, null);

  const differing = joinFaces(strip([null, 'm2']), [0, 1], {
    defaultMaterialId: 'm1',
  });
  assert.equal(differing.materialsDiffer, true);
  assert.equal(differing.materialId, 'm1');
  assert.equal(differing.materialOverride, null);
});

test('join: refusals name the reason', () => {
  assert.match(joinFaces(strip(), [0]).error, /at least 2/);
  assert.match(joinFaces(strip(), [0, 9]).error, /no longer exist/);

  // Non-adjacent: two separate quads.
  const separate = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
      [3, 0, 0], [4, 0, 0], [4, 1, 0], [3, 1, 0]],
    [[0, 1, 2, 3], [4, 5, 6, 7]],
  );
  assert.match(joinFaces(separate, [0, 1]).error, /not all adjacent/);

  // Touching at a vertex only is not adjacency.
  const diagonal = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
      [2, 1, 0], [2, 2, 0], [1, 2, 0]],
    [[0, 1, 2, 3], [2, 4, 5, 6]],
  );
  assert.match(joinFaces(diagonal, [0, 1]).error, /not all adjacent/);

  // Adjacent box faces are not coplanar.
  assert.match(
    joinFaces(createBoxMesh(2, 2, 2), [0, 4]).error,
    /not coplanar/,
  );

  // Coplanar but opposite winding.
  const flipped = strip();
  flipped.faces[1] = [...flipped.faces[1]].reverse();
  assert.match(joinFaces(flipped, [0, 1]).error, /opposite ways/);

  // Identical overlapping faces.
  const overlap = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
    [[0, 1, 2, 3], [0, 1, 2, 3]],
  );
  assert.match(joinFaces(overlap, [0, 1]).error, /overlap/);

  // A third, unselected face on the shared edge.
  const finned = strip();
  finned.vertices.push([1, 0, 1]);
  finned.faces.push([1, 4, 6]);
  finned.faceMaterials.push(null);
  assert.match(
    joinFaces(finned, [0, 1]).error,
    /also used by an unselected face/,
  );
});

test('join: ring around a hole refuses', () => {
  // 3x3 grid without the centre cell: outer + inner outlines.
  const vertices = [];
  for (let y = 0; y <= 3; y += 1) {
    for (let x = 0; x <= 3; x += 1) vertices.push([x, y, 0]);
  }
  const faces = [];
  for (let y = 0; y < 3; y += 1) {
    for (let x = 0; x < 3; x += 1) {
      if (x === 1 && y === 1) continue;
      const a = y * 4 + x;
      faces.push([a, a + 1, a + 5, a + 4]);
    }
  }
  const result = joinFaces(
    createMesh(vertices, faces), faces.map((_, i) => i),
  );
  assert.match(result.error, /hole or disjoint/);
});

const storeWithPlane = () => {
  const store = new Store();
  const scene = createScene();
  const plane = addPlane(scene, {
    position: [0, 0, 0], widthSegments: 2, depthSegments: 2,
  });
  store.scene = scene;
  store.setMode('face');
  return { store, plane };
};

test('store: join is one undo step, selection lands on joined face', () => {
  const { store, plane } = storeWithPlane();
  store.selectElements([0, 1, 2, 3].map((index) => ({
    kind: 'face', nodeId: plane, index,
  })));
  const undoDepth = store.undoStack.length;
  const result = store.joinSelectedFaces();
  assert.equal(result.joinedFaces, 4);
  assert.equal(store.undoStack.length, undoDepth + 1);
  assert.equal(store.scene.nodes[plane].mesh.faces.length, 1);
  assert.deepEqual(store.selection.elements, [{
    kind: 'face', nodeId: plane, index: result.joinedFaceIndex,
  }]);
  assert.match(store.status, /Joined 4 faces of .* into one 4-sided face/);
  assert.equal(store.diagnostics.at(-1).action, 'Join faces');
  assert.equal(store.diagnostics.at(-1).outcome, 'success');
  // Parametric segment params are stale after the join.
  assert.equal(store.scene.nodes[plane].primitive, undefined);
  store.undo();
  assert.equal(store.scene.nodes[plane].mesh.faces.length, 4);
  store.redo();
  assert.equal(store.scene.nodes[plane].mesh.faces.length, 1);
});

test('store: instances propagate the join', () => {
  const { store, plane } = storeWithPlane();
  const copy = duplicateLinkedNode(store.scene, plane);
  store.selectElements([0, 1].map((index) => ({
    kind: 'face', nodeId: plane, index,
  })));
  store.joinSelectedFaces();
  assert.equal(store.scene.nodes[plane].mesh.faces.length, 3);
  assert.equal(store.scene.nodes[copy].mesh.faces.length, 3);
  assert.equal(
    store.scene.nodes[copy].mesh, store.scene.nodes[plane].mesh,
  );
});

test('store: refusals add no history and keep the selection', () => {
  const { store, plane } = storeWithPlane();
  const other = addBox(store.scene, { position: [5, 0, 0] });
  const undoDepth = store.undoStack.length;

  // Different objects.
  store.selectElements([
    { kind: 'face', nodeId: plane, index: 0 },
    { kind: 'face', nodeId: other, index: 0 },
  ]);
  assert.equal(store.joinSelectedFaces(), null);
  assert.match(store.status, /different objects/);
  assert.equal(store.selection.elements.length, 2);

  // Single face.
  store.selectElements([{ kind: 'face', nodeId: plane, index: 0 }]);
  assert.equal(store.joinSelectedFaces(), null);
  assert.match(store.status, /at least 2/);

  // Wrong mode.
  store.selectElements([0, 1].map((index) => ({
    kind: 'face', nodeId: plane, index,
  })));
  store.setMode('object');
  assert.equal(store.joinSelectedFaces(), null);
  assert.match(store.status, /works in Face mode/);

  assert.equal(store.undoStack.length, undoDepth);
  assert.equal(store.diagnostics.at(-1).outcome, 'refused');
});

test('menus, tool options and J wiring', () => {
  const { store, plane } = storeWithPlane();
  const entry = (menus, menuId) => menus
    .find((menu) => menu.id === menuId).items
    .find((item) => item.id === 'join-faces');
  let menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit').label, 'Join Faces');
  assert.equal(entry(menus, 'edit').shortcut, 'J');
  assert.equal(entry(menus, 'edit').disabled, true);
  assert.equal(entry(menus, 'model').disabled, true);
  store.selectElements([0, 1].map((index) => ({
    kind: 'face', nodeId: plane, index,
  })));
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit').disabled, false);
  assert.equal(entry(menus, 'model').disabled, false);

  const controller = readFileSync(
    new URL('../src/app/controller.js', import.meta.url), 'utf8',
  );
  assert.match(controller, /case 'j': store\.joinSelectedFaces\(\)/);
  const app = readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url), 'utf8',
  );
  assert.match(app, /'join-faces': \(\) => store\.joinSelectedFaces\(\)/);
  const bar = readFileSync(
    new URL('../src/components/tool-options-bar.js', import.meta.url), 'utf8',
  );
  assert.match(bar, /'join-faces': \(\) => store\.joinSelectedFaces\(\)/);
});
