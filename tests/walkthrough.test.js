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
  DEFAULT_WALK_EYE_HEIGHT, DEFAULT_WALK_HEIGHT, MAX_WALK_HEIGHT,
  MIN_WALK_HEIGHT, WALK_EYE_HEIGHT, WALK_RADIUS, applyWalkLook,
  chooseWalkSpawn, collectWalkTriangles, createWalkthrough,
  formatWalkScale, normalizeWalkHeight, normalizeWalkScale,
  setWalkFly, setWalkScale, stepWalkScalePreset, stepWalkthrough,
  WALK_PLAYER_COLOR, walkDimensions, walkEyePosition,
  walkHeightForScale, walkLookDirection, walkPlayerBox,
  walkScaleForHeight, walkScaleLabel, walkSupportY,
} from '../src/model/walkthrough.js';
import {
  LARGE_PANE, normalizeLayout, walkthroughPaneId,
} from '../src/view/layout.js';
import {
  PREFERENCE_CATEGORIES, normalizePreferenceCategory,
} from '../src/components/preferences-model.js';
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

test('player scale: dimensions scale proportionally (1/10 player)', () => {
  const dims = walkDimensions(0.1);
  assert.ok(near(dims.eyeHeight, 0.17));
  assert.ok(near(dims.height, 0.18));
  assert.ok(near(dims.radius, 0.035));
  assert.ok(near(dims.stepHeight, 0.045));
  assert.ok(near(dims.speed, 0.42));
  assert.ok(near(dims.sprintSpeed, 0.75));
  assert.ok(near(dims.flySpeed, 0.8));
  assert.ok(near(dims.gravity, 2.2));
  assert.ok(near(dims.jumpSpeed, 0.7));
  const state = createWalkthrough({ position: [0, 0, 0], scale: 0.1 });
  assert.ok(near(walkEyePosition(state)[1], 0.17));
  // Junk/non-positive = full size; extremes clamp.
  assert.equal(normalizeWalkScale(null), 1);
  assert.equal(normalizeWalkScale(0), 1);
  assert.equal(normalizeWalkScale(-2), 1);
  assert.equal(normalizeWalkScale('0.1'), 1);
  assert.equal(normalizeWalkScale(1e9), 100);
  assert.equal(normalizeWalkScale(1e-9), 0.001);
});

test('player scale: labels and preset stepping', () => {
  assert.equal(formatWalkScale(1), '1x');
  assert.equal(formatWalkScale(0.5), '1/2');
  assert.equal(formatWalkScale(0.1), '1/10');
  assert.equal(formatWalkScale(0.01), '1/100');
  assert.equal(formatWalkScale(0.3), '0.3x');
  assert.equal(formatWalkScale(2), '2x');
  assert.equal(walkScaleLabel(0.1),
    'Player 1/10 · height 0.18m (eye 0.17m)');
  assert.equal(stepWalkScalePreset(1, -1), 0.5);
  assert.equal(stepWalkScalePreset(0.5, -1), 0.25);
  assert.equal(stepWalkScalePreset(0.1, 1), 0.25);
  assert.equal(stepWalkScalePreset(0.3, -1), 0.25);
  assert.equal(stepWalkScalePreset(0.3, 1), 0.5);
  assert.equal(stepWalkScalePreset(0.01, -1), 0.01);
  assert.equal(stepWalkScalePreset(10, 1), 10);
});

test('player scale: 1/10 physics — wall, step, jump, speed', () => {
  // 1/10-scale wall: front face z=-0.2, stops one small radius out.
  const scene = createScene();
  addBox(scene, { position: [0, 0.15, -0.225], size: [0.6, 0.3, 0.05] });
  const triangles = collectWalkTriangles(scene);
  const state = createWalkthrough({
    position: [0, 0, 0], yaw: 0, scale: 0.1,
  });
  run(state, { forward: 1 }, 2, triangles);
  assert.ok(near(state.position[2], -0.2 + 0.035, 0.005),
    `z ${state.position[2]}`);

  // 0.04 step climbs (step height 0.045); 0.1 block blocks.
  const stepScene = createScene();
  addBox(stepScene, { position: [0, 0.02, -0.3], size: [0.4, 0.04, 0.4] });
  const climber = createWalkthrough({
    position: [0, 0, 0], yaw: 0, scale: 0.1,
  });
  run(climber, { forward: 1 }, 0.8, collectWalkTriangles(stepScene));
  assert.ok(near(climber.position[1], 0.04, 0.005),
    `feet ${climber.position[1]}`);

  // Jump peak scales (~0.11m), walk speed scales (0.42m in 1s).
  const jumper = createWalkthrough({ position: [0, 0, 0], scale: 0.1 });
  run(jumper, {}, 0.2, []);
  let peak = 0;
  for (let frame = 0; frame < 90; frame += 1) {
    stepWalkthrough(jumper, { jump: frame === 0 }, 1 / 60, []);
    peak = Math.max(peak, jumper.position[1]);
  }
  assert.ok(peak > 0.08 && peak < 0.14, `peak ${peak}`);
  const walker = createWalkthrough({
    position: [0, 0, 0], yaw: 0, scale: 0.1,
  });
  run(walker, { forward: 1 }, 1, []);
  assert.ok(near(Math.abs(walker.position[2]), 0.42, 0.02));
});

test('player scale: rescaling mid-walk keeps feet, rescales velocity', () => {
  const state = createWalkthrough({ position: [1, 0.5, 2], scale: 1 });
  state.velocityY = -4;
  setWalkScale(state, 0.1);
  assert.deepEqual(state.position, [1, 0.5, 2]);
  assert.ok(near(state.velocityY, -0.4));
  assert.ok(near(walkEyePosition(state)[1], 0.5 + 0.17));
  setWalkScale(state, 1);
  assert.ok(near(state.velocityY, -4));
});

test('player scale: spawn fits the scaled capsule', () => {
  // Corridor 0.1 wide between blocks: full-size capsule cannot
  // spawn at the target, 1/10 capsule (r 0.035) can.
  const scene = createScene();
  addBox(scene, { position: [-0.55, 0.5, 0], size: [1, 1, 4] });
  addBox(scene, { position: [0.55, 0.5, 0], size: [1, 1, 4] });
  const triangles = collectWalkTriangles(scene);
  const small = chooseWalkSpawn(triangles, {
    cameraPosition: [0, 1, 5], cameraTarget: [0, 0, 0], scale: 0.1,
  });
  assert.ok(near(small.position[0], 0, 0.01), `x ${small.position[0]}`);
  assert.equal(small.position[1], 0);
});

test('player scale: store + layout persist, junk defaults to 1', () => {
  const store = new Store();
  assert.equal(store.walkScale, 1);
  store.setWalkScale(0.1);
  assert.equal(store.walkScale, 0.1);
  store.setWalkScale(-1);
  assert.equal(store.walkScale, 1);
  const views = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
  assert.equal(normalizeLayout({ walkScale: 0.1 }, views).walkScale, 0.1);
  assert.equal(normalizeLayout({}, views).walkScale, 1);
  assert.equal(normalizeLayout({ walkScale: 'tiny' }, views).walkScale, 1);
});

test('player height: custom height is scale by another name', () => {
  // Standard player: 1.8m tall, eye 1.7m, scale 1.
  assert.equal(DEFAULT_WALK_HEIGHT, 1.8);
  assert.equal(DEFAULT_WALK_EYE_HEIGHT, 1.7);
  assert.equal(walkHeightForScale(1), 1.8);
  assert.equal(walkScaleForHeight(1.8), 1);
  // Presets name a height; a height names a scale.
  assert.ok(near(walkHeightForScale(0.1), 0.18));
  assert.ok(near(walkScaleForHeight(0.18), 0.1));
  assert.ok(near(walkScaleForHeight(1.65), 1.65 / 1.8));
  const dims = walkDimensions(walkScaleForHeight(1.65));
  assert.ok(near(dims.height, 1.65));
  assert.ok(near(dims.eyeHeight, 1.7 * 1.65 / 1.8));
  // Junk/non-positive = standard height; extremes clamp to the
  // same range the scale allows.
  assert.equal(normalizeWalkHeight(null), 1.8);
  assert.equal(normalizeWalkHeight(0), 1.8);
  assert.equal(normalizeWalkHeight(-1), 1.8);
  assert.equal(normalizeWalkHeight('1.65'), 1.8);
  assert.equal(normalizeWalkHeight(1e9), MAX_WALK_HEIGHT);
  assert.equal(normalizeWalkHeight(1e-9), MIN_WALK_HEIGHT);
  assert.equal(walkScaleForHeight(1e9), 100);
  assert.equal(walkScaleForHeight(1e-9), 0.001);
});

test('player height: store sets scale, reset restores standard', () => {
  const store = new Store();
  const events = [];
  store.addEventListener('change', ({ detail }) => events.push(detail.kind));
  store.setWalkHeight(1.65);
  assert.ok(near(store.walkScale, 1.65 / 1.8));
  assert.ok(near(walkDimensions(store.walkScale).height, 1.65));
  // Invalid heights are ignored, not a silent reset.
  store.setWalkHeight(0);
  store.setWalkHeight(-2);
  store.setWalkHeight(Number.NaN);
  store.setWalkHeight('1.8');
  assert.ok(near(store.walkScale, 1.65 / 1.8));
  // A preset after a custom height wins, height follows.
  store.setWalkScale(0.1);
  assert.ok(near(walkHeightForScale(store.walkScale), 0.18));
  store.resetWalkHeight();
  assert.equal(store.walkScale, 1);
  assert.equal(walkDimensions(store.walkScale).height, 1.8);
  assert.equal(walkDimensions(store.walkScale).eyeHeight, 1.7);
  // Reset at the default is a no-op (no extra event).
  const count = events.length;
  store.resetWalkHeight();
  assert.equal(events.length, count);
  assert.ok(events.every((kind) => kind === 'walkthrough'));
  // Custom height persists through the layout as its scale.
  store.setWalkHeight(0.18);
  const views = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
  assert.ok(near(
    normalizeLayout({ walkScale: store.walkScale }, views).walkScale,
    0.1,
  ));
});

test('player scale: dedicated Walkthrough preferences section', () => {
  assert.ok(PREFERENCE_CATEGORIES.some(
    (category) => category.id === 'walkthrough'
      && category.label === 'Walkthrough',
  ));
  assert.equal(normalizePreferenceCategory('walkthrough'), 'walkthrough');
  const dialog = source('../src/components/preferences-dialog.js');
  assert.match(dialog, /data-walk-scale-preset/);
  assert.match(dialog, /data-walk-scale/);
  assert.match(dialog, /Player scale/);
  assert.match(dialog, /setWalkScale/);
  // Custom height: unit-aware length field + reset to default.
  assert.match(dialog, /Player height/);
  assert.match(dialog, /data-walk-height/);
  assert.match(dialog, /unit="m"/);
  assert.match(dialog, /parseLengthToMetres/);
  assert.match(dialog, /setWalkHeight/);
  assert.match(dialog, /data-walk-height-reset/);
  assert.match(dialog, /Reset to Default/);
  assert.match(dialog, /resetWalkHeight/);
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /data-walkthrough-scale/);
  assert.match(app, /BracketLeft/);
  assert.match(app, /this\.layout\.walkScale = this\.store\.walkScale/);
  assert.match(app, /scale: this\.store\.walkScale/);
});

test('main pane: walkthrough always opens in the large pane', () => {
  assert.equal(LARGE_PANE, 3);
  assert.equal(walkthroughPaneId(), 3);
  assert.equal(walkthroughPaneId(4), 3);
  // Clamped for a hypothetical smaller pane set.
  assert.equal(walkthroughPaneId(2), 1);
  assert.equal(walkthroughPaneId(1), 0);
  const app = source('../src/components/modeler-app.js');
  // Pane choice ignores the active pane / Perspective location.
  assert.match(app, /panes\[walkthroughPaneId\(this\.panes\.length\)\]/);
  assert.doesNotMatch(app, /activePane\(\)\.viewType === 'perspective'/);
  // Large pane switches to Perspective only if needed, render
  // mode untouched (inherited), snapshot restores on exit.
  assert.match(app, /if \(pane\.viewType !== 'perspective'\)/);
  assert.match(app, /restorePaneSnapshot\(this\.walkSnapshot\)/);
  // HUD scoped into the walkthrough pane, not full-screen, so
  // the stacked panes stay visible beside it.
  assert.match(app, /pane\.element\.viewport\.append\(hud\)/);
  const css = source('../css/style.css');
  assert.doesNotMatch(css, /view-pane\.walkthrough-pane \{\s*position: fixed/);
  assert.match(css, /\.walkthrough-hud \{\s*position: absolute/);
});

test('player box: capsule diameter/height, feet, eye, nose', () => {
  const state = createWalkthrough({ position: [2, 0.5, -3], yaw: 0 });
  const box = walkPlayerBox(state);
  assert.deepEqual(box.position, [2, 0.5, -3]);
  assert.ok(near(box.size[0], 2 * WALK_RADIUS));
  assert.ok(near(box.size[1], 1.8));
  assert.ok(near(box.size[2], 2 * WALK_RADIUS));
  assert.deepEqual(box.center, [2, 0.5 + 0.9, -3]);
  assert.ok(near(box.eye[1], 0.5 + WALK_EYE_HEIGHT));
  // Yaw 0 faces -Z: nose at eye height, past the front face.
  assert.ok(near(box.noseBase[2], -3 - WALK_RADIUS));
  assert.ok(near(box.noseTip[2], -3 - WALK_RADIUS - 0.5));
  assert.ok(near(box.noseTip[1], box.eye[1]));
  assert.ok(near(box.noseTip[0], 2));
  // 8 corners, bottom ring at feet, top ring at head height,
  // 12 box edges.
  assert.equal(box.corners.length, 8);
  assert.ok(box.corners.slice(0, 4).every((c) => near(c[1], 0.5)));
  assert.ok(box.corners.slice(4).every((c) => near(c[1], 0.5 + 1.8)));
  assert.equal(box.edges.length, 12);
  const xs = box.corners.map((c) => c[0]);
  assert.ok(near(Math.max(...xs) - Math.min(...xs), 2 * WALK_RADIUS));
});

test('player box: turns with yaw and scales with the player', () => {
  // Yaw +90° faces +X: nose points +X, box extents swap axes
  // in world space (still diameter square, corners rotated).
  const turned = walkPlayerBox(createWalkthrough({
    position: [0, 0, 0], yaw: Math.PI / 2,
  }));
  assert.ok(turned.forward[0] > 0.99 && near(turned.forward[2], 0, 1e-9));
  assert.ok(near(turned.noseTip[0], WALK_RADIUS + 0.5));
  assert.ok(near(turned.noseTip[2], 0, 1e-9));
  // Front-right corner (index 0) sits ahead (+X) and right (+Z
  // when facing +X) of the centre.
  assert.ok(turned.corners[0][0] > 0 && turned.corners[0][2] > 0);
  // Pitch does not tilt the nose (heading reads in Top view).
  const pitched = walkPlayerBox(createWalkthrough({
    position: [0, 0, 0], yaw: 0, pitch: 1,
  }));
  assert.ok(near(pitched.noseTip[1], pitched.eye[1]));
  // 1/10 player: every dimension a tenth.
  const small = walkPlayerBox(createWalkthrough({
    position: [1, 0, 1], yaw: 0, scale: 0.1,
  }));
  assert.ok(near(small.size[0], 0.07));
  assert.ok(near(small.size[1], 0.18));
  assert.ok(near(small.eye[1], 0.17));
  assert.ok(near(small.noseLength, 0.05));
  assert.ok(near(small.noseTip[2], 1 - 0.035 - 0.05));
});

test('player box wiring: other panes only, live, overlay-only', () => {
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /updateWalkPlayerOverlays/);
  assert.match(app, /walkPlayerBox\(walk\.state\)/);
  assert.match(app, /pane\.id === walk\.paneId \? null : box/);
  // Cleared on exit; pointer input outside the walk pane is
  // swallowed so the visible stacked panes stay view-only.
  assert.match(app, /setWalkthroughPlayer\(null\)/);
  assert.match(app, /pane\.element\.contains\(event\.target\)/);
  const view = source('../src/view/three-view.js');
  assert.match(view, /setWalkthroughPlayer\(box\)/);
  assert.match(view, /WALK_PLAYER_COLOR/);
  assert.match(view, /RENDER_ORDER\.walkPlayer/);
  // Never pickable: the overlay group is not a pick list.
  assert.doesNotMatch(view, /pickMeshes\.push\(fill\)/);
  assert.ok(WALK_PLAYER_COLOR.startsWith('#'));
});
