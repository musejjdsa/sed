// Group Mask / Intersection volumes (v1.64.0): a group assigned as
// a modifier acts through its descendant objects — a mask group
// subtracts every descendant volume, an Intersection group keeps
// the part of the target inside ANY descendant (union), while
// separate Intersection modifiers still narrow. Group targets
// (every object inside modified) verified in both directions.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import { booleanMeshes, intersectMeshes } from '../src/model/csg.js';
import {
  createBoxMesh, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import {
  addBox, bakeAllIntersections, bakeAllMasks, bakeIntersection,
  bakeMask, booleanAssignmentFor, createScene, deleteNode,
  deserializeScene, duplicateNode, groupNodes,
  intersectionSetsApplyingTo, intersectionsApplyingTo, isIntersection,
  isMask, masksApplyingTo, modifierVolumeObjectIds, serializeScene,
  ungroupNode,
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

// Target 4x2x2 (x in [-2,2], volume 16) plus a two-box modifier
// group whose boxes cover x in [-2,-1] and [1,2] (each 1x2x2).
const groupedScene = () => {
  const scene = createScene();
  const target = addBox(scene, {
    name: 'Target', position: [0, 1, 0], size: [4, 2, 2],
  });
  const left = addBox(scene, {
    name: 'LeftVol', position: [-1.5, 1, 0], size: [1, 2, 2],
  });
  const right = addBox(scene, {
    name: 'RightVol', position: [1.5, 1, 0], size: [1, 2, 2],
  });
  const group = groupNodes(scene, [left, right]);
  return { scene, target, left, right, group };
};

test('csg: Intersection union set keeps inside ANY volume', () => {
  const cube = createBoxMesh(4, 2, 2); // x in [-2,2], volume 16
  const left = shift(createBoxMesh(1, 2, 2), -1.5);
  const right = shift(createBoxMesh(1, 2, 2), 1.5);
  // Disjoint volumes as one union set: 4 + 4 kept.
  const union = intersectMeshes(cube, [[left, right]]);
  assert.ok(close(union.volume, 8, 1e-6), `volume ${union.volume}`);
  // The same volumes as separate entries narrow to nothing.
  const narrowed = intersectMeshes(cube, [left, right]);
  assert.ok(close(narrowed.volume, 0, 1e-6));
  // Overlapping union volumes do not double-count the overlap:
  // x in [-2,0] and x in [-1,1] keep x in [-2,1] = 12.
  const overlap = intersectMeshes(cube, [[
    shift(createBoxMesh(2, 2, 2), -1),
    shift(createBoxMesh(2, 2, 2), 0),
  ]]);
  assert.ok(close(overlap.volume, 12, 1e-6), `volume ${overlap.volume}`);
  // Union set composes with masks: keep ends, cut x in [1,2].
  const composed = booleanMeshes(cube, {
    intersections: [[left, right]],
    masks: [shift(createBoxMesh(1, 2, 2), 1.5)],
  });
  assert.ok(close(composed.volume, 4, 1e-6), `volume ${composed.volume}`);
});

test('group mask: descendants subtract, nested groups included', () => {
  const { scene, target, left, right, group } = groupedScene();
  scene.nodes[group].maskFor = target;
  assert.ok(isMask(scene, group));
  assert.ok(isMask(scene, left), 'volume object inherits');
  assert.deepEqual(
    new Set(masksApplyingTo(scene, target)), new Set([left, right]),
  );
  assert.deepEqual(masksApplyingTo(scene, left), [],
    'never cuts its own volume objects');
  const result = bakeMask(scene, group);
  assert.equal(result.outcome, 'baked');
  // 16 - 4 - 4 = 8 remains (the middle), watertight.
  assert.ok(close(signedVolume(scene.nodes[target].mesh), 8, 1e-6));
  assert.ok(isWatertight(scene.nodes[target].mesh));
  assert.equal(scene.nodes[group], undefined, 'group modifier removed');
  assert.equal(scene.nodes[left], undefined);
  assert.equal(scene.nodes[right], undefined);
});

test('group Intersection: keeps inside union of descendants', () => {
  const { scene, target, left, right, group } = groupedScene();
  scene.nodes[group].intersectFor = target;
  assert.ok(isIntersection(scene, group));
  assert.ok(isIntersection(scene, right));
  assert.deepEqual(
    new Set(intersectionsApplyingTo(scene, target)),
    new Set([left, right]),
  );
  const sets = intersectionSetsApplyingTo(scene, target);
  assert.equal(sets.length, 1, 'one modifier = one union set');
  assert.deepEqual(new Set(sets[0]), new Set([left, right]));
  const result = bakeIntersection(scene, group);
  assert.equal(result.outcome, 'baked');
  assert.ok(close(signedVolume(scene.nodes[target].mesh), 8, 1e-6),
    'both ends kept, middle dropped');
  assert.ok(isWatertight(scene.nodes[target].mesh));
  assert.equal(scene.nodes[group], undefined);
});

test('nested modifier group: inner group volumes count, own assignment wins', () => {
  const scene = createScene();
  const target = addBox(scene, {
    name: 'Target', position: [0, 1, 0], size: [4, 2, 2],
  });
  const a = addBox(scene, {
    name: 'A', position: [-1.5, 1, 0], size: [1, 2, 2],
  });
  const b = addBox(scene, {
    name: 'B', position: [1.5, 1, 0], size: [1, 2, 2],
  });
  const inner = groupNodes(scene, [a, b]);
  const extra = addBox(scene, {
    name: 'Extra', position: [0, 1, 0], size: [1, 2, 2],
  });
  const outer = groupNodes(scene, [inner, extra]);
  scene.nodes[outer].maskFor = target;
  assert.deepEqual(
    new Set(modifierVolumeObjectIds(scene, outer)),
    new Set([a, b, extra]),
    'nested descendants are volumes',
  );
  // A descendant with its own assignment leaves the group volume.
  const other = addBox(scene, { name: 'Other', position: [10, 1, 0] });
  scene.nodes[extra].maskFor = other;
  assert.deepEqual(
    new Set(modifierVolumeObjectIds(scene, outer)), new Set([a, b]),
  );
  assert.equal(booleanAssignmentFor(scene, extra).modifierId, extra);
  assert.equal(booleanAssignmentFor(scene, a).modifierId, outer);
});

test('group target: group mask and group Intersection both apply per object', () => {
  const scene = createScene();
  const left = addBox(scene, { name: 'Left', position: [-1, 1, 0] });
  const right = addBox(scene, { name: 'Right', position: [1, 1, 0] });
  const targetGroup = groupNodes(scene, [left, right]);
  const volA = addBox(scene, {
    name: 'VolA', position: [-1.5, 1, 0], size: [1, 2, 2],
  });
  const volB = addBox(scene, {
    name: 'VolB', position: [1.5, 1, 0], size: [1, 2, 2],
  });
  const maskGroup = groupNodes(scene, [volA, volB]);
  scene.nodes[maskGroup].maskFor = targetGroup;
  assert.deepEqual(new Set(masksApplyingTo(scene, left)),
    new Set([volA, volB]));
  const baked = bakeAllMasks(scene, targetGroup);
  assert.equal(baked.outcome, 'baked');
  for (const id of [left, right]) {
    assert.ok(close(signedVolume(scene.nodes[id].mesh), 4, 1e-6),
      'each target object halved');
  }
  assert.equal(scene.nodes[maskGroup], undefined);

  // After the mask bake each target object is its inner half
  // (x in [-1,0] and [0,1]); keep only its inner quarter.
  const keepA = addBox(scene, {
    name: 'KeepA', position: [-0.75, 1, 0], size: [0.5, 2, 2],
  });
  const keepB = addBox(scene, {
    name: 'KeepB', position: [0.75, 1, 0], size: [0.5, 2, 2],
  });
  const keepGroup = groupNodes(scene, [keepA, keepB]);
  scene.nodes[keepGroup].intersectFor = targetGroup;
  const bakedKeep = bakeAllIntersections(scene, targetGroup);
  assert.equal(bakedKeep.outcome, 'baked');
  for (const id of [left, right]) {
    assert.ok(close(signedVolume(scene.nodes[id].mesh), 2, 1e-6),
      'only the outer quarter of each remains');
  }
  assert.equal(scene.nodes[keepGroup], undefined);
});

test('persistence: group assignment round-trips, dangling/descendant cleared', () => {
  const { scene, target, group } = groupedScene();
  scene.nodes[group].intersectFor = target;
  const restored = deserializeScene(serializeScene(scene));
  assert.equal(restored.nodes[group].intersectFor, target);
  assert.ok(isIntersection(restored, group));

  // Hand-edited: group targeting its own descendant is invalid.
  const child = restored.nodes[group].children[0];
  restored.nodes[group].intersectFor = child;
  const repaired = deserializeScene(serializeScene(restored));
  assert.equal(repaired.nodes[group].intersectFor, null);
});

test('ungroup: mask transfers to children, Intersection only single-child', () => {
  const { scene, target, left, right, group } = groupedScene();
  scene.nodes[group].maskFor = target;
  ungroupNode(scene, group);
  assert.equal(scene.nodes[left].maskFor, target);
  assert.equal(scene.nodes[right].maskFor, target);

  const second = groupedScene();
  second.scene.nodes[second.group].intersectFor = second.target;
  ungroupNode(second.scene, second.group);
  assert.equal(second.scene.nodes[second.left].intersectFor, null,
    'multi-child Intersection dissolves rather than narrowing');
  assert.equal(second.scene.nodes[second.right].intersectFor, null);

  const third = createScene();
  const cube = addBox(third, { name: 'Cube', position: [0, 1, 0] });
  const vol = addBox(third, { name: 'Vol', position: [0, 1, 0] });
  const filler = addBox(third, { name: 'Filler', position: [5, 1, 0] });
  const single = groupNodes(third, [vol, filler]);
  third.nodes[single].intersectFor = cube;
  deleteNode(third, filler);
  ungroupNode(third, single);
  assert.equal(third.nodes[vol].intersectFor, cube,
    'single child inherits the Intersection');
});

test('duplicate: copied modifier group retargets to copied target', () => {
  const { scene, target, group } = groupedScene();
  scene.nodes[group].maskFor = target;
  const wrapper = groupNodes(scene, [target, group]);
  duplicateNode(scene, wrapper);
  const maskGroups = Object.values(scene.nodes)
    .filter((n) => n.kind === 'group' && n.maskFor);
  assert.equal(maskGroups.length, 2);
  const copy = maskGroups.find((n) => n.id !== group);
  assert.notEqual(copy.maskFor, target,
    'copy masks the copied target, not the original');
});

test('store: assign group, mutual exclusion, descendant refused, bake + undo', () => {
  const store = new Store();
  const scene = store.scene;
  const target = addBox(scene, {
    name: 'Target', position: [0, 1, 0], size: [4, 2, 2],
  });
  const a = addBox(scene, {
    name: 'A', position: [-1.5, 1, 0], size: [1, 2, 2],
  });
  const b = addBox(scene, {
    name: 'B', position: [1.5, 1, 0], size: [1, 2, 2],
  });
  const group = groupNodes(scene, [a, b]);
  store.setMaskFor(group, target);
  assert.equal(scene.nodes[group].maskFor, target);
  store.setIntersectFor(group, target);
  assert.equal(scene.nodes[group].maskFor, null,
    'setting Intersection clears mask');
  assert.equal(scene.nodes[group].intersectFor, target);
  store.setIntersectFor(group, a);
  assert.equal(scene.nodes[group].intersectFor, target,
    'targeting own descendant refused');
  const result = store.bakeIntersection(group);
  assert.ok(result);
  assert.equal(scene.nodes[group], undefined);
  assert.ok(close(signedVolume(scene.nodes[target].mesh), 8, 1e-6));
  store.undo();
  assert.ok(store.scene.nodes[group], 'undo restores the modifier group');
  assert.equal(store.scene.nodes[group].intersectFor, target);
});

test('walkthrough: modifier group volumes do not collide', () => {
  const { scene, target, group } = groupedScene();
  scene.nodes[group].maskFor = target;
  const triangles = collectWalkTriangles(scene);
  assert.ok(triangles.length > 0);
  assert.ok(triangles.every((t) => t.nodeId === target));
});

test('wiring: inspector offers Mask/Intersection for groups', () => {
  const inspector = source('../src/components/inspector-panel.js');
  assert.match(inspector, /node\.kind !== 'reference' && node\.kind !== 'figure' \? `/);
  assert.match(inspector, /data-mask-for/);
  assert.match(inspector, /data-intersect-for/);
  const view = source('../src/view/three-view.js');
  assert.match(view, /intersectionSetsApplyingTo/);
  const store = source('../src/app/store.js');
  assert.match(store, /descendantsOf\(this\.scene, maskId\)/);
});
