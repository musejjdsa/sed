// Mesh editing operations + grid snapping math. Pure functions over the
// plain-data mesh from mesh-data.js; each returns a new mesh so callers can
// keep the old one for undo snapshots.

import { cloneMesh, faceNormal } from './mesh-data.js';

// --- Snapping ---------------------------------------------------------------

// Snap a scalar to the nearest multiple of cell (grid line / point).
export const snapValue = (value, cell) => {
  if (!(cell > 0)) return value;
  const snapped = Math.round(value / cell) * cell;
  return Object.is(snapped, -0) ? 0 : snapped;
};

// Snap the two in-plane coordinates of a world point. `axes` names the two
// world axes (0=x, 1=y, 2=z) that span the current orthographic view plane,
// so snapping lands on grid points of that view and leaves depth untouched.
export const snapInPlane = (point, axes, cell) => {
  const out = [...point];
  for (const axis of axes) out[axis] = snapValue(out[axis], cell);
  return out;
};

// --- Split face ---------------------------------------------------------------

// Insert a midpoint vertex on edge (a, b) and splice it into every face
// that uses that edge, so neighbours stay watertight with the split face.
// Mutates `mesh` (callers pass a clone); returns the new vertex index.
const insertEdgeMidpoint = (mesh, a, b) => {
  const pa = mesh.vertices[a];
  const pb = mesh.vertices[b];
  const midIndex = mesh.vertices.length;
  mesh.vertices.push(pa.map((c, axis) => (c + pb[axis]) / 2));
  for (const face of mesh.faces) {
    for (let i = 0; i < face.length; i += 1) {
      const from = face[i];
      const to = face[(i + 1) % face.length];
      if ((from === a && to === b) || (from === b && to === a)) {
        face.splice(i + 1, 0, midIndex);
        break;
      }
    }
  }
  return midIndex;
};

// Split a face into two faces along the line joining the midpoints of two
// opposite edges. Quads split cleanly in half; for n-gons the second edge
// is the one opposite the first (floor(n/2) steps around the ring).
// Returns { mesh, newFaceIndices } — the two halves replace the original.
export const splitFace = (mesh, faceIndex) => {
  const face = mesh.faces[faceIndex];
  if (!face || face.length < 4) {
    throw new Error('Split needs a face with at least 4 sides');
  }
  const next = cloneMesh(mesh);
  const n = face.length;
  const opposite = Math.floor(n / 2);
  const edgeA = [face[0], face[1]];
  const edgeB = [face[opposite], face[(opposite + 1) % n]];
  const midA = insertEdgeMidpoint(next, ...edgeA);
  const midB = insertEdgeMidpoint(next, ...edgeB);

  // The target face now contains both midpoints; cut its ring at them.
  const ring = next.faces[faceIndex];
  const iA = ring.indexOf(midA);
  const iB = ring.indexOf(midB);
  const [start, end] = iA < iB ? [iA, iB] : [iB, iA];
  const half1 = ring.slice(start, end + 1);
  const half2 = [...ring.slice(end), ...ring.slice(0, start + 1)];
  next.faces.splice(faceIndex, 1, half1, half2);
  return { mesh: next, newFaceIndices: [faceIndex, faceIndex + 1] };
};

// --- Extrude face -------------------------------------------------------------

// Extrude a face along its outward normal by `distance` (negative pushes
// inward). The original ring stays shared with neighbouring faces; a moved
// copy of the ring becomes the cap, joined by one side quad per edge.
// Returns { mesh, capFaceIndex }.
export const extrudeFace = (mesh, faceIndex, distance) => {
  const face = mesh.faces[faceIndex];
  if (!face) throw new Error(`No face at index ${faceIndex}`);
  if (!distance) throw new Error('Extrude distance must be non-zero');
  const next = cloneMesh(mesh);
  const normal = faceNormal(next, faceIndex);
  const capRing = face.map((vi) => {
    const p = next.vertices[vi];
    next.vertices.push(p.map((c, axis) => c + normal[axis] * distance));
    return next.vertices.length - 1;
  });
  const sideFaces = face.map((a, i) => {
    const b = face[(i + 1) % face.length];
    return [a, b, capRing[(i + 1) % face.length], capRing[i]];
  });
  next.faces.splice(faceIndex, 1, capRing, ...sideFaces);
  return { mesh: next, capFaceIndex: faceIndex };
};

// --- Vertex / edge pulling ----------------------------------------------------

// Move the given vertices by a world-space delta. Returns a new mesh.
export const moveVertices = (mesh, vertexIndices, delta) => {
  const next = cloneMesh(mesh);
  for (const vi of vertexIndices) {
    next.vertices[vi] = next.vertices[vi].map((c, axis) => c + delta[axis]);
  }
  return next;
};
