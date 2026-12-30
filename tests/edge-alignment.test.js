// Shift edge-line alignment (v1.57.0): a dragged edge clicks
// onto a visible edge's LINE in projection, regardless of vertex
// positions; gizmo viewport visibility; modifier scheme wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  solveEdgeAlignmentSnap, alignmentSnapStatus,
} from '../src/model/drag-snap.js';
import {
  createScene, addBox, edgeCandidatesForNodes,
  edgeCandidatesForTargets, edgeCandidatesForSelection,
  alignmentSourceEdges,
} from '../src/model/scene-model.js';
import {
  gizmoViewportVisibility, snapFaceArrowDistance,
} from '../src/view/gizmo.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => close(c, b[i], eps));

// Front view: screen right = +X, up = +Y, 100 px per metre.
const front = {
  viewRight: [1, 0, 0], viewUp: [0, 1, 0], pixelsPerMetre: 100,
  delta: [0, 0, 0],
};
const edge = (a, b, label = 'edge 0–1 of Source', nodeId = 'src') => ({
  a, b, label, nodeId, aIndex: 0, bIndex: 1,
});

test('edge line: diagonal edges align with no vertex coordinate shared', () => {
  // Source line y = x; dragged parallel edge offset +0.1 in y
  // (7.07px perpendicular), vertices nowhere near source's.
  const { delta, alignment } = solveEdgeAlignmentSnap({
    ...front,
    draggedEdges: [edge([0.3, 0.4, 0], [1.3, 1.4, 0], 'edge of Dragged', 'drag')],
    sourceEdges: [edge([0, 0, 0], [2, 2, 0])],
  });
  assert.equal(alignment.kind, 'edge');
  assert.ok(close(alignment.distancePx, 0.1 / Math.SQRT2 * 100, 1e-6));
  // Minimal correction is perpendicular: (+0.05, -0.05).
  assert.ok(closeVec(delta, [0.05, -0.05, 0], 1e-9));
  // Dragged endpoints now lie exactly on y = x.
  assert.ok(close(alignment.dragged.a[0], alignment.dragged.a[1]));
  assert.ok(close(alignment.dragged.b[0], alignment.dragged.b[1]));
  assert.match(alignmentSnapStatus([alignment]),
    /Snap edge line \(edge 0–1 of Source\)/);
});

test('edge line: axis handle correction stays on its axis', () => {
  // Horizontal source line y=1; dragged horizontal edge at y=1.1
  // dragged along Y only: correction is pure -0.1 Y.
  const { delta, alignment } = solveEdgeAlignmentSnap({
    ...front,
    correctionBasis: [[0, 1, 0]],
    draggedEdges: [edge([0, 1.1, 0], [2, 1.1, 0], 'd', 'drag')],
    sourceEdges: [edge([0.5, 1, 0], [2.5, 1, 0])],
  });
  assert.ok(alignment);
  assert.ok(closeVec(delta, [0, -0.1, 0]));
  // Dragging along X (parallel to the line) can never align it.
  const refused = solveEdgeAlignmentSnap({
    ...front,
    correctionBasis: [[1, 0, 0]],
    draggedEdges: [edge([0, 1.1, 0], [2, 1.1, 0], 'd', 'drag')],
    sourceEdges: [edge([0.5, 1, 0], [2.5, 1, 0])],
  });
  assert.equal(refused.alignment, null);
  assert.ok(closeVec(refused.delta, [0, 0, 0]));
});

test('edge line: non-parallel, far, short, and disjoint segments refuse', () => {
  const base = {
    ...front,
    sourceEdges: [edge([0, 0, 0], [2, 2, 0])],
  };
  // 20° off parallel.
  assert.equal(solveEdgeAlignmentSnap({
    ...base,
    draggedEdges: [edge([0, 0.05, 0], [2, 1.2, 0], 'd', 'drag')],
  }).alignment, null);
  // Parallel but 0.5m away (35px > 18px threshold).
  assert.equal(solveEdgeAlignmentSnap({
    ...base,
    draggedEdges: [edge([0, 0.5, 0], [2, 2.5, 0], 'd', 'drag')],
  }).alignment, null);
  // Same line direction, far along the line: no segment overlap.
  assert.equal(solveEdgeAlignmentSnap({
    ...base,
    draggedEdges: [edge([5, 5.05, 0], [7, 7.05, 0], 'd', 'drag')],
  }).alignment, null);
  // Projecting to a dot (edge pointing at the camera in Top
  // view terms: here a 1cm edge = 1px) has no direction.
  assert.equal(solveEdgeAlignmentSnap({
    ...base,
    draggedEdges: [edge([0, 0.05, 0], [0.01, 0.06, 0], 'd', 'drag')],
  }).alignment, null);
  // The dragged edge itself is never its own source.
  const self = edge([0, 0, 0], [2, 2, 0], 'same', 'n1');
  assert.equal(solveEdgeAlignmentSnap({
    ...front, draggedEdges: [self], sourceEdges: [self],
  }).alignment, null);
});

test('edge line: nearest source wins; raw delta rides along', () => {
  const { delta, alignment } = solveEdgeAlignmentSnap({
    ...front,
    delta: [0.2, 0, 0],
    draggedEdges: [edge([0, 1.12, 0], [2, 1.12, 0], 'd', 'drag')],
    sourceEdges: [
      edge([0, 1.25, 0], [2, 1.25, 0], 'farther', 'a'),
      edge([0, 1.1, 0], [2, 1.1, 0], 'nearer', 'b'),
    ],
  });
  assert.equal(alignment.source.label, 'nearer');
  assert.ok(closeVec(delta, [0.2, -0.02, 0], 1e-9));
});

test('edge candidates: nodes, element targets, sources exclude dragged', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A' });
  const b = addBox(scene, { name: 'B', position: [4, 0, 0] });
  const dragged = edgeCandidatesForNodes(scene, [a]);
  assert.equal(dragged.length, 12);
  assert.ok(dragged.every((e) => e.nodeId === a && e.label.includes('of A')));
  // Element drag: only edges with both endpoints dragged.
  const face = edgeCandidatesForTargets(scene, [{ nodeId: a, indices: [0, 1, 2, 3] }]);
  assert.ok(face.length >= 4 && face.length < 12);
  const lone = edgeCandidatesForTargets(scene, [{ nodeId: a, indices: [0] }]);
  assert.equal(lone.length, 0);
  // Selection split mirrors snap candidates.
  assert.equal(
    edgeCandidatesForSelection(scene, { nodes: [b], elements: [] }).length,
    12,
  );
  // Sources: all pickable objects minus the dragged edges.
  const sources = alignmentSourceEdges(scene, [a, b], dragged);
  assert.equal(sources.length, 12);
  assert.ok(sources.every((e) => e.nodeId === b));
  // Visibility callback filters (occlusion rule lives in caller).
  assert.equal(
    alignmentSourceEdges(scene, [a, b], [], () => false).length, 0,
  );
});

test('gizmo visibility: drawn iff selection in view, centre clamped', () => {
  const pane = { width: 800, height: 600 };
  // Centroid comfortably in view: drawn there, unclamped.
  let v = gizmoViewportVisibility({
    ...pane,
    centroidScreen: { x: 400, y: 300, behind: false },
    selectionScreenPoints: [{ x: 380, y: 280, behind: false }],
  });
  assert.deepEqual(v, {
    visible: true, centre: { x: 400, y: 300 }, clamped: false,
  });
  // Centroid off-screen left, part of the object in view:
  // drawn, centre clamped to the margin.
  v = gizmoViewportVisibility({
    ...pane,
    centroidScreen: { x: -200, y: 300, behind: false },
    selectionScreenPoints: [{ x: 40, y: 300, behind: false }],
  });
  assert.equal(v.visible, true);
  assert.equal(v.clamped, true);
  assert.deepEqual(v.centre, { x: 56, y: 300 });
  // Centroid behind the camera, part visible: anchor on the
  // visible points, never the nonsense behind projection.
  v = gizmoViewportVisibility({
    ...pane,
    centroidScreen: { x: 5000, y: -900, behind: true },
    selectionScreenPoints: [
      { x: 100, y: 100, behind: false },
      { x: 200, y: 200, behind: false },
    ],
  });
  assert.equal(v.visible, true);
  assert.deepEqual(v.centre, { x: 150, y: 150 });
  // Nothing of the selection in view: hidden.
  v = gizmoViewportVisibility({
    ...pane,
    centroidScreen: { x: -200, y: 300, behind: false },
    selectionScreenPoints: [{ x: -40, y: 300, behind: false }],
  });
  assert.equal(v.visible, false);
  // All behind: hidden. Empty pane: hidden.
  assert.equal(gizmoViewportVisibility({
    ...pane,
    centroidScreen: { x: 400, y: 300, behind: true },
    selectionScreenPoints: [{ x: 400, y: 300, behind: true }],
  }).visible, false);
  assert.equal(gizmoViewportVisibility({}).visible, false);
});

test('modifier scheme: Shift fine where alignment has no meaning', () => {
  // Face arrow: tenth-cell normally, hundredth-cell with Shift.
  assert.ok(close(snapFaceArrowDistance(0.24, 1, true), 0.2));
  assert.ok(close(snapFaceArrowDistance(0.24, 1, true, true), 0.24));
  assert.ok(close(snapFaceArrowDistance(0.246, 1, false, true), 0.25));
});

test('wiring: Shift alignment in every move drag, gizmo visibility gate', () => {
  const controller = readFileSync(
    new URL('../src/app/controller.js', import.meta.url), 'utf8',
  );
  // One shared solver for gizmo + object/element drags.
  assert.match(controller, /solveShiftAlignment\(\{/);
  assert.match(controller, /solveEdgeAlignmentSnap\(\{/);
  assert.match(controller, /refreshDragShiftSnap\(true\)/);
  assert.match(controller, /refreshDragShiftSnap\(false\)/);
  // Rotate/Scale Shift-fine.
  assert.match(controller, /snapValue\(degrees, 1\)/);
  assert.match(controller, /snapValue\(factor, 0\.01\)/);
  const view = readFileSync(
    new URL('../src/view/three-view.js', import.meta.url), 'utf8',
  );
  assert.match(view, /gizmoViewportVisibility\(\{/);
  assert.match(view, /selectionDisplayVisible\(\)/);
  assert.match(view, /object\.frustumCulled = false/);
  // No more whole-gizmo vanish when one handle is behind.
  assert.doesNotMatch(view,
    /handles\.some\(\(\{ points \}\) => points\.some\(\(p\) => p\.behind\)\)/);
});
