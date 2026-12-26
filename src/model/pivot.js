// Custom transform pivot (pure, tested).
//
// The pivot is a world-space point the Rotate (and Scale) gizmo
// and the inspector Rotation delta turn/scale the selection
// about, instead of the selection centroid. It is editor state,
// not scene data: the store holds it, modeler-app persists it
// with the layout (localStorage), and it is deliberately NOT in
// scene JSON export/autosave — a pivot is how *you* are working
// on a scene, not part of the model. Resetting it returns to
// centroid behaviour (the point is kept for re-enabling).
//
// Dragging the pivot marker in a pane snaps like other drags:
// an exact vertex snap (pointer within PIVOT_VERTEX_SNAP_PX of a
// visible vertex on screen) wins first, then Shift alignment
// (per drag axis, the pivot coordinate clicks into exact
// alignment with a visible vertex — drag-snap.js), then the
// grid (drag axes land on cell multiples). Vertex snap takes
// the vertex's exact world point, depth included.

import {
  solveDragSnap, solveAlignmentSnap,
} from './drag-snap.js';

export const PIVOT_VERTEX_SNAP_PX = 14;

const isVec3 = (v) => Array.isArray(v) && v.length === 3
  && v.every(Number.isFinite);

// Normalize untrusted pivot state (layout storage): anything
// malformed falls back to disabled at the origin.
export const normalizePivot = (raw) => ({
  enabled: raw?.enabled === true,
  point: isVec3(raw?.point) ? [...raw.point] : [0, 0, 0],
});

// Resolve one pivot-marker drag: `start` the pivot at drag
// start, `delta` the raw world drag delta, `axes` the drag
// plane's world axes (ortho view axes; [0, 2] ground plane in
// Perspective), `vertexCandidates` visible vertices with their
// screen distance to the pointer ({ point, label,
// screenDistancePx }), `alignmentSources` visible vertices for
// Shift alignment, `pixelsPerMetre` per-axis screen scale.
// Returns { point, snap } where snap is
// { kind:'vertex'|'alignment'|'grid', label, point, alignments? }
// or null when the drag is free.
export const resolvePivotDrag = ({
  start, delta, axes, cell, snap = true, shiftKey = false,
  vertexCandidates = [], alignmentSources = [],
  pixelsPerMetre = null,
} = {}) => {
  if (!isVec3(start) || !isVec3(delta) || !axes?.length) {
    return { point: isVec3(start) ? [...start] : [0, 0, 0], snap: null };
  }
  const rawDelta = delta.map((c, axis) => (axes.includes(axis) ? c : 0));

  // Exact vertex snap: nearest visible vertex to the pointer.
  let vertex = null;
  for (const candidate of vertexCandidates ?? []) {
    if (!isVec3(candidate?.point)
      || !(candidate.screenDistancePx <= PIVOT_VERTEX_SNAP_PX)) continue;
    if (!vertex
      || candidate.screenDistancePx < vertex.screenDistancePx) {
      vertex = candidate;
    }
  }
  if (vertex) {
    const point = [...vertex.point];
    return {
      point,
      snap: {
        kind: 'vertex',
        label: vertex.label ?? 'vertex',
        point: [...point],
      },
    };
  }

  let solvedDelta = rawDelta;
  let alignments = [];
  if (shiftKey) {
    const aligned = solveAlignmentSnap({
      // The pivot itself is the dragged "vertex" (nodeId null,
      // so no source is ever excluded as itself).
      dragged: [{
        point: [...start], kind: 'vertex', label: 'pivot',
        nodeId: null, index: -1,
      }],
      sources: alignmentSources,
      axes,
      delta: rawDelta,
      pixelsPerMetre,
    });
    solvedDelta = aligned.delta;
    alignments = aligned.alignments;
  }
  const alignedAxes = new Set(alignments.map((a) => a.axis));
  const gridAxes = axes.filter((axis) => !alignedAxes.has(axis));
  let gridSnap = null;
  if (snap && gridAxes.length) {
    const solved = solveDragSnap({
      candidates: [{
        point: [...start], kind: 'centroid', label: 'pivot',
        nodeId: null, index: null, fallback: true,
      }],
      delta: solvedDelta,
      axes: gridAxes,
      cell,
    });
    const shift = solved.delta.map((c, axis) => c - solvedDelta[axis]);
    solvedDelta = solved.delta;
    gridSnap = solved.snap;
    // Grid correction on the unaligned axes shifts the
    // alignment marker spots too (aligned coords untouched).
    for (const alignment of alignments) {
      alignment.dragged.point = alignment.dragged.point.map(
        (c, axis) => c + shift[axis],
      );
    }
  }
  const point = start.map((c, axis) => c + solvedDelta[axis]);
  if (alignments.length) {
    return {
      point,
      snap: {
        kind: 'alignment',
        label: alignments.map((a) => a.source.label).join('; '),
        point: [...point],
        alignments,
      },
    };
  }
  if (gridSnap && gridSnap.distance > 1e-9) {
    return {
      point,
      snap: { kind: 'grid', label: 'grid', point: [...point] },
    };
  }
  return { point, snap: null };
};
