// Editable mesh topology: shared vertices + polygon faces.
// A mesh is plain JSON-serializable data:
//   { vertices: [[x,y,z], ...], faces: [[i, j, k, ...], ...],
//     faceMaterials: [materialId|null, ...] }  (parallel to faces;
//     null inherits the object default — see materials.js)
// Faces wind counter-clockwise seen from outside, so their Newell normal
// points outward. Because vertices are shared, pulling one vertex or edge
// moves every adjacent face with it.

export const createMesh = (vertices = [], faces = [], faceMaterials = []) => ({
  vertices: vertices.map((v) => [...v]),
  faces: faces.map((f) => [...f]),
  faceMaterials: faces.map((_, index) => faceMaterials[index] ?? null),
});

export const cloneMesh = (mesh) => createMesh(
  mesh.vertices, mesh.faces, mesh.faceMaterials,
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

// Signed volume via the divergence theorem. Positive when faces wind
// outward; used by tests to prove split/extrude keep a sane solid.
export const signedVolume = (mesh) => mesh.faces.reduce((total, face) => {
  const [a, ...rest] = face.map((vi) => mesh.vertices[vi]);
  let faceTotal = 0;
  for (let i = 0; i + 1 < rest.length; i += 1) {
    const b = rest[i];
    const c = rest[i + 1];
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
