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
  // Both halves inherit the split face's material override.
  next.faceMaterials.splice(
    faceIndex, 1, next.faceMaterials[faceIndex], next.faceMaterials[faceIndex],
  );
  return { mesh: next, newFaceIndices: [faceIndex, faceIndex + 1] };
};

// --- Cleave face --------------------------------------------------------------

// Insert a point on edge (a, b) at parameter t and splice it into
// every face using that edge (the generalized insertEdgeMidpoint),
// so neighbours stay watertight. Mutates `mesh` (a clone); returns
// the new vertex index.
const insertEdgePoint = (mesh, a, b, point) => {
  const index = mesh.vertices.length;
  mesh.vertices.push([...point]);
  for (const face of mesh.faces) {
    for (let i = 0; i < face.length; i += 1) {
      const from = face[i];
      const to = face[(i + 1) % face.length];
      if ((from === a && to === b) || (from === b && to === a)) {
        face.splice(i + 1, 0, index);
        break;
      }
    }
  }
  return index;
};

// Surface cleave: split a face along the chord where `plane`
// ({ normal, w }, in mesh-local coordinates) cuts its polygon —
// JED's surface mode, at any line position/angle rather than the
// midpoint split above. Crossed edges gain a vertex, propagated
// into adjacent faces so the mesh stays watertight; a plane
// through existing vertices (Shift snap) reuses them, so diagonal
// corner-to-corner cleaves work. Returns
// { mesh, newFaceIndices, positiveFaceIndex } — positiveFaceIndex
// is the half on the plane's positive side — or null when the
// plane misses the face, only touches an edge/vertex, lies in the
// face, or would cut it in more than one chord (non-convex face).
export const cleaveFace = (mesh, faceIndex, plane) => {
  const face = mesh.faces[faceIndex];
  if (!face || face.length < 3 || !plane?.normal) return null;
  const EPS = 1e-7;
  const dist = (vi) => {
    const p = mesh.vertices[vi];
    return plane.normal[0] * p[0] + plane.normal[1] * p[1]
      + plane.normal[2] * p[2] - plane.w;
  };
  const distances = face.map(dist);
  // Coplanar (plane lies in the face) or entirely one side: no cut.
  if (distances.every((d) => Math.abs(d) <= EPS)) return null;
  if (!distances.some((d) => d > EPS) || !distances.some((d) => d < -EPS)) {
    return null;
  }

  // Chord endpoints: existing vertices on the plane, plus strict
  // edge crossings. A clean cleave has exactly two.
  const next = cloneMesh(mesh);
  const marks = new Set(); // vertex indices in `next` on the chord
  face.forEach((vi, i) => {
    if (Math.abs(distances[i]) <= EPS) marks.add(vi);
  });
  for (let i = 0; i < face.length; i += 1) {
    const j = (i + 1) % face.length;
    const da = distances[i];
    const db = distances[j];
    if ((da > EPS && db < -EPS) || (da < -EPS && db > EPS)) {
      const a = mesh.vertices[face[i]];
      const b = mesh.vertices[face[j]];
      const t = da / (da - db);
      const point = a.map((c, axis) => c + (b[axis] - c) * t);
      marks.add(insertEdgePoint(next, face[i], face[j], point));
    }
  }
  if (marks.size !== 2) return null;

  // The target ring now contains both marks; cut it there. Marks
  // adjacent in the ring mean the chord is an existing edge
  // segment (plane only grazes the face) — no cut.
  const ring = next.faces[faceIndex];
  const positions = [...marks].map((vi) => ring.indexOf(vi)).sort((x, y) => x - y);
  const [start, end] = positions;
  if (end - start < 2 || ring.length - (end - start) < 2) return null;
  const half1 = ring.slice(start, end + 1);
  const half2 = [...ring.slice(end), ...ring.slice(0, start + 1)];
  if (new Set(half1).size < 3 || new Set(half2).size < 3) return null;
  next.faces.splice(faceIndex, 1, half1, half2);
  next.faceMaterials.splice(
    faceIndex, 1, next.faceMaterials[faceIndex], next.faceMaterials[faceIndex],
  );

  // Which half sits on the positive side (centroid signed distance;
  // the chord endpoints themselves are on the plane).
  const centroidDist = (half) => half.reduce((sum, vi) => {
    const p = next.vertices[vi];
    return sum + plane.normal[0] * p[0] + plane.normal[1] * p[1]
      + plane.normal[2] * p[2] - plane.w;
  }, 0) / half.length;
  const positiveFaceIndex = centroidDist(half1) >= centroidDist(half2)
    ? faceIndex : faceIndex + 1;
  return {
    mesh: next,
    newFaceIndices: [faceIndex, faceIndex + 1],
    positiveFaceIndex,
  };
};

// Two-point face cleave: split a face between two points on its
// boundary edges. Each point is { a, b, t } — edge vertex indices
// (adjacent in the ring, either order) and the parameter along
// a->b. Interior points insert a vertex on the edge, propagated
// into adjacent faces (watertight); endpoints (t 0/1) reuse the
// existing corner vertex. Returns { mesh, newFaceIndices,
// selectedFaceIndex, vertexIndices, insertedVertexIndices } —
// selectedFaceIndex is the half LEFT of the directed chord
// first->second as seen from the face's outward side, mirroring
// the old drag cleave's left-of-drag selection — or null (mesh
// untouched) for: both points on the same edge, both resolving
// to the same corner, a chord that runs along an existing edge,
// or a chord leaving the polygon (non-convex face).
export const cleaveFaceBetween = (mesh, faceIndex, first, second) => {
  const face = mesh.faces[faceIndex];
  if (!face || face.length < 3 || !first || !second) return null;
  const EPS = 1e-9;
  const edgeKey = ({ a, b }) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  if (edgeKey(first) === edgeKey(second)) return null; // same edge
  const onRing = ({ a, b, t }) => Number.isFinite(t) && t >= -EPS && t <= 1 + EPS
    && face.some((vi, i) => (vi === a && face[(i + 1) % face.length] === b)
      || (vi === b && face[(i + 1) % face.length] === a));
  if (!onRing(first) || !onRing(second)) return null;
  const pointOf = ({ a, b, t }) => {
    const clamped = Math.min(1, Math.max(0, t));
    return mesh.vertices[a].map(
      (c, axis) => c + (mesh.vertices[b][axis] - c) * clamped,
    );
  };
  const p = pointOf(first);
  const q = pointOf(second);
  if (Math.hypot(...p.map((c, axis) => c - q[axis])) <= 1e-9) return null;

  // Chord must stay inside the polygon: project onto the plane
  // perpendicular to the face normal's dominant axis, then the
  // chord may touch the ring only at its endpoints and its
  // midpoint must lie inside. (Planar faces are exact; a warped
  // n-gon is judged by this projection, like its rendering fan.)
  const normal = faceNormal(mesh, faceIndex);
  const drop = normal.indexOf(
    normal.reduce((best, c) => (Math.abs(c) > Math.abs(best) ? c : best), 0),
  );
  const project = (point) => point.filter((_, axis) => axis !== drop);
  const ring2D = face.map((vi) => project(mesh.vertices[vi]));
  const [p2, q2] = [project(p), project(q)];
  const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1])
    - (b[1] - a[1]) * (c[0] - a[0]);
  const crosses = (a, b, c, d) => {
    const o1 = orient(a, b, c);
    const o2 = orient(a, b, d);
    const o3 = orient(c, d, a);
    const o4 = orient(c, d, b);
    return ((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS))
      && ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS));
  };
  for (let i = 0; i < ring2D.length; i += 1) {
    const a = ring2D[i];
    const b = ring2D[(i + 1) % ring2D.length];
    if (crosses(p2, q2, a, b)) return null; // chord exits the face
  }
  const mid = [(p2[0] + q2[0]) / 2, (p2[1] + q2[1]) / 2];
  let inside = false;
  for (let i = 0, j = ring2D.length - 1; i < ring2D.length; j = i, i += 1) {
    const [xi, yi] = ring2D[i];
    const [xj, yj] = ring2D[j];
    if ((yi > mid[1]) !== (yj > mid[1])
      && mid[0] < ((xj - xi) * (mid[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  // Midpoint on the boundary (chord hugging an edge) is degenerate
  // too; the ring-adjacency check below catches the exact cases,
  // this catches a chord through a reflex notch.
  const onBoundary = ring2D.some((a, i) => {
    const b = ring2D[(i + 1) % ring2D.length];
    return Math.abs(orient(a, b, mid)) <= EPS
      && mid[0] >= Math.min(a[0], b[0]) - EPS
      && mid[0] <= Math.max(a[0], b[0]) + EPS
      && mid[1] >= Math.min(a[1], b[1]) - EPS
      && mid[1] <= Math.max(a[1], b[1]) + EPS;
  });
  if (!inside && !onBoundary) return null;

  const next = cloneMesh(mesh);
  const insertedVertexIndices = [];
  const resolve = (point) => {
    const t = Math.min(1, Math.max(0, point.t));
    if (t <= EPS) return point.a;
    if (t >= 1 - EPS) return point.b;
    const index = insertEdgePoint(next, point.a, point.b, pointOf(point));
    insertedVertexIndices.push(index);
    return index;
  };
  const vertexA = resolve(first);
  const vertexB = resolve(second);
  if (vertexA === vertexB) return null;

  const ring = next.faces[faceIndex];
  const positions = [ring.indexOf(vertexA), ring.indexOf(vertexB)]
    .sort((x, y) => x - y);
  const [start, end] = positions;
  // Marks adjacent in the ring: the chord is an existing edge
  // segment (corner to a point on its own edge) — no split.
  if (start < 0 || end - start < 2 || ring.length - (end - start) < 2) {
    return null;
  }
  const half1 = ring.slice(start, end + 1);
  const half2 = [...ring.slice(end), ...ring.slice(0, start + 1)];
  if (new Set(half1).size < 3 || new Set(half2).size < 3) return null;
  next.faces.splice(faceIndex, 1, half1, half2);
  next.faceMaterials.splice(
    faceIndex, 1, next.faceMaterials[faceIndex], next.faceMaterials[faceIndex],
  );

  // Left of the directed chord, seen from outside: sign of
  // ((q - p) x (centroid - p)) · normal for each half.
  const chord = q.map((c, axis) => c - p[axis]);
  const leftness = (half) => {
    const centroid = [0, 1, 2].map((axis) => half.reduce(
      (sum, vi) => sum + next.vertices[vi][axis], 0,
    ) / half.length);
    const toCentroid = centroid.map((c, axis) => c - p[axis]);
    const crossProduct = [
      chord[1] * toCentroid[2] - chord[2] * toCentroid[1],
      chord[2] * toCentroid[0] - chord[0] * toCentroid[2],
      chord[0] * toCentroid[1] - chord[1] * toCentroid[0],
    ];
    return crossProduct.reduce((sum, c, axis) => sum + c * normal[axis], 0);
  };
  const selectedFaceIndex = leftness(half1) >= leftness(half2)
    ? faceIndex : faceIndex + 1;
  return {
    mesh: next,
    newFaceIndices: [faceIndex, faceIndex + 1],
    selectedFaceIndex,
    vertexIndices: [vertexA, vertexB],
    insertedVertexIndices,
  };
};

// --- Delete elements (edge dissolve / face delete) ------------------------------

// Drop vertices no face references, remapping face indices.
// Vertices still used by any face — Sampson's rule for edge
// deletion: never delete a vertex another edge relies on — are
// always retained. Returns { mesh, removedVertices }.
export const pruneOrphanVertices = (mesh) => {
  const used = new Set(mesh.faces.flat());
  if (used.size === mesh.vertices.length) {
    return { mesh: cloneMesh(mesh), removedVertices: 0 };
  }
  const remap = new Map();
  const vertices = [];
  mesh.vertices.forEach((vertex, index) => {
    if (used.has(index)) {
      remap.set(index, vertices.length);
      vertices.push([...vertex]);
    }
  });
  return {
    mesh: {
      vertices,
      faces: mesh.faces.map((face) => face.map((vi) => remap.get(vi))),
      faceMaterials: mesh.faces.map(
        (_, index) => mesh.faceMaterials?.[index] ?? null,
      ),
    },
    removedVertices: mesh.vertices.length - vertices.length,
  };
};

// Closest distance between two 3D segments. A merged ring
// self-intersects when non-adjacent segments touch (distance ~0);
// checking in 3D rather than a 2D projection avoids false refusals
// for non-planar rings (e.g. dissolving a cube edge), whose
// projections legitimately overlap at different depths.
const segmentDistance3D = (p1, q1, p2, q2) => {
  const sub = (a, b) => a.map((c, axis) => c - b[axis]);
  const dot = (a, b) => a.reduce((sum, c, axis) => sum + c * b[axis], 0);
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s;
  let t;
  if (a <= 1e-18 && e <= 1e-18) return Math.hypot(...r);
  if (a <= 1e-18) {
    s = 0;
    t = Math.min(1, Math.max(0, f / e));
  } else {
    const c = dot(d1, r);
    if (e <= 1e-18) {
      t = 0;
      s = Math.min(1, Math.max(0, -c / a));
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom > 1e-18
        ? Math.min(1, Math.max(0, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.min(1, Math.max(0, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.min(1, Math.max(0, (b - c) / a));
      }
    }
  }
  const closest1 = p1.map((c, axis) => c + d1[axis] * s);
  const closest2 = p2.map((c, axis) => c + d2[axis] * t);
  return Math.hypot(...sub(closest1, closest2));
};

// A merged ring is usable when it has >= 3 distinct vertices, a
// non-degenerate Newell normal, and no self-intersection.
// Non-planar rings are allowed (rendering triangulates them);
// collinear consecutive vertices are kept — they may be relied on
// elsewhere.
const isValidRing = (mesh, ring) => {
  if (ring.length < 3 || new Set(ring).size !== ring.length) return false;
  const points = ring.map((vi) => mesh.vertices[vi]);
  const normal = [0, 0, 0];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    normal[0] += (p[1] - q[1]) * (p[2] + q[2]);
    normal[1] += (p[2] - q[2]) * (p[0] + q[0]);
    normal[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  const magnitude = Math.hypot(...normal);
  // Degenerate (all points collinear / bowtie cancelling out).
  const extent = Math.max(...points.flatMap((p, i) => (i
    ? [Math.hypot(...p.map((c, axis) => c - points[0][axis]))] : [])));
  if (!(magnitude > 1e-12 * Math.max(1, extent * extent))) return false;
  const tolerance = 1e-9 * Math.max(1, extent);
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const adjacent = j === i + 1 || (i === 0 && j === points.length - 1);
      if (adjacent) continue;
      if (segmentDistance3D(
        points[i], points[(i + 1) % points.length],
        points[j], points[(j + 1) % points.length],
      ) <= tolerance) return false;
    }
  }
  return true;
};

// The path around `face` that remains when edge (a, b) is removed:
// starts at one endpoint, walks the ring the long way, ends at the
// other endpoint. Null when the face doesn't contain the edge.
const pathWithoutEdge = (face, a, b) => {
  for (let i = 0; i < face.length; i += 1) {
    const from = face[i];
    const to = face[(i + 1) % face.length];
    if ((from === a && to === b) || (from === b && to === a)) {
      const path = [];
      for (let step = 0; step < face.length; step += 1) {
        path.push(face[(i + 1 + step) % face.length]);
      }
      return path;
    }
  }
  return null;
};

// Dissolve edge (a, b) in `mesh` (mutated; callers pass a clone):
// merge the two faces sharing it into one polygon ring. Returns
// the merged face index, or null — mesh untouched — for a boundary
// edge (one face), a non-manifold edge (>2 faces, or one face
// using it twice), or a merge whose ring would be invalid.
const dissolveEdgeInPlace = (mesh, a, b) => {
  if (a === b || !mesh.vertices[a] || !mesh.vertices[b]) return null;
  const sharing = [];
  mesh.faces.forEach((face, index) => {
    let occurrences = 0;
    face.forEach((from, i) => {
      const to = face[(i + 1) % face.length];
      if ((from === a && to === b) || (from === b && to === a)) {
        occurrences += 1;
      }
    });
    if (occurrences) sharing.push({ index, occurrences });
  });
  if (sharing.length !== 2 || sharing.some(({ occurrences }) => occurrences > 1)) {
    return null;
  }
  const [first, second] = sharing.map(({ index }) => index);
  const pathA = pathWithoutEdge(mesh.faces[first], a, b);
  const pathB = pathWithoutEdge(mesh.faces[second], a, b);
  // pathA runs endpoint->endpoint, pathB the reverse; splice them
  // into one ring without repeating the shared endpoints.
  const ring = [...pathA, ...pathB.slice(1, -1)];
  if (!isValidRing(mesh, ring)) return null;
  const [keep, drop] = first < second ? [first, second] : [second, first];
  mesh.faces[keep] = ring;
  // Merged face keeps the material only when both faces agreed;
  // a seam between two materials dissolves to the object default.
  mesh.faceMaterials = mesh.faces.map(
    (_, index) => mesh.faceMaterials?.[index] ?? null,
  );
  mesh.faceMaterials[keep] = mesh.faceMaterials[first] === mesh.faceMaterials[second]
    ? mesh.faceMaterials[first] : null;
  mesh.faces.splice(drop, 1);
  mesh.faceMaterials.splice(drop, 1);
  return keep;
};

// Dissolve one edge; see dissolveEdgeInPlace. Orphaned vertices
// are pruned, shared vertices retained. Returns
// { mesh, mergedFaceIndex, removedVertices } or null if refused.
export const dissolveEdge = (mesh, a, b) => {
  const next = cloneMesh(mesh);
  const mergedFaceIndex = dissolveEdgeInPlace(next, a, b);
  if (mergedFaceIndex === null) return null;
  const pruned = pruneOrphanVertices(next);
  return { ...pruned, mergedFaceIndex };
};

// Dissolve a set of edges ([a, b] pairs) sequentially — marquee
// selection. Vertex indices stay stable during the batch (pruning
// happens once at the end), so later edges still name the same
// vertices. Refused edges are counted, not fatal. Returns
// { mesh, dissolved, refused, removedVertices }.
export const dissolveEdges = (mesh, edges) => {
  const next = cloneMesh(mesh);
  let dissolved = 0;
  let refused = 0;
  const seen = new Set();
  for (const [a, b] of edges) {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (dissolveEdgeInPlace(next, a, b) === null) refused += 1;
    else dissolved += 1;
  }
  const pruned = pruneOrphanVertices(next);
  return { ...pruned, dissolved, refused };
};

// Delete faces by index, leaving a hole. Only vertices no
// remaining face uses are pruned. Returns
// { mesh, deleted, refused, removedVertices }.
export const deleteFaces = (mesh, faceIndices) => {
  const drop = new Set();
  let refused = 0;
  for (const index of faceIndices) {
    if (mesh.faces[index] && !drop.has(index)) drop.add(index);
    else refused += 1;
  }
  const next = {
    vertices: mesh.vertices.map((v) => [...v]),
    faces: mesh.faces.filter((_, index) => !drop.has(index))
      .map((face) => [...face]),
    faceMaterials: mesh.faces
      .map((_, index) => mesh.faceMaterials?.[index] ?? null)
      .filter((_, index) => !drop.has(index)),
  };
  const pruned = pruneOrphanVertices(next);
  return { ...pruned, deleted: drop.size, refused };
};

// --- Weld vertices ------------------------------------------------------------
// Merge coincident vertices (Blender's Merge by Distance / Maya's
// Merge Vertices): vertices within `epsilon` of each other become
// one shared vertex at their average position, so two shells whose
// boundary loops coincide stitch into a single watertight mesh.
// 0.1mm at scene scale: far above float dust from transforms and
// export rounding (microns), far below any deliberate feature.

export const WELD_EPSILON = 1e-4;

// Canonical form of a face ring under cyclic rotation, so the same
// ring written starting at a different corner compares equal; the
// reversed ring canonicalizes separately (opposite winding).
const canonicalRing = (face) => {
  let best = null;
  for (let start = 0; start < face.length; start += 1) {
    const rotated = face.map((_, i) => face[(start + i) % face.length]);
    const key = rotated.join(',');
    if (best === null || key < best) best = key;
  }
  return best;
};

// Weld coincident vertices in `mesh`. Faces are remapped onto the
// welded vertices; faces that collapse (repeated indices, zero
// area) are removed, as are duplicate faces over the same vertex
// set: a same-winding duplicate keeps one copy, while an
// opposite-winding pair — the internal coincident faces of two
// solids pressed face-to-face — cancels both, leaving no internal
// wall. Orphaned vertices are pruned. Returns { mesh,
// weldedVertices, removedDegenerateFaces, removedDuplicateFaces,
// removedFaces, prunedVertices }; the input mesh is untouched.
export const weldMesh = (mesh, epsilon = WELD_EPSILON) => {
  const tolerance = Number.isFinite(epsilon) && epsilon > 0
    ? epsilon : WELD_EPSILON;
  const { vertices } = mesh;

  // Union-find over vertices within tolerance, found via a spatial
  // hash with cell = tolerance (neighbours can only hide in the
  // 27 surrounding cells). Chaining is transitive: a-b and b-c
  // within tolerance weld all three even if a-c is slightly over.
  const parent = vertices.map((_, index) => index);
  const find = (index) => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== root) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };
  const union = (a, b) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
  };
  const cells = new Map();
  vertices.forEach((vertex, index) => {
    const cell = vertex.map((c) => Math.floor(c / tolerance));
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = cells.get(
            `${cell[0] + dx},${cell[1] + dy},${cell[2] + dz}`,
          );
          if (!bucket) continue;
          for (const other of bucket) {
            const delta = vertex.map((c, axis) => c - vertices[other][axis]);
            if (Math.hypot(...delta) <= tolerance) union(index, other);
          }
        }
      }
    }
    const key = cell.join(',');
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(index);
  });

  // One welded vertex per cluster (lowest index is the root), at
  // the cluster's average position — exact for coincident loops,
  // a fair midpoint for near-misses inside the tolerance.
  const clusters = new Map();
  vertices.forEach((vertex, index) => {
    const root = find(index);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(index);
  });
  const remap = new Array(vertices.length);
  const weldedPositions = new Map();
  for (const [root, members] of clusters) {
    const average = [0, 1, 2].map((axis) => (
      members.reduce((sum, index) => sum + vertices[index][axis], 0)
      / members.length
    ));
    weldedPositions.set(root, average);
    members.forEach((index) => { remap[index] = root; });
  }
  const weldedVertices = vertices.length - clusters.size;

  // Remap faces; drop collapsed ones (a ring that revisits a
  // vertex, or has no area left).
  let removedDegenerateFaces = 0;
  const candidates = [];
  mesh.faces.forEach((face, index) => {
    const ring = [];
    for (const vi of face) {
      const mapped = remap[vi];
      if (mapped === undefined) continue;
      if (ring[ring.length - 1] !== mapped) ring.push(mapped);
    }
    if (ring.length > 1 && ring[0] === ring[ring.length - 1]) ring.pop();
    const distinct = new Set(ring);
    let degenerate = ring.length < 3 || distinct.size !== ring.length;
    if (!degenerate) {
      // Newell area magnitude; ~0 means collinear/collapsed.
      const n = [0, 0, 0];
      ring.forEach((vi, i) => {
        const a = weldedPositions.get(vi);
        const b = weldedPositions.get(ring[(i + 1) % ring.length]);
        n[0] += (a[1] - b[1]) * (a[2] + b[2]);
        n[1] += (a[2] - b[2]) * (a[0] + b[0]);
        n[2] += (a[0] - b[0]) * (a[1] + b[1]);
      });
      degenerate = Math.hypot(...n) <= 1e-12;
    }
    if (degenerate) removedDegenerateFaces += 1;
    else {
      candidates.push({
        ring,
        material: mesh.faceMaterials?.[index] ?? null,
      });
    }
  });

  // Duplicate faces over the same vertex set, grouped by ring up
  // to rotation: opposite windings cancel in pairs (internal
  // coincident walls), same-winding extras keep a single copy.
  const groups = new Map();
  candidates.forEach((candidate, order) => {
    const setKey = [...candidate.ring].sort((a, b) => a - b).join(',');
    if (!groups.has(setKey)) groups.set(setKey, new Map());
    const rings = groups.get(setKey);
    const ringKey = canonicalRing(candidate.ring);
    if (!rings.has(ringKey)) rings.set(ringKey, []);
    rings.get(ringKey).push({ ...candidate, order });
  });
  const kept = [];
  let removedDuplicateFaces = 0;
  for (const rings of groups.values()) {
    const handled = new Set();
    for (const [ringKey, copies] of rings) {
      if (handled.has(ringKey)) continue;
      handled.add(ringKey);
      const reversedKey = canonicalRing([...copies[0].ring].reverse());
      const reversed = reversedKey !== ringKey
        ? (rings.get(reversedKey) ?? []) : [];
      if (reversed.length) handled.add(reversedKey);
      if (copies.length === reversed.length) {
        // Every copy pairs with an opposite-winding twin: all go.
        removedDuplicateFaces += copies.length + reversed.length;
      } else {
        const survivors = copies.length > reversed.length
          ? copies : reversed;
        kept.push(survivors[0]);
        removedDuplicateFaces += copies.length + reversed.length - 1;
      }
    }
  }
  kept.sort((a, b) => a.order - b.order);

  const next = {
    vertices: vertices.map((_, index) => (
      weldedPositions.get(index) ? [...weldedPositions.get(index)] : [...vertices[index]]
    )),
    faces: kept.map((candidate) => candidate.ring),
    faceMaterials: kept.map((candidate) => candidate.material),
  };
  const pruned = pruneOrphanVertices(next);
  return {
    mesh: pruned.mesh,
    weldedVertices,
    removedDegenerateFaces,
    removedDuplicateFaces,
    removedFaces: removedDegenerateFaces + removedDuplicateFaces,
    // Orphans beyond the welded-away duplicate slots themselves.
    prunedVertices: pruned.removedVertices - weldedVertices,
  };
};

// --- Inset face ---------------------------------------------------------------

const insetSub = (a, b) => a.map((c, axis) => c - b[axis]);
const insetDot = (a, b) => a.reduce((sum, c, axis) => sum + c * b[axis], 0);
const insetCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const insetLength = (a) => Math.hypot(...a);
const insetUnit = (a) => {
  const length = insetLength(a);
  return length > 0 ? a.map((c) => c / length) : null;
};

// Prepare a face for insetting: validate it is a simple, planar
// polygon and express its ring in a right-handed 2D basis
// (u, v, normal) in which the ring winds counter-clockwise.
// Returns null for a degenerate, self-intersecting or non-planar
// face — inset refuses those rather than guessing (a warped
// n-gon has no single plane to offset within).
const insetFaceFrame = (mesh, faceIndex) => {
  const face = mesh.faces[faceIndex];
  if (!face || face.length < 3 || new Set(face).size !== face.length) {
    return null;
  }
  const points = face.map((vi) => mesh.vertices[vi]);
  if (points.some((p) => !p || p.some((c) => !Number.isFinite(c)))) return null;
  const origin = [0, 1, 2].map((axis) => (
    points.reduce((sum, p) => sum + p[axis], 0) / points.length
  ));
  const extent = Math.max(...points.map((p) => insetLength(insetSub(p, origin))));
  if (!(extent > 0)) return null;
  const normalRaw = [0, 0, 0];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    normalRaw[0] += (p[1] - q[1]) * (p[2] + q[2]);
    normalRaw[1] += (p[2] - q[2]) * (p[0] + q[0]);
    normalRaw[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  const normal = insetUnit(normalRaw);
  if (!normal) return null;
  const planarTolerance = 1e-7 * Math.max(1, extent);
  if (points.some((p) => Math.abs(insetDot(insetSub(p, origin), normal))
    > planarTolerance)) return null;
  // Basis: u along the longest edge (stable for skinny faces),
  // v = normal x u, so (u, v, normal) is right-handed and the
  // ring is CCW in (u, v) whenever it winds CCW from outside.
  let longest = null;
  points.forEach((p, i) => {
    const edge = insetSub(points[(i + 1) % points.length], p);
    if (!longest || insetLength(edge) > insetLength(longest)) longest = edge;
  });
  const u = insetUnit(insetSub(
    longest, normal.map((c) => c * insetDot(longest, normal)),
  ));
  if (!u) return null;
  const v = insetCross(normal, u);
  const ring2D = points.map((p) => {
    const rel = insetSub(p, origin);
    return [insetDot(rel, u), insetDot(rel, v)];
  });
  const signedArea = ring2D.reduce((sum, p, i) => {
    const q = ring2D[(i + 1) % ring2D.length];
    return sum + p[0] * q[1] - q[0] * p[1];
  }, 0) / 2;
  if (Math.abs(signedArea) <= 1e-14 * Math.max(1, extent * extent)) return null;
  // A face wound clockwise from outside (inside-out mesh) still
  // insets: flip the basis so the ring is CCW and "inward" is
  // well-defined; the produced rings keep the original winding.
  const flip = signedArea < 0;
  return {
    face,
    points,
    origin,
    normal,
    u: flip ? u.map((c) => -c) : u,
    v,
    ring2D: flip ? ring2D.map(([x, y]) => [-x, y]) : ring2D,
    extent,
  };
};

const insetSignedArea2D = (ring) => ring.reduce((sum, p, i) => {
  const q = ring[(i + 1) % ring.length];
  return sum + p[0] * q[1] - q[0] * p[1];
}, 0) / 2;

const insetSegmentsCross2D = (a, b, c, d) => {
  const orient = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1])
    - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0))
    && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
};

// Simple-polygon check (no non-adjacent edge crossings/touches).
const insetIsSimple2D = (ring, tolerance) => {
  const n = ring.length;
  const pointSegmentDistance = (p, a, b) => {
    const ab = [b[0] - a[0], b[1] - a[1]];
    const lengthSq = ab[0] * ab[0] + ab[1] * ab[1];
    const t = lengthSq > 0
      ? Math.min(1, Math.max(0,
        ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / lengthSq))
      : 0;
    return Math.hypot(p[0] - (a[0] + ab[0] * t), p[1] - (a[1] + ab[1] * t));
  };
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= tolerance) return false;
    for (let j = i + 1; j < n; j += 1) {
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) continue;
      const c = ring[j];
      const d = ring[(j + 1) % n];
      if (insetSegmentsCross2D(a, b, c, d)) return false;
      // Touching a non-adjacent edge/vertex means the offset has
      // collapsed onto itself (feature pinched shut).
      if (pointSegmentDistance(c, a, b) <= tolerance
        || pointSegmentDistance(a, c, d) <= tolerance) return false;
    }
  }
  return true;
};

// Inner ring for an inset amount: intersect consecutive inward-
// offset edge lines. Returns 2D points, or null when the amount
// collapses/self-intersects the polygon (past the inradius, or a
// non-convex feature pinches shut — true polygon offsetting would
// trim there; inset refuses instead of producing a broken frame).
const insetInnerRing2D = (frame, amount) => {
  const { ring2D, extent } = frame;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const n = ring2D.length;
  const tolerance = 1e-9 * Math.max(1, extent);
  const lines = ring2D.map((p, i) => {
    const q = ring2D[(i + 1) % n];
    const edge = [q[0] - p[0], q[1] - p[1]];
    const length = Math.hypot(...edge);
    if (length <= tolerance) return null;
    const dir = edge.map((c) => c / length);
    // CCW ring: interior is left of each directed edge.
    const inward = [-dir[1], dir[0]];
    return {
      point: [p[0] + inward[0] * amount, p[1] + inward[1] * amount],
      dir,
      inward,
    };
  });
  if (lines.some((line) => !line)) return null;
  const inner = ring2D.map((p, i) => {
    const prev = lines[(i + n - 1) % n];
    const next = lines[i];
    const denom = prev.dir[0] * next.dir[1] - prev.dir[1] * next.dir[0];
    if (Math.abs(denom) <= 1e-12) {
      // Collinear consecutive edges: offset the vertex straight in.
      return [p[0] + next.inward[0] * amount, p[1] + next.inward[1] * amount];
    }
    const rel = [next.point[0] - prev.point[0], next.point[1] - prev.point[1]];
    const t = (rel[0] * next.dir[1] - rel[1] * next.dir[0]) / denom;
    return [prev.point[0] + prev.dir[0] * t, prev.point[1] + prev.dir[1] * t];
  });
  if (insetSignedArea2D(inner) <= 1e-14 * Math.max(1, extent * extent)) {
    return null;
  }
  if (!insetIsSimple2D(inner, tolerance)) return null;
  // Every inner vertex must lie inside the original polygon at
  // least `amount` from its boundary (segment distance, not line
  // distance — a reflex edge's line extension legitimately passes
  // near far vertices of a non-convex face). Otherwise a feature
  // has been overrun and the offset would need trimming.
  const segmentDistance = (p, a, b) => {
    const ab = [b[0] - a[0], b[1] - a[1]];
    const lengthSq = ab[0] * ab[0] + ab[1] * ab[1];
    const t = lengthSq > 0
      ? Math.min(1, Math.max(0,
        ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / lengthSq))
      : 0;
    return Math.hypot(p[0] - (a[0] + ab[0] * t), p[1] - (a[1] + ab[1] * t));
  };
  for (const p of inner) {
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const [xi, yi] = ring2D[i];
      const [xj, yj] = ring2D[j];
      if ((yi > p[1]) !== (yj > p[1])
        && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    if (!inside) return null;
    for (let i = 0; i < n; i += 1) {
      if (segmentDistance(p, ring2D[i], ring2D[(i + 1) % n])
        < amount - 1e-7 * Math.max(1, extent)) return null;
    }
  }
  // Frame quads must not bowtie: each outer->inner quad keeps the
  // ring's orientation.
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const quad = [ring2D[i], ring2D[j], inner[j], inner[i]];
    if (insetSignedArea2D(quad) <= tolerance * tolerance) return null;
  }
  return inner;
};

// Largest inset amount before the inner polygon collapses
// (inradius for convex faces; first pinch for non-convex), found
// by bisection on the validity check. 0 for an un-insettable face.
export const maxInsetAmount = (mesh, faceIndex) => {
  const frame = insetFaceFrame(mesh, faceIndex);
  if (!frame || !insetIsSimple2D(
    frame.ring2D, 1e-9 * Math.max(1, frame.extent),
  )) return 0;
  let lo = 0;
  let hi = frame.extent;
  for (let step = 0; step < 60; step += 1) {
    const mid = (lo + hi) / 2;
    if (insetInnerRing2D(frame, mid)) lo = mid;
    else hi = mid;
  }
  return lo;
};

// Inset a face by `amount` metres: a new inner ring, offset
// inward in the face plane, joined to the untouched outer ring by
// coplanar frame quads. Nothing extrudes — the inner face is
// ready to scale/extrude (window frame, then glass). The inner
// face and frame inherit the source face's material. Returns
// { mesh, innerFaceIndex, frameFaceIndices, amount, maxAmount },
// or null when the face is non-planar/degenerate or the amount
// would collapse it (amount >= maxAmount).
export const insetFace = (mesh, faceIndex, amount) => {
  const frame = insetFaceFrame(mesh, faceIndex);
  if (!frame) return null;
  const inner2D = insetInnerRing2D(frame, amount);
  if (!inner2D) return null;
  const next = cloneMesh(mesh);
  const innerRing = inner2D.map(([x, y]) => {
    next.vertices.push(frame.origin.map(
      (c, axis) => c + frame.u[axis] * x + frame.v[axis] * y,
    ));
    return next.vertices.length - 1;
  });
  const outer = frame.face;
  const frameFaces = outer.map((a, i) => {
    const j = (i + 1) % outer.length;
    return [a, outer[j], innerRing[j], innerRing[i]];
  });
  const material = next.faceMaterials[faceIndex];
  next.faces.splice(faceIndex, 1, innerRing, ...frameFaces);
  next.faceMaterials.splice(
    faceIndex, 1,
    ...Array.from({ length: frameFaces.length + 1 }, () => material),
  );
  return {
    mesh: next,
    innerFaceIndex: faceIndex,
    frameFaceIndices: frameFaces.map((_, i) => faceIndex + 1 + i),
    amount,
    maxAmount: maxInsetAmount(mesh, faceIndex),
  };
};

// Inset several faces of one mesh by the same amount (marquee
// selection), each individually. Applied highest-index-first so
// earlier face indices stay valid while later faces expand.
// All-or-nothing: returns null (mesh untouched) if any face
// refuses. Returns { mesh, innerFaceIndices } in input order.
export const insetFaces = (mesh, faceIndices, amount) => {
  const unique = [...new Set(faceIndices)];
  if (!unique.length) return null;
  let next = mesh;
  for (const faceIndex of [...unique].sort((a, b) => b - a)) {
    const result = insetFace(next, faceIndex, amount);
    if (!result) return null;
    next = result.mesh;
  }
  // Each inset expands its face into 1 + ring-length faces, so an
  // inner face's final index is its original index plus the frame
  // faces inserted by insets of lower-indexed faces.
  return {
    mesh: next,
    innerFaceIndices: unique.map((faceIndex) => faceIndex + unique
      .filter((other) => other < faceIndex)
      .reduce((sum, other) => sum + mesh.faces[other].length, 0)),
  };
};

// --- Create face / fill -------------------------------------------------------
// Create a surface between selected vertices (ordered around their
// centroid in the best-fit plane, so click/marquee order does not
// matter) or between selected edges forming a closed loop (ordered
// by walking the loop). Winding is auto-oriented: shared edges with
// existing faces force the opposite direction (consistent normals
// when closing a hole); a free face faces the camera direction the
// caller supplies (mesh-local, pointing from the face toward the
// camera). Returns { mesh, faceIndex, ring, nonPlanar, sharedEdges }
// or { error } with a human-readable refusal reason.

const fillSub = (a, b) => a.map((c, axis) => c - b[axis]);
const fillDot = (a, b) => a.reduce((sum, c, axis) => sum + c * b[axis], 0);
const fillCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const fillUnit = (a) => {
  const length = Math.hypot(...a);
  return length > 0 ? a.map((c) => c / length) : null;
};

// Eigen-decomposition of a symmetric 3x3 matrix by Jacobi
// rotations. Returns [{ value, vector }] sorted descending; the
// smallest vector is the best-fit plane normal of a point set.
const symmetricEigen3 = (input) => {
  const a = input.map((row) => [...row]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep += 1) {
    const off = Math.hypot(a[0][1], a[0][2], a[1][2]);
    if (off <= 1e-14) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) <= 1e-16) continue;
      const theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      for (let k = 0; k < 3; k += 1) {
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k += 1) {
        const apk = a[p][k];
        const aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k += 1) {
        const vkp = v[k][p];
        const vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  return [0, 1, 2]
    .map((i) => ({ value: a[i][i], vector: [v[0][i], v[1][i], v[2][i]] }))
    .sort((x, y) => y.value - x.value);
};

// Order vertex indices around their centroid in the best-fit
// plane. Null when the points are collinear/coincident (the
// second principal extent vanishes).
const orderVerticesAroundCentroid = (mesh, indices) => {
  const points = indices.map((vi) => mesh.vertices[vi]);
  const centroid = [0, 1, 2].map((axis) => (
    points.reduce((sum, p) => sum + p[axis], 0) / points.length
  ));
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of points) {
    const rel = fillSub(p, centroid);
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) covariance[i][j] += rel[i] * rel[j];
    }
  }
  const [first, second, third] = symmetricEigen3(covariance);
  const extent = Math.max(
    ...points.map((p) => Math.hypot(...fillSub(p, centroid))),
  );
  if (!(extent > 0)
    || second.value <= 1e-12 * Math.max(1, extent * extent)) return null;
  const normal = fillUnit(third.vector);
  const u = fillUnit(first.vector);
  if (!normal || !u) return null;
  const vAxis = fillCross(normal, u);
  const ring = [...indices].sort((a, b) => {
    const angle = (vi) => {
      const rel = fillSub(mesh.vertices[vi], centroid);
      return Math.atan2(fillDot(rel, vAxis), fillDot(rel, u));
    };
    return angle(a) - angle(b);
  });
  const nonPlanar = points.some((p) => (
    Math.abs(fillDot(fillSub(p, centroid), normal))
      > 1e-6 * Math.max(1, extent)
  ));
  return { ring, nonPlanar };
};

// Order selected edges ([a, b] pairs) into a ring by walking the
// loop. Null unless every vertex has degree 2 within the set and
// the set is one connected loop (an open chain, a branch, or two
// separate loops all refuse).
const orderEdgeLoop = (edges) => {
  const adjacency = new Map();
  const seen = new Set();
  for (const [a, b] of edges) {
    if (a === b) return null;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!adjacency.has(a)) adjacency.set(a, []);
    if (!adjacency.has(b)) adjacency.set(b, []);
    adjacency.get(a).push(b);
    adjacency.get(b).push(a);
  }
  if (adjacency.size < 3) return null;
  if ([...adjacency.values()].some((neighbours) => neighbours.length !== 2)) {
    return null;
  }
  const start = adjacency.keys().next().value;
  const ring = [start];
  let previous = null;
  let current = start;
  for (let step = 0; step < adjacency.size; step += 1) {
    const next = adjacency.get(current).find((vi) => vi !== previous);
    if (next === undefined) return null;
    if (next === start) {
      return ring.length === adjacency.size ? ring : null;
    }
    ring.push(next);
    previous = current;
    current = next;
  }
  return null;
};

export const createFace = (mesh, {
  vertexIndices = null, edges = null, cameraDirection = null,
} = {}) => {
  let ring = null;
  let nonPlanar = false;
  if (edges) {
    const unique = [...new Map(edges.map(([a, b]) => [
      a < b ? `${a}:${b}` : `${b}:${a}`, [a, b],
    ])).values()];
    if (unique.length < 3) {
      return { error: 'select at least 3 edges forming a closed loop' };
    }
    if (unique.some(([a, b]) => !mesh.vertices[a] || !mesh.vertices[b])) {
      return { error: 'selected edges no longer exist' };
    }
    ring = orderEdgeLoop(unique);
    if (!ring) return { error: 'selected edges do not form one closed loop' };
    // Planarity from the same best-fit check as the vertex path.
    nonPlanar = orderVerticesAroundCentroid(mesh, ring)?.nonPlanar ?? false;
  } else {
    const indices = [...new Set(vertexIndices ?? [])];
    if (indices.length < 3) {
      return { error: 'select at least 3 vertices' };
    }
    if (indices.some((vi) => !mesh.vertices[vi])) {
      return { error: 'selected vertices no longer exist' };
    }
    const ordered = orderVerticesAroundCentroid(mesh, indices);
    if (!ordered) return { error: 'selected vertices are collinear' };
    ({ ring, nonPlanar } = ordered);
  }
  // Coincident selected vertices would make a zero-length edge.
  const points = ring.map((vi) => mesh.vertices[vi]);
  const extent = Math.max(...points.flatMap((p, i) => (i
    ? [Math.hypot(...fillSub(p, points[0]))] : [])));
  for (let i = 0; i < ring.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % ring.length];
    if (Math.hypot(...fillSub(b, a)) <= 1e-9 * Math.max(1, extent)) {
      return { error: 'selected vertices include coincident points' };
    }
  }
  if (!isValidRing(mesh, ring)) {
    return { error: 'selected vertices form a degenerate or self-intersecting loop' };
  }
  const vertexSet = [...ring].sort((a, b) => a - b).join(',');
  const duplicate = mesh.faces.some((face) => (
    [...face].sort((a, b) => a - b).join(',') === vertexSet
  ));
  if (duplicate) return { error: 'a face already exists between those vertices' };

  // Auto-orient. Each ring edge shared with an existing face
  // votes: the neighbour running b->a means this ring's a->b is
  // already consistent (keep); a neighbour also running a->b
  // means flip. Majority wins (a hole's boundary is unanimous);
  // no shared edges (or a tie) falls back to facing the camera.
  let keepVotes = 0;
  let flipVotes = 0;
  let sharedEdges = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    let shared = false;
    for (const face of mesh.faces) {
      face.forEach((from, j) => {
        const to = face[(j + 1) % face.length];
        if (from === b && to === a) { keepVotes += 1; shared = true; }
        if (from === a && to === b) { flipVotes += 1; shared = true; }
      });
    }
    if (shared) sharedEdges += 1;
  });
  let flip = flipVotes > keepVotes;
  if (keepVotes === flipVotes && cameraDirection) {
    const normal = [0, 0, 0];
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      normal[0] += (p[1] - q[1]) * (p[2] + q[2]);
      normal[1] += (p[2] - q[2]) * (p[0] + q[0]);
      normal[2] += (p[0] - q[0]) * (p[1] + q[1]);
    });
    flip = fillDot(normal, cameraDirection) < 0;
  }
  const oriented = flip ? [...ring].reverse() : ring;
  const next = cloneMesh(mesh);
  next.faces.push(oriented);
  next.faceMaterials.push(null); // object default material
  return {
    mesh: next,
    faceIndex: next.faces.length - 1,
    ring: oriented,
    nonPlanar,
    sharedEdges,
  };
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
  // Cap and side walls inherit the extruded face's material.
  next.faceMaterials.splice(
    faceIndex, 1,
    ...Array.from({ length: sideFaces.length + 1 },
      () => next.faceMaterials[faceIndex]),
  );
  return { mesh: next, capFaceIndex: faceIndex };
};

// Extrude several faces of one mesh by the same distance, each
// along its own normal (marquee selection / extrude arrow).
// Applied highest-index-first so earlier indices stay valid.
// Returns { mesh, capFaceIndices } in input order, or null for a
// zero distance / empty set. Adjacent faces extrude independently
// (each gains its own walls), like Blender's individual faces.
export const extrudeFaces = (mesh, faceIndices, distance) => {
  const unique = [...new Set(faceIndices)];
  if (!unique.length || !distance) return null;
  let next = mesh;
  for (const faceIndex of [...unique].sort((a, b) => b - a)) {
    if (!next.faces[faceIndex]) return null;
    next = extrudeFace(next, faceIndex, distance).mesh;
  }
  return {
    mesh: next,
    capFaceIndices: unique.map((faceIndex) => faceIndex + unique
      .filter((other) => other < faceIndex)
      .reduce((sum, other) => sum + mesh.faces[other].length, 0)),
  };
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
