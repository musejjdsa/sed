// Face-normal indicators (toolbar "Normals" checkbox): one arrow per
// face, from the face centroid along the winding-derived normal, in
// world space. Pure math, no Three.js — three-view.js turns the line
// positions into a LineSegments overlay; unit-tested in
// tests/normals.test.js.
//
// The normal comes from Newell's method over the face's vertex order,
// exactly as lighting/CSG see it: a correctly wound solid points
// outward, an inside-out one points inward — which is what makes this
// useful for spotting inverted faces. Length scales with face size
// (clamp(0.5 * sqrt(area), 0.1, 1) metres) so small faces on a sphere
// get short arrows and big box faces get long ones.

import { faceCenter } from '../model/mesh-data.js';
import { identity, transformDirection, transformPoint } from '../model/mat4.js';
import { worldMatrix } from '../model/scene-model.js';

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const addScaled = (a, b, scale) => a.map((c, axis) => c + b[axis] * scale);
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (v) => {
  const length = Math.hypot(...v);
  return length ? v.map((c) => c / length) : [0, 0, 0];
};

// Un-normalized Newell vector for a face: direction is the winding
// normal, magnitude is twice the face area.
const newellVector = (mesh, face) => {
  const n = [0, 0, 0];
  face.forEach((vi, i) => {
    const p = mesh.vertices[vi];
    const q = mesh.vertices[face[(i + 1) % face.length]];
    n[0] += (p[1] - q[1]) * (p[2] + q[2]);
    n[1] += (p[2] - q[2]) * (p[0] + q[0]);
    n[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  return n;
};

// Per-face normal arrows for one mesh under a world matrix (rigid
// transforms only, so the rotational part carries the normal).
// Returns [{ faceIndex, start, end, normal, length }] in world space;
// degenerate (zero-area) faces are skipped.
export const faceNormalArrows = (mesh, matrix = identity()) => mesh.faces
  .map((face, faceIndex) => {
    const newell = newellVector(mesh, face);
    const twiceArea = Math.hypot(...newell);
    if (twiceArea < 1e-12) return null;
    const localNormal = newell.map((c) => c / twiceArea);
    const normal = normalize(transformDirection(matrix, localNormal));
    const length = clamp(0.5 * Math.sqrt(twiceArea / 2), 0.1, 1);
    const start = transformPoint(matrix, faceCenter(mesh, faceIndex));
    return {
      faceIndex,
      start,
      end: addScaled(start, normal, length),
      normal,
      length,
    };
  })
  .filter(Boolean);

// Flat [x, y, z, x, y, z, ...] line-segment positions (shaft + two
// arrowhead barbs per face) for the given object nodes, ready for a
// THREE.LineSegments position attribute. The caller decides which
// objects are visible in its pane (e.g. a pure mask is hidden in
// Rendered panes, ghosted in Solids/Wireframe).
export const normalLinePositions = (scene, objectIds) => {
  const positions = [];
  const pushSegment = (a, b) => positions.push(...a, ...b);
  for (const id of objectIds) {
    const node = scene.nodes[id];
    if (node?.kind !== 'object') continue;
    for (const arrow of faceNormalArrows(node.mesh, worldMatrix(scene, id))) {
      pushSegment(arrow.start, arrow.end);
      // Arrowhead: two barbs swept back from the tip, in the plane
      // spanned by the normal and an arbitrary perpendicular.
      const helper = Math.abs(arrow.normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const side = normalize(cross(arrow.normal, helper));
      const barb = arrow.length * 0.28;
      for (const sign of [1, -1]) {
        const base = addScaled(
          addScaled(arrow.end, arrow.normal, -barb),
          side,
          sign * barb * 0.55,
        );
        pushSegment(arrow.end, base);
      }
    }
  }
  return positions;
};
