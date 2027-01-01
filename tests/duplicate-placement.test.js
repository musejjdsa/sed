// Duplicate placement (v1.70.0): plain/linked duplicates of
// objects, groups and reference planes land in the current view.
// The usual small offset is kept when the copy's bounds centre
// stays inside the active pane; otherwise the copy is shifted to
// the view centre (ortho depth / Top-view height / perspective
// depth preserved). One shared offset for a multi-selection.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  duplicatePlacement, pointInView, unionBounds, boundsCenter,
} from '../src/model/duplicate-placement.js';
import {
  addBox, addReference, groupNodes, nodeBoundsWorld,
} from '../src/model/scene-model.js';
import { Store } from '../src/app/store.js';

const boundsAt = (center, size = 2) => ({
  min: center.map((value) => value - size / 2),
  max: center.map((value) => value + size / 2),
});

// Front view: u = +X right, v = +Y up, 8m wide x 6m tall at origin.
const frontInfo = {
  view: 'front',
  center: [0, 0, 0],
  viewHeight: 6,
  viewWidth: 8,
  aspect: 8 / 6,
  u: [1, 0, 0],
  v: [0, 1, 0],
};

// Top view: u = +X right, v = -Z up.
const topInfo = {
  ...frontInfo, view: 'top', u: [1, 0, 0], v: [0, 0, -1],
};

// Perspective: camera at +Z looking down -Z, 90deg fov, square.
const perspInfo = {
  view: 'perspective',
  center: [0, 0, 0],
  viewHeight: 20,
  viewWidth: 20,
  aspect: 1,
  cameraPosition: [0, 0, 10],
  cameraRight: [1, 0, 0],
  cameraUp: [0, 1, 0],
  cameraForward: [0, 0, -1],
  fovDeg: 90,
};

test('in view: the usual small offset is kept', () => {
  const { offset, recentered } = duplicatePlacement(
    boundsAt([0, 0, 0]), frontInfo,
  );
  assert.deepEqual(offset, [1, 0, 1]);
  assert.equal(recentered, false);
});

test('ortho out of view: centred in the view plane, depth kept', () => {
  const bounds = boundsAt([50, 20, 7]);
  const { offset, recentered } = duplicatePlacement(bounds, frontInfo);
  assert.equal(recentered, true);
  const landed = boundsCenter(bounds).map(
    (value, axis) => value + offset[axis],
  );
  // Screen centre in X/Y; Z (facing axis) only takes the default
  // offset, so the copy keeps the source's depth.
  assert.deepEqual(landed, [0, 0, 8]);
  assert.ok(pointInView(landed, frontInfo));
});

test('top view out of view: height (Y) is preserved', () => {
  const bounds = boundsAt([50, 3, 50]);
  const { offset, recentered } = duplicatePlacement(bounds, topInfo);
  assert.equal(recentered, true);
  const landed = boundsCenter(bounds).map(
    (value, axis) => value + offset[axis],
  );
  assert.deepEqual(landed, [0, 3, 0]);
});

test('offset pushing a near-edge copy out of view recentres it', () => {
  // Source centre inside, but +1 X offset crosses the right edge.
  const { recentered } = duplicatePlacement(
    boundsAt([3.5, 0, 0]), frontInfo,
  );
  assert.equal(recentered, true);
});

test('perspective out of frustum: centred at the same depth', () => {
  const bounds = boundsAt([30, 5, 0]);
  const { offset, recentered } = duplicatePlacement(bounds, perspInfo);
  assert.equal(recentered, true);
  const landed = boundsCenter(bounds).map(
    (value, axis) => value + offset[axis],
  );
  // On the view axis; Z only takes the default offset (depth kept).
  assert.deepEqual(landed, [0, 0, 1]);
  assert.ok(pointInView(landed, perspInfo));
});

test('perspective in frustum keeps the small offset', () => {
  const { offset, recentered } = duplicatePlacement(
    boundsAt([0, 0, 0]), perspInfo,
  );
  assert.deepEqual(offset, [1, 0, 1]);
  assert.equal(recentered, false);
});

test('perspective behind the camera lands on the orbit target', () => {
  const bounds = boundsAt([0, 0, 30]);
  const { offset, recentered } = duplicatePlacement(bounds, perspInfo);
  assert.equal(recentered, true);
  const landed = boundsCenter(bounds).map(
    (value, axis) => value + offset[axis],
  );
  assert.deepEqual(landed, [0, 0, 0]);
});

test('no pane info / bad bounds fall back to the default offset', () => {
  assert.deepEqual(
    duplicatePlacement(boundsAt([50, 50, 50]), null),
    { offset: [1, 0, 1], recentered: false },
  );
  assert.deepEqual(
    duplicatePlacement(null, frontInfo),
    { offset: [1, 0, 1], recentered: false },
  );
  assert.equal(pointInView([0, 0, 0], { view: 'front' }), null);
});

test('unionBounds spans a multi-selection', () => {
  const union = unionBounds([boundsAt([-5, 0, 0]), boundsAt([5, 2, 0]), null]);
  assert.deepEqual(union, { min: [-6, -1, -1], max: [6, 3, 1] });
  assert.equal(unionBounds([]), null);
});

// --- store integration -------------------------------------------------

const storeWithFarBox = () => {
  const store = new Store();
  const box = addBox(store.scene, {
    name: 'Far Box', position: [50, 1, 7],
  });
  store.activePaneInfo = () => frontInfo;
  store.selectNodes([box]);
  return { store, box };
};

test('store: plain duplicate of an out-of-view box lands in view', () => {
  const { store } = storeWithFarBox();
  store.duplicateSelected();
  const [copy] = store.selection.nodes;
  assert.equal(store.scene.nodes[copy].name, 'Far Box (1)');
  const center = boundsCenter(nodeBoundsWorld(store.scene, copy));
  assert.deepEqual(center, [0, 0, 8]);
  assert.match(store.status, /placed in current view/);
});

test('store: linked duplicate lands in view and stays linked', () => {
  const { store, box } = storeWithFarBox();
  store.duplicateLinkedSelected();
  const [copy] = store.selection.nodes;
  assert.equal(
    store.scene.nodes[copy].meshId, store.scene.nodes[box].meshId,
  );
  const center = boundsCenter(nodeBoundsWorld(store.scene, copy));
  assert.deepEqual(center, [0, 0, 8]);
  assert.match(store.status, /placed in current view/);
});

test('store: in-view duplicate keeps the small offset, no note', () => {
  const store = new Store();
  const box = addBox(store.scene, { name: 'Box', position: [0, 1, 0] });
  store.activePaneInfo = () => frontInfo;
  store.selectNodes([box]);
  store.duplicateSelected();
  const [copy] = store.selection.nodes;
  assert.deepEqual(store.scene.nodes[copy].position, [1, 1, 1]);
  assert.doesNotMatch(store.status, /placed in current view/);
});

test('store: group and reference duplicates land in view', () => {
  const store = new Store();
  const box = addBox(store.scene, { name: 'Box', position: [40, 1, 0] });
  const reference = addReference(store.scene, {
    name: 'Blueprint', image: '', aspect: 1, width: 2,
    position: [44, 1, 0],
  });
  const group = groupNodes(store.scene, [box, reference]);
  store.activePaneInfo = () => frontInfo;
  store.selectNodes([group]);
  store.duplicateSelected();
  const [copy] = store.selection.nodes;
  const center = boundsCenter(nodeBoundsWorld(store.scene, copy));
  assert.equal(center[0], 0);
  assert.equal(center[1], 0);
});

test('store: multi-selection shares one offset, layout preserved', () => {
  const store = new Store();
  const a = addBox(store.scene, { name: 'A', position: [40, 1, 0] });
  const b = addBox(store.scene, { name: 'B', position: [44, 1, 0] });
  store.activePaneInfo = () => frontInfo;
  store.selectNodes([a, b]);
  store.duplicateSelected();
  const copies = store.selection.nodes;
  assert.equal(copies.length, 2);
  const centers = copies.map(
    (id) => boundsCenter(nodeBoundsWorld(store.scene, id)),
  );
  // Combined centre on screen centre; 4m separation kept.
  assert.equal((centers[0][0] + centers[1][0]) / 2, 0);
  assert.equal(centers[1][0] - centers[0][0], 4);
});
