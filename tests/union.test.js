// Boolean Union (v1.39.0): selected solids become one — internal
// faces removed, intersection edges added — plus self-cleaning a
// joined object whose intersecting shells are still separate
// components, and refusals for open / non-manifold /
// self-intersecting-single-shell sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { unionMeshes, meshFromTriangles } from '../src/model/csg.js';
import {
  createBoxMesh, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import {
  addBox, addPlane, addReference, createScene, deserializeScene,
  duplicateLinkedNode,
  groupNodes, instanceCount, mergeAndWeld, serializeScene, unionObjects,
} from '../src/model/scene-model.js';

const close = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const shifted = (mesh, d) => ({
  vertices: mesh.vertices.map((v) => v.map((c, i) => c + d[i])),
  faces: mesh.faces,
  faceMaterials: mesh.faceMaterials,
});

test('unionMeshes: overlapping cubes, intersection vertices, watertight', () => {
  const result = unionMeshes([
    createBoxMesh(2, 2, 2),
    shifted(createBoxMesh(2, 2, 2), [1, 0, 0]),
  ]);
  assert.ok(close(result.volume, 12));
  const mesh = meshFromTriangles(result.triangles);
  assert.ok(close(signedVolume(mesh), 12));
  assert.ok(isWatertight(mesh));
  // Intersection curve of the second cube's left face (x=0) with
  // the first cube's top (y=1) leaves real vertices behind.
  assert.ok(mesh.vertices.some(
    (v) => close(v[0], 0) && close(v[1], 1) && close(v[2], 1),
  ));
});

test('overlapping cubes union into the first object', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'Keep', position: [0, 0, 0] });
  const b = addBox(scene, { name: 'Gone', position: [1, 0, 0] });
  scene.nodes[a].rotationDeg = [0, 0, 0];
  const result = unionObjects(scene, [a, b]);
  assert.equal(result.outcome, 'unioned');
  assert.equal(result.changed, true);
  assert.equal(result.id, a);
  assert.deepEqual(result.removedIds, [b]);
  assert.ok(close(result.volumeBefore, 16));
  assert.ok(close(result.volumeAfter, 12));
  assert.equal(scene.nodes[b], undefined);
  assert.deepEqual(scene.roots, [a]);
  assert.equal(scene.nodes[a].name, 'Keep');
  assert.ok(close(signedVolume(scene.nodes[a].mesh), 12));
  assert.ok(isWatertight(scene.nodes[a].mesh));
});

test('three objects union sequentially', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [1, 0, 0] });
  const c = addBox(scene, { position: [0, 1, 0] });
  const result = unionObjects(scene, [a, b, c]);
  assert.equal(result.unionObjects, 3);
  assert.equal(result.shells, 3);
  assert.ok(close(result.volumeBefore, 24));
  assert.ok(close(result.volumeAfter, 16));
  assert.ok(isWatertight(scene.nodes[a].mesh));
  assert.deepEqual(Object.keys(scene.nodes), [a]);
});

test('contained solid disappears into the outer surface', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0], size: [4, 4, 4] });
  const b = addBox(scene, { position: [0, 0, 0] });
  const result = unionObjects(scene, [a, b]);
  assert.ok(close(result.volumeAfter, 64));
  assert.ok(close(signedVolume(scene.nodes[a].mesh), 64));
  assert.ok(isWatertight(scene.nodes[a].mesh));
});

test('disjoint solids become two shells of one mesh', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [5, 0, 0] });
  const result = unionObjects(scene, [a, b]);
  assert.ok(close(result.volumeBefore, 16));
  assert.ok(close(result.volumeAfter, 16));
  const { mesh } = scene.nodes[a];
  assert.equal(mesh.vertices.length, 16);
  assert.equal(mesh.faces.length, 24); // triangulated, unsplit shells
  assert.ok(isWatertight(mesh));
});

test('face-to-face solids lose their internal faces', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 1] });
  const b = addBox(scene, { position: [0, 0, -1] });
  const result = unionObjects(scene, [a, b]);
  assert.ok(close(result.volumeAfter, 16));
  const { mesh } = scene.nodes[a];
  assert.ok(isWatertight(mesh));
  // No surviving face lies in the shared z=0 plane.
  assert.ok(mesh.faces.every(
    (face) => !face.every((vi) => close(mesh.vertices[vi][2], 0)),
  ));
});

test('joined intersecting object self-cleans (separate shells)', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [1, 0, 0] });
  const c = addBox(scene, { position: [0, 1, 0] });
  mergeAndWeld(scene, [a, b, c]);
  assert.deepEqual(Object.keys(scene.nodes), [a]);
  // Joined but not unioned: internal faces still there, signed
  // volume counts the overlaps twice.
  assert.ok(close(signedVolume(scene.nodes[a].mesh), 24));

  const result = unionObjects(scene, [a]);
  assert.equal(result.outcome, 'unioned');
  assert.equal(result.unionObjects, 1);
  assert.equal(result.shells, 3);
  assert.deepEqual(result.removedIds, []);
  assert.ok(close(result.volumeBefore, 24));
  assert.ok(close(result.volumeAfter, 16));
  assert.ok(close(signedVolume(scene.nodes[a].mesh), 16));
  assert.ok(isWatertight(scene.nodes[a].mesh));
});

test('single clean solid and disjoint shells are no-ops', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const before = JSON.stringify(serializeScene(scene));
  const single = unionObjects(scene, [a]);
  assert.equal(single.changed, false);
  assert.equal(single.outcome, 'info');
  assert.match(single.reason, /already one solid/);
  assert.equal(JSON.stringify(serializeScene(scene)), before);

  const b = addBox(scene, { position: [5, 0, 0] });
  mergeAndWeld(scene, [a, b]);
  const shells = unionObjects(scene, [a]);
  assert.equal(shells.changed, false);
  assert.match(shells.reason, /separate shells that don't intersect/);
});

test('open mesh refused with reason, scene untouched', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const plane = addPlane(scene, { position: [0, 2, 0] });
  const before = JSON.stringify(serializeScene(scene));
  const result = unionObjects(scene, [a, plane]);
  assert.equal(result.changed, false);
  assert.equal(result.outcome, 'refused');
  assert.match(result.reason, /Plane 1 is open/);
  assert.match(result.reason, /closed solids/);
  assert.equal(JSON.stringify(serializeScene(scene)), before);
});

test('non-manifold mesh refused with reason, scene untouched', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [1, 0, 0] });
  // Duplicate front face: its edges are now shared by 3 faces.
  scene.nodes[b].mesh.faces.push([...scene.nodes[b].mesh.faces[0]]);
  scene.nodes[b].mesh.faceMaterials.push(null);
  const before = JSON.stringify(serializeScene(scene));
  const result = unionObjects(scene, [a, b]);
  assert.equal(result.changed, false);
  assert.match(result.reason, /non-manifold \(an edge shared by 3 faces\)/);
  assert.equal(JSON.stringify(serializeScene(scene)), before);
});

test('self-intersecting single shell refused, explains the split', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  // Pull a corner through the opposite face: one shell, crossing
  // itself, still topologically watertight.
  scene.nodes[a].mesh.vertices[6] = [0, 0, -2];
  const before = JSON.stringify(serializeScene(scene));
  const result = unionObjects(scene, [a]);
  assert.equal(result.changed, false);
  assert.match(result.reason, /self-intersects within a single shell/);
  assert.match(result.reason, /select the original objects/);
  assert.equal(JSON.stringify(serializeScene(scene)), before);
});

test('edge-touching solids fail cleanly, scene untouched', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [2, 2, 0] }); // share one edge
  const before = JSON.stringify(serializeScene(scene));
  const result = unionObjects(scene, [a, b]);
  assert.equal(result.changed, false);
  assert.equal(result.outcome, 'failed');
  assert.match(result.reason, /scene untouched/);
  assert.equal(JSON.stringify(serializeScene(scene)), before);
});

test('materials: defaults pinned, overrides kept, keep inherits', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [1, 0, 0] });
  const materialA = scene.nodes[a].materialId;
  const materialB = scene.nodes[b].materialId;
  assert.notEqual(materialA, materialB);
  for (const id of ['m-override-a', 'm-override-b']) {
    scene.materials[id] = {
      id, name: id, color: '#123456',
      roughness: 0.5, metalness: 0, opacity: 1, emissive: '#000000',
    };
  }
  scene.nodes[a].mesh.faceMaterials[1] = 'm-override-a'; // back (-z)
  scene.nodes[b].mesh.faceMaterials[2] = 'm-override-b'; // right (+x)
  unionObjects(scene, [a, b]);
  const { mesh } = scene.nodes[a];
  assert.equal(scene.nodes[a].materialId, materialA);
  assert.equal(mesh.faceMaterials.length, mesh.faces.length);
  assert.ok(mesh.faceMaterials.includes(null),
    'kept object faces still inherit its default');
  assert.ok(mesh.faceMaterials.includes('m-override-a'));
  assert.ok(mesh.faceMaterials.includes('m-override-b'));
  assert.ok(mesh.faceMaterials.includes(materialB),
    'absorbed object inheriting faces pin its default');
});

test('groups expand, emptied group removed, reference skipped', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [1, 0, 0] });
  const c = addBox(scene, { position: [0, 1, 0] });
  const group = groupNodes(scene, [b, c]);
  const ref = addReference(scene, { aspect: 1, width: 2 });
  const result = unionObjects(scene, [a, group, ref]);
  assert.equal(result.unionObjects, 3);
  assert.deepEqual(result.skippedIds, [ref]);
  assert.deepEqual(result.removedGroupIds, [group]);
  assert.equal(scene.nodes[group], undefined);
  assert.ok(scene.nodes[ref], 'reference plane untouched');
  assert.ok(close(result.volumeAfter, 16));
});

test('kept object keeps parent, transform; ghost objects union', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'Keep', position: [0, 0, 0] });
  const b = addBox(scene, { position: [1, 0, 0] });
  const ref = addReference(scene, { aspect: 1, width: 2 });
  const group = groupNodes(scene, [a, ref]);
  scene.nodes[a].rotationDeg = [0, 30, 0];
  scene.nodes[b].visibility = 'ghost';
  scene.nodes[b].visible = false;
  const result = unionObjects(scene, [a, b]);
  assert.equal(result.outcome, 'unioned');
  assert.deepEqual(scene.nodes[group].children, [a, ref]);
  assert.deepEqual(scene.nodes[a].rotationDeg, [0, 30, 0]);
  assert.ok(close(
    Math.abs(signedVolume(scene.nodes[a].mesh)), result.volumeAfter, 1e-5,
  ));
  assert.ok(result.volumeAfter < 16, 'overlap resolved, not just joined');
  assert.ok(isWatertight(scene.nodes[a].mesh));
});

test('instances: kept object made single user, sibling untouched', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'Box', position: [0, 0, 0] });
  const instance = duplicateLinkedNode(scene, a, [6, 0, 0]);
  const b = addBox(scene, { position: [1, 0, 0] });
  assert.equal(instanceCount(scene, a), 2);
  const result = unionObjects(scene, [a, b]);
  assert.deepEqual(result.madeSingleUser, ['Box']);
  assert.equal(instanceCount(scene, a), 1);
  assert.equal(scene.nodes[instance].mesh.faces.length, 6,
    'sibling keeps the original cube');
  assert.ok(close(signedVolume(scene.nodes[a].mesh), 12));
});

test('masks retarget to the union; non-unanimous assignment clears', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 0, 0] });
  const b = addBox(scene, { position: [1, 0, 0] });
  const mask = addBox(scene, { position: [6, 0, 0] });
  const target = addBox(scene, { position: [9, 0, 0] });
  scene.nodes[mask].maskFor = b; // external mask on absorbed object
  scene.nodes[a].maskFor = target; // only one of the pair masks
  const result = unionObjects(scene, [a, b]);
  assert.deepEqual(result.retargetedMaskIds, [mask]);
  assert.equal(scene.nodes[mask].maskFor, a);
  assert.deepEqual(result.clearedMaskIds, [a]);
  assert.equal(scene.nodes[a].maskFor, null);
});

test('store: union is one undo step, status + diagnostics + selection', () => {
  const store = new Store();
  const a = addBox(store.scene, { name: 'Keep', position: [0, 0, 0] });
  const b = addBox(store.scene, { name: 'Gone', position: [1, 0, 0] });
  store.selectNodes([a, b]);
  const undoDepth = store.undoStack.length;
  const result = store.unionSelected();
  assert.equal(result.outcome, 'unioned');
  assert.equal(store.undoStack.length, undoDepth + 1, 'one undo step');
  assert.deepEqual(store.selection.nodes, [a]);
  assert.match(store.status, /Unioned 2 objects into Keep/);
  assert.match(store.status, /volume 16 m³ → 12 m³/);
  const diagnostic = store.diagnostics.at(-1);
  assert.equal(diagnostic.action, 'Boolean Union');
  assert.equal(diagnostic.outcome, 'success');
  assert.match(diagnostic.details, /volume 16 m³ -> 12 m³/);
  store.undo();
  assert.ok(store.scene.nodes[b], 'undo restores absorbed object');
  store.redo();
  assert.equal(store.scene.nodes[b], undefined, 'redo re-unions');
});

test('store: refusal and no-op add no history', () => {
  const store = new Store();
  const [box] = store.scene.roots;
  store.selectNodes([box]);
  const undoDepth = store.undoStack.length;
  const noop = store.unionSelected();
  assert.equal(noop.changed, false);
  assert.match(store.status, /already one solid/);
  assert.equal(store.undoStack.length, undoDepth);

  const plane = addPlane(store.scene, { position: [0, 3, 0] });
  store.selectNodes([box, plane]);
  const refused = store.unionSelected();
  assert.equal(refused.outcome, 'refused');
  assert.match(store.status, /is open/);
  assert.equal(store.undoStack.length, undoDepth);
  assert.equal(store.diagnostics.at(-1).outcome, 'refused');

  store.setMode('face');
  assert.equal(store.unionSelected(), null);
  assert.match(store.status, /works in Object mode/);
});

test('menus + inspector wiring', () => {
  const store = new Store();
  const entry = (menus, menuId, itemId) => menus
    .find((menu) => menu.id === menuId).items
    .find((item) => item.id === itemId);
  let menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit', 'union').disabled, true);
  assert.equal(entry(menus, 'model', 'boolean-union').disabled, true);
  const [first, second] = store.scene.roots;
  store.selectNodes([first, second]);
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'edit', 'union').label, 'Boolean Union');
  assert.equal(entry(menus, 'edit', 'union').disabled, false);
  assert.equal(entry(menus, 'model', 'boolean-union').disabled, false);

  const inspector = readFileSync(
    new URL('../src/components/inspector-panel.js', import.meta.url), 'utf8',
  );
  assert.match(inspector, /data-boolean-union/);
  assert.match(inspector, /store\.unionSelected\(\)/);
  const app = readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url), 'utf8',
  );
  assert.match(app, /'boolean-union': \(\) => store\.unionSelected\(\)/);
});

test('Group 3 flush boxes union (near-coplanar regression)', () => {
  // Sampson's scene: five boxes modelled flush around a centre,
  // touching faces ~0.8mm off exact coplanar. Union used to
  // crash (degenerate split piece, null plane) and, with that
  // fixed, hang in BSP sliver splitting. Cross-mesh coordinate
  // snapping makes the intended-coincident planes exact.
  const data = JSON.parse(readFileSync(
    new URL('./fixtures/union-group3.json', import.meta.url), 'utf8',
  ));
  const scene = deserializeScene(data);
  const result = unionObjects(scene, ['n74']);
  assert.equal(result.outcome, 'unioned');
  assert.equal(result.changed, true);
  assert.equal(result.unionObjects, 5);
  assert.equal(result.removedIds.length, 4);
  assert.ok(close(result.volumeBefore, 12.404, 1e-3));
  assert.ok(close(result.volumeAfter, 12.404, 1e-3));
  const keep = scene.nodes[result.id];
  assert.ok(keep);
  assert.ok(isWatertight(keep.mesh));
  assert.ok(close(Math.abs(signedVolume(keep.mesh)), 12.404, 1e-3));
});

test('unionMeshes: boxes offset by a fraction of a millimetre', () => {
  const result = unionMeshes([
    createBoxMesh(2, 2, 2),
    shifted(createBoxMesh(2, 2, 2), [1, 0.0008, 0]),
  ]);
  assert.ok(close(result.volume, 12, 1e-3));
  const mesh = meshFromTriangles(result.triangles);
  assert.ok(isWatertight(mesh));
});
