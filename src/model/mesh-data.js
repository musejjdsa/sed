// Editable mesh topology: shared vertices + polygon faces.
// A mesh is plain JSON-serializable data:
//   { vertices: [[x,y,z], ...], faces: [[i, j, k, ...], ...],
//     faceMaterials: [materialId|null, ...],   (parallel to faces;
//     null inherits the object default — see materials.js)
//     faceTextures: [transform|null, ...] }    (parallel to faces;
//     per-face texture offset/scale/rotation, null = identity —
//     see textures.js)
// Faces wind counter-clockwise seen from outside, so their Newell normal
// points outward. Because vertices are shared, pulling one vertex or edge
// moves every adjacent face with it.

export const createMesh = (
  vertices = [], faces = [], faceMaterials = [], faceTextures = [],
) => ({
  vertices: vertices.map((v) => [...v]),
  faces: faces.map((f) => [...f]),
  faceMaterials: faces.map((_, index) => faceMaterials[index] ?? null),
  faceTextures: faces.map((_, index) => {
    const transform = faceTextures[index];
    return transform
      ? {
        offset: [...(transform.offset ?? [0, 0])],
        scale: [...(transform.scale ?? [1, 1])],
        rotation: transform.rotation ?? 0,
      }
      : null;
  }),
});

export const cloneMesh = (mesh) => createMesh(
  mesh.vertices, mesh.faces, mesh.faceMaterials, mesh.faceTextures,
);

// Axis-aligned box centred on the origin, 8 shared vertices, 6 quad faces.
export const createBoxMesh = (width = 2, height = 2, depth = 2) => {
  const x = width / 2;
  const y = height / 2;
  const z = depth / 2;
  return createMesh(
    [
      [-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], // 0-3 back  (z-)
      [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z],     // 4-7 front (z+)
    ],
    [
      [4, 5, 6, 7], // front  (+z)
      [1, 0, 3, 2], // back   (-z)
      [5, 1, 2, 6], // right  (+x)
      [0, 4, 7, 3], // left   (-x)
      [7, 6, 2, 3], // top    (+y)
      [0, 1, 5, 4], // bottom (-y)
    ],
  );
};

// UV sphere centred on the origin: single pole vertices with triangle
// fans, quad bands between latitude rings. Shared vertices throughout,
// so vertices/edges/faces are editable like a box's. Faces wind
// outward (watertight, positive volume — unit-tested).
export const createSphereMesh = (radius = 1, widthSegments = 20, heightSegments = 14) => {
  const vertices = [[0, radius, 0]]; // top pole, index 0
  for (let ring = 1; ring < heightSegments; ring += 1) {
    const phi = (ring / heightSegments) * Math.PI; // from +Y pole
    const y = radius * Math.cos(phi);
    const r = radius * Math.sin(phi);
    for (let seg = 0; seg < widthSegments; seg += 1) {
      const theta = (seg / widthSegments) * Math.PI * 2;
      vertices.push([r * Math.sin(theta), y, r * Math.cos(theta)]);
    }
  }
  const bottomPole = vertices.length;
  vertices.push([0, -radius, 0]);
  const ringStart = (ring) => 1 + (ring - 1) * widthSegments;
  const faces = [];
  // Top fan, then quad bands, then bottom fan.
  for (let seg = 0; seg < widthSegments; seg += 1) {
    const next = (seg + 1) % widthSegments;
    faces.push([0, ringStart(1) + seg, ringStart(1) + next]);
  }
  for (let ring = 1; ring < heightSegments - 1; ring += 1) {
    for (let seg = 0; seg < widthSegments; seg += 1) {
      const next = (seg + 1) % widthSegments;
      const a = ringStart(ring) + seg;
      const b = ringStart(ring) + next;
      const c = ringStart(ring + 1) + next;
      const d = ringStart(ring + 1) + seg;
      faces.push([a, d, c, b]);
    }
  }
  const lastRing = ringStart(heightSegments - 1);
  for (let seg = 0; seg < widthSegments; seg += 1) {
    const next = (seg + 1) % widthSegments;
    faces.push([bottomPole, lastRing + next, lastRing + seg]);
  }
  return createMesh(vertices, faces);
};

// Cylinder centred on the origin, axis along Y: quad side bands plus
// n-gon caps (one polygon face each, like a box face but many-sided).
export const createCylinderMesh = (radius = 1, height = 2, segments = 20) => {
  const y = height / 2;
  const vertices = [];
  for (const yy of [y, -y]) { // top ring first, then bottom ring
    for (let seg = 0; seg < segments; seg += 1) {
      const theta = (seg / segments) * Math.PI * 2;
      vertices.push([radius * Math.sin(theta), yy, radius * Math.cos(theta)]);
    }
  }
  const faces = [];
  for (let seg = 0; seg < segments; seg += 1) {
    const next = (seg + 1) % segments;
    faces.push([seg, segments + seg, segments + next, next]); // side
  }
  faces.push(Array.from({ length: segments }, (_, seg) => seg)); // top cap
  faces.push(Array.from({ length: segments }, (_, seg) => segments + (segments - 1 - seg))); // bottom cap
  return createMesh(vertices, faces);
};

// Flat ground plane in XZ (y = 0), centred on the origin, normal
// +Y: a (widthSegments+1) x (depthSegments+1) shared-vertex grid
// of quad cells. One segment each way is a single quad (4 edges);
// more segments give terrain-style vertices to pull up/down.
export const createPlaneMesh = (
  width = 2, depth = 2, widthSegments = 1, depthSegments = 1,
) => {
  const vertices = [];
  for (let row = 0; row <= depthSegments; row += 1) {
    const z = -depth / 2 + (row / depthSegments) * depth;
    for (let col = 0; col <= widthSegments; col += 1) {
      vertices.push([-width / 2 + (col / widthSegments) * width, 0, z]);
    }
  }
  const at = (col, row) => row * (widthSegments + 1) + col;
  const faces = [];
  for (let row = 0; row < depthSegments; row += 1) {
    for (let col = 0; col < widthSegments; col += 1) {
      // [a, d, c, b] winds counter-clockwise seen from +Y.
      faces.push([
        at(col, row), at(col, row + 1),
        at(col + 1, row + 1), at(col + 1, row),
      ]);
    }
  }
  return createMesh(vertices, faces);
};

// Flat disc in XZ (y = 0), centred on the origin, normal +Y:
// centre vertex plus a ring, one triangle fan face per segment.
export const createCircleMesh = (radius = 1, segments = 24) => {
  const vertices = [[0, 0, 0]];
  for (let seg = 0; seg < segments; seg += 1) {
    const theta = (seg / segments) * Math.PI * 2;
    vertices.push([radius * Math.sin(theta), 0, radius * Math.cos(theta)]);
  }
  const faces = [];
  for (let seg = 0; seg < segments; seg += 1) {
    faces.push([0, seg + 1, ((seg + 1) % segments) + 1]);
  }
  return createMesh(vertices, faces);
};

// Unique undirected edges of the mesh as [a, b] pairs with a < b.
export const edgesOf = (mesh) => {
  const seen = new Set();
  const edges = [];
  for (const face of mesh.faces) {
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push(a < b ? [a, b] : [b, a]);
      }
    });
  }
  return edges;
};

// Indices of faces that contain the directed edge a -> b.
export const facesWithDirectedEdge = (mesh, a, b) => mesh.faces
  .map((face, index) => ({ face, index }))
  .filter(({ face }) => face.some((v, i) => v === a && face[(i + 1) % face.length] === b))
  .map(({ index }) => index);

// Outward face normal via Newell's method (robust for n-gons).
export const faceNormal = (mesh, faceIndex) => {
  const face = mesh.faces[faceIndex];
  const n = [0, 0, 0];
  face.forEach((vi, i) => {
    const p = mesh.vertices[vi];
    const q = mesh.vertices[face[(i + 1) % face.length]];
    n[0] += (p[1] - q[1]) * (p[2] + q[2]);
    n[1] += (p[2] - q[2]) * (p[0] + q[0]);
    n[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  const length = Math.hypot(...n) || 1;
  return n.map((c) => c / length);
};

export const faceCenter = (mesh, faceIndex) => {
  const face = mesh.faces[faceIndex];
  const sum = face.reduce(
    (acc, vi) => acc.map((c, axis) => c + mesh.vertices[vi][axis]),
    [0, 0, 0],
  );
  return sum.map((c) => c / face.length);
};

// Triangulate a polygon ring (array of [x,y,z] points) into
// index triples into that array. Concave rings ear-clip in the
// dominant-axis projection of their Newell normal, so a notch is
// never filled the way a fan from vertex 0 fills it (Cleanup can
// merge coplanar faces into a concave n-gon, and Create Face can
// make one directly). Convex rings keep the plain fan — same
// diagonal choice rendering always made, e.g. for a non-planar
// quad. Degenerate/self-intersecting rings fall back to the fan:
// there is no correct fill for them, and callers that care (the
// Cleanup merge gate) check triangulated area against ring area.
export const triangulatePolygon = (points) => {
  const fan = (indices) => {
    const triangles = [];
    for (let i = 1; i + 1 < indices.length; i += 1) {
      triangles.push([indices[0], indices[i], indices[i + 1]]);
    }
    return triangles;
  };
  if (!Array.isArray(points) || points.length < 3
    || points.some((p) => !Array.isArray(p) || p.length !== 3
      || p.some((c) => !Number.isFinite(c)))) {
    return [];
  }
  // Drop consecutive duplicate points (incl. a repeated closing
  // point); they carry no area and stall ear clipping.
  const ring = [];
  points.forEach((point, index) => {
    const prev = ring.length ? points[ring[ring.length - 1]] : null;
    if (!prev || prev.some((c, axis) => c !== point[axis])) ring.push(index);
  });
  if (ring.length > 1) {
    const first = points[ring[0]];
    const last = points[ring[ring.length - 1]];
    if (first.every((c, axis) => c === last[axis])) ring.pop();
  }
  if (ring.length < 3) return [];
  if (ring.length === 3) return [[...ring]];

  const normal = [0, 0, 0];
  ring.forEach((vi, i) => {
    const p = points[vi];
    const q = points[ring[(i + 1) % ring.length]];
    normal[0] += (p[1] - q[1]) * (p[2] + q[2]);
    normal[1] += (p[2] - q[2]) * (p[0] + q[0]);
    normal[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  if (Math.hypot(...normal) <= 1e-15) return fan(ring);

  // One ear-clipping attempt in the projection that drops `drop`.
  // Returns { triangles, exact } or null when this projection is
  // degenerate. `exact` is validated, not assumed: triangulated
  // area must equal ring area AND every triangle centroid must
  // lie inside the ring — area alone can coincide while a fan
  // fills a notch and misses elsewhere. Callers try every axis
  // (dominant first) so winding/projection handedness (dropping
  // Y mirrors the ring) can never silently misclassify reflex
  // vertices: a wrong-handed attempt simply fails validation.
  const attempt = (drop) => {
    const pts = points.map((p) => p.filter((_, axis) => axis !== drop));
    const signedArea2 = ring.reduce((sum, vi, i) => {
      const p = pts[vi];
      const q = pts[ring[(i + 1) % ring.length]];
      return sum + p[0] * q[1] - q[0] * p[1];
    }, 0);
    if (Math.abs(signedArea2) <= 1e-15) return null;
    const orientation = signedArea2 > 0 ? 1 : -1;
    const extent = Math.max(
      ...[0, 1].map((axis) => Math.max(...ring.map((vi) => pts[vi][axis]))
        - Math.min(...ring.map((vi) => pts[vi][axis]))),
    );
    const eps = 1e-12 * Math.max(1, extent * extent);
    const cross2 = (a, b, c) => (
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    ) * orientation;

    // Convex (collinear corners allowed): the fan is exact.
    const convex = ring.every((vi, i) => cross2(
      pts[ring[(i + ring.length - 1) % ring.length]],
      pts[vi],
      pts[ring[(i + 1) % ring.length]],
    ) >= -eps);
    if (convex) return { triangles: fan(ring), exact: true };

    // Boundary counts as blocking: a reflex vertex lying exactly
    // on the ear diagonal (Box 5 / L-shape notch corner) would
    // otherwise let the ear fill across the notch.
    const inTriangle = (p, a, b, c) => (
      cross2(a, b, p) >= -eps && cross2(b, c, p) >= -eps
      && cross2(c, a, p) >= -eps
    );
    const remaining = [...ring];
    const triangles = [];
    while (remaining.length > 3) {
      let clipped = false;
      for (let i = 0; i < remaining.length; i += 1) {
        const prev = remaining[(i + remaining.length - 1) % remaining.length];
        const curr = remaining[i];
        const next = remaining[(i + 1) % remaining.length];
        if (cross2(pts[prev], pts[curr], pts[next]) <= eps) continue;
        const blocked = remaining.some((other) => (
          other !== prev && other !== curr && other !== next
          && inTriangle(pts[other], pts[prev], pts[curr], pts[next])
        ));
        if (blocked) continue;
        triangles.push([prev, curr, next]);
        remaining.splice(i, 1);
        clipped = true;
        break;
      }
      if (clipped) continue;
      // No ear: a collinear vertex lying between its neighbours
      // can leave the ring without changing the fill.
      const collinearAt = remaining.findIndex((vi, i) => {
        const prev = pts[remaining[(i + remaining.length - 1) % remaining.length]];
        const curr = pts[vi];
        const next = pts[remaining[(i + 1) % remaining.length]];
        const dot = (prev[0] - curr[0]) * (next[0] - curr[0])
          + (prev[1] - curr[1]) * (next[1] - curr[1]);
        return Math.abs(cross2(prev, curr, next)) <= eps && dot < 0;
      });
      if (collinearAt < 0) return { triangles: fan(ring), exact: false };
      remaining.splice(collinearAt, 1);
    }
    triangles.push([...remaining]);

    const ringArea = Math.abs(signedArea2) / 2;
    const triArea = triangles.reduce((sum, [a, b, c]) => (
      sum + Math.abs(cross2(pts[a], pts[b], pts[c])) / 2
    ), 0);
    const centroidInside = ([a, b, c]) => {
      const centroid = [0, 1].map((axis) => (
        (pts[a][axis] + pts[b][axis] + pts[c][axis]) / 3
      ));
      let inside = false;
      ring.forEach((vi, i) => {
        const p = pts[vi];
        const q = pts[ring[(i + 1) % ring.length]];
        const cross = (centroid[0] - p[0]) * (q[1] - p[1])
          - (centroid[1] - p[1]) * (q[0] - p[0]);
        const dot = (centroid[0] - p[0]) * (centroid[0] - q[0])
          + (centroid[1] - p[1]) * (centroid[1] - q[1]);
        if (Math.abs(cross) <= eps && dot <= eps) inside = true;
        if ((p[1] > centroid[1]) !== (q[1] > centroid[1])) {
          const x = p[0] + ((centroid[1] - p[1]) / (q[1] - p[1]))
            * (q[0] - p[0]);
          if (centroid[0] < x) inside = !inside;
        }
      });
      return inside;
    };
    const exact = Math.abs(triArea - ringArea)
      <= 1e-7 * Math.max(1, ringArea)
      && triangles.every(centroidInside);
    return { triangles, exact };
  };

  const axes = [0, 1, 2].sort(
    (a, b) => Math.abs(normal[b]) - Math.abs(normal[a]),
  );
  let fallback = null;
  for (const drop of axes) {
    const result = attempt(drop);
    if (!result) continue;
    if (result.exact) return result.triangles;
    fallback ??= result.triangles;
  }
  return fallback ?? fan(ring);
};

// Triangulate one mesh face into vertex-index triples.
export const triangulateFace = (mesh, face) => triangulatePolygon(
  face.map((vi) => mesh.vertices[vi]),
).map((triangle) => triangle.map((i) => face[i]));

// Signed volume via the divergence theorem. Positive when faces wind
// outward; used by tests to prove split/extrude keep a sane solid.
// Faces triangulate ear-clipped, so a concave face contributes
// its real surface, not a fan across its notch.
export const signedVolume = (mesh) => mesh.faces.reduce((total, face) => {
  let faceTotal = 0;
  for (const triangle of triangulateFace(mesh, face)) {
    const [a, b, c] = triangle.map((vi) => mesh.vertices[vi]);
    faceTotal += (
      a[0] * (b[1] * c[2] - b[2] * c[1])
      - a[1] * (b[0] * c[2] - b[2] * c[0])
      + a[2] * (b[0] * c[1] - b[1] * c[0])
    ) / 6;
  }
  return total + faceTotal;
}, 0);

// A mesh is watertight when every directed edge has exactly one opposite
// directed edge (a closed, consistently-wound 2-manifold).
export const isWatertight = (mesh) => {
  const counts = new Map();
  for (const face of mesh.faces) {
    if (face.length < 3) return false;
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      if (a === b) return;
      const key = `${a}>${b}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
  }
  return [...counts.entries()].every(
    ([key, count]) => count === 1 && counts.get(key.split('>').reverse().join('>')) === 1,
  );
};

// --- Normals tooling -----------------------------------------------------------
// Face winding IS the normal direction (Newell normal, above), so
// Flip Faces reverses rings and Recalculate Outside makes winding
// consistent across shared edges, then orients each connected
// component outward. faceMaterials is parallel to faces and is
// untouched by a flip (the material stays on the same surface).

const isUsableFace = (mesh, face) => Array.isArray(face) && face.length >= 3
  && face.every((vi) => Number.isInteger(vi)
    && vi >= 0 && vi < mesh.vertices.length);

// Reverse the winding of the given faces (all faces when indices
// is null). Returns how many faces actually flipped.
export const flipMeshFaces = (mesh, indices = null) => {
  const wanted = indices === null
    ? mesh.faces.map((_, index) => index)
    : [...new Set(indices)];
  let flipped = 0;
  for (const index of wanted) {
    const face = mesh.faces[index];
    if (!isUsableFace(mesh, face)) continue;
    mesh.faces[index] = [...face].reverse();
    flipped += 1;
  }
  return flipped;
};

const faceSignedVolume = (mesh, face) => {
  let total = 0;
  for (const triangle of triangulateFace(mesh, face)) {
    const [a, b, c] = triangle.map((vi) => mesh.vertices[vi]);
    total += (
      a[0] * (b[1] * c[2] - b[2] * c[1])
      - a[1] * (b[0] * c[2] - b[2] * c[0])
      + a[2] * (b[0] * c[1] - b[1] * c[0])
    ) / 6;
  }
  return total;
};

// Unnormalized Newell normal (magnitude = 2x face area), for
// area-weighted orientation scoring of open components.
const faceNewell = (mesh, faceIndex) => {
  const face = mesh.faces[faceIndex];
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

// Plan a Recalculate Outside without mutating: which faces must
// flip so every connected component winds consistently and faces
// outward. Consistency: neighbours sharing an edge must traverse
// it in opposite directions, so BFS assigns each face a flip
// parity (same-direction shared edge => parities differ).
// Orientation: a closed component's signed volume decides
// (negative => flip the whole component). An open component has
// no inside, so best effort: area-weighted normals should point
// away from the component's vertex centroid — right for a
// missing-face box, meaningless for a flat sheet (score ~0,
// left as-is and reported ambiguous). Non-manifold edges (>2
// faces) can make parity constraints unsatisfiable; those are
// counted as conflicts and the BFS result stands.
export const planRecalculateOutside = (mesh) => {
  const usable = mesh.faces.map((face) => isUsableFace(mesh, face));
  // Undirected edge -> incident { face, from, to } traversals.
  const edgeIncidence = new Map();
  mesh.faces.forEach((face, faceIndex) => {
    if (!usable[faceIndex]) return;
    face.forEach((from, i) => {
      const to = face[(i + 1) % face.length];
      if (from === to) return;
      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      if (!edgeIncidence.has(key)) edgeIncidence.set(key, []);
      edgeIncidence.get(key).push({ face: faceIndex, from, to });
    });
  });
  const adjacency = mesh.faces.map(() => []);
  for (const incident of edgeIncidence.values()) {
    for (const a of incident) {
      for (const b of incident) {
        if (a.face === b.face) continue;
        adjacency[a.face].push({
          neighbor: b.face,
          sameDirection: a.from === b.from && a.to === b.to,
        });
      }
    }
  }

  const parity = new Array(mesh.faces.length).fill(null);
  const flipIndices = [];
  let components = 0;
  let openComponents = 0;
  let conflicts = 0;
  let ambiguous = 0;

  mesh.faces.forEach((face, start) => {
    if (!usable[start] || parity[start] !== null) return;
    components += 1;
    const component = [];
    const queue = [start];
    parity[start] = 0;
    while (queue.length) {
      const current = queue.shift();
      component.push(current);
      for (const { neighbor, sameDirection } of adjacency[current]) {
        const wanted = parity[current] ^ (sameDirection ? 1 : 0);
        if (parity[neighbor] === null) {
          parity[neighbor] = wanted;
          queue.push(neighbor);
        } else if (parity[neighbor] !== wanted && current < neighbor) {
          // Count each unsatisfiable shared edge once (the
          // adjacency list holds it in both directions).
          conflicts += 1;
        }
      }
    }

    // Boundary = an edge used by only one face. A component with
    // no boundary (even a non-manifold one) still has a signed
    // volume whose sign orients it; a boundary makes it open.
    const componentEdges = new Set();
    for (const faceIndex of component) {
      mesh.faces[faceIndex].forEach((from, i) => {
        const to = mesh.faces[faceIndex][
          (i + 1) % mesh.faces[faceIndex].length
        ];
        if (from !== to) {
          componentEdges.add(from < to ? `${from}:${to}` : `${to}:${from}`);
        }
      });
    }
    const hasBoundary = [...componentEdges]
      .some((key) => edgeIncidence.get(key).length === 1);

    // Signed volume with parity flips applied (a flip negates a
    // face's contribution).
    const volume = component.reduce(
      (total, faceIndex) => total
        + (parity[faceIndex] ? -1 : 1)
          * faceSignedVolume(mesh, mesh.faces[faceIndex]),
      0,
    );

    let globalFlip = false;
    if (!hasBoundary && Math.abs(volume) > 1e-12) {
      globalFlip = volume < 0;
    } else {
      openComponents += 1;
      const vertexIds = [...new Set(
        component.flatMap((faceIndex) => mesh.faces[faceIndex]),
      )];
      const centroid = vertexIds
        .reduce(
          (acc, vi) => acc.map((c, axis) => c + mesh.vertices[vi][axis]),
          [0, 0, 0],
        )
        .map((c) => c / Math.max(vertexIds.length, 1));
      const score = component.reduce((total, faceIndex) => {
        const sign = parity[faceIndex] ? -1 : 1;
        const normal = faceNewell(mesh, faceIndex);
        const center = faceCenter(mesh, faceIndex);
        return total + sign * normal.reduce(
          (sum, c, axis) => sum + c * (center[axis] - centroid[axis]),
          0,
        );
      }, 0);
      if (score < -1e-12) globalFlip = true;
      else if (Math.abs(score) <= 1e-12) ambiguous += 1;
    }

    for (const faceIndex of component) {
      if (parity[faceIndex] ^ (globalFlip ? 1 : 0)) {
        flipIndices.push(faceIndex);
      }
    }
  });

  return {
    flipIndices, components, openComponents, conflicts, ambiguous,
  };
};

// Recalculate Outside in place; returns the plan that was applied.
export const recalculateOutside = (mesh) => {
  const plan = planRecalculateOutside(mesh);
  flipMeshFaces(mesh, plan.flipIndices);
  return plan;
};
