// Cleave math. Pure helpers, no DOM/Three.js. Object cleave is
// JED's sector cleave: a straight line dragged in an orthographic
// pane, extruded along the view direction into a cutting plane
// { normal, w } with normal · p = w; the normal points LEFT of
// the drag direction, so the positive half-space is the piece on
// the left of the line. Face cleave is two-point: a ghost vertex
// rides the nearest visible edge of the selected face, click
// places it, click a second edge point and the face splits
// between them (operations.cleaveFaceBetween).

import { snapInPlane, snapValue } from './operations.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const scale = (a, s) => a.map((c) => c * s);
const normalize = (a) => {
  const length = Math.hypot(...a);
  return length > 1e-12 ? scale(a, 1 / length) : null;
};

// Cutting plane for a dragged line from world point `a` to `b` in a
// pane whose out-of-screen direction (scene toward camera) is
// `outDir`. The plane contains the line and the view direction.
// Null when the line is degenerate (zero length, or parallel to the
// view direction — can't happen for a line dragged in the pane).
export const cleavePlaneFromLine = (a, b, outDir) => {
  const normal = normalize(cross(outDir, sub(b, a)));
  if (!normal) return null;
  return { normal, w: dot(normal, a) };
};

// Signed distance from a point to a cleave plane (positive = left
// of the drag / cleaved-off side).
export const planeDistance = (plane, point) => dot(plane.normal, point) - plane.w;

// Nearest projected-vertex candidate within `thresholdPx` of a pane
// pixel, or null. Candidates are { x, y, world } in pane pixels;
// this is JED's Shift = snap-to-vertices.
export const nearestVertexSnap = (px, py, candidates, thresholdPx = 24) => {
  let best = null;
  for (const candidate of candidates ?? []) {
    const dist = Math.hypot(candidate.x - px, candidate.y - py);
    if (dist <= thresholdPx && (!best || dist < best.dist)) {
      best = { ...candidate, dist };
    }
  }
  return best;
};

// Snap one cleave endpoint. Shift held: nearest vertex projection
// wins (its world point is used verbatim). Otherwise the in-plane
// coordinates snap to grid points when grid snapping is on.
// `point` is the unsnapped world point in the view plane, `axes`
// the two world axes spanning that plane, `candidate` the
// nearestVertexSnap result (or null).
export const snapCleaveEndpoint = (point, {
  axes, cell, gridSnap = true, shiftKey = false, candidate = null,
} = {}) => {
  if (shiftKey && candidate?.world) return [...candidate.world];
  if (gridSnap && axes && cell > 0) return snapInPlane(point, axes, cell);
  return [...point];
};

// --- two-point face cleave --------------------------------------------------

// Closest point on a 2D segment to a pane pixel: parameter t
// (0 at a, 1 at b, clamped), the point, and the pixel distance.
export const nearestPointOnSegment2D = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 0
    ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSq))
    : 0;
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { t, x, y, dist: Math.hypot(px - x, py - y) };
};

// Ghost-vertex candidate: the nearest point on any of `edges`
// (screen-space { a, b, ax, ay, bx, by, visible }) to a pane
// pixel. Occluded edges (visible === false, set by the view from
// its depth test) never win — in Solids/Rendered the ghost rides
// the nearest VISIBLE edge; Wireframe marks everything visible.
// No distance limit: however far the cursor is, the ghost clamps
// onto the nearest edge, per spec. Null when no edge is visible.
export const nearestEdgePoint2D = (px, py, edges) => {
  let best = null;
  for (const edge of edges ?? []) {
    if (edge.visible === false) continue;
    const hit = nearestPointOnSegment2D(px, py, edge.ax, edge.ay, edge.bx, edge.by);
    if (!best || hit.dist < best.dist) best = { ...edge, ...hit };
  }
  return best;
};

// Snap a ghost point's parameter along its edge. Shift: snap to
// an existing vertex when the cursor is within `vertexThresholdPx`
// of an endpoint on screen (corner-to-corner cleaves). Grid snap
// (ortho panes, `axes` given): snap the world point's in-plane
// coordinates to grid lines, then project back onto the edge —
// the ghost stays ON the edge, at the nearest grid-aligned spot.
// Grid snap without axes (Perspective): snap the distance along
// the edge from `a` to whole grid cells. Returns the adjusted t.
export const snapEdgeParameter = ({
  a, b, t, px, py, ax, ay, bx, by,
  axes = null, cell = 1, gridSnap = true, shiftKey = false,
  vertexThresholdPx = 24,
}) => {
  if (shiftKey) {
    if (Math.hypot(px - ax, py - ay) <= vertexThresholdPx) return 0;
    if (Math.hypot(px - bx, py - by) <= vertexThresholdPx) return 1;
    return t;
  }
  if (!gridSnap || !(cell > 0)) return t;
  const point = a.map((c, axis) => c + (b[axis] - c) * t);
  if (axes?.length) {
    const snapped = snapInPlane(point, axes, cell);
    const edge = sub(b, a);
    const lengthSq = dot(edge, edge);
    if (lengthSq <= 0) return t;
    return Math.min(1, Math.max(0, dot(sub(snapped, a), edge) / lengthSq));
  }
  const length = Math.hypot(...sub(b, a));
  if (length <= 0) return t;
  return Math.min(1, Math.max(0, snapValue(t * length, cell) / length));
};

// A huge box covering one half-space of `plane` (sign +1: the
// positive/left side, -1: the negative side), for CSG object
// cleaving: target minus this box keeps the opposite half.
// `extent` must exceed the target's size and its distance from the
// plane so the box swallows the whole half. Faces wind outward.
export const halfSpaceBoxMesh = (plane, sign, extent) => {
  const n = plane.normal;
  // Orthonormal basis (u, v, n) right-handed, so the standard box
  // topology below winds outward.
  const seed = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(seed, n));
  const v = cross(n, u);
  const onPlane = scale(n, plane.w);
  const center = onPlane.map((c, axis) => c + sign * (extent / 2) * n[axis]);
  const corner = (su, sv, sn) => center.map((c, axis) => (
    c + su * (extent / 2) * u[axis]
    + sv * (extent / 2) * v[axis]
    + sn * (extent / 2) * n[axis]
  ));
  return {
    vertices: [
      corner(-1, -1, -1), corner(1, -1, -1), corner(1, 1, -1), corner(-1, 1, -1),
      corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1),
    ],
    faces: [
      [4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6],
      [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4],
    ],
  };
};
