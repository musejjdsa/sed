// Perspective pan binding + Frame Selection bounds/fit (v1.18.0):
// Shift turns a Perspective navigation drag into a pan, and Frame
// fits the selection (object/group/elements/reference) instead of
// always fitting the whole scene.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  navigationCursor, navigationDragType,
  orthoFrameFrustumHeight, perspectiveFrameRadius,
} from '../src/view/navigation.js';
import {
  addBox, addReference, createScene, createStarterScene,
  frameBoundsWorld, groupNodes, sceneBoundsWorld, selectionBoundsWorld,
} from '../src/model/scene-model.js';

const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => Math.abs(c - b[i]) < eps);
const assertBounds = (bounds, min, max) => {
  assert.ok(bounds, 'bounds exist');
  assert.ok(closeVec(bounds.min, min), `min ${bounds.min} != ${min}`);
  assert.ok(closeVec(bounds.max, max), `max ${bounds.max} != ${max}`);
};

test('navigation: Perspective orbits plain, pans with Shift', () => {
  const persp = { isOrtho: false };
  // Plain navigation drags orbit, unchanged.
  assert.equal(navigationDragType({ ...persp, button: 2 }), 'orbit');
  assert.equal(navigationDragType({ ...persp, button: 1 }), 'orbit');
  assert.equal(navigationDragType({ ...persp, button: 0, altKey: true }), 'orbit');
  assert.equal(navigationDragType({ ...persp, button: 0, spaceDown: true }), 'orbit');
  // Shift turns each of them into a pan.
  assert.equal(
    navigationDragType({ ...persp, button: 2, shiftKey: true }), 'pan',
  );
  assert.equal(
    navigationDragType({ ...persp, button: 1, shiftKey: true }), 'pan',
  );
  assert.equal(navigationDragType({
    ...persp, button: 0, shiftKey: true, altKey: true,
  }), 'pan');
  assert.equal(navigationDragType({
    ...persp, button: 0, shiftKey: true, spaceDown: true,
  }), 'pan');
  // Plain Shift+left stays selection/marquee input, not navigation.
  assert.equal(
    navigationDragType({ ...persp, button: 0, shiftKey: true }), null,
  );
  assert.equal(navigationDragType({ ...persp, button: 0 }), null);
  assert.equal(navigationCursor('pan'), 'grabbing');
  assert.equal(navigationCursor('orbit'), 'grabbing');
  assert.equal(navigationCursor(null), null);
});

test('navigation: ortho panes pan with or without Shift', () => {
  const ortho = { isOrtho: true };
  assert.equal(navigationDragType({ ...ortho, button: 2 }), 'pan');
  assert.equal(
    navigationDragType({ ...ortho, button: 2, shiftKey: true }), 'pan',
  );
  assert.equal(navigationDragType({ ...ortho, button: 1 }), 'pan');
  assert.equal(
    navigationDragType({ ...ortho, button: 0, spaceDown: true }), 'pan',
  );
  assert.equal(
    navigationDragType({ ...ortho, button: 0, shiftKey: true }), null,
  );
});

test('frame bounds: selected object only, scene when nothing selected', () => {
  const scene = createStarterScene();
  const [boxA] = scene.roots;
  const selected = frameBoundsWorld(scene, { nodes: [boxA], elements: [] });
  assert.equal(selected.framedSelection, true);
  assertBounds(selected.bounds, [-2.75, 0, -1], [-0.75, 2, 1]);

  const whole = frameBoundsWorld(scene, { nodes: [], elements: [] });
  assert.equal(whole.framedSelection, false);
  assertBounds(whole.bounds, [-2.75, 0, -1], [2.75, 2, 1]);

  // A stale selection falls back to the scene instead of framing air.
  const stale = frameBoundsWorld(scene, { nodes: ['missing'], elements: [] });
  assert.equal(stale.framedSelection, false);
  assertBounds(stale.bounds, [-2.75, 0, -1], [2.75, 2, 1]);
});

test('frame bounds: group expands to descendants', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-5, 1, 0] });
  const b = addBox(scene, { position: [5, 3, 2] });
  const group = groupNodes(scene, [a, b]);
  assertBounds(
    selectionBoundsWorld(scene, { nodes: [group], elements: [] }),
    [-6, 0, -1], [6, 4, 3],
  );
});

test('frame bounds: elements frame only themselves, not their owner', () => {
  const scene = createScene();
  const box = addBox(scene, { position: [10, 1, 0] });
  // selection.nodes mirrors the owner for element selections; the
  // face bounds must not widen to the whole 2m cube.
  const face = frameBoundsWorld(scene, {
    nodes: [box],
    elements: [{ kind: 'face', nodeId: box, index: 0 }], // front, z = +1
  });
  assert.equal(face.framedSelection, true);
  assertBounds(face.bounds, [9, 0, 1], [11, 2, 1]);

  const vertex = selectionBoundsWorld(scene, {
    nodes: [box],
    elements: [{ kind: 'vertex', nodeId: box, index: 0 }],
  });
  assertBounds(vertex, vertex.min, vertex.min); // a single point
  assert.ok(vertex.min[0] === 9 || vertex.min[0] === 11);

  const edge = selectionBoundsWorld(scene, {
    nodes: [box],
    elements: [{ kind: 'edge', nodeId: box, a: 0, b: 1 }],
  });
  const size = edge.max.map((c, i) => c - edge.min[i]);
  assert.ok(size.filter((c) => c > 0).length <= 2, `edge size ${size}`);
});

test('frame bounds: reference plane corners, hidden rules', () => {
  const scene = createScene();
  addBox(scene, { position: [0, 1, 0] });
  const ref = addReference(scene, {
    width: 4, aspect: 2, position: [5, 3, 0], view: 'front',
  });
  assertBounds(
    selectionBoundsWorld(scene, { nodes: [ref], elements: [] }),
    [3, 2, 0], [7, 4, 0],
  );
  // Visible reference widens the whole-scene frame...
  assertBounds(sceneBoundsWorld(scene), [-1, 0, -1], [7, 4, 1]);
  // ...a hidden one does not, unless it is the explicit selection.
  scene.nodes[ref].visible = false;
  assertBounds(sceneBoundsWorld(scene), [-1, 0, -1], [1, 2, 1]);
  assertBounds(
    selectionBoundsWorld(scene, { nodes: [ref], elements: [] }),
    [3, 2, 0], [7, 4, 0],
  );
});

test('camera fit: small selections zoom in past old scene minimums', () => {
  // A point (single vertex): minimums match the manual zoom clamps.
  assert.equal(orthoFrameFrustumHeight([0, 0, 0], 0, 1, 1), 0.02);
  assert.equal(perspectiveFrameRadius([0, 0, 0], 1), 0.05);
  // A 2x2 face fits tighter than a whole 2m cube / starter scene.
  const faceRadius = perspectiveFrameRadius([2, 2, 0], 1);
  const cubeRadius = perspectiveFrameRadius([2, 2, 2], 1);
  assert.ok(faceRadius < cubeRadius, `${faceRadius} < ${cubeRadius}`);
  assert.ok(faceRadius < 4, 'below the old 4m minimum radius');
  // Ortho fit uses the view-plane axes and aspect.
  assert.equal(orthoFrameFrustumHeight([4, 2, 9], 0, 1, 2), 2.5);
  assert.equal(orthoFrameFrustumHeight([4, 2, 9], 2, 1, 1), 11.25);
});

test('zoom range: clamps, wheel factor, clip planes (v1.83.1)', async () => {
  const nav = await import('../src/view/navigation.js');
  assert.equal(nav.clampOrthoFrustum(0.001), 0.02);
  assert.equal(nav.clampOrthoFrustum(99999), 5000);
  assert.equal(nav.clampPerspRadius(0.001), 0.05);
  assert.equal(nav.clampPerspRadius(99999), 5000);
  assert.ok(nav.wheelZoomFactor(-100) > 1);
  assert.ok(nav.wheelZoomFactor(100) < 1);
  assert.equal(nav.wheelZoomFactor(-10000), nav.wheelZoomFactor(-240));
  assert.ok(Math.abs(nav.wheelZoomFactor(-6.25, 1) - nav.wheelZoomFactor(-100)) < 1e-12);
  assert.ok(nav.perspClipPlanes(0.05).near < 0.01);
  assert.ok(nav.perspClipPlanes(5000).far >= 100000);
  assert.equal(orthoFrameFrustumHeight([0,0,0],0,1,1), 0.02);
  assert.equal(perspectiveFrameRadius([0,0,0],1), 0.05);
});
