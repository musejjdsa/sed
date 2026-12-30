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
  const parts = alignments.map((alignment) => (
    alignment.kind === 'edge'
      ? `Snap edge line (${alignment.source.label})`
      : `Snap ${'XYZ'[alignment.axis]} = `
        + `${Number(alignment.value.toFixed(6))} (${alignment.source.label})`
  ));
  return ` · ${parts.join('; ')}`;
};

// --- Shift edge-line alignment snapping --------------------------------------
// The edge companion to vertex alignment above: a dragged edge
// clicks when its LINE (in the pane's projection) becomes
// collinear with a visible source edge's line — near-parallel
// projected directions, small perpendicular distance — regardless
// of where either edge's vertices sit along the line. This is
// what vertex alignment cannot express for diagonal edges: two
// 45° roof edges can share one line with no vertex coordinate in
// common. The correction is the smallest move, inside the drag's
// allowed correction subspace (one world axis for a gizmo axis
// handle, two for a plane/ortho drag, the view plane for a
// camera-facing Perspective element drag), that puts the dragged
// line exactly on the source line. Moving along the line itself
// never changes the line, so an axis handle parallel to the edge
// cannot edge-align (the solver refuses that pairing instead of
// producing a huge correction).
//
// Modifier scheme (standardized v1.57.0, README "Snapping"):
//   no modifier  grid snap (when the Snap toggle is on)
//   Shift        alignment snap — vertex coordinates AND edge
//                lines, whichever correction is nearer on screen
//   Alt          cleave only: edge-intersection snap; elsewhere
//                Alt+left-drag is camera navigation, so a move
//                drag cannot even start with Alt held
// Shift at press time still adds to the selection / marquee;
// holding it during the drag is what engages alignment, and
// pressing/releasing it mid-drag re-snaps live.

// Projected directions must agree within this angle to count as
// the same line direction (sin of the angle between them).
export const EDGE_ALIGNMENT_MAX_SIN = Math.sin(6 * Math.PI / 180);
// Edges projecting shorter than this have no reliable direction.
export const EDGE_ALIGNMENT_MIN_LENGTH_PX = 10;

const usableEdge = (edge) => edge?.a?.length === 3 && edge?.b?.length === 3
  && edge.a.every(Number.isFinite) && edge.b.every(Number.isFinite);

const sameEdge = (a, b) => a.nodeId != null && a.nodeId === b.nodeId
  && ((a.aIndex === b.aIndex && a.bIndex === b.bIndex)
    || (a.aIndex === b.bIndex && a.bIndex === b.aIndex));

// Solve Shift edge-line alignment for one move drag.
//   draggedEdges / sourceEdges: { a, b, label, nodeId?, aIndex?,
//     bIndex? } world segments at drag start (sources are the
//     visible edges; the dragged edges themselves are excluded
//     here as well as by the caller).
//   delta: raw drag delta. The dragged edges ride at a+delta.
//   viewRight / viewUp: world unit vectors pointing screen-right
//     and screen-up in the dragged pane.
//   pixelsPerMetre: screen scale at the drag (ortho exact;
//     Perspective evaluated at the selection centroid).
//   correctionBasis: world vectors spanning the directions the
//     correction may move in (e.g. [[1,0,0]] axis handle,
//     [[1,0,0],[0,1,0]] plane, viewRight/viewUp for a
//     camera-facing drag). Defaults to the view plane.
// Returns { delta, alignment } — alignment null when nothing is
// in range, else { kind:'edge', correction, distancePx,
// correctionPx, dragged:{a,b,label,nodeId}, source:{...} } with
// dragged.a/b the edge's final world endpoints (guide spots).
export const solveEdgeAlignmentSnap = ({
  draggedEdges, sourceEdges, delta, viewRight, viewUp,
  pixelsPerMetre, correctionBasis = null,
  thresholdPx = ALIGNMENT_SNAP_THRESHOLD_PX,
} = {}) => {
  const none = { delta: delta ? [...delta] : delta, alignment: null };
  if (!delta?.every(Number.isFinite) || !(pixelsPerMetre > 1)
    || !usableEdge({ a: viewRight, b: viewUp })) return none;
  const basis = (correctionBasis?.length ? correctionBasis : [viewRight, viewUp])
    .filter((v) => v?.length === 3 && v.every(Number.isFinite));
  if (!basis.length) return none;
  // Screen projection (pixels, y down) of a world point, relative
  // to an arbitrary origin — only differences matter here.
  const project = (point) => ({
    x: (point[0] * viewRight[0] + point[1] * viewRight[1]
      + point[2] * viewRight[2]) * pixelsPerMetre,
    y: -(point[0] * viewUp[0] + point[1] * viewUp[1]
      + point[2] * viewUp[2]) * pixelsPerMetre,
  });
  // Each correction basis vector's screen direction (px per metre
  // of travel along it).
  const basisScreen = basis.map((v) => project(v));
  const dragged = (draggedEdges ?? []).filter(usableEdge);
  const sources = (sourceEdges ?? []).filter(
    (edge) => usableEdge(edge)
      && !dragged.some((d) => sameEdge(d, edge)),
  );
  let best = null;
  for (const source of sources) {
    const s0 = project(source.a);
    const s1 = project(source.b);
    const sDir = { x: s1.x - s0.x, y: s1.y - s0.y };
    const sLen = Math.hypot(sDir.x, sDir.y);
    if (sLen < EDGE_ALIGNMENT_MIN_LENGTH_PX) continue;
    const sUnit = { x: sDir.x / sLen, y: sDir.y / sLen };
    // Line normal (either sign; distance sign follows it).
    const normal = { x: -sUnit.y, y: sUnit.x };
    for (const edge of dragged) {
      const d0 = project(edge.a.map((c, i) => c + delta[i]));
      const d1 = project(edge.b.map((c, i) => c + delta[i]));
      const dDir = { x: d1.x - d0.x, y: d1.y - d0.y };
      const dLen = Math.hypot(dDir.x, dDir.y);
      if (dLen < EDGE_ALIGNMENT_MIN_LENGTH_PX) continue;
      const sin = Math.abs(
        (dDir.x * sUnit.y - dDir.y * sUnit.x) / dLen,
      );
      if (sin > EDGE_ALIGNMENT_MAX_SIN) continue;
      // Perpendicular distance from the dragged line to the
      // source line, and the segments' overlap along the line.
      // Segments far apart along the line (no overlap even after
      // expanding by a quarter of the shorter segment) are
      // unrelated line extensions, not an alignment the user is
      // aiming at — vertex alignment covers that case.
      const distance = (d0.x - s0.x) * normal.x + (d0.y - s0.y) * normal.y;
      if (Math.abs(distance) > thresholdPx + EPS) continue;
      const along = (p) => (p.x - s0.x) * sUnit.x + (p.y - s0.y) * sUnit.y;
      const dLo = Math.min(along(d0), along(d1));
      const dHi = Math.max(along(d0), along(d1));
      const slack = Math.min(sLen, dLen) * 0.25;
      if (dHi < -slack || dLo > sLen + slack) continue;
      // Smallest correction inside the allowed subspace whose
      // screen motion cancels `distance` along the normal:
      // minimise |t| subject to (normal · basisScreen) · t =
      // -distance. A subspace that only moves along the line
      // (denominator ~0) cannot align it — refuse.
      const weights = basisScreen.map(
        (v) => v.x * normal.x + v.y * normal.y,
      );
      const denom = weights.reduce((sum, w) => sum + w * w, 0);
      if (denom < (pixelsPerMetre * 0.2) ** 2) continue;
      const t = weights.map((w) => (-distance * w) / denom);
      const correction = [0, 0, 0];
      basis.forEach((v, i) => {
        for (let axis = 0; axis < 3; axis += 1) {
          correction[axis] += v[axis] * t[i];
        }
      });
      const correctionPx = Math.hypot(
        ...[0, 1].map((i) => basisScreen.reduce(
          (sum, v, j) => sum + (i === 0 ? v.x : v.y) * t[j], 0,
        )),
      );
      // An oblique axis handle may need up to ~2x the line
      // distance of travel; beyond that the click would feel
      // like a jump, not a snap.
      if (correctionPx > thresholdPx * 2 + EPS) continue;
      if (!best || Math.abs(distance) < best.distancePx - EPS) {
        best = {
          distancePx: Math.abs(distance), correction, correctionPx,
          dragged: edge, source,
        };
      }
    }
  }
  if (!best) return none;
  const corrected = delta.map((c, i) => c + best.correction[i]);
  return {
    delta: corrected,
    alignment: {
      kind: 'edge',
      correction: best.correction,
      distancePx: best.distancePx,
      correctionPx: best.correctionPx,
      dragged: {
        label: best.dragged.label,
        nodeId: best.dragged.nodeId ?? null,
        a: best.dragged.a.map((c, i) => c + corrected[i]),
        b: best.dragged.b.map((c, i) => c + corrected[i]),
        point: best.dragged.a.map(
          (c, i) => (c + best.dragged.b[i]) / 2 + corrected[i],
        ),
      },
      source: {
        label: best.source.label,
        nodeId: best.source.nodeId ?? null,
        a: [...best.source.a],
        b: [...best.source.b],
        point: best.source.a.map((c, i) => (c + best.source.b[i]) / 2),
      },
    },
  };
};
