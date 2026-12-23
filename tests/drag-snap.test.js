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

// --- Shift alignment snapping (Move gizmo) ------------------------------------
import {
  ALIGNMENT_SNAP_THRESHOLD_PX, solveAlignmentSnap, alignmentSnapStatus,
} from '../src/model/drag-snap.js';
import { alignmentSourceCandidates } from '../src/model/scene-model.js';

const srcVertex = (point, index = 0, nodeId = 'n2', name = 'Box B') => ({
  point, kind: 'vertex', label: `vertex ${index} of ${name}`, nodeId, index,
});

test('alignment: Z axis drag snaps exact to a visible vertex Z', () => {
  // Dragged vertex z=0, raw drag +1.3 -> z=1.3; source z=1.25 is
  // 0.05 away = 5px at 100px/m, inside the 18px threshold.
  const { delta, alignments } = solveAlignmentSnap({
    dragged: [vertex([0, 1, 0], 3)],
    sources: [srcVertex([5, 2, 1.25], 7)],
    axes: [2],
    delta: [0, 0, 1.3],
    pixelsPerMetre: [100, 100, 100],
  });
  assert.ok(close(delta[2], 1.25));
  assert.equal(alignments.length, 1);
  assert.equal(alignments[0].axis, 2);
  assert.ok(close(alignments[0].value, 1.25));
  // Dragged vertex lands exactly on the source coordinate.
  assert.ok(close(alignments[0].dragged.point[2], 1.25));
  assert.equal(
    alignmentSnapStatus(alignments),
    ' · Snap Z = 1.25 (vertex 7 of Box B)',
  );
  assert.equal(ALIGNMENT_SNAP_THRESHOLD_PX, 18);
});

test('alignment: beyond screen threshold no snap, raw delta kept', () => {
  // 0.3m correction at 100px/m = 30px > 18px: no alignment, the
  // caller falls back to grid/free with the raw delta.
  const far = solveAlignmentSnap({
    dragged: [vertex([0, 0, 0], 0)],
    sources: [srcVertex([0, 0, 1.6], 1)],
    axes: [2],
    delta: [0, 0, 1.3],
    pixelsPerMetre: [100, 100, 100],
  });
  assert.equal(far.alignments.length, 0);
  assert.ok(closeVec(far.delta, [0, 0, 1.3]));
  // Same geometry zoomed out (50px/m): 15px, snaps. Threshold
  // is screen-space, not world-space.
  const zoomedOut = solveAlignmentSnap({
    dragged: [vertex([0, 0, 0], 0)],
    sources: [srcVertex([0, 0, 1.6], 1)],
    axes: [2],
    delta: [0, 0, 1.3],
    pixelsPerMetre: [50, 50, 50],
  });
  assert.ok(close(zoomedOut.delta[2], 1.6));
  // Axis pointing at the camera (projects to ~0px/m) never snaps.
  const edgeOn = solveAlignmentSnap({
    dragged: [vertex([0, 0, 0], 0)],
    sources: [srcVertex([0, 0, 1.31], 1)],
    axes: [2],
    delta: [0, 0, 1.3],
    pixelsPerMetre: [100, 100, 0],
  });
  assert.equal(edgeOn.alignments.length, 0);
});

test('alignment: dragged vertices excluded, same-object others allowed', () => {
  const dragged = [vertex([0, 0, 0], 3)]; // n1 vertex 3
  const { alignments } = solveAlignmentSnap({
    dragged,
    sources: [
      // The dragged vertex itself (pre-drag position) must not
      // source its own alignment.
      { ...vertex([0, 0, 1.28], 3) },
      // Another vertex of the SAME object is a valid source.
      srcVertex([2, 0, 1.25], 5, 'n1', 'Box A'),
    ],
    axes: [2],
    delta: [0, 0, 1.3],
    pixelsPerMetre: [100, 100, 100],
  });
  assert.equal(alignments.length, 1);
  assert.equal(alignments[0].source.index, 5);
  assert.ok(close(alignments[0].value, 1.25));
});

test('alignment sources: occlusion predicate per render mode', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'Box A', position: [0, 1, 0] });
  const b = addBox(scene, { name: 'Box B', position: [4, 1, 0] });
  const dragged = snapCandidatesForTargets(
    scene, [{ nodeId: a, indices: [0] }],
  ).filter((c) => c.kind === 'vertex');
  // Solids/Rendered predicate (view.isPointVisible): back
  // vertices (z=-1 side of each box) are occluded.
  const solids = alignmentSourceCandidates(
    scene, [a, b], dragged, (c) => c.point[2] > 0,
  );
  assert.ok(solids.length > 0);
  assert.ok(solids.every((c) => c.point[2] > 0));
  // All scene objects contribute, same object included.
  assert.ok(solids.some((c) => c.nodeId === a));
  assert.ok(solids.some((c) => c.nodeId === b));
  // Dragged vertex itself never a source.
  assert.ok(!solids.some((c) => c.nodeId === a && c.index === 0));
  // Wireframe predicate: through-selection, everything visible.
  const wireframe = alignmentSourceCandidates(
    scene, [a, b], dragged, () => true,
  );
  assert.equal(wireframe.length, 15); // 16 vertices - 1 dragged
  assert.ok(wireframe.some((c) => c.point[2] < 0));
  // Pure-mask exclusion is the caller's pickable list: omitting
  // an object omits its vertices entirely.
  const noB = alignmentSourceCandidates(scene, [a], dragged, () => true);
  assert.ok(noB.every((c) => c.nodeId === a));
});

test('alignment: multi-vertex set aligns by any selected vertex', () => {
  // Two dragged vertices z=0 and z=2; raw +0.4. Source z=2.45 is
  // 0.05 from the second vertex's dragged position (2.4) — the
  // set shifts by that vertex, not the centroid (z=1 -> 1.4,
  // nowhere near an alignment).
  const { delta, alignments } = solveAlignmentSnap({
    dragged: [vertex([0, 0, 0], 0), vertex([0, 0, 2], 1)],
    sources: [srcVertex([9, 9, 2.45], 4)],
    axes: [2],
    delta: [0, 0, 0.4],
    pixelsPerMetre: [100, 100, 100],
  });
  assert.ok(close(delta[2], 0.45));
  assert.equal(alignments[0].dragged.index, 1);
  assert.ok(close(alignments[0].dragged.point[2], 2.45));
});

test('alignment: plane drag aligns each axis independently', () => {
  // XY plane handle: X aligns to one vertex, Y to another;
  // Z untouched.
  const { delta, alignments } = solveAlignmentSnap({
    dragged: [vertex([0, 0, 3], 0)],
    sources: [
      srcVertex([1.05, 9, 9], 1),
      srcVertex([9, -0.95, 9], 2),
    ],
    axes: [0, 1],
    delta: [1.0, -1.0, 0],
    pixelsPerMetre: [100, 100, 100],
  });
  assert.ok(closeVec(delta, [1.05, -0.95, 0]));
  assert.equal(alignments.length, 2);
  assert.equal(
    alignmentSnapStatus(alignments),
    ' · Snap X = 1.05 (vertex 1 of Box B); Snap Y = -0.95 (vertex 2 of Box B)',
  );
  // One axis in range, the other not: only the aligned axis
  // moves; the other keeps the raw delta for grid fallback.
  const partial = solveAlignmentSnap({
    dragged: [vertex([0, 0, 0], 0)],
    sources: [srcVertex([1.05, 5, 0], 1)],
    axes: [0, 1],
    delta: [1.0, 0.3, 0],
    pixelsPerMetre: [100, 100, 100],
  });
  assert.ok(closeVec(partial.delta, [1.05, 0.3, 0]));
  assert.equal(partial.alignments.length, 1);
});

test('alignment: Shift release returns to grid/free fallback', () => {
  // The controller only calls the solver while Shift is held;
  // releasing Shift re-runs the total from the raw delta, so
  // the same raw drag grid-snaps (or passes free) instead.
  const raw = [0, 0, 1.3];
  const aligned = solveAlignmentSnap({
    dragged: [vertex([0, 0, 0], 0)],
    sources: [srcVertex([0, 0, 1.25], 1)],
    axes: [2],
    delta: raw,
    pixelsPerMetre: [100, 100, 100],
  });
  assert.ok(close(aligned.delta[2], 1.25)); // Shift held
  const grid = solveDragSnap({
    candidates: [vertex([0, 0, 0], 0), centroid([0, 0, 0])],
    delta: raw, axes: [2], cell: 1,
  });
  assert.ok(close(grid.delta[2], 1)); // Shift released: grid plane
  assert.ok(close(raw[2], 1.3)); // snap off: free, raw untouched
});
