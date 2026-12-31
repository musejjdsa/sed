// Wall In generator: pure planner geometry (inside/outside,
// corner fit, slab layering, refusals), scene generation
// (group, naming, material inheritance, placement beside the
// reference), and store/menu wiring.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
  DEFAULT_WALL_IN_OPTIONS, WALL_IN_PRESETS,
  normalizeWallInOptions, planWallIn,
} from '../src/model/wall-in.js';
import {
  addBox, createScene, generateWallIn, groupNodes,
  nodeBoundsWorld, parentOf, serializeScene, deserializeScene,
} from '../src/model/scene-model.js';
import { Store } from '../src/app/store.js';
import {
  buildMenus, menuStateFromStore,
} from '../src/components/menu-model.js';

const BOUNDS = { min: [-2, 0, -3], max: [2, 2.5, 3] }; // 4 x 2.5 x 6
const ALL = ['west', 'east', 'north', 'south', 'ceiling', 'floor'];
const bySide = (plan) => Object.fromEntries(
  plan.specs.map((spec) => [spec.side, spec]),
);
const overlaps = (a, b) => [0, 1, 2].every(
  (axis) => a.min[axis] < b.max[axis] - 1e-9
    && b.min[axis] < a.max[axis] - 1e-9,
);

test('normalize: sides deduped in canonical order, placement sane', () => {
  assert.deepEqual(
    normalizeWallInOptions({
      thickness: 0.2, sides: ['floor', 'west', 'west', 'bogus'],
      placement: 'sideways',
    }),
    { thickness: 0.2, sides: ['west', 'floor'], placement: 'inside' },
  );
  assert.equal(
    normalizeWallInOptions({ placement: 'outside' }).placement,
    'outside',
  );
  assert.deepEqual(
    WALL_IN_PRESETS.map((preset) => preset.id),
    ['walls', 'walls-ceiling', 'all'],
  );
  assert.deepEqual(DEFAULT_WALL_IN_OPTIONS.sides,
    ['west', 'east', 'north', 'south']);
});

test('inside walls: thickness eats inward, corners never overlap', () => {
  const plan = planWallIn(BOUNDS, { thickness: 0.2, sides: ALL.slice(0, 4) });
  assert.equal(plan.error, undefined);
  const specs = bySide(plan);
  // North/South span the full 4m width at the z extremes.
  assert.deepEqual(specs.north.min, [-2, 0, -3]);
  assert.deepEqual(specs.north.max, [2, 2.5, -2.8]);
  assert.deepEqual(specs.south.min, [-2, 0, 2.8]);
  assert.deepEqual(specs.south.max, [2, 2.5, 3]);
  // West/East fit between them: depth 6 - 2*0.2.
  assert.deepEqual(specs.west.min, [-2, 0, -2.8]);
  assert.deepEqual(specs.west.max, [-1.8, 2.5, 2.8]);
  assert.deepEqual(specs.east.min, [1.8, 0, -2.8]);
  assert.deepEqual(specs.east.max, [2, 2.5, 2.8]);
  for (const a of plan.specs) {
    for (const b of plan.specs) {
      if (a !== b) assert.equal(overlaps(a, b), false);
    }
  }
  // Interior left: 3.6 x 2.5 x 5.6.
  assert.equal(specs.east.min[0] - specs.west.max[0], 3.6);
});

test('inside all six: slabs full footprint, walls between them', () => {
  const plan = planWallIn(BOUNDS, { thickness: 0.25, sides: ALL });
  const specs = bySide(plan);
  assert.deepEqual(specs.floor.min, [-2, 0, -3]);
  assert.deepEqual(specs.floor.max, [2, 0.25, 3]);
  assert.deepEqual(specs.ceiling.min, [-2, 2.25, -3]);
  assert.deepEqual(specs.ceiling.max, [2, 2.5, 3]);
  assert.equal(specs.west.min[1], 0.25);
  assert.equal(specs.west.max[1], 2.25);
  for (const a of plan.specs) {
    for (const b of plan.specs) {
      if (a !== b) assert.equal(overlaps(a, b), false);
    }
  }
});

test('outside: boxes wrap the bounds, interior keeps reference size', () => {
  const plan = planWallIn(BOUNDS, {
    thickness: 0.2, sides: ALL, placement: 'outside',
  });
  const specs = bySide(plan);
  // Inner faces exactly on the reference bounds.
  assert.equal(specs.west.max[0], -2);
  assert.equal(specs.east.min[0], 2);
  assert.equal(specs.north.max[2], -3);
  assert.equal(specs.south.min[2], 3);
  assert.equal(specs.floor.max[1], 0);
  assert.equal(specs.ceiling.min[1], 2.5);
  // Slabs cover the grown footprint; walls full reference height.
  assert.deepEqual(specs.ceiling.min, [-2.2, 2.5, -3.2]);
  assert.deepEqual(specs.ceiling.max, [2.2, 2.7, 3.2]);
  assert.equal(specs.north.min[1], 0);
  assert.equal(specs.north.max[1], 2.5);
  // North spans grown width; West fits between North/South.
  assert.equal(specs.north.size[0], 4.4);
  assert.deepEqual(
    [specs.west.min[2], specs.west.max[2]], [-3, 3],
  );
  for (const a of plan.specs) {
    for (const b of plan.specs) {
      if (a !== b) assert.equal(overlaps(a, b), false);
    }
  }
});

test('partial sides: ceiling only, one wall, east/west without north/south', () => {
  const ceiling = planWallIn(BOUNDS, {
    thickness: 0.3, sides: ['ceiling'], placement: 'outside',
  });
  assert.equal(ceiling.specs.length, 1);
  // No walls: slab is the reference footprint, above the bounds.
  assert.deepEqual(ceiling.specs[0].min, [-2, 2.5, -3]);
  assert.deepEqual(ceiling.specs[0].max, [2, 2.8, 3]);

  const oneWall = planWallIn(BOUNDS, { thickness: 0.2, sides: ['west'] });
  assert.ok(Math.abs(oneWall.specs[0].size[0] - 0.2) < 1e-9);
  assert.deepEqual(oneWall.specs[0].size.slice(1), [2.5, 6]);

  const pair = planWallIn(BOUNDS, {
    thickness: 0.2, sides: ['west', 'east'],
  });
  // No North/South to fit between: full depth.
  assert.equal(bySide(pair).west.size[2], 6);
});

test('refusals: flat, no sides, bad or oversized thickness', () => {
  assert.match(planWallIn(
    { min: [0, 0, 0], max: [2, 0, 2] },
    { thickness: 0.1, sides: ALL },
  ).error, /flat/);
  assert.match(planWallIn(BOUNDS, { thickness: 0.1, sides: [] }).error,
    /at least one side/);
  assert.match(planWallIn(BOUNDS, { thickness: 0, sides: ALL }).error,
    /positive/);
  assert.match(planWallIn(BOUNDS, { thickness: 'x', sides: ALL }).error,
    /positive/);
  // Inside opposite walls meeting.
  assert.match(planWallIn(BOUNDS, { thickness: 2, sides: ALL }).error,
    /too large/);
  assert.match(planWallIn(BOUNDS, {
    thickness: 1.25, sides: ['floor', 'ceiling'],
  }).error, /too large/);
  // The same thickness is fine outside.
  assert.equal(planWallIn(BOUNDS, {
    thickness: 2, sides: ALL, placement: 'outside',
  }).error, undefined);
});

test('generate: group beside reference, named boxes, material inherited', () => {
  const scene = createScene();
  const roomId = addBox(scene, {
    name: 'Room Space', position: [0, 1.25, 0], size: [4, 2.5, 6],
  });
  const result = generateWallIn(scene, roomId, {
    thickness: 0.2, sides: ALL,
  });
  assert.equal(result.error, undefined);
  const group = scene.nodes[result.groupId];
  assert.equal(group.name, 'Room Space Walls');
  assert.deepEqual(
    group.children.map((id) => scene.nodes[id].name),
    ['West Wall', 'East Wall', 'North Wall', 'South Wall',
      'Ceiling', 'Floor'],
  );
  // Beside the reference at the root, right after it.
  assert.deepEqual(scene.roots, [roomId, result.groupId]);
  // Material/colour inherited from the reference.
  for (const id of group.children) {
    assert.equal(scene.nodes[id].materialId,
      scene.nodes[roomId].materialId);
    assert.equal(scene.nodes[id].color, scene.nodes[roomId].color);
  }
  // World bounds of the group match the reference (inside).
  const groupBounds = nodeBoundsWorld(scene, result.groupId);
  for (const axis of [0, 1, 2]) {
    assert.ok(Math.abs(groupBounds.min[axis] - BOUNDS.min[axis]) < 1e-9);
    assert.ok(Math.abs(groupBounds.max[axis] - BOUNDS.max[axis]) < 1e-9);
  }
  // Round-trips through serialization.
  const restored = deserializeScene(serializeScene(scene));
  assert.equal(restored.nodes[result.groupId].name, 'Room Space Walls');
  assert.equal(restored.nodes[result.groupId].children.length, 6);
  // Second run numbers the group name.
  const again = generateWallIn(scene, roomId, {
    thickness: 0.2, sides: ['west'],
  });
  assert.equal(again.groupName, 'Room Space Walls (1)');
});

test('generate: group reference uses descendant bounds, nested placement', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A', position: [-3, 1, 0], size: [2, 2, 2] });
  const b = addBox(scene, { name: 'B', position: [3, 1, 0], size: [2, 2, 2] });
  const groupId = groupNodes(scene, [a, b]);
  scene.nodes[groupId].name = 'Pair';
  const result = generateWallIn(scene, groupId, {
    thickness: 0.1, sides: ['north', 'south'],
  });
  assert.equal(result.error, undefined);
  assert.equal(parentOf(scene, result.groupId), null);
  // Bounds span both boxes: x -4..4, so North is 8 wide.
  const north = scene.nodes[result.childIds[0]];
  assert.equal(north.name, 'North Wall');
  const pairBounds = nodeBoundsWorld(scene, result.groupId);
  assert.ok(Math.abs(pairBounds.min[0] - -4) < 1e-9);
  assert.ok(Math.abs(pairBounds.max[0] - 4) < 1e-9);
});

test('store: one undo, selection lands on group, refusal adds no history', () => {
  const store = new Store();
  const roomId = store.addBox();
  store.selectNodes([roomId]);
  assert.equal(store.canWallInSelected(), true);
  const undoBefore = store.undoStack.length;
  const result = store.wallInSelected({
    thickness: 0.1, sides: ALL, placement: 'outside',
  });
  assert.ok(result.groupId);
  assert.equal(store.undoStack.length, undoBefore + 1);
  assert.deepEqual(store.selection.nodes, [result.groupId]);
  store.undo();
  assert.equal(store.scene.nodes[result.groupId], undefined);

  // Refusal: oversized inside thickness, no history, no group.
  store.selectNodes([roomId]);
  const undoRefusal = store.undoStack.length;
  assert.equal(store.wallInSelected({ thickness: 99, sides: ALL }), null);
  assert.equal(store.undoStack.length, undoRefusal);
  assert.match(store.status, /Wall In refused/);
});

test('menu + inspector + dialog wiring', () => {
  const store = new Store();
  const entry = () => buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'model').items
    .find((item) => item.id === 'wall-in');
  assert.equal(entry().disabled, true);
  const roomId = store.addBox();
  store.selectNodes([roomId]);
  assert.equal(entry().disabled, false);
  assert.equal(entry().label, 'Wall In…');

  const app = fs.readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url), 'utf8',
  );
  assert.match(app, /'wall-in': \(\) => this\.querySelector\('wall-in-dialog'\)\.open\(\)/);
  assert.match(app, /<wall-in-dialog><\/wall-in-dialog>/);
  const inspector = fs.readFileSync(
    new URL('../src/components/inspector-panel.js', import.meta.url),
    'utf8',
  );
  assert.match(inspector, /data-wall-in/);
  assert.match(inspector, /wall-in-open/);
  const dialog = fs.readFileSync(
    new URL('../src/components/wall-in-dialog.js', import.meta.url),
    'utf8',
  );
  assert.match(dialog, /WALL_IN_PRESETS/);
  assert.match(dialog, /parseLengthToMetres/);
  assert.match(dialog, /data-wall-in-placement/);
});
