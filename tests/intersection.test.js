// Intersection volumes (anti-mask, v1.62.0): boolean intersection
// CSG, scene-model assignment/bake rules, store wiring.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import { booleanMeshes, intersectMeshes } from '../src/model/csg.js';
import {
  createBoxMesh, createSphereMesh, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import {
  addBox, addSphere, bakeAllIntersections, bakeIntersection,
  cleaveObjects, createScene, deleteNode, deserializeScene,
  duplicateNode, groupNodes, intersectionsApplyingTo, isIntersection,
  mergeAndWeld, serializeScene, ungroupNode,
} from '../src/model/scene-model.js';
import { collectWalkTriangles } from '../src/model/walkthrough.js';

const shift = (mesh, dx, dy = 0, dz = 0) => ({
  vertices: mesh.vertices.map(([x, y, z]) => [x + dx, y + dy, z + dz]),
  faces: mesh.faces,
});
const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const source = (rel) => readFileSync(
  fileURLToPath(new URL(rel, import.meta.url)), 'utf8',
);

test('intersect: half-overlapping boxes keep exact half volume', () => {
  const cube = createBoxMesh(2, 2, 2);
  const result = intersectMeshes(cube, [shift(createBoxMesh(2, 2, 2), 1)]);
  assert.ok(close(result.volume, 4), `volume ${result.volume}`);
  assert.ok(result.triangles.some((t) => t.faceIndex === -1),
    'cap surface from the Intersection volume');
  assert.ok(result.triangles.some((t) => t.faceIndex >= 0),
    'target surface inside remains');
  // Target edges inside the volume survive, clipped at its wall.
  assert.ok(result.edges.length > 0);
  for (const [a, b] of result.edges) {
    assert.ok(a[0] >= -1e-9 && b[0] >= -1e-9,
      `edge ${a}->${b} stays inside x>=0`);
  }
});

test('intersect: disjoint is empty, containing keeps everything', () => {
  const cube = createBoxMesh(2, 2, 2);
  const disjoint = intersectMeshes(cube, [shift(createBoxMesh(2, 2, 2), 5)]);
  assert.equal(disjoint.triangles.length, 0);
  assert.ok(close(disjoint.volume, 0));
  const contained = intersectMeshes(cube, [createBoxMesh(6, 6, 6)]);
  assert.ok(close(contained.volume, 8, 1e-9));
  assert.equal(contained.edges.length, 12);
});

test('intersect: sphere volume inside cube; multiple volumes narrow', () => {
  const cube = createBoxMesh(4, 4, 4);
  const ball = intersectMeshes(cube, [createSphereMesh(1)]);
  assert.ok(close(ball.volume, signedVolume(createSphereMesh(1)), 0.05),
    `volume ${ball.volume}`);
  const left = shift(createBoxMesh(2, 4, 4), -1);
  const right = shift(createBoxMesh(2, 4, 4), 1);
  // x in [-2,0] ∩ x in [0,2] is a plane: no volume.
  assert.ok(close(intersectMeshes(cube, [left, right]).volume, 0, 1e-6));
  assert.ok(close(intersectMeshes(cube, [left]).volume, 32, 1e-6));
});

test('boolean: (target ∩ Intersection) − mask composes', () => {
  const cube = createBoxMesh(2, 2, 2);
  const result = booleanMeshes(cube, {
    intersections: [shift(createBoxMesh(2, 2, 2), 1)], // x in [0,1]
    masks: [shift(createBoxMesh(1, 2, 2), 0.75)], // removes x in [0.25,1]
  });
  assert.ok(close(result.volume, 1, 1e-6), `volume ${result.volume}`);
});

test('assignment: applying, group target, serialize round-trip', () => {
  const scene = createScene();
  const left = addBox(scene, { name: 'Left', position: [-1, 1, 0] });
  const right = addBox(scene, { name: 'Right', position: [1, 1, 0] });
  const group = groupNodes(scene, [left, right]);
  const volume = addBox(scene, { name: 'Keep', position: [0, 1, 0] });
  scene.nodes[volume].intersectFor = group;
  assert.ok(isIntersection(scene, volume));
  assert.deepEqual(intersectionsApplyingTo(scene, left), [volume]);
  assert.deepEqual(intersectionsApplyingTo(scene, right), [volume]);
  assert.deepEqual(intersectionsApplyingTo(scene, volume), [],
    'never applies to itself');

  const restored = deserializeScene(serializeScene(scene));
  assert.equal(restored.nodes[volume].intersectFor, group);
  assert.ok(isIntersection(restored, volume));

  // Deleting / ungrouping the target clears the assignment.
  ungroupNode(scene, group);
  assert.equal(scene.nodes[volume].intersectFor, null);
  scene.nodes[volume].intersectFor = left;
  deleteNode(scene, left);
  assert.equal(scene.nodes[volume].intersectFor, null);
});

test('duplicate: copied Intersection retargets to copied target', () => {
  const scene = createScene();
  const target = addBox(scene, { name: 'Target', position: [0, 1, 0] });
  const volume = addBox(scene, { name: 'Keep', position: [0, 1, 0] });
  scene.nodes[volume].intersectFor = target;
  const group = groupNodes(scene, [target, volume]);
  const copyGroup = duplicateNode(scene, group);
  const copies = Object.values(scene.nodes)
    .filter((n) => n.kind === 'object' && n.intersectFor);
  assert.equal(copies.length, 2);
  const copyVolume = copies.find((n) => n.id !== volume);
  assert.notEqual(copyVolume.intersectFor, target,
    'copy modifies the copied target, not the original');
  assert.ok(scene.nodes[copyGroup]);
});

test('bake: half kept permanently, volume removed, watertight', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const keep = addBox(scene, { name: 'Keep', position: [1, 1, 0] });
  scene.nodes[keep].intersectFor = cube;
  const result = bakeIntersection(scene, keep);
  assert.equal(result.outcome, 'baked');
  assert.deepEqual(result.bakedIds, [cube]);
  assert.equal(scene.nodes[keep], undefined);
  assert.ok(close(signedVolume(scene.nodes[cube].mesh), 4, 1e-6));
  assert.ok(isWatertight(scene.nodes[cube].mesh));
});

test('bake: contained target untouched; missed target removed', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const meshBefore = JSON.stringify(scene.nodes[cube].mesh);
  const big = addBox(scene, {
    name: 'Big', position: [0, 1, 0], size: [6, 6, 6],
  });
  scene.nodes[big].intersectFor = cube;
  const contained = bakeIntersection(scene, big);
  assert.equal(contained.outcome, 'contained');
  assert.equal(JSON.stringify(scene.nodes[cube].mesh), meshBefore,
    'no needless triangulation');
  assert.equal(scene.nodes[big], undefined);

  const far = addBox(scene, { name: 'Far', position: [10, 1, 0] });
  scene.nodes[far].intersectFor = cube;
  const empty = bakeIntersection(scene, far);
  assert.equal(empty.outcome, 'empty');
  assert.equal(scene.nodes[cube], undefined, 'nothing inside: target gone');
  assert.equal(scene.nodes[far], undefined);
});

test('bakeAllIntersections: every direct volume at once, group target', () => {
  const scene = createScene();
  const left = addBox(scene, { name: 'Left', position: [-1, 1, 0] });
  const right = addBox(scene, { name: 'Right', position: [1, 1, 0] });
  const group = groupNodes(scene, [left, right]);
  const slab = addBox(scene, {
    name: 'Slab', position: [0, 1, 0], size: [2, 2, 2],
  });
  scene.nodes[slab].intersectFor = group;
  const result = bakeAllIntersections(scene, group);
  assert.equal(result.outcome, 'baked');
  for (const id of [left, right]) {
    assert.ok(close(signedVolume(scene.nodes[id].mesh), 4, 1e-6),
      `${scene.nodes[id].name} halved`);
  }
  assert.equal(bakeAllIntersections(scene, group), null, 'none left');
});

test('store: set/clear, mask mutual exclusion, bake + undo', () => {
  const store = new Store();
  const [target, volume] = Object.keys(store.scene.nodes);
  store.setMaskFor(volume, target);
  assert.equal(store.scene.nodes[volume].maskFor, target);
  store.setIntersectFor(volume, target);
  assert.equal(store.scene.nodes[volume].maskFor, null,
    'setting Intersection clears mask');
  assert.equal(store.scene.nodes[volume].intersectFor, target);
  store.setMaskFor(volume, target);
  assert.equal(store.scene.nodes[volume].intersectFor, null,
    'setting mask clears Intersection');
  store.setIntersectFor(volume, target);
  const result = store.bakeIntersection(volume);
  assert.ok(result);
  assert.equal(store.scene.nodes[volume], undefined);
  store.undo();
  assert.ok(store.scene.nodes[volume], 'undo restores the volume');
  assert.equal(store.scene.nodes[volume].intersectFor, target);
});

test('cleave clears Intersection assignment (either side)', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const keep = addBox(scene, { name: 'Keep', position: [0, 1, 0] });
  scene.nodes[keep].intersectFor = cube;
  const result = cleaveObjects(scene, [keep], {
    normal: [1, 0, 0], w: 0,
  });
  assert.ok(result);
  assert.deepEqual(result.clearedIntersectionIds, [keep]);
  for (const node of Object.values(scene.nodes)) {
    assert.ok(!node.intersectFor, 'no half keeps the assignment');
  }
});

test('merge: unanimous Intersection survives, external retargets', () => {
  const scene = createScene();
  const target = addBox(scene, { name: 'Target', position: [0, 1, 0] });
  const a = addBox(scene, { name: 'A', position: [-1, 1, 0] });
  const b = addBox(scene, { name: 'B', position: [1, 1, 0] });
  scene.nodes[a].intersectFor = target;
  scene.nodes[b].intersectFor = target;
  const merged = mergeAndWeld(scene, [a, b]);
  assert.equal(scene.nodes[merged.id].intersectFor, target);

  const scene2 = createScene();
  const x = addBox(scene2, { name: 'X', position: [-1, 1, 0] });
  const y = addBox(scene2, { name: 'Y', position: [1, 1, 0] });
  const keep = addBox(scene2, { name: 'Keep', position: [0, 1, 0] });
  scene2.nodes[keep].intersectFor = y;
  const merged2 = mergeAndWeld(scene2, [x, y]);
  assert.equal(scene2.nodes[keep].intersectFor, merged2.id);
  assert.deepEqual(merged2.retargetedIntersectionIds, [keep]);
});

test('walkthrough: Intersection volume does not collide, target raw', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const keep = addBox(scene, { name: 'Keep', position: [5, 1, 0] });
  scene.nodes[keep].intersectFor = cube;
  const triangles = collectWalkTriangles(scene);
  assert.ok(triangles.length > 0);
  assert.ok(triangles.every((t) => t.nodeId === cube));
});

test('wiring: inspector/menu/render use Intersection, never "clip"', () => {
  const inspector = source('../src/components/inspector-panel.js');
  assert.match(inspector, /data-intersect-for/);
  assert.match(inspector, /Bake Intersection/);
  assert.match(inspector, /Bake All Intersections/);
  const menu = source('../src/components/menu-model.js');
  assert.match(menu, /bake-intersection/);
  const view = source('../src/view/three-view.js');
  assert.match(view, /intersectionsApplyingTo/);
  assert.match(view, /INTERSECTION_TINT/);
  assert.match(view, /booleanMeshes/);
  for (const text of [inspector, menu]) {
    assert.doesNotMatch(text, />[^<]*\b[Cc]lip\b/);
  }
});
