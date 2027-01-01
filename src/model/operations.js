// Mesh editing operations + grid snapping math. Pure functions over the
// plain-data mesh from mesh-data.js; each returns a new mesh so callers can
// keep the old one for undo snapshots.

import {
  cloneMesh, faceNormal, isWatertight, signedVolume, triangulatePolygon,
} from './mesh-data.js';
import {
  cloneFaceTexture, faceTexturesEqual, normalizeFaceTextures,
} from './textures.js';

// faceTextures rides parallel to faceMaterials through every
// topology operation below: splits/extrudes/insets inherit the
// source face's transform, merges keep it only when both faces
// agreed (else identity), deletions drop it with the face.
const faceTextureAt = (mesh, index) => cloneFaceTexture(
  mesh.faceTextures?.[index],
);

// After faces.splice(faceIndex, 1, ...inserted) has already run:
// rebuild faceTextures so each inserted face inherits the source
// face's transform. The pre-splice face count is recovered from
// the inserted count (normalizing against the new faces first
// would pad the array to the wrong length).
const spliceInheritedFaceTexture = (mesh, faceIndex, insertedCount) => {
  const raw = Array.isArray(mesh.faceTextures) ? mesh.faceTextures : [];
  const transform = cloneFaceTexture(raw[faceIndex]);
  const beforeCount = mesh.faces.length - insertedCount + 1;
  const textures = Array.from(
    { length: Math.max(beforeCount, 0) },
    (_, index) => cloneFaceTexture(raw[index]),
  );
  textures.splice(
    faceIndex, 1,
    ...Array.from({ length: insertedCount },
      () => cloneFaceTexture(transform)),
  );
  mesh.faceTextures = textures;
};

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
  spliceInheritedFaceTexture(next, faceIndex, 2);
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
  spliceInheritedFaceTexture(next, faceIndex, 2);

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
  spliceInheritedFaceTexture(next, faceIndex, 2);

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
      faceTextures: normalizeFaceTextures(mesh),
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
  mesh.faceTextures = normalizeFaceTextures(mesh);
  mesh.faceTextures[keep] = faceTexturesEqual(
    mesh.faceTextures[first], mesh.faceTextures[second],
  ) ? mesh.faceTextures[first] : null;
  mesh.faces.splice(drop, 1);
  mesh.faceMaterials.splice(drop, 1);
  mesh.faceTextures.splice(drop, 1);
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
    faceTextures: normalizeFaceTextures(mesh)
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
        texture: faceTextureAt(mesh, index),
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
    faceTextures: kept.map((candidate) => candidate.texture),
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

// --- Cleanup ------------------------------------------------------------------
// Shape-preserving topology cleanup: unused vertices pruned,
// duplicate (coincident) vertices merged, collinear degree-2
// vertices dissolved out of their face rings, interior planar
// vertices dissolved by merging their coplanar incident faces,
// and coplanar seam edges dissolved where both faces share the
// same effective material. Every step is validated as it goes
// (ring validity, edge incidence never worsens), and the whole
// result is checked against the input — watertight stays
// watertight, signed volume / surface area / used-vertex bounds
// are preserved — or the mesh comes back unchanged with a reason.
// Vertex indices stay stable until the final prune, so batches
// (Vertex-mode Delete) can name several vertices at once.

const cleanupSub = (a, b) => a.map((c, axis) => c - b[axis]);
const cleanupDot = (a, b) => a.reduce((sum, c, axis) => sum + c * b[axis], 0);
const cleanupCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const cleanupLength = (a) => Math.hypot(...a);

// Angle tolerance for "collinear" / "coplanar": sine of the angle
// between segments (or face normals). CSG/bake residue is exact
// to float dust; export rounding to 6 decimals keeps it far below
// this, while a deliberate shallow feature stays untouched.
const CLEANUP_ANGLE_SIN = 1e-5;
// Coincident-vertex tolerance (m): duplicate records of one point,
// not Merge & Weld's deliberate 0.1mm stitching distance.
const CLEANUP_DUPLICATE_EPSILON = 1e-7;

const cleanupMeshExtent = (mesh) => {
  let extent = 0;
  for (const vertex of mesh.vertices) {
    extent = Math.max(extent, cleanupLength(vertex));
  }
  return Math.max(1, extent);
};

const cleanupUsedVertices = (mesh) => new Set(mesh.faces.flat());

const cleanupFaceArea = (mesh, face) => {
  const normal = [0, 0, 0];
  face.forEach((vi, i) => {
    const p = mesh.vertices[vi];
    const q = mesh.vertices[face[(i + 1) % face.length]];
    normal[0] += (p[1] - q[1]) * (p[2] + q[2]);
    normal[1] += (p[2] - q[2]) * (p[0] + q[0]);
    normal[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  return cleanupLength(normal) / 2;
};

const cleanupSurfaceArea = (mesh) => mesh.faces.reduce(
  (sum, face) => sum + cleanupFaceArea(mesh, face), 0,
);

// A merged ring may be concave (fine — rendering ear-clips it),
// but it must be a simple polygon whose triangulated area is the
// ring's own area, every triangle winding with the ring and
// every triangle centroid inside the ring (area alone can
// coincide while a fill covers a notch and misses elsewhere).
// A self-intersecting ring fails this and the merge refuses,
// instead of creating a face no fill can draw correctly.
const cleanupRingTriangulates = (mesh, ring) => {
  const points = ring.map((vi) => mesh.vertices[vi]);
  const ringArea = cleanupFaceArea(mesh, ring);
  if (!(ringArea > 0)) return false;
  const normal = [0, 0, 0];
  ring.forEach((vi, i) => {
    const p = mesh.vertices[vi];
    const q = mesh.vertices[ring[(i + 1) % ring.length]];
    normal[0] += (p[1] - q[1]) * (p[2] + q[2]);
    normal[1] += (p[2] - q[2]) * (p[0] + q[0]);
    normal[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  const drop = [0, 1, 2].sort(
    (a, b) => Math.abs(normal[b]) - Math.abs(normal[a]),
  )[0];
  const flat = points.map((point) => point.filter((_, axis) => axis !== drop));
  const centroidInside = (triangle) => {
    const centroid = [0, 1].map((axis) => (
      triangle.reduce((sum, i) => sum + flat[i][axis], 0) / 3
    ));
    let inside = false;
    flat.forEach((p, i) => {
      const q = flat[(i + 1) % flat.length];
      const cross = (centroid[0] - p[0]) * (q[1] - p[1])
        - (centroid[1] - p[1]) * (q[0] - p[0]);
      const dot = (centroid[0] - p[0]) * (centroid[0] - q[0])
        + (centroid[1] - p[1]) * (centroid[1] - q[1]);
      if (Math.abs(cross) <= 1e-12 && dot <= 1e-12) inside = true;
      if ((p[1] > centroid[1]) !== (q[1] > centroid[1])) {
        const x = p[0] + ((centroid[1] - p[1]) / (q[1] - p[1]))
          * (q[0] - p[0]);
        if (centroid[0] < x) inside = !inside;
      }
    });
    return inside;
  };
  let triangulatedArea = 0;
  for (const triangle of triangulatePolygon(points)) {
    const [a, b, c] = triangle.map((i) => points[i]);
    const triNormal = cleanupCross(cleanupSub(b, a), cleanupSub(c, a));
    if (cleanupDot(triNormal, normal) < 0) return false;
    if (!centroidInside(triangle)) return false;
    triangulatedArea += cleanupLength(triNormal) / 2;
  }
  return Math.abs(triangulatedArea - ringArea)
    <= 1e-7 * Math.max(1, ringArea);
};

const cleanupUsedBounds = (mesh) => {
  const used = cleanupUsedVertices(mesh);
  const points = [...used].map((vi) => mesh.vertices[vi]);
  if (!points.length) return null;
  return [0, 1, 2].map((axis) => [
    Math.min(...points.map((p) => p[axis])),
    Math.max(...points.map((p) => p[axis])),
  ]);
};

// Undirected + directed edge incidence, for "never worsens"
// checks: cleanup may stitch a T-junction (incidence improves)
// but must not create a non-manifold edge or a duplicated
// directed edge where none was.
const cleanupEdgeCounts = (mesh) => {
  const undirected = new Map();
  const directed = new Map();
  const stride = Math.max(1, mesh.vertices.length);
  for (const face of mesh.faces) {
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      if (a === b) return;
      const uKey = a < b ? a * stride + b : b * stride + a;
      undirected.set(uKey, (undirected.get(uKey) ?? 0) + 1);
      const dKey = a * stride + b;
      directed.set(dKey, (directed.get(dKey) ?? 0) + 1);
    });
  }
  return { undirected, directed };
};

const cleanupIncidenceWorsened = (before, after) => {
  for (const [key, count] of after.undirected) {
    if (count > 2 && (before.undirected.get(key) ?? 0) <= 2) return true;
  }
  for (const [key, count] of after.directed) {
    if (count > 1 && (before.directed.get(key) ?? 0) <= 1) return true;
  }
  return false;
};

const cleanupEffectiveMaterial = (mesh, faceIndex, defaultMaterialId) => (
  mesh.faceMaterials?.[faceIndex] ?? defaultMaterialId ?? null
);

// Plane of a face { normal (unit), offset, centroid } when the
// face is planar within tolerance; null for warped/degenerate.
const cleanupFacePlane = (mesh, faceIndex, extent = null, cache = null) => {
  const face = mesh.faces[faceIndex];
  // Vertices never move during cleanup, and unchanged faces keep
  // their ring array identity, so planes cache safely by ring.
  if (cache?.planes.has(face)) return cache.planes.get(face);
  if (!face || face.length < 3) return null;
  const centroid = [0, 1, 2].map((axis) => face.reduce(
    (sum, vi) => sum + mesh.vertices[vi][axis], 0,
  ) / face.length);
  const raw = [0, 0, 0];
  face.forEach((vi, i) => {
    const p = mesh.vertices[vi];
    const q = mesh.vertices[face[(i + 1) % face.length]];
    raw[0] += (p[1] - q[1]) * (p[2] + q[2]);
    raw[1] += (p[2] - q[2]) * (p[0] + q[0]);
    raw[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  const magnitude = cleanupLength(raw);
  if (!(magnitude > 1e-14)) return null;
  const normal = raw.map((c) => c / magnitude);
  const offset = cleanupDot(normal, centroid);
  const tolerance = 1e-6 * (extent ?? cleanupMeshExtent(mesh));
  const planar = face.every((vi) => Math.abs(
    cleanupDot(normal, mesh.vertices[vi]) - offset,
  ) <= tolerance);
  const plane = planar ? { normal, offset, centroid } : null;
  if (cache) cache.planes.set(face, plane);
  return plane;
};

// Two faces lie in one plane, facing the same way.
const cleanupFacesCoplanar = (mesh, first, second, extent = null, cache = null) => {
  const planeA = cleanupFacePlane(mesh, first, extent, cache);
  const planeB = cleanupFacePlane(mesh, second, extent, cache);
  if (!planeA || !planeB) return false;
  const dot = cleanupDot(planeA.normal, planeB.normal);
  if (dot < 1 - CLEANUP_ANGLE_SIN * CLEANUP_ANGLE_SIN) return false;
  const tolerance = 1e-6 * (extent ?? cleanupMeshExtent(mesh));
  return Math.abs(planeA.offset - planeB.offset) <= tolerance;
};

// Neighbours of a vertex in the edge graph + incident face indices.
const cleanupVertexInfo = (mesh, vertex) => {
  const neighbors = new Set();
  const faces = [];
  const occurrences = [];
  mesh.faces.forEach((face, faceIndex) => {
    face.forEach((vi, i) => {
      if (vi !== vertex) return;
      if (!faces.includes(faceIndex)) faces.push(faceIndex);
      occurrences.push({ faceIndex, position: i });
      neighbors.add(face[(i + 1) % face.length]);
      neighbors.add(face[(i + face.length - 1) % face.length]);
    });
  });
  neighbors.delete(vertex);
  return { neighbors: [...neighbors], faces, occurrences };
};

// Incidence for every vertex in one face pass, so the cleanup
// loop doesn't rescan all faces per candidate vertex.
const cleanupVertexInfoMap = (mesh) => {
  const map = new Map();
  const entry = (vertex) => {
    if (!map.has(vertex)) {
      map.set(vertex, { neighbors: new Set(), faces: [], occurrences: [] });
    }
    return map.get(vertex);
  };
  mesh.faces.forEach((face, faceIndex) => {
    face.forEach((vi, i) => {
      const info = entry(vi);
      if (!info.faces.includes(faceIndex)) info.faces.push(faceIndex);
      info.occurrences.push({ faceIndex, position: i });
      info.neighbors.add(face[(i + 1) % face.length]);
      info.neighbors.add(face[(i + face.length - 1) % face.length]);
    });
  });
  for (const [vertex, info] of map) {
    info.neighbors.delete(vertex);
    info.neighbors = [...info.neighbors];
  }
  return map;
};

// A degree-2 vertex lying on the straight segment between its
// two neighbours: removing it from every ring merges the two
// edge segments into one, shape unchanged. Refused when an
// incident face would collapse, the vertex repeats in a ring, or
// the merged edge would become non-manifold / duplicate-directed
// (a T-junction stitch — one existing face on the merged edge
// plus one incident face — is allowed and improves incidence).
const cleanupCollinearDissolve = (mesh, vertex, info = null) => {
  const { neighbors, faces } = info ?? cleanupVertexInfo(mesh, vertex);
  if (neighbors.length !== 2 || !faces.length) return false;
  const [a, b] = neighbors;
  const point = mesh.vertices[vertex];
  const toA = cleanupSub(mesh.vertices[a], point);
  const toB = cleanupSub(mesh.vertices[b], point);
  const lengthA = cleanupLength(toA);
  const lengthB = cleanupLength(toB);
  if (!(lengthA > 1e-12) || !(lengthB > 1e-12)) return false;
  // Between the neighbours (segments point opposite ways) and
  // collinear within the angle tolerance.
  if (cleanupDot(toA, toB) >= 0) return false;
  const sin = cleanupLength(cleanupCross(toA, toB)) / (lengthA * lengthB);
  if (sin > CLEANUP_ANGLE_SIN) return false;
  for (const faceIndex of faces) {
    const face = mesh.faces[faceIndex];
    if (face.length <= 3) return false;
    if (face.filter((vi) => vi === vertex).length !== 1) return false;
  }
  const before = cleanupEdgeCounts(mesh);
  const incident = new Set(faces);
  const nextFaces = mesh.faces.map((face, faceIndex) => (
    incident.has(faceIndex) ? face.filter((vi) => vi !== vertex) : face
  ));
  const after = cleanupEdgeCounts({ ...mesh, faces: nextFaces });
  if (cleanupIncidenceWorsened(before, after)) return false;
  mesh.faces = nextFaces;
  return true;
};

// An interior vertex whose incident faces are all coplanar with
// one effective material (grid intersection, fan centre): merge
// the incident faces into their boundary ring, dropping the
// vertex. The boundary must be one simple cycle not containing
// the vertex, with the same signed area as the faces it replaces.
const cleanupPlanarVertexDissolve = (mesh, vertex, defaultMaterialId, {
  info = null, extent = null, cache = null,
} = {}) => {
  const vertexInfo = info ?? cleanupVertexInfo(mesh, vertex);
  const { faces } = vertexInfo;
  if (faces.length < 2) return false;
  const material = cleanupEffectiveMaterial(mesh, faces[0], defaultMaterialId);
  const sameMaterial = faces.every((faceIndex) => (
    cleanupEffectiveMaterial(mesh, faceIndex, defaultMaterialId) === material
  ));
  if (!sameMaterial) return false;
  // Cheap boundary pre-check from the vertex's ring occurrences:
  // interior vertices have no boundary edge at the vertex, a
  // straight-boundary vertex has two collinear opposite ones;
  // anything else (a real corner of the planar region) refuses
  // before the incident faces are processed at all.
  const stride = Math.max(1, mesh.vertices.length);
  const directedAtVertex = new Set();
  const boundaryNeighbors = [];
  for (const { faceIndex, position } of vertexInfo.occurrences) {
    const face = mesh.faces[faceIndex];
    const prev = face[(position + face.length - 1) % face.length];
    const next = face[(position + 1) % face.length];
    directedAtVertex.add(prev * stride + vertex);
    directedAtVertex.add(vertex * stride + next);
  }
  for (const { faceIndex, position } of vertexInfo.occurrences) {
    const face = mesh.faces[faceIndex];
    const prev = face[(position + face.length - 1) % face.length];
    const next = face[(position + 1) % face.length];
    if (!directedAtVertex.has(vertex * stride + prev)) {
      boundaryNeighbors.push(prev);
    }
    if (!directedAtVertex.has(next * stride + vertex)) {
      boundaryNeighbors.push(next);
    }
  }
  if (boundaryNeighbors.length === 2) {
    const [a, b] = boundaryNeighbors;
    const toA = cleanupSub(mesh.vertices[a], mesh.vertices[vertex]);
    const toB = cleanupSub(mesh.vertices[b], mesh.vertices[vertex]);
    const lengthA = cleanupLength(toA);
    const lengthB = cleanupLength(toB);
    const straight = lengthA > 1e-12 && lengthB > 1e-12
      && cleanupDot(toA, toB) < 0
      && cleanupLength(cleanupCross(toA, toB)) / (lengthA * lengthB)
        <= CLEANUP_ANGLE_SIN;
    if (!straight) return false;
  } else if (boundaryNeighbors.length !== 0) {
    return false;
  }
  const coplanar = faces.every((faceIndex) => (
    cleanupFacesCoplanar(mesh, faces[0], faceIndex, extent, cache)
  ));
  if (!coplanar) return false;
  // Boundary = directed edges of incident faces whose reverse is
  // not also incident. Interior edges cancel in pairs.
  const incidentDirected = new Map();
  for (const faceIndex of faces) {
    const face = mesh.faces[faceIndex];
    face.forEach((from, i) => {
      const to = face[(i + 1) % face.length];
      const key = from * stride + to;
      incidentDirected.set(key, (incidentDirected.get(key) ?? 0) + 1);
    });
  }
  const boundaryNext = new Map();
  for (const faceIndex of faces) {
    const face = mesh.faces[faceIndex];
    face.forEach((from, i) => {
      const to = face[(i + 1) % face.length];
      if (incidentDirected.has(to * stride + from)) return;
      if (boundaryNext.has(from)) boundaryNext.set(from, null);
      else boundaryNext.set(from, to);
    });
  }
  if (!boundaryNext.size || boundaryNext.has(vertex)
    || [...boundaryNext.values()].some((to) => to === null)) {
    return false;
  }
  const ring = [];
  const ringSeen = new Set();
  let current = boundaryNext.keys().next().value;
  while (current !== undefined && !ringSeen.has(current)) {
    ring.push(current);
    ringSeen.add(current);
    current = boundaryNext.get(current);
  }
  if (ring.length !== boundaryNext.size
    || boundaryNext.get(ring[ring.length - 1]) !== ring[0]) {
    return false;
  }
  if (ring.length < 3) return false;
  // Signed area in the shared plane must match the replaced faces
  // (catches holes / reflex unions the boundary walk misreads).
  const plane = cleanupFacePlane(mesh, faces[0], extent, cache);
  const drop = plane.normal.indexOf(plane.normal.reduce(
    (best, c) => (Math.abs(c) > Math.abs(best) ? c : best), 0,
  ));
  const signedArea = (indices) => {
    const cached = cache?.areas.get(indices)?.get(drop);
    if (cached !== undefined) return cached;
    const points = indices.map((vi) => mesh.vertices[vi]
      .filter((_, axis) => axis !== drop));
    const area = points.reduce((sum, p, i) => {
      const q = points[(i + 1) % points.length];
      return sum + p[0] * q[1] - q[0] * p[1];
    }, 0) / 2;
    if (cache) {
      if (!cache.areas.has(indices)) cache.areas.set(indices, new Map());
      cache.areas.get(indices).set(drop, area);
    }
    return area;
  };
  const ringArea = signedArea(ring);
  const facesArea = faces.reduce(
    (sum, faceIndex) => sum + signedArea(mesh.faces[faceIndex]), 0,
  );
  const areaTolerance = 1e-7 * Math.max(1, Math.abs(facesArea));
  if (Math.abs(ringArea - facesArea) > areaTolerance) return false;
  if (!cleanupRingTriangulates(mesh, ring)) return false;
  const before = cleanupEdgeCounts(mesh);
  const keepMaterial = faces
    .map((faceIndex) => mesh.faceMaterials?.[faceIndex] ?? null)
    .find((id) => id !== null) ?? null;
  const nextFaces = [];
  const nextMaterials = [];
  const nextTextures = [];
  mesh.faces.forEach((face, faceIndex) => {
    if (faceIndex === faces[0]) {
      nextFaces.push(ring);
      nextMaterials.push(keepMaterial);
      nextTextures.push(faceTextureAt(mesh, faces[0]));
    }
    if (faces.includes(faceIndex)) return;
    nextFaces.push(face);
    nextMaterials.push(mesh.faceMaterials?.[faceIndex] ?? null);
    nextTextures.push(faceTextureAt(mesh, faceIndex));
  });
  const after = cleanupEdgeCounts({ ...mesh, faces: nextFaces });
  if (cleanupIncidenceWorsened(before, after)) return false;
  mesh.faces = nextFaces;
  mesh.faceMaterials = nextMaterials;
  mesh.faceTextures = nextTextures;
  return true;
};

// Dissolve one coplanar seam edge (exactly two faces, same
// effective material, one plane). Returns true when dissolved.
const cleanupSeamDissolve = (mesh, a, b, defaultMaterialId, {
  extent = null, sharing = null, cache = null,
} = {}) => {
  if (!sharing) {
    sharing = [];
    mesh.faces.forEach((face, faceIndex) => {
      const uses = face.some((from, i) => {
        const to = face[(i + 1) % face.length];
        return (from === a && to === b) || (from === b && to === a);
      });
      if (uses) sharing.push(faceIndex);
    });
  }
  if (sharing.length !== 2) return false;
  const [first, second] = sharing;
  if (cleanupEffectiveMaterial(mesh, first, defaultMaterialId)
    !== cleanupEffectiveMaterial(mesh, second, defaultMaterialId)) {
    return false;
  }
  // A seam between differently-transformed textures is a real
  // texture boundary; dissolving it would lose one transform.
  if (!faceTexturesEqual(
    mesh.faceTextures?.[first], mesh.faceTextures?.[second],
  )) {
    return false;
  }
  if (!cleanupFacesCoplanar(mesh, first, second, extent, cache)) return false;
  const before = cleanupEdgeCounts(mesh);
  const trial = cloneMesh(mesh);
  const mergedFace = dissolveEdgeInPlace(trial, a, b);
  if (mergedFace === null) return false;
  if (!cleanupRingTriangulates(trial, trial.faces[mergedFace])) return false;
  if (cleanupIncidenceWorsened(before, cleanupEdgeCounts(trial))) {
    return false;
  }
  mesh.faces = trial.faces;
  mesh.faceMaterials = trial.faceMaterials;
  mesh.faceTextures = normalizeFaceTextures(trial);
  return true;
};

// Coincident used-vertex groups (spatial hash, transitive within
// the tolerance like weldMesh).
const cleanupDuplicateGroups = (mesh) => {
  const used = cleanupUsedVertices(mesh);
  const epsilon = CLEANUP_DUPLICATE_EPSILON;
  const parent = mesh.vertices.map((_, index) => index);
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
  const cells = new Map();
  mesh.vertices.forEach((vertex, index) => {
    if (!used.has(index)) return;
    const cell = vertex.map((c) => Math.floor(c / epsilon));
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = cells.get(
            `${cell[0] + dx},${cell[1] + dy},${cell[2] + dz}`,
          );
          if (!bucket) continue;
          for (const other of bucket) {
            if (cleanupLength(cleanupSub(vertex, mesh.vertices[other]))
              <= epsilon) {
              const rootA = find(index);
              const rootB = find(other);
              if (rootA !== rootB) {
                parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
              }
            }
          }
        }
      }
    }
    const key = cell.join(',');
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(index);
  });
  const groups = new Map();
  mesh.vertices.forEach((_, index) => {
    if (!used.has(index)) return;
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(index);
  });
  return [...groups.values()].filter((group) => group.length > 1);
};

// Merge duplicate vertices, one linked component at a time:
// groups a face touches together merge (or refuse) as a unit, so
// face-to-face shells never half-weld into a non-manifold edge.
// A component refuses when merging would collapse/repeat a ring,
// duplicate a face, or worsen edge incidence. Returns how many
// vertex records were merged away.
const cleanupMergeDuplicates = (mesh, onlyVertex = null) => {
  const groups = cleanupDuplicateGroups(mesh);
  if (!groups.length) return 0;
  const groupOf = new Map();
  groups.forEach((group, groupIndex) => {
    group.forEach((vi) => groupOf.set(vi, groupIndex));
  });
  const linked = groups.map(() => new Set());
  for (const face of mesh.faces) {
    const touched = [...new Set(
      face.map((vi) => groupOf.get(vi)).filter((g) => g !== undefined),
    )];
    for (const a of touched) {
      for (const b of touched) if (a !== b) linked[a].add(b);
    }
  }
  const seen = new Set();
  let merged = 0;
  groups.forEach((_, start) => {
    if (seen.has(start)) return;
    const component = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const current = queue.shift();
      component.push(current);
      for (const next of linked[current]) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    if (onlyVertex !== null && !component.some(
      (groupIndex) => groups[groupIndex].includes(onlyVertex),
    )) return;
    const remap = new Map();
    for (const groupIndex of component) {
      const [canonical, ...duplicates] = groups[groupIndex];
      duplicates.forEach((vi) => remap.set(vi, canonical));
    }
    const nextFaces = mesh.faces.map((face) => {
      const ring = [];
      for (const vi of face) {
        const mapped = remap.get(vi) ?? vi;
        if (ring[ring.length - 1] !== mapped) ring.push(mapped);
      }
      if (ring.length > 1 && ring[0] === ring[ring.length - 1]) ring.pop();
      return ring;
    });
    const ringKeys = new Set();
    let valid = nextFaces.every((ring) => {
      if (ring.length < 3 || new Set(ring).size !== ring.length) return false;
      const key = canonicalRing(ring);
      const reversedKey = canonicalRing([...ring].reverse());
      // A duplicate face (either winding) created by the merge
      // would double-cover surface; refuse the component.
      const wasDuplicate = mesh.faces.some(
        (face) => canonicalRing(face) === key
          || canonicalRing([...face].reverse()) === key,
      );
      if (!wasDuplicate && (ringKeys.has(key) || ringKeys.has(reversedKey))) {
        return false;
      }
      ringKeys.add(key);
      return true;
    });
    if (valid) {
      valid = !cleanupIncidenceWorsened(
        cleanupEdgeCounts(mesh),
        cleanupEdgeCounts({ ...mesh, faces: nextFaces }),
      );
    }
    if (!valid) return;
    mesh.faces = nextFaces;
    merged += remap.size;
  });
  return merged;
};

const cleanupValidInput = (mesh) => Boolean(mesh)
  && Array.isArray(mesh.vertices) && Array.isArray(mesh.faces)
  && mesh.vertices.every((vertex) => Array.isArray(vertex)
    && vertex.length === 3 && vertex.every(Number.isFinite))
  && mesh.faces.every((face) => Array.isArray(face) && face.length >= 3
    && face.every((vi) => Number.isInteger(vi)
      && vi >= 0 && vi < mesh.vertices.length));

// Whole-mesh Cleanup. Pure: input untouched. Returns
// { mesh, changed, removedVertices, collinearVertices,
//   planarVertices, duplicateVertices, unusedVertices,
//   dissolvedSeams, removedFaces, reason } — reason set (and the
// mesh unchanged) when input is invalid or the result would not
// preserve shape; changed false with reason null is a clean
// no-op (nothing to remove).
export const cleanupMesh = (mesh, { defaultMaterialId = null } = {}) => {
  const counts = {
    removedVertices: 0,
    collinearVertices: 0,
    planarVertices: 0,
    duplicateVertices: 0,
    unusedVertices: 0,
    dissolvedSeams: 0,
    removedFaces: 0,
  };
  if (!cleanupValidInput(mesh)) {
    return {
      mesh: cloneMesh(mesh ?? { vertices: [], faces: [] }),
      changed: false,
      ...counts,
      reason: 'mesh data is invalid',
    };
  }
  const next = cloneMesh(mesh);
  const initialUsed = cleanupUsedVertices(next);
  counts.unusedVertices = next.vertices.length - initialUsed.size;
  const beforeVolume = signedVolume(next);
  const beforeArea = cleanupSurfaceArea(next);
  const beforeWatertight = isWatertight(next);
  const beforeBounds = cleanupUsedBounds(next);
  const beforeFaceCount = next.faces.length;

  // Duplicate records merge once up front: later dissolves only
  // orphan vertices, they never create new coincident pairs.
  counts.duplicateVertices += cleanupMergeDuplicates(next);
  // Iterate: each dissolve can expose the next (seam merge makes
  // a vertex collinear; collinear removal joins seam segments).
  const cache = { planes: new WeakMap(), areas: new WeakMap() };
  const maxSteps = (next.vertices.length + next.faces.length) * 4 + 16;
  for (let step = 0; step < maxSteps; step += 1) {
    let progressed = false;
    const extent = cleanupMeshExtent(next);
    const infoMap = cleanupVertexInfoMap(next);
    for (const [vertex, info] of infoMap) {
      if (cleanupCollinearDissolve(next, vertex, info)) {
        counts.collinearVertices += 1;
        progressed = true;
        break;
      }
      if (cleanupPlanarVertexDissolve(next, vertex, defaultMaterialId, {
        info, extent, cache,
      })) {
        counts.planarVertices += 1;
        progressed = true;
        break;
      }
    }
    if (progressed) continue;
    const edgeFaces = new Map();
    next.faces.forEach((face, faceIndex) => {
      face.forEach((from, i) => {
        const to = face[(i + 1) % face.length];
        if (from === to) return;
        const key = from < to ? `${from}:${to}` : `${to}:${from}`;
        if (!edgeFaces.has(key)) edgeFaces.set(key, []);
        const sharing = edgeFaces.get(key);
        if (!sharing.includes(faceIndex)) sharing.push(faceIndex);
      });
    });
    for (const [a, b] of edgesOfCleanup(next)) {
      const sharing = edgeFaces.get(a < b ? `${a}:${b}` : `${b}:${a}`);
      if (cleanupSeamDissolve(next, a, b, defaultMaterialId, { extent, sharing, cache })) {
        counts.dissolvedSeams += 1;
        progressed = true;
        break;
      }
    }
    if (!progressed) break;
  }

  const pruned = pruneOrphanVertices(next);
  counts.removedVertices = pruned.removedVertices;
  counts.removedFaces = beforeFaceCount - pruned.mesh.faces.length;
  // Vertices orphaned by seam/planar merges beyond the counted
  // categories read as unused in the report.
  const accounted = counts.unusedVertices + counts.duplicateVertices
    + counts.collinearVertices + counts.planarVertices;
  if (counts.removedVertices > accounted) {
    counts.unusedVertices += counts.removedVertices - accounted;
  }
  const changed = counts.removedVertices > 0 || counts.dissolvedSeams > 0;
  if (!changed) {
    return {
      mesh: cloneMesh(mesh), changed: false, ...counts, reason: null,
    };
  }
  // Shape preservation gate: a watertight solid stays watertight,
  // volume/area/bounds hold within float-dust tolerances.
  const result = pruned.mesh;
  // Tolerances scale with surface area: dissolving a vertex a
  // fraction of a micron off its edge (export rounding) moves
  // volume by roughly area x that offset.
  const volumeTolerance = 2e-6 * Math.max(1, beforeArea);
  const areaTolerance = 2e-6 * Math.max(1, beforeArea);
  const bounds = cleanupUsedBounds(result);
  const boundsHeld = (!beforeBounds && !bounds) || (beforeBounds && bounds
    && beforeBounds.every(([min, max], axis) => (
      Math.abs(bounds[axis][0] - min) <= 1e-6
      && Math.abs(bounds[axis][1] - max) <= 1e-6
    )));
  const preserved = (!beforeWatertight || isWatertight(result))
    && Math.abs(signedVolume(result) - beforeVolume) <= volumeTolerance
    && Math.abs(cleanupSurfaceArea(result) - beforeArea) <= areaTolerance
    && boundsHeld;
  const failureDetail = preserved ? '' : ` (watertight `
    + `${beforeWatertight}->${isWatertight(result)}, volume `
    + `${beforeVolume}->${signedVolume(result)}, area `
    + `${beforeArea}->${cleanupSurfaceArea(result)}, bounds `
    + `${boundsHeld}, removed ${counts.removedVertices} vertices / `
    + `${counts.dissolvedSeams} seams, collinear `
    + `${counts.collinearVertices}, planar ${counts.planarVertices}, `
    + `duplicate ${counts.duplicateVertices}, unused `
    + `${counts.unusedVertices})`;
  if (!preserved) {
    return {
      mesh: cloneMesh(mesh),
      changed: false,
      ...counts,
      removedVertices: 0,
      collinearVertices: 0,
      planarVertices: 0,
      duplicateVertices: 0,
      unusedVertices: 0,
      dissolvedSeams: 0,
      removedFaces: 0,
      reason: 'cleanup would not preserve the shape',
      detail: failureDetail.trim(),
    };
  }
  return { mesh: result, changed: true, ...counts, reason: null };
};

// Unique undirected edges (local copy: mesh-data's edgesOf would
// be a circular-feeling import beside the other helpers here).
const edgesOfCleanup = (mesh) => {
  const seen = new Set();
  const edges = [];
  for (const face of mesh.faces) {
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      if (a === b) return;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push(a < b ? [a, b] : [b, a]);
      }
    });
  }
  return edges;
};

// Dissolve one vertex when safe (Vertex-mode Delete): unused,
// duplicate, collinear degree-2, interior planar, or a
// T-junction vertex that becomes collinear once its coplanar
// seam edge dissolves. Anything else — a real corner whose
// removal would change the shape — refuses, mesh untouched.
// Mutates `mesh` (a clone) only on success; vertex indices stay
// stable (the vertex becomes unused; callers prune at the end).
const cleanupDissolveVertexInPlace = (mesh, vertex, defaultMaterialId) => {
  if (!mesh.vertices[vertex]) return false;
  const used = cleanupUsedVertices(mesh);
  if (!used.has(vertex)) return true; // already unused: delete = prune
  const trial = cloneMesh(mesh);
  // Duplicate of another vertex: merging removes this record
  // (or the other one, when this is the canonical record — the
  // point survives either way, which is what dissolve means).
  const duplicates = cleanupMergeDuplicates(trial, vertex);
  if (duplicates && !cleanupUsedVertices(trial).has(vertex)) {
    mesh.faces = trial.faces;
    mesh.faceMaterials = trial.faceMaterials;
    mesh.faceTextures = normalizeFaceTextures(trial);
    return true;
  }
  if (cleanupCollinearDissolve(trial, vertex)
    || cleanupPlanarVertexDissolve(trial, vertex, defaultMaterialId)) {
    mesh.faces = trial.faces;
    mesh.faceMaterials = trial.faceMaterials;
    mesh.faceTextures = normalizeFaceTextures(trial);
    return true;
  }
  // T-junction: dissolve coplanar seams incident to the vertex,
  // then retry. Roll back (trial discarded) if it still refuses.
  const { neighbors } = cleanupVertexInfo(trial, vertex);
  let seamDissolved = false;
  for (const neighbor of neighbors) {
    if (cleanupSeamDissolve(trial, vertex, neighbor, defaultMaterialId)) {
      seamDissolved = true;
    }
  }
  if (seamDissolved
    && (cleanupCollinearDissolve(trial, vertex)
      || cleanupPlanarVertexDissolve(trial, vertex, defaultMaterialId)
      || !cleanupUsedVertices(trial).has(vertex))) {
    mesh.faces = trial.faces;
    mesh.faceMaterials = trial.faceMaterials;
    mesh.faceTextures = normalizeFaceTextures(trial);
    return true;
  }
  return false;
};

// Dissolve a set of vertices by index (marquee/shift-click set).
// Indices stay stable during the batch; pruning happens once at
// the end. Returns { mesh, dissolved, refused, removedVertices }.
export const dissolveVertices = (mesh, indices, {
  defaultMaterialId = null,
} = {}) => {
  const next = cloneMesh(mesh);
  let dissolved = 0;
  let refused = 0;
  for (const vertex of [...new Set(indices)]) {
    if (cleanupDissolveVertexInPlace(next, vertex, defaultMaterialId)) {
      dissolved += 1;
    } else {
      refused += 1;
    }
  }
  const pruned = pruneOrphanVertices(next);
  return { ...pruned, dissolved, refused };
};

// --- Join Faces ----------------------------------------------------------------
// Scoped Cleanup merge: join 2+ selected faces of one mesh into
// one n-gon. Unlike whole-mesh Cleanup, the selection is the
// authority — faces must form one edge-adjacent chain in one
// plane facing one way, but differing materials do not refuse:
// the first selected face's effective material wins and the
// result reports that it differed. Shared edges dissolve,
// including T-junction partial edges (selected edges are
// subdivided at selected vertices lying on them before internal
// segments cancel), and collinear outline vertices are removed
// only when no unselected face still uses them. Vertices left
// unused by the join (interior grid points, dissolved-edge
// endpoints) are pruned; pre-existing unused vertices elsewhere
// in the mesh are left alone. Pure: input untouched. Returns
// { mesh, joinedFaceIndex, ring, joinedFaces, dissolvedEdges,
//   removedVertices, collinearVertices, materialId,
//   materialOverride, materialsDiffer, discardedMaterialIds }
// or { error } with the refusal reason.
export const joinFaces = (mesh, faceIndices, {
  defaultMaterialId = null,
} = {}) => {
  if (!cleanupValidInput(mesh)) return { error: 'mesh data is invalid' };
  const selectedOrder = [...new Set(faceIndices ?? [])];
  if (selectedOrder.length < 2) {
    return { error: 'select at least 2 adjacent coplanar faces' };
  }
  if (selectedOrder.some((index) => !Number.isInteger(index)
    || index < 0 || index >= mesh.faces.length)) {
    return { error: 'selected faces no longer exist' };
  }
  const selected = new Set(selectedOrder);
  if (selectedOrder.some((index) => (
    new Set(mesh.faces[index]).size !== mesh.faces[index].length
  ))) {
    return { error: 'a selected face is degenerate (repeated vertex)' };
  }
  const extent = cleanupMeshExtent(mesh);
  const planes = selectedOrder.map(
    (index) => cleanupFacePlane(mesh, index, extent),
  );
  if (planes.some((plane) => !plane)) {
    return { error: 'selected faces must be planar to join' };
  }
  for (let i = 1; i < selectedOrder.length; i += 1) {
    if (cleanupFacesCoplanar(
      mesh, selectedOrder[0], selectedOrder[i], extent,
    )) continue;
    const dot = cleanupDot(planes[0].normal, planes[i].normal);
    return {
      error: dot < 0
        ? 'selected faces face opposite ways — flip one first'
        : 'selected faces are not coplanar',
    };
  }

  const selectedVertices = new Set(
    selectedOrder.flatMap((index) => mesh.faces[index]),
  );
  // Split points for one directed edge: selected vertices lying
  // strictly between its endpoints, in edge order. This is what
  // lets a long edge cancel against two short T-junction edges.
  const splitPointsOn = (a, b) => {
    const start = mesh.vertices[a];
    const edge = cleanupSub(mesh.vertices[b], start);
    const length = cleanupLength(edge);
    if (!(length > 1e-12)) return null;
    const tolerance = 1e-6 * extent;
    const points = [];
    for (const vi of selectedVertices) {
      if (vi === a || vi === b) continue;
      const rel = cleanupSub(mesh.vertices[vi], start);
      const t = cleanupDot(rel, edge) / (length * length);
      if (t <= 1e-9 || t >= 1 - 1e-9) continue;
      const closest = start.map((c, axis) => c + edge[axis] * t);
      if (cleanupLength(cleanupSub(mesh.vertices[vi], closest))
        <= tolerance) {
        points.push({ vi, t });
      }
    }
    return points.sort((p, q) => p.t - q.t).map(({ vi }) => vi);
  };
  // Directed subedges of the selected faces, after subdivision.
  const subedges = [];
  for (const faceIndex of selectedOrder) {
    const face = mesh.faces[faceIndex];
    for (let i = 0; i < face.length; i += 1) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      const splits = splitPointsOn(a, b);
      if (!splits) return { error: 'a selected face has a zero-length edge' };
      const chain = [a, ...splits, b];
      for (let j = 0; j + 1 < chain.length; j += 1) {
        subedges.push({ from: chain[j], to: chain[j + 1], faceIndex });
      }
    }
  }
  const directed = new Map();
  const undirected = new Map();
  for (const edge of subedges) {
    const dKey = `${edge.from}:${edge.to}`;
    directed.set(dKey, (directed.get(dKey) ?? 0) + 1);
    const uKey = edge.from < edge.to
      ? `${edge.from}:${edge.to}` : `${edge.to}:${edge.from}`;
    if (!undirected.has(uKey)) {
      undirected.set(uKey, { ...edge, count: 0, faces: new Set() });
    }
    const entry = undirected.get(uKey);
    entry.count += 1;
    entry.faces.add(edge.faceIndex);
  }
  if ([...directed.values()].some((count) => count > 1)) {
    return {
      error: 'selected faces overlap or wind inconsistently '
        + 'along a shared edge',
    };
  }
  // Adjacency through shared (sub)edges; touching at a vertex
  // alone does not join.
  const neighbours = new Map(selectedOrder.map((index) => [index, new Set()]));
  let dissolvedEdges = 0;
  for (const entry of undirected.values()) {
    if (entry.count < 2) continue;
    if (entry.count > 2 || entry.faces.size !== 2) {
      return { error: 'a shared edge is non-manifold — cannot join across it' };
    }
    dissolvedEdges += 1;
    const [one, two] = [...entry.faces];
    neighbours.get(one).add(two);
    neighbours.get(two).add(one);
  }
  const reached = new Set([selectedOrder[0]]);
  const queue = [selectedOrder[0]];
  while (queue.length) {
    const current = queue.shift();
    for (const next of neighbours.get(current)) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  if (reached.size !== selectedOrder.length) {
    return {
      error: 'selected faces are not all adjacent — they must '
        + 'share edges in one chain',
    };
  }
  // An internal segment also used by an unselected face (exact
  // or partial overlap) would be left hanging inside the joined
  // face; refuse rather than create a non-manifold seam.
  const segmentOverlaps = (a, b, c, d) => {
    const start = mesh.vertices[a];
    const edge = cleanupSub(mesh.vertices[b], start);
    const length = cleanupLength(edge);
    if (!(length > 1e-12)) return false;
    const tolerance = 1e-6 * extent;
    const params = [c, d].map((vi) => {
      const rel = cleanupSub(mesh.vertices[vi], start);
      const t = cleanupDot(rel, edge) / (length * length);
      const closest = start.map((coord, axis) => coord + edge[axis] * t);
      const offLine = cleanupLength(
        cleanupSub(mesh.vertices[vi], closest),
      );
      return { t, offLine };
    });
    if (params.some(({ offLine }) => offLine > tolerance)) return false;
    const lo = Math.min(...params.map(({ t }) => t));
    const hi = Math.max(...params.map(({ t }) => t));
    return Math.min(hi, 1) - Math.max(lo, 0) > 1e-9;
  };
  const internal = [...undirected.values()].filter(({ count }) => count === 2);
  for (let faceIndex = 0; faceIndex < mesh.faces.length; faceIndex += 1) {
    if (selected.has(faceIndex)) continue;
    const face = mesh.faces[faceIndex];
    for (let i = 0; i < face.length; i += 1) {
      const c = face[i];
      const d = face[(i + 1) % face.length];
      if (internal.some(({ from, to }) => segmentOverlaps(from, to, c, d))) {
        return {
          error: 'a shared edge is also used by an unselected '
            + 'face — cannot join across it',
        };
      }
    }
  }
  // Boundary = subedges whose reverse is not selected. It must
  // be one simple cycle: a pinch (vertex used twice) or several
  // cycles (hole / disjoint outlines) cannot be one face.
  const boundaryNext = new Map();
  const boundaryPrev = new Map();
  for (const edge of subedges) {
    if (directed.has(`${edge.to}:${edge.from}`)) continue;
    if (boundaryNext.has(edge.from) || boundaryPrev.has(edge.to)) {
      return {
        error: 'joined outline would pinch at a vertex — '
          + 'join a simpler set of faces',
      };
    }
    boundaryNext.set(edge.from, edge.to);
    boundaryPrev.set(edge.to, edge.from);
  }
  if (boundaryNext.size < 3) {
    return { error: 'selected faces have no outline to join into' };
  }
  const ring = [];
  let current = boundaryNext.keys().next().value;
  while (current !== undefined && !ring.includes(current)) {
    ring.push(current);
    current = boundaryNext.get(current);
  }
  if (ring.length !== boundaryNext.size
    || boundaryNext.get(ring[ring.length - 1]) !== ring[0]) {
    return {
      error: 'selected faces enclose a hole or disjoint '
        + 'outlines — one face cannot hold that',
    };
  }
  // Signed area in the shared plane must match the selected
  // faces: catches partial overlaps the edge checks cannot see.
  const plane = planes[0];
  const drop = plane.normal.indexOf(plane.normal.reduce(
    (best, c) => (Math.abs(c) > Math.abs(best) ? c : best), 0,
  ));
  const signedArea = (indices) => {
    const points = indices.map((vi) => mesh.vertices[vi]
      .filter((_, axis) => axis !== drop));
    return points.reduce((sum, p, i) => {
      const q = points[(i + 1) % points.length];
      return sum + p[0] * q[1] - q[0] * p[1];
    }, 0) / 2;
  };
  const facesArea = selectedOrder.reduce(
    (sum, index) => sum + signedArea(mesh.faces[index]), 0,
  );
  if (Math.abs(signedArea(ring) - facesArea)
    > 1e-7 * Math.max(1, Math.abs(facesArea))) {
    return { error: 'selected faces overlap — cannot join them' };
  }
  // Collinear outline vertices go only when no unselected face
  // still needs them (a box-top midpoint stays: the side face
  // relies on it).
  const unselectedUse = new Set();
  mesh.faces.forEach((face, faceIndex) => {
    if (!selected.has(faceIndex)) face.forEach((vi) => unselectedUse.add(vi));
  });
  const collinearAt = (candidate, i) => {
    const prev = candidate[(i + candidate.length - 1) % candidate.length];
    const next = candidate[(i + 1) % candidate.length];
    if (prev === next) return false;
    const point = mesh.vertices[candidate[i]];
    const toPrev = cleanupSub(mesh.vertices[prev], point);
    const toNext = cleanupSub(mesh.vertices[next], point);
    const lengthPrev = cleanupLength(toPrev);
    const lengthNext = cleanupLength(toNext);
    if (!(lengthPrev > 1e-12) || !(lengthNext > 1e-12)) return false;
    if (cleanupDot(toPrev, toNext) >= 0) return false;
    return cleanupLength(cleanupCross(toPrev, toNext))
      / (lengthPrev * lengthNext) <= CLEANUP_ANGLE_SIN;
  };
  let collinearVertices = 0;
  let trimmed = true;
  while (trimmed && ring.length > 3) {
    trimmed = false;
    for (let i = 0; i < ring.length; i += 1) {
      if (unselectedUse.has(ring[i]) || !collinearAt(ring, i)) continue;
      ring.splice(i, 1);
      collinearVertices += 1;
      trimmed = true;
      break;
    }
  }
  // Validate triangulation on the outline with every collinear
  // point stripped (kept ones included): a collinear ear is
  // degenerate and would fail the centroid check even though
  // the outline itself is a clean simple polygon.
  const validationRing = [...ring];
  let stripped = true;
  while (stripped && validationRing.length > 3) {
    stripped = false;
    for (let i = 0; i < validationRing.length; i += 1) {
      if (!collinearAt(validationRing, i)) continue;
      validationRing.splice(i, 1);
      stripped = true;
      break;
    }
  }
  if (!cleanupRingTriangulates(mesh, validationRing)) {
    return { error: 'joined outline would self-intersect' };
  }
  // First selected face's material wins.
  const materialOverride = mesh.faceMaterials?.[selectedOrder[0]] ?? null;
  const materialId = cleanupEffectiveMaterial(
    mesh, selectedOrder[0], defaultMaterialId,
  );
  const discardedMaterialIds = [...new Set(selectedOrder.slice(1)
    .map((index) => cleanupEffectiveMaterial(
      mesh, index, defaultMaterialId,
    ))
    .filter((id) => id !== materialId))];
  const insertAt = Math.min(...selectedOrder);
  const nextFaces = [];
  const nextMaterials = [];
  const nextTextures = [];
  mesh.faces.forEach((face, faceIndex) => {
    if (faceIndex === insertAt) {
      nextFaces.push(ring);
      nextMaterials.push(materialOverride);
      nextTextures.push(faceTextureAt(mesh, selectedOrder[0]));
    }
    if (selected.has(faceIndex)) return;
    nextFaces.push([...face]);
    nextMaterials.push(mesh.faceMaterials?.[faceIndex] ?? null);
    nextTextures.push(faceTextureAt(mesh, faceIndex));
  });
  if (cleanupIncidenceWorsened(
    cleanupEdgeCounts(mesh),
    cleanupEdgeCounts({ ...mesh, faces: nextFaces }),
  )) {
    return { error: 'joining would create a non-manifold edge' };
  }
  // Prune only vertices the join orphaned (selected-face
  // vertices no face uses now); other unused vertices stay.
  const usedAfter = new Set(nextFaces.flat());
  const orphaned = new Set(
    [...selectedVertices].filter((vi) => !usedAfter.has(vi)),
  );
  const remap = new Map();
  const vertices = [];
  mesh.vertices.forEach((vertex, index) => {
    if (orphaned.has(index)) return;
    remap.set(index, vertices.length);
    vertices.push([...vertex]);
  });
  const faces = nextFaces.map((face) => face.map((vi) => remap.get(vi)));
  return {
    mesh: {
      vertices, faces,
      faceMaterials: nextMaterials, faceTextures: nextTextures,
    },
    joinedFaceIndex: insertAt,
    ring: faces[insertAt],
    joinedFaces: selectedOrder.length,
    dissolvedEdges,
    removedVertices: orphaned.size,
    collinearVertices,
    materialId,
    materialOverride,
    materialsDiffer: discardedMaterialIds.length > 0,
    discardedMaterialIds,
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
  spliceInheritedFaceTexture(next, faceIndex, frameFaces.length + 1);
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
  next.faceTextures = normalizeFaceTextures(next);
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
  spliceInheritedFaceTexture(next, faceIndex, sideFaces.length + 1);
  return { mesh: next, capFaceIndex: faceIndex };
};

// Extrude several faces of one mesh by the same distance, each
// along its own normal (marquee selection / X extrude).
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
