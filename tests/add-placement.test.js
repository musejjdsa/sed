// Add primitives land in the current view (v1.78.0): Box/Sphere/
// Cylinder/Plane/Circle centre on the active pane, successive
// adds step sideways instead of stacking, grounded when the
// ground is in frame, ortho depth preserved, Perspective at the
// orbit target. Pure model in add-placement.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ADD_PLACEMENT_SLOTS, primitivePlacement,
} from '../src/model/add-placement.js';
import { pointInView } from '../src/model/duplicate-placement.js';
import { Store } from '../src/app/store.js';

// Front view panned far from the origin: 12m wide x 9m tall,
// centre (10, 1, 7) — depth (Z) is 7, not 0.
const frontInfo = {
  view: 'front',
  center: [10, 1, 7],
  viewHeight: 9,
  viewWidth: 12,
  aspect: 12 / 9,
  u: [1, 0, 0],
  v: [0, 1, 0],
};

test('front view: centred in view, grounded, depth preserved', () => {
  assert.deepEqual(primitivePlacement(frontInfo), [10, 1, 7]);
  // Plane/Circle lie on the ground at the same centre/depth.
  assert.deepEqual(
    primitivePlacement(frontInfo, { centerY: 0, halfHeight: 0 }),
    [10, 0, 7],
  );
});

test('successive adds step sideways, alternating around centre', () => {
  const positions = ADD_PLACEMENT_SLOTS.map((_, sequence) => (
    primitivePlacement(frontInfo, { sequence })
  ));
  assert.deepEqual(
    positions.map(([x]) => x),
    [10, 12.2, 7.8, 14.4, 5.6],
  );
  // No two stack, and every whole 2m primitive stays in frame
  // (view spans x 4..16).
  assert.equal(new Set(positions.map(([x]) => x)).size, 5);
  for (const [x, y, z] of positions) {
    assert.ok(x - 1 >= 4 && x + 1 <= 16, `x=${x} in frame`);
    assert.equal(y, 1);
    assert.equal(z, 7);
    assert.ok(pointInView([x, y, z], frontInfo));
  }
  // The cycle repeats after the five slots.
  assert.deepEqual(
    primitivePlacement(frontInfo, { sequence: 5 }),
    primitivePlacement(frontInfo, { sequence: 0 }),
  );
});

test('right/rear views: step along screen-right, depth kept', () => {
  const rightInfo = {
    ...frontInfo,
    view: 'right',
    center: [7, 1, -4],
    u: [0, 0, -1],
  };
  assert.deepEqual(primitivePlacement(rightInfo), [7, 1, -4]);
  // Screen-right in Right view is -Z; X (depth) untouched.
  assert.deepEqual(
    primitivePlacement(rightInfo, { sequence: 1 }),
    [7, 1, -6.2],
  );
  const rearInfo = { ...frontInfo, view: 'rear', u: [-1, 0, 0] };
  assert.deepEqual(
    primitivePlacement(rearInfo, { sequence: 1 }),
    [7.8, 1, 7],
  );
});

test('top view: view centre x/z, always grounded', () => {
  const topInfo = {
    ...frontInfo,
    view: 'top',
    center: [10, 5, -3],
    u: [1, 0, 0],
    v: [0, 0, -1],
  };
  assert.deepEqual(primitivePlacement(topInfo), [10, 1, -3]);
  assert.deepEqual(
    primitivePlacement(topInfo, { centerY: 0, halfHeight: 0 }),
    [10, 0, -3],
  );
  assert.deepEqual(
    primitivePlacement(topInfo, { sequence: 2 }),
    [7.8, 1, -3],
  );
});

test('side view away from ground centres on the view', () => {
  // Panned up a tower: ground far below the visible height.
  const highInfo = { ...frontInfo, center: [10, 20, 7] };
  assert.deepEqual(primitivePlacement(highInfo), [10, 20, 7]);
  assert.deepEqual(
    primitivePlacement(highInfo, { centerY: 0, halfHeight: 0 }),
    [10, 20, 7],
  );
});

test('ground near the frame edge lifts just enough to fit whole', () => {
  // View bottom at y=0.5: a grounded box (y 0..2) would clip.
  const lowInfo = { ...frontInfo, center: [10, 5, 7] };
  assert.deepEqual(primitivePlacement(lowInfo), [10, 1.5, 7]);
  // The flat plane at y=0 is below this frame entirely, so it
  // centres on the view instead.
  assert.deepEqual(
    primitivePlacement(lowInfo, { centerY: 0, halfHeight: 0 }),
    [10, 5, 7],
  );
  // One metre lower and the plane's ground line is in frame.
  const lowerInfo = { ...frontInfo, center: [10, 4, 7] };
  assert.deepEqual(
    primitivePlacement(lowerInfo, { centerY: 0, halfHeight: 0 }),
    [10, 0, 7],
  );
});

test('narrow view shrinks the step so adds stay in frame', () => {
  const narrowInfo = { ...frontInfo, viewWidth: 4, viewHeight: 3 };
  const positions = ADD_PLACEMENT_SLOTS.map((_, sequence) => (
    primitivePlacement(narrowInfo, { sequence })
  ));
  assert.deepEqual(positions.map(([x]) => x), [10, 10.5, 9.5, 11, 9]);
  for (const [x] of positions) {
    assert.ok(x - 1 >= 8 && x + 1 <= 12, `x=${x} in frame`);
  }
  // Narrower than the primitive: centre every add.
  const tinyInfo = { ...frontInfo, viewWidth: 1.5 };
  assert.deepEqual(
    primitivePlacement(tinyInfo, { sequence: 1 }),
    [10, 1, 7],
  );
});

// Perspective: camera on +Z of the orbit target, looking -Z.
const perspInfo = {
  view: 'perspective',
  center: [10, 1, -2],
  viewHeight: 20,
  viewWidth: 20,
  aspect: 1,
  cameraPosition: [10, 1, 8],
  cameraRight: [1, 0, 0],
  cameraUp: [0, 1, 0],
  cameraForward: [0, 0, -1],
  fovDeg: 90,
};

test('perspective: orbit target x/z, grounded, steps camera-right', () => {
  assert.deepEqual(primitivePlacement(perspInfo), [10, 1, -2]);
  assert.deepEqual(
    primitivePlacement(perspInfo, { centerY: 0, halfHeight: 0 }),
    [10, 0, -2],
  );
  assert.deepEqual(
    primitivePlacement(perspInfo, { sequence: 1 }),
    [12.2, 1, -2],
  );
  assert.ok(pointInView(
    primitivePlacement(perspInfo, { sequence: 3 }), perspInfo,
  ));
});

test('perspective target high above ground centres on target', () => {
  const highInfo = {
    ...perspInfo,
    center: [0, 20, 0],
    cameraPosition: [0, 20, 10],
    fovDeg: 45,
  };
  assert.deepEqual(primitivePlacement(highInfo), [0, 20, 0]);
});

test('perspective step out of frustum falls back to centred', () => {
  // Claimed view width is generous, but the actual frustum is
  // narrow: the sideways step would leave it, centre does not.
  const narrowInfo = { ...perspInfo, fovDeg: 10 };
  assert.deepEqual(
    primitivePlacement(narrowInfo, { sequence: 1 }),
    [10, 1, -2],
  );
});

test('no pane info falls back to grounded origin, still stepping', () => {
  assert.deepEqual(primitivePlacement(null), [0, 1, 0]);
  assert.deepEqual(primitivePlacement(null, { sequence: 1 }), [1, 1, 0]);
  assert.deepEqual(
    primitivePlacement(undefined, { centerY: 0, halfHeight: 0 }),
    [0, 0, 0],
  );
  assert.deepEqual(
    primitivePlacement({ center: [5, 3, -2] }),
    [5, 1, -2],
  );
});

// --- store integration -------------------------------------------------

test('store: every Add primitive lands in the active view', () => {
  const store = new Store();
  store.activePaneInfo = () => ({
    view: 'front',
    center: [20, 1, 3],
    viewHeight: 9,
    viewWidth: 12,
    aspect: 12 / 9,
    u: [1, 0, 0],
    v: [0, 1, 0],
  });
  const ids = [
    store.addBox(),
    store.addSphere(),
    store.addCylinder(),
    store.addPlane(),
    store.addCircle(),
  ];
  const positions = ids.map((id) => store.scene.nodes[id].position);
  assert.deepEqual(positions, [
    [20, 1, 3],
    [22.2, 1, 3],
    [17.8, 1, 3],
    [24.4, 0, 3],
    [15.6, 0, 3],
  ]);
  // All within the view (x 14..26), none stacked, last selected.
  assert.equal(new Set(positions.map(([x]) => x)).size, 5);
  assert.deepEqual(store.selection.nodes, [ids.at(-1)]);
  assert.match(store.status, /^Added Circle/);
});

test('store: top-view adds ground at the view centre', () => {
  const store = new Store();
  store.activePaneInfo = () => ({
    view: 'top',
    center: [-8, 4, 12],
    viewHeight: 9,
    viewWidth: 12,
    aspect: 12 / 9,
    u: [1, 0, 0],
    v: [0, 0, -1],
  });
  const box = store.addBox();
  assert.deepEqual(store.scene.nodes[box].position, [-8, 1, 12]);
  const plane = store.addPlane();
  assert.deepEqual(store.scene.nodes[plane].position, [-5.8, 0, 12]);
});

test('store: no pane info still adds grounded, successive offset', () => {
  const store = new Store();
  const a = store.addBox();
  const b = store.addBox();
  assert.deepEqual(store.scene.nodes[a].position, [0, 1, 0]);
  assert.deepEqual(store.scene.nodes[b].position, [1, 1, 0]);
  // A fresh scene centres the first add again.
  store.newScene();
  const c = store.addBox();
  assert.deepEqual(store.scene.nodes[c].position, [0, 1, 0]);
});
