// Vertex-based grid snapping for drags (pure, tested).
//
// Traditional object snap: a drag does not have to land by the
// selection's centroid/origin. Every vertex of the dragged
// selection is a candidate — for each one, the correction that
// would put it exactly on the nearest grid intersection in the
// drag plane is computed, and the smallest correction within the
// threshold wins, applied to the whole drag delta. So a cube
// viewed top-down can click onto the grid by its top-left corner
// even when its centre sits at a half-cell offset. The centroid
// candidate is marked `fallback`: it stays eligible beyond the
// threshold (the old always-snaps behaviour) but only wins when
// no vertex is close, or its own correction is smaller still.

import { snapValue } from './operations.js';

// A vertex snaps when its correction is at most this fraction of
// a grid cell (Euclidean, in the drag plane). 0.35 keeps the pull
// clearly intentional: the largest possible correction to the
// nearest intersection is ~0.71 cell, so a vertex must already be
// in the inner half of that range.
export const DRAG_SNAP_THRESHOLD_CELLS = 0.35;

const EPS = 1e-9;

// Is `next` a better snap than `best`? Smaller correction wins;
// ties prefer a real vertex/corner/origin over the centroid
// fallback (more informative marker/status), then the candidate
// nearer the camera (`tieDepth`: { axis, sign } — e.g. top view
// prefers the top vertex of a coincident top/bottom pair, the one
// actually seen).
const isBetter = (next, best, tieDepth) => {
  if (!best) return true;
  if (next.distance < best.distance - EPS) return true;
  if (next.distance > best.distance + EPS) return false;
  if (Boolean(next.candidate.fallback) !== Boolean(best.candidate.fallback)) {
    return !next.candidate.fallback;
  }
  if (tieDepth) {
    const { axis, sign } = tieDepth;
    return sign * next.candidate.point[axis]
      > sign * best.candidate.point[axis] + EPS;
  }
  return false;
};

const usable = (candidate) => candidate?.point?.length === 3
  && candidate.point.every(Number.isFinite);

// Solve a plane drag: `delta` is the raw world drag delta from
// drag start, `candidates` the selection's snap points at drag
// start ({ point, kind, label, nodeId?, index?, fallback? }),
// `axes` the world axes spanning the drag plane (ortho view axes,
// or [0, 2] for the Perspective ground plane). Returns
// { delta, snap } — delta corrected so the winning candidate
// lands on a grid intersection; snap names it ({ kind, label,
// nodeId, index, point, correction, distance, fallback }) with
// `point` the candidate's snapped world position (marker spot),
// or null when nothing snapped (snap off / no candidates / bad
// cell — the caller passes the raw delta through).
export const solveDragSnap = ({
  candidates, delta, axes, cell,
  thresholdCells = DRAG_SNAP_THRESHOLD_CELLS,
  tieDepth = null,
} = {}) => {
  if (!(cell > 0) || !axes?.length || !delta?.every(Number.isFinite)) {
    return { delta, snap: null };
  }
  const threshold = thresholdCells * cell;
  let best = null;
  for (const candidate of candidates ?? []) {
    if (!usable(candidate)) continue;
    const correction = [0, 0, 0];
    for (const axis of axes) {
      correction[axis] = snapValue(candidate.point[axis] + delta[axis], cell)
        - (candidate.point[axis] + delta[axis]);
    }
    const distance = Math.hypot(...axes.map((axis) => correction[axis]));
    if (!candidate.fallback && distance > threshold + EPS) continue;
    const entry = { candidate, correction, distance };
    if (isBetter(entry, best, tieDepth)) best = entry;
  }
  if (!best) return { delta, snap: null };
  const corrected = delta.map((c, axis) => c + best.correction[axis]);
  return {
    delta: corrected,
    snap: {
      kind: best.candidate.kind ?? 'vertex',
      label: best.candidate.label ?? 'vertex',
      nodeId: best.candidate.nodeId ?? null,
      index: best.candidate.index ?? null,
      point: best.candidate.point.map((c, axis) => c + corrected[axis]),
      correction: best.correction,
      distance: best.distance,
      fallback: Boolean(best.candidate.fallback),
    },
  };
};

// Solve a one-axis drag (gizmo Move axis handle): `amount` is the
// raw distance dragged along `axis`; the winning candidate's
// coordinate on that axis lands on the nearest grid plane
// (cell multiple). Same candidate/threshold/fallback rules.
export const solveAxisDragSnap = ({
  candidates, axis, amount, cell,
  thresholdCells = DRAG_SNAP_THRESHOLD_CELLS,
  tieDepth = null,
} = {}) => {
  if (!(cell > 0) || !Number.isFinite(amount)) return { amount, snap: null };
  const threshold = thresholdCells * cell;
  let best = null;
  for (const candidate of candidates ?? []) {
    if (!usable(candidate)) continue;
    const correction = snapValue(candidate.point[axis] + amount, cell)
      - (candidate.point[axis] + amount);
    const distance = Math.abs(correction);
    if (!candidate.fallback && distance > threshold + EPS) continue;
    const entry = { candidate, correction, distance };
    if (isBetter(entry, best, tieDepth)) best = entry;
  }
  if (!best) return { amount, snap: null };
  const corrected = amount + best.correction;
  const point = [...best.candidate.point];
  point[axis] += corrected;
  return {
    amount: corrected,
    snap: {
      kind: best.candidate.kind ?? 'vertex',
      label: best.candidate.label ?? 'vertex',
      nodeId: best.candidate.nodeId ?? null,
      index: best.candidate.index ?? null,
      point,
      correction: best.correction,
      distance: best.distance,
      fallback: Boolean(best.candidate.fallback),
    },
  };
};

// --- Shift alignment snapping (Move gizmo) ------------------------------------
// Holding Shift during a Move-gizmo drag alignment-snaps instead
// of grid-snapping: on each drag axis, the whole dragged set
// shifts so that ANY dragged vertex's coordinate on that axis
// exactly matches a visible source vertex's coordinate (e.g.
// dragging Z, Shift clicks the vertex into Z-alignment with
// another vertex). Multi-vertex selections therefore align by
// whichever selected vertex is nearest an alignment — not by
// centroid — mirroring how grid snap lands by the nearest vertex.

// A dragged vertex alignment-snaps when the correction that
// would align it projects to at most this many screen pixels
// along the drag axis (same feel as face-cleave alignment).
export const ALIGNMENT_SNAP_THRESHOLD_PX = 18;

const sameVertex = (a, b) => a.nodeId != null
  && a.nodeId === b.nodeId && a.index === b.index;

// Solve Shift alignment for one Move drag: `dragged` the dragged
// selection's vertex candidates at drag start, `sources` the
// visible source vertices (all scene objects; the dragged
// vertices themselves are excluded here as well as by the
// caller), `axes` the drag axes (one for an axis handle, two for
// a plane handle, the view axes for centre), `delta` the raw
// drag delta, `pixelsPerMetre` the screen length of one metre
// along each world axis in the dragged pane (array indexed by
// axis). Each axis resolves independently — plane/centre drags
// can align X to one vertex and Y to another — and axes with no
// candidate in range keep the raw delta for the caller to
// grid-snap or pass through. Returns { delta, alignments } with
// one entry per aligned axis: { axis, value, correction,
// distancePx, dragged, source }, where `value` is the exact
// shared coordinate and dragged.point is that vertex's final
// world position (marker spot).
export const solveAlignmentSnap = ({
  dragged, sources, axes, delta, pixelsPerMetre,
  thresholdPx = ALIGNMENT_SNAP_THRESHOLD_PX,
} = {}) => {
  const result = { delta: delta ? [...delta] : delta, alignments: [] };
  if (!delta?.every(Number.isFinite) || !axes?.length) return result;
  const draggedVertices = (dragged ?? []).filter(
    (c) => c?.kind === 'vertex' && usable(c),
  );
  const sourceVertices = (sources ?? []).filter(
    (c) => c?.kind === 'vertex' && usable(c)
      && !draggedVertices.some((d) => sameVertex(d, c)),
  );
  if (!draggedVertices.length || !sourceVertices.length) return result;
  for (const axis of axes) {
    const scale = pixelsPerMetre?.[axis];
    // An axis projecting to almost nothing (pointing at the
    // camera) has no meaningful screen threshold — its
    // coordinate differences are invisible, so never snap it.
    if (!(scale > 1)) continue;
    let best = null;
    for (const source of sourceVertices) {
      for (const vertex of draggedVertices) {
        const correction = source.point[axis]
          - (vertex.point[axis] + delta[axis]);
        const distancePx = Math.abs(correction) * scale;
        if (distancePx > thresholdPx + EPS) continue;
        // Smallest screen correction wins; ties keep the earlier
        // source (callers order sources nearest-camera first, so
        // the visible one of a coincident pair gets named).
        if (!best || distancePx < best.distancePx - EPS) {
          best = { axis, correction, distancePx, dragged: vertex, source };
        }
      }
    }
    if (best) {
      result.delta[axis] = delta[axis] + best.correction;
      result.alignments.push(best);
    }
  }
  // Final marker spots need every axis's correction applied.
  for (const alignment of result.alignments) {
    alignment.value = alignment.source.point[alignment.axis];
    alignment.dragged = {
      ...alignment.dragged,
      point: alignment.dragged.point.map(
        (c, axis) => c + result.delta[axis],
      ),
    };
    alignment.source = {
      ...alignment.source, point: [...alignment.source.point],
    };
  }
  return result;
};

// Status suffix naming the alignment(s): " · Snap Z = 1.25
// (vertex 3 of Box B)", several axes joined with "; ".
export const alignmentSnapStatus = (alignments) => {
  if (!alignments?.length) return '';
  const parts = alignments.map(({ axis, value, source }) => (
    `Snap ${'XYZ'[axis]} = ${Number(value.toFixed(6))} (${source.label})`
  ));
  return ` · ${parts.join('; ')}`;
};
