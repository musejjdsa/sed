// Walkthrough mode (v1.56.0): View > Walkthrough (Alt+W) drops
// the player into the scene first-person — eye 1.7m, WASD,
// gravity, Space jump, Shift sprint, F fly toggle, collision
// against triangulated scene geometry with step-up, Esc exits
// restoring the editor cameras/layout. Physics lives in the
// pure model (src/model/walkthrough.js); modeler-app owns
// pointer lock, keys, HUD and the snapshot/restore.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, addReference, groupNodes,
} from '../src/model/scene-model.js';
import {
  WALK_EYE_HEIGHT, WALK_RADIUS, applyWalkLook, chooseWalkSpawn,
  collectWalkTriangles, createWalkthrough, setWalkFly,
  stepWalkthrough, walkEyePosition, walkLookDirection,
  walkSupportY,
} from '../src/model/walkthrough.js';
import { createIsolation } from '../src/model/isolation.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const near = (actual, expected, epsilon = 1e-6) => (
  Math.abs(actual - expected) <= epsilon
);

// Run physics for `seconds` at 60Hz with a fixed input.
const run = (state, input, seconds, triangles) => {
  const frames = Math.round(seconds * 60);
  for (let frame = 0; frame < frames; frame += 1) {
    stepWalkthrough(state, input, 1 / 60, triangles);
  }
  return state;
};

test('gravity: falls and lands on the ground plane, eye at 1.7m', () => {
  const state = createWalkthrough({ position: [0, 3, 0] });
  run(state, {}, 1, []);
  assert.equal(state.position[1], 0);
  assert.equal(state.grounded, true);
  assert.equal(state.velocityY, 0);
  assert.equal(walkEyePosition(state)[1], WALK_EYE_HEIGHT);
  // Stays landed (no sinking/bouncing over time).
  run(state, {}, 1, []);
  assert.equal(state.position[1], 0);
  assert.equal(state.grounded, true);
});

test('gravity: lands on a box top, not through it', () => {
  const scene = createScene();
  addBox(scene, { position: [0, 0.5, 0], size: [4, 1, 4] });
  const triangles = collectWalkTriangles(scene);
  const state = createWalkthrough({ position: [0, 4, 0] });
  run(state, {}, 1.5, triangles);
  assert.ok(near(state.position[1], 1), `feet ${state.position[1]}`);
  assert.equal(state.grounded, true);
});

test('wall: walking into a wall stops one radius from its face', () => {
  const scene = createScene();
  // Wall slab spanning x, front face at z = -2.
  addBox(scene, { position: [0, 1.5, -2.25], size: [6, 3, 0.5] });
  const triangles = collectWalkTriangles(scene);
  // Yaw 0 faces -Z: forward walks into the wall.
  const state = createWalkthrough({ position: [0, 0, 0], yaw: 0 });
  run(state, { forward: 1 }, 2, triangles);
  assert.ok(
    near(state.position[2], -2 + WALK_RADIUS, 0.02),
    `z ${state.position[2]}`,
  );
  assert.ok(near(state.position[0], 0, 0.02));
  // Sliding along the wall still works (strafe while pressing in).
  run(state, { forward: 1, strafe: 1 }, 0.5, triangles);
  assert.ok(state.position[0] > 0.5, `x ${state.position[0]}`);
  assert.ok(state.position[2] >= -2 + WALK_RADIUS - 0.02);
});

test('step: climbs a 0.4m step, blocked by a 1m block', () => {
  const scene = createScene();
  addBox(scene, { position: [0, 0.2, -3], size: [4, 0.4, 4] }); // top 0.4
  const triangles = collectWalkTriangles(scene);
  const state = createWalkthrough({ position: [0, 0, 0], yaw: 0 });
  run(state, { forward: 1 }, 0.8, triangles);
  assert.ok(state.position[2] < -2, `z ${state.position[2]}`);
  assert.ok(near(state.position[1], 0.4, 0.02), `feet ${state.position[1]}`);
  assert.equal(state.grounded, true);

  const tall = createScene();
  addBox(tall, { position: [0, 0.5, -3], size: [4, 1, 4] }); // top 1.0
  const tallTriangles = collectWalkTriangles(tall);
  const blocked = createWalkthrough({ position: [0, 0, 0], yaw: 0 });
  run(blocked, { forward: 1 }, 2, tallTriangles);
  assert.ok(
    near(blocked.position[2], -1 + WALK_RADIUS, 0.02),
    `z ${blocked.position[2]}`,
  );
  assert.equal(blocked.position[1], 0);
});

test('jump: rises about a metre, lands back, ceiling clamps', () => {
  const state = createWalkthrough({ position: [0, 0, 0] });
  run(state, {}, 0.2, []);
  assert.equal(state.grounded, true);
  let peak = 0;
  for (let frame = 0; frame < 90; frame += 1) {
    stepWalkthrough(state, { jump: frame === 0 }, 1 / 60, []);
    peak = Math.max(peak, state.position[1]);
  }
  assert.ok(peak > 0.8 && peak < 1.4, `peak ${peak}`);
  assert.equal(state.position[1], 0);
  assert.equal(state.grounded, true);

  // Low ceiling at y = 2.2: head (feet + 1.8) stops at 2.2.
  const scene = createScene();
  addBox(scene, { position: [0, 2.45, 0], size: [6, 0.5, 6] });
  const triangles = collectWalkTriangles(scene);
  const under = createWalkthrough({ position: [0, 0, 0] });
  run(under, {}, 0.2, triangles);
  let headPeak = 0;
  for (let frame = 0; frame < 60; frame += 1) {
    stepWalkthrough(under, { jump: frame === 0 }, 1 / 60, triangles);
    headPeak = Math.max(headPeak, under.position[1] + 1.8);
  }
  assert.ok(headPeak <= 2.2 + 0.02, `head ${headPeak}`);
  assert.equal(under.position[1], 0);
});

test('sprint is faster; diagonal is not; fly ignores gravity/collision', () => {
  const walk = createWalkthrough({ position: [0, 0, 0], yaw: 0 });
  run(walk, { forward: 1 }, 1, []);
  const sprint = createWalkthrough({ position: [0, 0, 0], yaw: 0 });
  run(sprint, { forward: 1, sprint: true }, 1, []);
  assert.ok(Math.abs(sprint.position[2]) > Math.abs(walk.position[2]) * 1.5);
  const diagonal = createWalkthrough({ position: [0, 0, 0], yaw: 0 });
  run(diagonal, { forward: 1, strafe: 1 }, 1, []);
  const diagonalDistance = Math.hypot(
    diagonal.position[0], diagonal.position[2],
  );
  assert.ok(near(diagonalDistance, Math.abs(walk.position[2]), 0.05));

  const scene = createScene();
  addBox(scene, { position: [0, 1.5, -2.25], size: [6, 3, 0.5] });
  const triangles = collectWalkTriangles(scene);
  const flyer = createWalkthrough({ position: [0, 1, 0], yaw: 0, fly: true });
  run(flyer, { forward: 1 }, 1, triangles);
  assert.ok(flyer.position[2] < -3, 'flies through the wall');
  assert.equal(flyer.position[1], 1, 'no gravity while flying');
  run(flyer, { up: 1 }, 0.5, triangles);
  assert.ok(flyer.position[1] > 3);
  setWalkFly(flyer, false);
  run(flyer, {}, 2, triangles);
  assert.equal(flyer.grounded, true, 'gravity resumes after fly off');
});

test('look: yaw/pitch from mouse deltas, pitch clamped', () => {
  const state = createWalkthrough({});
  applyWalkLook(state, 100, 0);
  assert.ok(state.yaw > 0);
  const [dx, , dz] = walkLookDirection(state.yaw, state.pitch);
  assert.ok(dx > 0 && dz < 0, 'turned right from -Z toward +X');
  applyWalkLook(state, 0, -100000);
  assert.ok(state.pitch <= 1.45);
  applyWalkLook(state, 0, 100000);
  assert.ok(state.pitch >= -1.45);
});

test('collect: On objects only — ghost/off, masks, references excluded', () => {
  const scene = createScene();
  const solid = addBox(scene, { position: [0, 1, 0] });
  const ghost = addBox(scene, { position: [5, 1, 0] });
  scene.nodes[ghost].visibility = 'ghost';
  const off = addBox(scene, { position: [10, 1, 0] });
  scene.nodes[off].visibility = 'off';
  scene.nodes[off].visible = false;
  const mask = addBox(scene, { position: [0, 1, 5] });
  scene.nodes[mask].maskFor = solid;
  addReference(scene, { position: [0, 2, -5] });
  const triangles = collectWalkTriangles(scene);
  assert.ok(triangles.length > 0);
  assert.ok(triangles.every((triangle) => triangle.nodeId === solid));

  // Group transforms apply: a grouped box collides at its
  // world position, not its local one.
  const grouped = createScene();
  const child = addBox(grouped, { position: [0, 1, 0], size: [2, 2, 2] });
  const sibling = addBox(grouped, { position: [0, 1, 5], size: [2, 2, 2] });
  const group = groupNodes(grouped, [child, sibling]);
  grouped.nodes[group].position[0] += 10;
  const groupedTriangles = collectWalkTriangles(grouped);
  assert.ok(groupedTriangles.every((triangle) => triangle.min[0] >= 9));
  assert.ok(near(walkSupportY(groupedTriangles, 10, 0, 5), 2));

  // Isolation narrows collision to the isolated set.
  const isolation = createIsolation(scene, { nodes: [ghost], elements: [] });
  const isolatedTriangles = collectWalkTriangles(scene, isolation);
  assert.ok(isolatedTriangles.length > 0);
  assert.ok(isolatedTriangles.every(
    (triangle) => triangle.nodeId === ghost,
  ));
});

test('spawn: camera target on its support, clear of geometry', () => {
  const scene = createScene();
  addBox(scene, { position: [0, 0.25, 0], size: [8, 0.5, 8] }); // floor top 0.5
  addBox(scene, { position: [0, 1.5, 0], size: [2, 3, 2] }); // block at target
  const triangles = collectWalkTriangles(scene);
  const spawn = chooseWalkSpawn(triangles, {
    cameraPosition: [8, 6, 8],
    cameraTarget: [0, 1, 0],
    bounds: { min: [-4, 0, -4], max: [4, 3, 4] },
  });
  // Target is inside the block: spawn moves clear of it, feet
  // on the floor slab, facing the camera's look direction.
  assert.ok(
    Math.abs(spawn.position[0]) > 1 || Math.abs(spawn.position[2]) > 1,
    `spawn ${spawn.position}`,
  );
  assert.ok(near(spawn.position[1], 0.5, 0.02));
  const [fx, , fz] = walkLookDirection(spawn.yaw, 0);
  assert.ok(fx < 0 && fz < 0, 'faces from camera toward target');

  // Empty scene: origin on the ground plane.
  const empty = chooseWalkSpawn([], {});
  assert.deepEqual(empty.position, [0, 0, 0]);
});

test('menu: Walkthrough checkbox Alt+W in View, checked while walking', () => {
  const store = new Store();
  const find = () => buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'view').items
    .find((item) => item.id === 'toggle-walkthrough');
  assert.equal(find().label, 'Walkthrough');
  assert.equal(find().shortcut, 'Alt+W');
  assert.equal(find().kind, 'checkbox');
  assert.equal(find().checked, false);
  assert.equal(find().disabled ?? false, false);
  store.setWalkthroughActive(true);
  assert.equal(find().checked, true);
  store.setWalkthroughActive(false);
  assert.equal(find().checked, false);
});

test('wiring: pointer lock, keys, HUD, snapshot restore, Play button', () => {
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /requestPointerLock/);
  assert.match(app, /pointerlockchange/);
  assert.match(app, /data-walkthrough-hud/);
  assert.match(app, /walkthrough-crosshair/);
  assert.match(app, /toggleWalkthrough/);
  assert.match(app, /collectWalkTriangles/);
  assert.match(app, /stepWalkthrough/);
  // Esc / Alt+W exit restores the pre-walk snapshot.
  assert.match(app, /walkSnapshot/);
  assert.match(app, /restorePaneSnapshot\(this\.walkSnapshot\)/);
  // Fly toggle + sprint + jump keys are handled while walking.
  assert.match(app, /setWalkFly/);
  assert.match(app, /ShiftLeft|shiftKey/);

  const toolbar = source('../src/components/view-toolbar.js');
  assert.match(toolbar, /data-walkthrough/);
  assert.match(toolbar, /Walkthrough \(Alt\+W\)/);

  const css = source('../css/style.css');
  assert.match(css, /\.walkthrough-hud/);
  assert.match(css, /view-pane\.walkthrough-pane/);
});
