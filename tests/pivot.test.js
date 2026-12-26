// Custom pivot (v1.36.0): rotate/scale about a placed world
// point instead of the selection centroid, pivot marker drag
// snapping (vertex / Shift alignment / grid), Set Origin to
// Pivot, and layout persistence (never scene JSON).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, addReference, groupNodes,
  duplicateLinkedNode, isInstance, serializeScene,
  setOriginToPivot, setOriginToPivotWouldChange,
  worldMatrix, worldPosition,
} from '../src/model/scene-model.js';
import {
  normalizePivot, resolvePivotDrag, PIVOT_VERTEX_SNAP_PX,
} from '../src/model/pivot.js';
import { transformPoint } from '../src/model/mat4.js';
import { referenceCorners } from '../src/model/reference.js';
import { normalizeLayout } from '../src/view/layout.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => close(c, b[i], eps));
const worldVerts = (scene, id) => {
  const matrix = worldMatrix(scene, id);
  return scene.nodes[id].mesh.vertices
    .map((vertex) => transformPoint(matrix, vertex));
};

test('normalizePivot: junk falls back to disabled at origin', () => {
  assert.deepEqual(normalizePivot(null), { enabled: false, point: [0, 0, 0] });
  assert.deepEqual(
    normalizePivot({ enabled: true, point: [1, 2, 3] }),
    { enabled: true, point: [1, 2, 3] },
  );
  assert.deepEqual(
    normalizePivot({ enabled: 'yes', point: [1, Number.NaN, 3] }),
    { enabled: false, point: [0, 0, 0] },
  );
});

test('pivot drag snap: exact vertex wins over grid and alignment', () => {
  const { point, snap } = resolvePivotDrag({
    start: [0, 0, 0],
    delta: [0.4, 0.4, 0],
    axes: [0, 1],
    cell: 1,
    snap: true,
    shiftKey: true,
    vertexCandidates: [{
      point: [2, 3, -5], label: 'vertex 0 of Box A',
      screenDistancePx: PIVOT_VERTEX_SNAP_PX,
    }],
    alignmentSources: [{
      point: [0.45, 9, 0], kind: 'vertex', label: 'vertex 1 of Box A',
      nodeId: 'n1', index: 1,
    }],
    pixelsPerMetre: [100, 100, 100],
  });
  // Exact vertex point, depth included.
  assert.deepEqual(point, [2, 3, -5]);
  assert.equal(snap.kind, 'vertex');
  assert.equal(snap.label, 'vertex 0 of Box A');
});

test('pivot drag snap: Shift aligns coordinates, grid takes the rest', () => {
  const aligned = resolvePivotDrag({
    start: [0, 0, 0],
    delta: [0.42, 0.3, 0],
    axes: [0, 1],
    cell: 1,
    snap: true,
    shiftKey: true,
    alignmentSources: [{
      point: [0.5, 9, 0], kind: 'vertex', label: 'vertex 3 of Box B',
      nodeId: 'n2', index: 3,
    }],
    pixelsPerMetre: [100, 100, 100],
  });
  // X aligns exactly to the source (0.08m = 8px correction);
  // Y has no alignment in range and grid-snaps to 0.
  assert.ok(closeVec(aligned.point, [0.5, 0, 0]));
  assert.equal(aligned.snap.kind, 'alignment');
  assert.equal(aligned.snap.alignments[0].axis, 0);
  assert.equal(aligned.snap.alignments[0].value, 0.5);

  const gridded = resolvePivotDrag({
    start: [0.2, 0, 0],
    delta: [0.5, 1.4, 9],
    axes: [0, 1],
    cell: 1,
    snap: true,
  });
  assert.ok(closeVec(gridded.point, [1, 1, 0]));
  assert.equal(gridded.snap.kind, 'grid');

  const free = resolvePivotDrag({
    start: [0.2, 0, 0],
    delta: [0.5, 1.4, 9],
    axes: [0, 1],
    cell: 1,
    snap: false,
  });
  assert.ok(closeVec(free.point, [0.7, 1.4, 0]));
  assert.equal(free.snap, null);
});

test('rotate gizmo + inspector delta turn about the pivot exactly', () => {
  const store = new Store();
  const [boxA] = store.scene.roots; // at [-1.75, 1, 0], 2m cube
  store.selectNodes([boxA]);
  store.setPivot({ enabled: true, point: [0, 1, 0] });
  store.setGizmoMode('rotate');
  // Gizmo sits on the pivot, not the centroid.
  assert.deepEqual(store.gizmoCentroid(), [0, 1, 0]);
  store.setGizmoMode('move');
  assert.ok(closeVec(store.gizmoCentroid(), [-1.75, 1, 0]));
  store.setGizmoMode('rotate');

  // +90° about Y through the pivot: centre (-1.75,1,0) orbits
  // to (0,1,1.75) (right-hand rule about +Y: -X -> +Z).
  // Distance to pivot preserved.
  const before = worldPosition(store.scene, boxA);
  assert.ok(store.applyGizmoTransform({
    kind: 'rotate', axis: 1, degrees: 90, centroid: store.gizmoCentroid(),
  }));
  const after = worldPosition(store.scene, boxA);
  assert.ok(closeVec(after, [0, 1, 1.75], 1e-9), `${after}`);
  assert.ok(close(
    Math.hypot(before[0], before[2]), Math.hypot(after[0], after[2]),
  ));

  // Inspector Rotation delta (node selection) about the pivot:
  // another +90° lands opposite the start.
  assert.ok(store.rotateSelectedAxis(1, 90));
  assert.ok(closeVec(worldPosition(store.scene, boxA), [1.75, 1, 0], 1e-9));
});

test('element rotation delta and scale use the pivot; reset restores centroid', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  // Select one vertex, pivot at the world origin.
  store.selectElements([{ kind: 'vertex', nodeId: boxA, index: 0 }]);
  const vertexBefore = worldVerts(store.scene, boxA)[0];
  store.setPivot({ enabled: true, point: [0, 0, 0] });
  assert.ok(store.rotateSelectedAxis(1, 180));
  const vertexAfter = worldVerts(store.scene, boxA)[0];
  assert.ok(closeVec(
    vertexAfter,
    [-vertexBefore[0], vertexBefore[1], -vertexBefore[2]],
    1e-9,
  ));

  // Scale about the pivot: doubling X doubles distance from it.
  store.selectNodes([boxA]);
  const centreBefore = store.selectionCentroidWorld();
  assert.ok(store.scaleSelectedAxis(0, 2));
  const centreAfter = store.selectionCentroidWorld();
  assert.ok(close(centreAfter[0], centreBefore[0] * 2, 1e-9));

  // Reset: centroid behaviour back, point kept for re-enable.
  assert.ok(store.resetPivot());
  assert.equal(store.pivotPoint(), null);
  assert.deepEqual(store.pivot.point, [0, 0, 0]);
  assert.ok(closeVec(
    store.transformCentreWorld(), store.selectionCentroidWorld(),
  ));
  assert.equal(store.resetPivot(), false); // already reset: no-op
});

test('set pivot to centroid, toggle seeding, numeric axis edit', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  store.selectNodes([boxA]);
  assert.ok(store.setPivotToSelectionCentroid());
  assert.ok(store.pivot.enabled);
  assert.ok(closeVec(store.pivot.point, [-1.75, 1, 0]));
  assert.ok(store.togglePivot()); // off
  assert.equal(store.pivot.enabled, false);
  assert.ok(store.togglePivot()); // on again, point kept
  assert.ok(closeVec(store.pivot.point, [-1.75, 1, 0]));

  // Fresh store: first toggle seeds from the selection centroid
  // instead of the untouched origin default.
  const fresh = new Store();
  fresh.selectNodes([fresh.scene.roots[1]]);
  fresh.togglePivot();
  assert.ok(closeVec(fresh.pivot.point, [1.75, 1, 0]));

  assert.ok(fresh.setPivotAxis(2, 4.5));
  assert.deepEqual(fresh.pivot.point, [1.75, 1, 4.5]);
  assert.equal(fresh.setPivotAxis(2, Number.NaN), false);
});

test('set origin to pivot: appearance identical, origin on pivot', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Box', position: [2, 1, 0] });
  scene.nodes[box].rotationDeg = [0, 30, 0];
  const before = worldVerts(scene, box);
  const pivot = [5, 0, -2];
  assert.ok(setOriginToPivotWouldChange(scene, [box], pivot));
  const result = setOriginToPivot(scene, [box], pivot);
  assert.equal(result.objects, 1);
  assert.ok(closeVec(worldPosition(scene, box), pivot));
  assert.deepEqual(scene.nodes[box].rotationDeg, [0, 30, 0]);
  const after = worldVerts(scene, box);
  before.forEach((vertex, i) => assert.ok(
    closeVec(after[i], vertex, 1e-9), `vertex ${i}`,
  ));
  // Already there: no further change.
  assert.equal(setOriginToPivotWouldChange(scene, [box], pivot), false);
  assert.equal(setOriginToPivot(scene, [box], pivot).nodes, 0);
});

test('set origin to pivot: nested group child, group, reference, instance', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A', position: [0, 1, 0] });
  const b = addBox(scene, { name: 'B', position: [3, 1, 0] });
  const group = groupNodes(scene, [a, b]);
  scene.nodes[group].rotationDeg = [0, 45, 0];
  const pivot = [10, 2, 10];

  // Child inside a rotated group: local position parent-adjusted.
  const childBefore = worldVerts(scene, a);
  setOriginToPivot(scene, [a], pivot);
  assert.ok(closeVec(worldPosition(scene, a), pivot, 1e-9));
  worldVerts(scene, a).forEach((vertex, i) => assert.ok(
    closeVec(vertex, childBefore[i], 1e-9),
  ));

  // The group itself: children keep world transforms.
  const bBefore = worldVerts(scene, b);
  const groupResult = setOriginToPivot(scene, [group], [0, 0, 0]);
  assert.equal(groupResult.groups, 1);
  assert.ok(closeVec(worldPosition(scene, group), [0, 0, 0], 1e-9));
  worldVerts(scene, b).forEach((vertex, i) => assert.ok(
    closeVec(vertex, bBefore[i], 1e-9),
  ));

  // Reference plane: quad corners unchanged in world.
  const ref = addReference(scene, {
    name: 'Ref', position: [1, 2, 3], rotationDeg: [0, 90, 0],
    width: 4, aspect: 2, image: 'data:image/png;base64,x',
  });
  const worldCorners = () => {
    const matrix = worldMatrix(scene, ref);
    return referenceCorners(scene.nodes[ref])
      .map((corner) => transformPoint(matrix, corner));
  };
  const cornersBefore = worldCorners();
  const refResult = setOriginToPivot(scene, [ref], pivot);
  assert.equal(refResult.references, 1);
  assert.ok(closeVec(worldPosition(scene, ref), pivot, 1e-9));
  worldCorners().forEach((corner, i) => assert.ok(
    closeVec(corner, cornersBefore[i], 1e-9),
  ));

  // Instance: made single-user first, sibling untouched.
  const source = addBox(scene, { name: 'Src', position: [-5, 1, 0] });
  const instance = duplicateLinkedNode(scene, source);
  const siblingBefore = worldVerts(scene, source);
  const instResult = setOriginToPivot(scene, [instance], pivot);
  assert.deepEqual(instResult.madeSingleUser, [scene.nodes[instance].name]);
  assert.equal(isInstance(scene, instance), false);
  assert.ok(closeVec(worldPosition(scene, instance), pivot, 1e-9));
  worldVerts(scene, source).forEach((vertex, i) => assert.ok(
    closeVec(vertex, siblingBefore[i], 1e-9),
  ));
});

test('store set origin to pivot: one undo, refusals, no-op', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  store.selectNodes([boxA]);
  // Pivot not enabled: refused, no history.
  assert.equal(store.setOriginToPivotSelected(), null);
  assert.equal(store.undoStack.length, 0);
  store.setPivot({ enabled: true, point: [4, 0, 4] });
  const before = worldVerts(store.scene, boxA);
  const result = store.setOriginToPivotSelected();
  assert.equal(result.objects, 1);
  assert.ok(closeVec(worldPosition(store.scene, boxA), [4, 0, 4]));
  worldVerts(store.scene, boxA).forEach((vertex, i) => assert.ok(
    closeVec(vertex, before[i], 1e-9),
  ));
  // Second run is a no-op with no extra undo step.
  const undoDepth = store.undoStack.length;
  assert.equal(store.setOriginToPivotSelected().nodes, 0);
  assert.equal(store.undoStack.length, undoDepth);
  store.undo();
  assert.ok(closeVec(worldPosition(store.scene, boxA), [-1.75, 1, 0]));
});

test('pivot persists with layout, never in scene JSON', () => {
  const layout = normalizeLayout({
    pivot: { enabled: true, point: [1, 2, 3] },
  }, ['front', 'right', 'rear', 'left', 'top', 'perspective']);
  assert.deepEqual(layout.pivot, { enabled: true, point: [1, 2, 3] });
  const junk = normalizeLayout(
    { pivot: { enabled: true, point: 'nope' } },
    ['front', 'right', 'rear', 'left', 'top', 'perspective'],
  );
  assert.deepEqual(junk.pivot, { enabled: true, point: [0, 0, 0] });

  const store = new Store();
  store.setPivot({ enabled: true, point: [9, 9, 9] });
  assert.ok(!JSON.stringify(serializeScene(store.scene)).includes('pivot'));
});

test('menu: Model > Pivot submenu state', () => {
  const store = new Store();
  const entry = (menus, id) => menus
    .find((menu) => menu.id === 'model').items
    .find((item) => item.id === 'pivot').submenu
    .find((item) => item.id === id);
  let menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'toggle-pivot').checked, false);
  assert.equal(entry(menus, 'pivot-reset').disabled, true);
  assert.equal(entry(menus, 'set-origin-to-pivot').disabled, true);
  assert.equal(entry(menus, 'pivot-to-centroid').disabled, true);

  store.selectNodes([store.scene.roots[0]]);
  store.setPivot({ enabled: true, point: [0, 0, 0] });
  menus = buildMenus(menuStateFromStore(store));
  assert.equal(entry(menus, 'toggle-pivot').checked, true);
  assert.equal(entry(menus, 'pivot-reset').disabled, false);
  assert.equal(entry(menus, 'set-origin-to-pivot').disabled, false);
  assert.equal(entry(menus, 'pivot-to-centroid').disabled, false);
});

test('source wiring: marker drag, inspector fields, layout persistence', () => {
  const read = (path) => readFileSync(
    new URL(`../${path}`, import.meta.url), 'utf8',
  );
  const controller = read('src/app/controller.js');
  assert.match(controller, /tryStartPivotDrag/);
  assert.match(controller, /resolvePivotDrag/);
  assert.match(controller, /cancelPivotDrag/);
  const view = read('src/view/three-view.js');
  assert.match(view, /drawPivot/);
  assert.match(view, /pickPivot/);
  const inspector = read('src/components/inspector-panel.js');
  assert.match(inspector, /data-pivot-axis/);
  assert.match(inspector, /data-set-origin-pivot/);
  const app = read('src/components/modeler-app.js');
  assert.match(app, /this\.layout\.pivot = this\.store\.pivot/);
  assert.match(app, /'set-origin-to-pivot'/);
});
