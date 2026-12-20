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
