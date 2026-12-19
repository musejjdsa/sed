// JED-style cleave math. Pure helpers, no DOM/Three.js: a cleave is
// a straight line dragged in an orthographic pane, extruded along
// the view direction into a cutting plane { normal, w } with
// normal · p = w. The normal points to the LEFT of the drag
// direction as seen in the pane, so the positive half-space is the
// piece on the left of the line (drag across a corner top-to-side
// and the corner piece is the positive half).

import { snapInPlane } from './operations.js';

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
