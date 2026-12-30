// Transform gizmo: drag math (gizmo.js) + store application to
// object/group/element/reference selections.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  fitGizmoToViewport, gizmoHandles, pickGizmoHandle, rayAxisParam,
  rayPlanePoint, rotationAngleDelta, scaleFactorFromDistances,
  snapValue, pickFaceArrow, faceArrowDragDistance,
  GIZMO_FIT_PADDING_PX,
} from '../src/view/gizmo.js';
import { Store } from '../src/app/store.js';
import {
  addReference, nodeCentroidWorld, worldMatrix, worldPosition,
} from '../src/model/scene-model.js';
import { transformPoint } from '../src/model/mat4.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => close(c, b[i], eps));

test('ray-axis projection: closest param along the axis line', () => {
  // Ray straight down -z at x=2: closest point on the X axis is x=2.
  assert.ok(close(rayAxisParam([2, 3, 10], [0, 0, -1], [0, 0, 0], [1, 0, 0]), 2));
  // Offset axis point shifts the parameter origin.
  assert.ok(close(rayAxisParam([2, 3, 10], [0, 0, -1], [1, 0, 0], [1, 0, 0]), 1));
  // Ray parallel to the axis: no usable parameter.
  assert.equal(rayAxisParam([0, 3, 10], [1, 0, 0], [0, 0, 0], [1, 0, 0]), null);
  // Regression: a Three.js-Vector3-shaped axis ({x,y,z}, not an
  // indexed array) must refuse as null, never return NaN — NaN
  // here once made every face-arrow drag silently dead.
  assert.equal(
    rayAxisParam([0, 0, 10], [0, 0, -1], [0, 0, 1], { x: 0, y: 0, z: 1 }),
    null,
  );
  assert.equal(rayAxisParam([0, 0, 10], [0, 0, -1], [0, 0, 1], [0, 0, NaN]), null);
});

test('face arrow picking: shaft, hub, tip, and camera-facing dot', () => {
  const centre = { x: 100, y: 100 };
  const base = { x: 109, y: 100 };
  const tip = { x: 172, y: 100 };
  assert.ok(pickFaceArrow(centre, base, tip, 140, 108)); // shaft
  assert.ok(pickFaceArrow(centre, base, tip, 100, 112)); // hub
  assert.ok(pickFaceArrow(centre, base, tip, 186, 100)); // tip cone
  assert.equal(pickFaceArrow(centre, base, tip, 140, 130), false);
  // Normal at the camera: base/tip project onto the centre dot,
  // which still picks within the hub radius.
  assert.ok(pickFaceArrow(centre, centre, centre, 110, 100));
  assert.equal(pickFaceArrow(centre, centre, centre, 130, 100), false);
});

test('face arrow drag distance: axis param, screen fallback, refusal', () => {
  assert.ok(close(faceArrowDragDistance({
    startParam: 1, param: 1.5, startY: 100, currentY: 90,
    metresPerPixel: 0.01,
  }), 0.5));
  // Normal at the camera (startParam null): drag up = along the
  // normal, down = against it, scaled by metres-per-pixel.
  assert.ok(close(faceArrowDragDistance({
    startParam: null, param: null, startY: 100, currentY: 50,
    metresPerPixel: 0.01,
  }), 0.5));
  assert.ok(close(faceArrowDragDistance({
    startParam: null, param: null, startY: 100, currentY: 130,
    metresPerPixel: 0.01,
  }), -0.3));
  assert.equal(faceArrowDragDistance({
    startParam: 1, param: null, startY: 100, currentY: 50,
    metresPerPixel: 0.01,
  }), null);
});

test('ray-plane point and rotation angle from drag plane', () => {
  assert.ok(closeVec(
    rayPlanePoint([0, 0, 10], [0, 0, -1], [0, 0, 0], [0, 0, 1]),
    [0, 0, 0],
  ));
  assert.equal(rayPlanePoint([0, 0, 10], [1, 0, 0], [0, 0, 0], [0, 0, 1]), null);
  // About +Z, +X -> +Y is +90° (right-hand rule); reverse is -90°.
  assert.ok(close(rotationAngleDelta([0, 0, 0], 2, [1, 0, 5], [0, 1, -3]), 90));
  assert.ok(close(rotationAngleDelta([0, 0, 0], 2, [0, 1, 0], [1, 0, 0]), -90));
  // About +Y, +Z -> +X is +90°.
  assert.ok(close(rotationAngleDelta([1, 1, 1], 1, [1, 9, 2], [2, -4, 1]), 90));
  assert.equal(rotationAngleDelta([0, 0, 0], 2, [0, 0, 1], [1, 0, 0]), null);
});

test('scale factor from distances clamps; snap increments', () => {
  assert.ok(close(scaleFactorFromDistances(2, 3), 1.5));
  assert.ok(close(scaleFactorFromDistances(2, -1), 0.05)); // clamped
  assert.equal(scaleFactorFromDistances(0, 1), null);
  assert.ok(close(snapValue(1.24, 0.5), 1));
  assert.ok(close(snapValue(37, 15), 30));
  assert.ok(close(snapValue(1.26, 0.1), 1.3));
  assert.ok(close(snapValue(1.234, 0), 1.234)); // snap off
});

test('handle layout per mode and screen-space picking priority', () => {
  const move = gizmoHandles('move');
  assert.deepEqual(
    move.map((h) => h.id),
    ['axis-0', 'axis-1', 'axis-2', 'plane-01', 'plane-12', 'plane-02', 'center'],
  );
  assert.deepEqual(gizmoHandles('rotate').map((h) => h.id),
    ['ring-0', 'ring-1', 'ring-2']);
  assert.equal(gizmoHandles('bogus').length, 0);
  // Project unit handles at 100px/unit about (100,100), y flipped.
  const projected = move.map((handle) => ({
    handle,
    points: handle.points.map(([x, y]) => ({ x: 100 + x * 100, y: 100 - y * 100 })),
    tip: handle.tip
      ? { x: 100 + handle.tip[0] * 100, y: 100 - handle.tip[1] * 100 }
      : null,
  }));
  assert.equal(pickGizmoHandle(projected, 190, 100)?.id, 'axis-0');
  assert.equal(pickGizmoHandle(projected, 100, 100)?.id, 'center');
  assert.equal(pickGizmoHandle(projected, 128, 72)?.id, 'plane-01');
  assert.equal(pickGizmoHandle(projected, 10, 10), null);
});

test('gizmo toggle: same tool off, cleave and gizmo exclude each other', () => {
  const store = new Store();
  const [box] = Object.values(store.scene.nodes);
  store.selectNodes([box.id]);
  store.setGizmoMode('move');
  assert.equal(store.gizmoMode, 'move');
  store.setGizmoMode('move');
  assert.equal(store.gizmoMode, null);
  store.setGizmoMode('rotate');
  assert.equal(store.armCleave(), true);
  assert.equal(store.gizmoMode, null);
  store.setGizmoMode('scale');
  assert.equal(store.cleaveArmed, false);
  store.setGizmoMode(null);
  assert.equal(store.gizmoMode, null);
});

test('gizmo move/rotate/scale an object about its centroid', () => {
  const store = new Store();
  const [box] = Object.values(store.scene.nodes);
  store.selectNodes([box.id]);
  store.setGizmoMode('move');
  const centroid = store.gizmoCentroid();
  assert.ok(closeVec(centroid, [-1.75, 1, 0]));
  assert.equal(store.applyGizmoTransform({
    kind: 'move', delta: [1, 0.5, 0], centroid,
  }), true);
  assert.ok(closeVec(worldPosition(store.scene, box.id), [-0.75, 1.5, 0]));
  // Rotate 90° about Y through the centroid: position orbits the
  // centroid (here it is the centroid, so it stays) and the node
  // spins in place.
  const centre = store.gizmoCentroid();
  store.applyGizmoTransform({
    kind: 'rotate', axis: 1, degrees: 90, centroid: centre,
  });
  assert.ok(closeVec(worldPosition(store.scene, box.id), [-0.75, 1.5, 0]));
  assert.ok(close(Math.abs(store.scene.nodes[box.id].rotationDeg[1]), 90));
  // Scale X by 2 about the centroid bakes into vertices.
  const before = nodeCentroidWorld(store.scene, box.id);
  store.applyGizmoTransform({
    kind: 'scale', axes: [0], factor: 2, centroid: before,
  });
  const matrix = worldMatrix(store.scene, box.id);
  const xs = store.scene.nodes[box.id].mesh.vertices
    .map((v) => transformPoint(matrix, v)[0]);
  assert.ok(close(Math.max(...xs) - Math.min(...xs), 4, 1e-6));
  assert.ok(closeVec(nodeCentroidWorld(store.scene, box.id), before, 1e-6));
});

test('gizmo transforms an element set about its combined centroid', () => {
  const store = new Store();
  const [box] = Object.values(store.scene.nodes);
  store.setMode('face');
  store.selectElements([{ kind: 'face', nodeId: box.id, index: 4 }]); // top
  store.setGizmoMode('rotate');
  const centroid = store.gizmoCentroid();
  assert.ok(closeVec(centroid, [-1.75, 2, 0]));
  store.applyGizmoTransform({
    kind: 'rotate', axis: 2, degrees: 90, centroid,
  });
  // Top face rotated about Z through its centroid: centroid fixed,
  // face now vertical (x extent ~0, y extent 2).
  assert.ok(closeVec(store.selectionCentroidWorld(), centroid, 1e-6));
  const ring = store.scene.nodes[box.id].mesh.faces[4]
    .map((vi) => store.scene.nodes[box.id].mesh.vertices[vi]);
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  assert.ok(close(Math.max(...xs) - Math.min(...xs), 0, 1e-6));
  assert.ok(close(Math.max(...ys) - Math.min(...ys), 2, 1e-6));
});

test('reference plane: move/rotate gizmo, no scale gizmo; locked hides', () => {
  const store = new Store();
  const id = addReference(store.scene, {
    image: 'data:image/png;base64,x', aspect: 1, width: 2, view: 'front',
  });
  store.selectNodes([id]);
  store.setGizmoMode('scale');
  assert.equal(store.gizmoCentroid(), null);
  store.setGizmoMode('move');
  assert.ok(store.gizmoCentroid());
  store.applyGizmoTransform({
    kind: 'move', delta: [1, 0, 0], centroid: store.gizmoCentroid(),
  });
  assert.ok(close(worldPosition(store.scene, id)[0], 1));
  store.scene.nodes[id].locked = true;
  assert.equal(store.gizmoCentroid(), null);
});

test('cancel gizmo drag restores the exact pre-drag scene', () => {
  const store = new Store();
  const [box] = Object.values(store.scene.nodes);
  store.selectNodes([box.id]);
  store.setGizmoMode('move');
  const snapshot = store.beginGizmoDrag();
  const before = JSON.stringify(store.scene);
  store.beginHistory();
  store.applyGizmoTransform({
    kind: 'move', delta: [3, 0, 0], centroid: store.gizmoCentroid(),
  });
  assert.notEqual(JSON.stringify(store.scene), before);
  store.cancelGizmoDrag(snapshot, true);
  assert.equal(JSON.stringify(store.scene), before);
  assert.equal(store.undoStack.length, 0);
});

// Screen offsets of the Move handles in a front ortho view at
// the standard 88px tip size: X tip right, green Y tip up,
// Z tip toward camera (projects to centre). Zoom level does
// not change these — the gizmo is screen-constant — so the
// same offsets cover zoomed-in ortho and perspective alike.
const moveOffsetsFront = () => gizmoHandles('move').flatMap((h) => (
  [...h.points, ...(h.tip ? [h.tip] : [])]
    .map(([x, y]) => ({ x: x * 88, y: -y * 88 }))
));

test('fit: gizmo comfortably inside pane is untouched', () => {
  const fit = fitGizmoToViewport({
    centre: { x: 400, y: 300 }, offsets: moveOffsetsFront(),
    width: 800, height: 600,
  });
  assert.deepEqual(fit.centre, { x: 400, y: 300 });
  assert.equal(fit.scale, 1);
  assert.equal(fit.shifted, false);
});

test('fit: green Y tip near top edge shifts centre down, tip inside', () => {
  // Zoomed in, centroid 60px from the top: centre clamp (56px)
  // passes, but the Y tip at -84px would sit at y=-24, off-pane.
  const offsets = moveOffsetsFront();
  const fit = fitGizmoToViewport({
    centre: { x: 400, y: 60 }, offsets, width: 800, height: 600,
  });
  assert.equal(fit.scale, 1);
  assert.ok(fit.shifted);
  for (const o of offsets) {
    assert.ok(fit.centre.x + o.x >= GIZMO_FIT_PADDING_PX);
    assert.ok(fit.centre.x + o.x <= 800 - GIZMO_FIT_PADDING_PX);
    assert.ok(fit.centre.y + o.y >= GIZMO_FIT_PADDING_PX);
    assert.ok(fit.centre.y + o.y <= 600 - GIZMO_FIT_PADDING_PX);
  }
  // Minimum shift: centre moves only as far as the tip needs.
  assert.ok(close(fit.centre.y, GIZMO_FIT_PADDING_PX + 0.96 * 88, 1e-6));
  assert.equal(fit.centre.x, 400);
});

test('fit: X tip near right edge and centre near corner both fit', () => {
  const offsets = moveOffsetsFront();
  for (const centre of [{ x: 770, y: 300 }, { x: 30, y: 30 }]) {
    const fit = fitGizmoToViewport({
      centre, offsets, width: 800, height: 600,
    });
    assert.equal(fit.scale, 1);
    for (const o of offsets) {
      assert.ok(fit.centre.x + o.x >= GIZMO_FIT_PADDING_PX - 1e-9);
      assert.ok(fit.centre.x + o.x <= 800 - GIZMO_FIT_PADDING_PX + 1e-9);
      assert.ok(fit.centre.y + o.y >= GIZMO_FIT_PADDING_PX - 1e-9);
      assert.ok(fit.centre.y + o.y <= 600 - GIZMO_FIT_PADDING_PX + 1e-9);
    }
  }
});

test('fit: short stacked pane shrinks gizmo so tips fit', () => {
  // Rotate rings span ±0.88*88 ≈ ±77px; a 150px-tall pane
  // cannot hold them at full size with padding.
  const offsets = gizmoHandles('rotate').flatMap((h) => (
    h.points.map(([x, y]) => ({ x: x * 88, y: -y * 88 }))
  ));
  const fit = fitGizmoToViewport({
    centre: { x: 200, y: 75 }, offsets, width: 400, height: 150,
  });
  assert.ok(fit.scale < 1);
  for (const o of offsets) {
    assert.ok(fit.centre.y + o.y * fit.scale
      >= GIZMO_FIT_PADDING_PX - 1e-9);
    assert.ok(fit.centre.y + o.y * fit.scale
      <= 150 - GIZMO_FIT_PADDING_PX + 1e-9);
    assert.ok(fit.centre.x + o.x * fit.scale
      >= GIZMO_FIT_PADDING_PX - 1e-9);
    assert.ok(fit.centre.x + o.x * fit.scale
      <= 400 - GIZMO_FIT_PADDING_PX + 1e-9);
  }
});

test('fit: degenerate input passes through', () => {
  assert.deepEqual(
    fitGizmoToViewport({ centre: { x: 1, y: 2 }, offsets: [], width: 0, height: 0 }),
    { centre: { x: 1, y: 2 }, scale: 1, shifted: false },
  );
  assert.equal(fitGizmoToViewport().scale, 1);
});
