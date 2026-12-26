// Cleanup (v1.40.0): shape-preserving topology cleanup —
// collinear degree-2 and interior planar vertices dissolved,
// coplanar same-material seams dissolved, duplicate/unused
// vertices removed — plus Vertex-mode Delete dissolving safe
// vertices and refusing real corners.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import {
  createBoxMesh, createCircleMesh, createMesh, createPlaneMesh,
  isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import { cleanupMesh, dissolveVertices } from '../src/model/operations.js';
import {
  addBox, addPlane, cleanupObjects, createScene, deserializeScene,
  duplicateLinkedNode, groupNodes, instanceCount,
} from '../src/model/scene-model.js';

const close = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const fixtureScene = () => deserializeScene(JSON.parse(readFileSync(
  new URL('./fixtures/cleanup-box5.json', import.meta.url), 'utf8',
)));

// Box with a midpoint vertex spliced into edge 6-7 (front/top),
// as split/cleave/bake residue leaves behind.
const boxWithMidpoint = () => {
  const mesh = createBoxMesh(2, 2, 2);
  mesh.vertices.push([0, 1, 1]);
  mesh.faces[0] = [4, 5, 6, 8, 7]; // front
  mesh.faces[4] = [7, 8, 6, 2, 3]; // top
  return mesh;
};

test('fixture Box 5: 40v/18f cleans to 20v/12f, watertight, volume held', () => {
  const scene = fixtureScene();
  const node = scene.nodes.n54;
  assert.equal(node.mesh.vertices.length, 40);
  assert.equal(node.mesh.faces.length, 18);
  const volumeBefore = signedVolume(node.mesh);
  const result = cleanupMesh(node.mesh, {
    defaultMaterialId: node.materialId,
  });
  assert.equal(result.changed, true);
  assert.equal(result.reason, null);
  // 18 exactly-collinear midpoints plus 2 sub-micron-off-line
  // vertices that become collinear once seams dissolve.
  assert.equal(result.mesh.vertices.length, 20);
  assert.equal(result.mesh.faces.length, 12);
  assert.equal(result.removedVertices, 20);
  assert.equal(result.collinearVertices, 20);
  assert.equal(result.dissolvedSeams, 6);
  assert.equal(result.removedFaces, 6);
  assert.ok(isWatertight(result.mesh));
  assert.ok(close(signedVolume(result.mesh), volumeBefore, 1e-6));
  // Input untouched (pure operation).
  assert.equal(node.mesh.vertices.length, 40);
});

test('clean box is a no-op; invalid mesh refuses with a reason', () => {
  const box = createBoxMesh(2, 2, 2);
  const result = cleanupMesh(box);
  assert.equal(result.changed, false);
  assert.equal(result.reason, null);
  assert.equal(result.removedVertices, 0);
  assert.deepEqual(result.mesh.faces, box.faces);

  const invalid = cleanupMesh({
    vertices: [[0, 0, 0]],
    faces: [[0, 1, 2]],
    faceMaterials: [null],
  });
  assert.equal(invalid.changed, false);
  assert.match(invalid.reason, /invalid/);
});

test('collinear midpoint on a solid edge dissolves, solid stays closed', () => {
  const result = cleanupMesh(boxWithMidpoint());
  assert.equal(result.changed, true);
  assert.equal(result.collinearVertices, 1);
  assert.equal(result.mesh.vertices.length, 8);
  assert.equal(result.mesh.faces.length, 6);
  assert.ok(isWatertight(result.mesh));
  assert.ok(close(signedVolume(result.mesh), 8));
});

test('coplanar seam dissolves only when effective materials match', () => {
  const square = (faceMaterials) => createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
    [[0, 1, 2], [0, 2, 3]],
    faceMaterials,
  );
  const same = cleanupMesh(square([null, null]));
  assert.equal(same.dissolvedSeams, 1);
  assert.deepEqual(same.mesh.faces, [[0, 1, 2, 3]]);

  const different = cleanupMesh(square(['m1', 'm2']));
  assert.equal(different.changed, false);
  assert.equal(different.mesh.faces.length, 2);

  // Null inherits the object default: matching explicit material
  // dissolves, unknown default does not guess.
  const inherited = cleanupMesh(square([null, 'm1']), {
    defaultMaterialId: 'm1',
  });
  assert.equal(inherited.dissolvedSeams, 1);
  const unknown = cleanupMesh(square([null, 'm1']));
  assert.equal(unknown.changed, false);
});

test('duplicate and unused vertices are removed', () => {
  const mesh = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
      [1, 1, 0], [9, 9, 9]], // duplicate of 2, plus unused
    [[0, 1, 2], [0, 4, 3]],
  );
  const result = cleanupMesh(mesh);
  assert.equal(result.changed, true);
  assert.equal(result.duplicateVertices, 1);
  assert.equal(result.unusedVertices, 1);
  assert.equal(result.mesh.vertices.length, 4);
  assert.deepEqual(result.mesh.faces, [[0, 1, 2, 3]]);
});

test('face-to-face shells never half-weld into non-manifold edges', () => {
  const a = createBoxMesh(2, 2, 2);
  const b = createBoxMesh(2, 2, 2);
  const combined = createMesh(
    [...a.vertices, ...b.vertices.map((v) => [v[0], v[1], v[2] + 2])],
    [...a.faces, ...b.faces.map((face) => face.map((vi) => vi + 8))],
  );
  assert.ok(isWatertight(combined));
  const result = cleanupMesh(combined);
  // Merging the coincident face corners would duplicate the
  // internal faces; the component refuses as a unit.
  assert.equal(result.changed, false);
  assert.equal(result.mesh.vertices.length, 16);
  assert.ok(isWatertight(result.mesh));
});

test('planar grid and fan collapse to one face, area preserved', () => {
  const plane = cleanupMesh(createPlaneMesh(2, 2, 4, 4));
  assert.equal(plane.mesh.vertices.length, 4);
  assert.equal(plane.mesh.faces.length, 1);
  assert.equal(plane.removedVertices, 21);

  const circle = cleanupMesh(createCircleMesh(1, 8));
  assert.equal(circle.planarVertices, 1); // fan centre
  assert.equal(circle.mesh.vertices.length, 8);
  assert.equal(circle.mesh.faces.length, 1);
});

test('dissolveVertices: safe vertices go, corners refuse', () => {
  const midpoint = dissolveVertices(boxWithMidpoint(), [8]);
  assert.deepEqual(
    { dissolved: midpoint.dissolved, refused: midpoint.refused },
    { dissolved: 1, refused: 0 },
  );
  assert.equal(midpoint.mesh.vertices.length, 8);
  assert.ok(isWatertight(midpoint.mesh));

  const corner = dissolveVertices(createBoxMesh(2, 2, 2), [0]);
  assert.deepEqual(
    { dissolved: corner.dissolved, refused: corner.refused },
    { dissolved: 0, refused: 1 },
  );
  assert.equal(corner.mesh.vertices.length, 8);
  assert.equal(corner.mesh.faces.length, 6);

  // Grid centre: interior planar vertex merges its four quads.
  const grid = dissolveVertices(createPlaneMesh(2, 2, 2, 2), [4]);
  assert.equal(grid.dissolved, 1);
  assert.equal(grid.mesh.faces.length, 1);
  assert.equal(grid.mesh.vertices.length, 8);

  // T-junction: seam above the vertex dissolves first, then the
  // vertex is collinear on the bottom edge.
  const tee = createMesh(
    [[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [0, 1, 0]],
    [[0, 1, 4, 5], [1, 2, 3, 4]],
  );
  const dissolvedTee = dissolveVertices(tee, [1]);
  assert.equal(dissolvedTee.dissolved, 1);
  // Only the selected vertex goes; the top midpoint stays in the
  // merged ring (Cleanup would take it too).
  assert.equal(dissolvedTee.mesh.vertices.length, 5);
  assert.equal(dissolvedTee.mesh.faces.length, 1);
  assert.equal(dissolvedTee.mesh.faces[0].length, 5);
});

test('scene cleanup: instances clean once and propagate', () => {
  const scene = fixtureScene();
  const copy = duplicateLinkedNode(scene, 'n54');
  assert.equal(instanceCount(scene, 'n54'), 2);
  const result = cleanupObjects(scene, ['n54']);
  assert.equal(result.outcome, 'cleaned');
  assert.equal(result.cleanedMeshes, 1);
  assert.equal(result.removedVertices, 20); // not multiplied
  assert.equal(scene.nodes.n54.mesh.vertices.length, 20);
  assert.equal(scene.nodes[copy].mesh.vertices.length, 20);
  assert.equal(scene.nodes[copy].mesh, scene.nodes.n54.mesh);
});

test('scene cleanup: groups expand, parametric grids skip', () => {
  const scene = fixtureScene();
  const plane = addPlane(scene, {
    position: [0, 3, 0], widthSegments: 4, depthSegments: 4,
  });
  const group = groupNodes(scene, ['n54', plane]);
  const result = cleanupObjects(scene, [group]);
  assert.equal(result.outcome, 'cleaned');
  assert.deepEqual(result.changedObjectIds, ['n54']);
  assert.deepEqual(result.skippedParametricNames, [scene.nodes[plane].name]);
  assert.equal(scene.nodes[plane].mesh.vertices.length, 25);
  assert.equal(scene.nodes[plane].mesh.faces.length, 16);
});

test('store: cleanup is one undo step, status counts + diagnostics', () => {
  const store = new Store();
  store.scene = fixtureScene();
  store.selectNodes(['n54']);
  const undoDepth = store.undoStack.length;
  const result = store.cleanupSelected();
  assert.equal(result.outcome, 'cleaned');
  assert.equal(store.undoStack.length, undoDepth + 1);
  assert.match(store.status, /Cleaned Box 5: removed 20 vertices/);
  assert.match(store.status, /dissolved 6 coplanar seams/);
  const diagnostic = store.diagnostics.at(-1);
  assert.equal(diagnostic.action, 'Cleanup');
  assert.equal(diagnostic.outcome, 'success');
  assert.match(diagnostic.details, /20 collinear/);
  store.undo();
  assert.equal(store.scene.nodes.n54.mesh.vertices.length, 40);
  store.redo();
  assert.equal(store.scene.nodes.n54.mesh.vertices.length, 20);
});

test('store: no-op, parametric skip and mode refusal add no history', () => {
  const store = new Store();
  const [box] = store.scene.roots;
  store.selectNodes([box]);
  const undoDepth = store.undoStack.length;
  const noop = store.cleanupSelected();
  assert.equal(noop.changed, false);
  assert.match(store.status, /Nothing to clean/);
  assert.equal(store.undoStack.length, undoDepth);

  const plane = addPlane(store.scene, {
    position: [0, 3, 0], widthSegments: 4, depthSegments: 4,
  });
  store.selectNodes([plane]);
  const skipped = store.cleanupSelected();
  assert.equal(skipped.changed, false);
  assert.match(store.status, /Parametric Plane\/Circle grids are skipped/);
  assert.equal(store.scene.nodes[plane].mesh.vertices.length, 25);
  assert.equal(store.undoStack.length, undoDepth);

  store.setMode('vertex');
  assert.equal(store.cleanupSelected(), null);
  assert.match(store.status, /works in Object mode/);
  assert.equal(store.undoStack.length, undoDepth);
});

test('store: Vertex-mode Delete dissolves a midpoint, undo restores', () => {
  const store = new Store();
  const scene = createScene();
  const box = addBox(scene, { position: [0, 0, 0] });
  scene.nodes[box].mesh = boxWithMidpoint();
  store.scene = scene;
  store.setMode('vertex');
  store.selectElements([{ kind: 'vertex', nodeId: box, index: 8 }]);
  const result = store.deleteSelected();
  assert.deepEqual(result, { done: 1, refused: 0 });
  assert.equal(store.scene.nodes[box].mesh.vertices.length, 8);
  assert.deepEqual(store.selection.nodes, [box]);
  assert.equal(store.selection.elements.length, 0);
  assert.match(store.status, /Dissolved 1 vertex/);
  assert.equal(store.diagnostics.at(-1).action, 'Dissolve vertex');
  store.undo();
  assert.equal(store.scene.nodes[box].mesh.vertices.length, 9);
});

test('menus + inspector wiring', () => {
  const store = new Store();
  const entry = (menus, menuId, itemId) => menus
    .find((menu) => menu.id === menuId).items
    .find((item) => item.id === itemId);
  let menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit', 'cleanup').disabled, true);
  assert.equal(entry(menus, 'model', 'model-cleanup').disabled, true);
  const [first] = store.scene.roots;
  store.selectNodes([first]);
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit', 'cleanup').label, 'Cleanup');
  assert.equal(entry(menus, 'edit', 'cleanup').disabled, false);
  assert.equal(entry(menus, 'model', 'model-cleanup').disabled, false);
  store.setMode('vertex');
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit', 'delete').label,
    'Dissolve Vertex/Vertices');
  assert.equal(entry(menus, 'edit', 'cleanup').disabled, true);

  const inspector = readFileSync(
    new URL('../src/components/inspector-panel.js', import.meta.url), 'utf8',
  );
  assert.match(inspector, /data-cleanup/);
  assert.match(inspector, /store\.cleanupSelected\(\)/);
  const app = readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url), 'utf8',
  );
  assert.match(app, /cleanup: \(\) => store\.cleanupSelected\(\)/);
  assert.match(app, /'model-cleanup': \(\) => store\.cleanupSelected\(\)/);
});
