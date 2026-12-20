// Vertex-based drag snapping: pure solver (drag-snap.js) +
// candidate builders (scene-model.js). A drag lands by the
// selection's nearest vertex when one is close to a grid
// intersection, else by the centroid fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DRAG_SNAP_THRESHOLD_CELLS, solveDragSnap, solveAxisDragSnap,
} from '../src/model/drag-snap.js';
import {
  createScene, addBox, groupNodes,
  snapCandidatesForNodes, snapCandidatesForTargets,
  snapCandidatesForSelection,
} from '../src/model/scene-model.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => close(c, b[i], eps));

const vertex = (point, index = 0) => ({
  point, kind: 'vertex', label: `vertex ${index} of Box`, nodeId: 'n1', index,
});
const centroid = (point) => ({
  point, kind: 'centroid', label: 'centroid', fallback: true,
});

test('cube top-down: corner snaps at a half-cell centre offset', () => {
  // Cube centre at x/z = 0.5 (half-cell), corners at -0.3/1.3.
  // Dragging +0.62 puts the far corners at 1.92 (0.08 from the
  // x/z=2 grid lines) and the centre at 1.12 (0.12 from x/z=1):
  // the corner correction is smallest in the XZ (Top) plane.
  const corners = [];
  for (const x of [-0.3, 1.3]) {
    for (const z of [-0.3, 1.3]) corners.push(vertex([x, 2, z], corners.length));
  }
  const { delta, snap } = solveDragSnap({
    candidates: [...corners, centroid([0.5, 1, 0.5])],
    delta: [0.62, 0, 0.62],
    axes: [0, 2],
    cell: 1,
  });
  // Corner (1.3, 1.3) + delta = (1.92, 1.92) -> corrected to (2, 2).
  assert.ok(closeVec(delta, [0.7, 0, 0.7]));
  assert.equal(snap.kind, 'vertex');
  assert.ok(closeVec(snap.point, [2, 2, 2]));
  // The centre ends off-grid (1.2): the corner did the snapping.
  assert.ok(close(0.5 + delta[0], 1.2));
});

test('nearest candidate wins; depth breaks coincident ties', () => {
  const candidates = [
    vertex([0.2, 0, 0], 1), // correction -0.2 in x
    vertex([0.9, 2, 0], 2), // correction +0.1 in x (top of pair)
    vertex([0.9, 0, 0], 3), // same correction, bottom of pair
    centroid([5.5, 1, 5.5]),
  ];
  const { delta, snap } = solveDragSnap({
    candidates, delta: [0, 0, 0], axes: [0, 2], cell: 1,
    tieDepth: { axis: 1, sign: 1 },
  });
  assert.ok(closeVec(delta, [0.1, 0, 0]));
  assert.equal(snap.index, 2); // top vertex named, not the occluded one
});

test('beyond threshold: no vertex snap, centroid fallback lands it', () => {
  // Vertex at 0.45 needs a 0.45 correction (> 0.35 threshold);
  // the centroid fallback is eligible at any distance.
  const { delta, snap } = solveDragSnap({
    candidates: [vertex([0.45, 0, 0.45]), centroid([2.45, 1, 2.45])],
    delta: [0, 0, 0], axes: [0, 2], cell: 1,
  });
  assert.equal(snap.kind, 'centroid');
  assert.equal(snap.fallback, true);
  assert.ok(closeVec(delta, [-0.45, 0, -0.45]));
  // Threshold is in cells: at cell 0.3 the same vertex is out too.
  const small = solveDragSnap({
    candidates: [vertex([0.14, 0, 0])],
    delta: [0, 0, 0], axes: [0, 2], cell: 0.3,
  });
  assert.equal(small.snap, null);
  assert.ok(closeVec(small.delta, [0, 0, 0]));
  assert.equal(DRAG_SNAP_THRESHOLD_CELLS, 0.35);
});

test('centroid wins when its correction is smallest', () => {
  const { snap } = solveDragSnap({
    candidates: [vertex([0.3, 0, 0]), centroid([2.05, 1, 0])],
    delta: [0, 0, 0], axes: [0, 2], cell: 1,
  });
  assert.equal(snap.kind, 'centroid');
});

test('axis snap: nearest vertex coordinate to a grid plane', () => {
  // Gizmo Move X: dragging +0.35 puts vertex x=0.55 at 0.9,
  // 0.1 short of the x=1 plane; centroid x=0.05 would need 0.6.
  const { amount, snap } = solveAxisDragSnap({
    candidates: [vertex([0.55, 2, 0], 4), centroid([0.05, 1, 0])],
    axis: 0, amount: 0.35, cell: 1,
  });
  assert.ok(close(amount, 0.45));
  assert.equal(snap.index, 4);
  assert.ok(close(snap.point[0], 1));
  // Beyond threshold on every vertex: centroid fallback.
  const fallback = solveAxisDragSnap({
    candidates: [vertex([0.5, 0, 0]), centroid([0.5, 1, 0])],
    axis: 0, amount: 0, cell: 1,
  });
  assert.equal(fallback.snap.kind, 'centroid');
  // No candidates / bad cell: raw amount passes through.
  assert.equal(solveAxisDragSnap({
    candidates: [], axis: 0, amount: 0.37, cell: 1,
  }).amount, 0.37);
  assert.equal(solveDragSnap({
    candidates: [vertex([0, 0, 0])], delta: [0.2, 0, 0], axes: [0, 2], cell: 0,
  }).snap, null);
});

test('candidate builders: nodes, group, elements, selection', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'Box A', position: [0.5, 1, 0.5] });
  const b = addBox(scene, { name: 'Box B', position: [4, 1, 0] });

  const nodeCandidates = snapCandidatesForNodes(scene, [a]);
  const vertices = nodeCandidates.filter((c) => c.kind === 'vertex');
  assert.equal(vertices.length, 8);
  assert.ok(vertices.every((c) => c.label.endsWith('of Box A')));
  assert.ok(nodeCandidates.some((c) => c.kind === 'origin'));
  const fallbacks = nodeCandidates.filter((c) => c.fallback);
  assert.equal(fallbacks.length, 1);
  assert.ok(closeVec(fallbacks[0].point, [0.5, 1, 0.5]));

  // Group expands to descendant vertices (both boxes).
  const group = groupNodes(scene, [a, b]);
  const groupCandidates = snapCandidatesForNodes(scene, [group]);
  assert.equal(
    groupCandidates.filter((c) => c.kind === 'vertex').length, 16,
  );

  // Element targets: only the element's vertices + centroid.
  const elementCandidates = snapCandidatesForTargets(
    scene, [{ nodeId: a, indices: [0, 1] }],
  );
  assert.equal(
    elementCandidates.filter((c) => c.kind === 'vertex').length, 2,
  );
  assert.equal(elementCandidates.filter((c) => c.fallback).length, 1);

  // Selection builder honours an explicit gizmo centroid.
  const selectionCandidates = snapCandidatesForSelection(
    scene, { nodes: [a], elements: [] }, [9, 9, 9],
  );
  assert.ok(closeVec(
    selectionCandidates.find((c) => c.fallback).point, [9, 9, 9],
  ));
});
