// Boolean difference (target MINUS mask volumes, for mask
// rendering), boolean intersection (target INSIDE Intersection
// volumes — the anti-mask), and boolean union (several solids as
// one, for the Union command), via a classic BSP-tree CSG (the algorithm from
// the csg.js lineage, reimplemented here over plain [x,y,z]
// arrays — no dependency, pure model layer, unit-tested in
// tests/csg.test.js and tests/union.test.js).
//
// Input meshes are { vertices, faces } already transformed into a
// common (world) space by the caller. The result is render-ready:
//   { triangles: [{ points: [a,b,c], normal, faceIndex }],
//     edges: [[a,b], ...],   // target's own edges, clipped by masks
//     volume }
// faceIndex is the target mesh face a triangle came from, or -1 for
// cavity/intersection surface that came from a modifier volume
// (picking treats it as object). materialId is the source face's
// material override (null for modifier surface, which renders/bakes
// as the target's default material). faceTexture is the source
// face's per-face texture transform (textures.js), carried the
// same way so cut/baked surfaces keep their texture alignment.
// Rendering recomputes this from the live transforms on every
// rebuild and never modifies the model meshes; meshFromTriangles
// below converts a result back into an editable mesh for Bake Mask
// and Union (src/model/scene-model.js), the places a boolean
// becomes permanent.

import { triangulatePolygon } from './mesh-data.js';
import { cloneFaceTexture } from './textures.js';

const EPSILON = 1e-5;
const COPLANAR = 0;
const FRONT = 1;
const BACK = 2;
const SPANNING = FRONT | BACK;

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const lerp = (a, b, t) => add(a, scale(sub(b, a), t));
const clonePoint = (p) => [p[0], p[1], p[2]];

// Plane: normal · p = w, normal unit length. Newell's method
// over the whole ring, not just the first three vertices: BSP
// splitting routinely produces pieces whose first vertices are
// collinear (a split point landing on an existing edge) or
// coincident, and a three-point plane for those is null even
// though the piece has real area — which used to crash
// polygonsToTriangles when such a piece survived a union of
// near-coplanar solids. Null only for a genuinely zero-area ring.
const planeFromPolygon = (vertices) => {
  const normal = [0, 0, 0];
  vertices.forEach((a, i) => {
    const b = vertices[(i + 1) % vertices.length];
    normal[0] += (a[1] - b[1]) * (a[2] + b[2]);
    normal[1] += (a[2] - b[2]) * (a[0] + b[0]);
    normal[2] += (a[0] - b[0]) * (a[1] + b[1]);
  });
  const length = Math.hypot(...normal);
  if (length < 1e-12) return null;
  const unit = scale(normal, 1 / length);
  const centroid = vertices.reduce(
    (sum, v) => add(sum, scale(v, 1 / vertices.length)), [0, 0, 0],
  );
  return { normal: unit, w: dot(unit, centroid) };
};
const flipPlane = (plane) => ({ normal: scale(plane.normal, -1), w: -plane.w });

// Drop consecutive coincident vertices (and a closing repeat of
// the first): split intersections landing on an existing vertex
// produce them, and a zero-length edge confuses triangulation
// and edge pairing downstream.
const cleanRing = (vertices) => {
  const cleaned = [];
  for (const vertex of vertices) {
    const last = cleaned[cleaned.length - 1];
    if (!last || Math.hypot(...sub(vertex, last)) > 1e-10) {
      cleaned.push(vertex);
    }
  }
  while (cleaned.length > 1
    && Math.hypot(...sub(cleaned[cleaned.length - 1], cleaned[0])) <= 1e-10) {
    cleaned.pop();
  }
  return cleaned;
};

class Polygon {
  constructor(vertices, faceIndex = -1, materialId = null, faceTexture = null) {
    this.vertices = cleanRing(vertices);
    this.faceIndex = faceIndex;
    this.materialId = materialId;
    this.faceTexture = cloneFaceTexture(faceTexture);
    this.plane = this.vertices.length >= 3
      ? planeFromPolygon(this.vertices)
      : null;
  }

  clone() {
    const copy = new Polygon(
      this.vertices.map(clonePoint), this.faceIndex,
      this.materialId, this.faceTexture,
    );
    copy.plane = this.plane
      ? { normal: [...this.plane.normal], w: this.plane.w }
      : null;
    return copy;
  }

  flip() {
    this.vertices.reverse();
    if (this.plane) this.plane = flipPlane(this.plane);
  }
}

// Split budget for union: near-coplanar/coincident solids can
// make BSP splitting explode combinatorially (sliver pieces
// re-splitting against almost-identical planes) and hang the
// tab. Past the budget the union throws a plain Error, which
// unionObjects turns into a refusal with the scene untouched.
// Subtraction (mask render/bake) is not budgeted: it runs on
// every render rebuild and its inputs are one target + masks.
let splitCount = 0;
let splitLimit = Infinity;

// Split `polygon` by `plane`, distributing the pieces into the four
// lists. Coplanar polygons go by whether they face the same way.
const splitPolygon = (polygon, plane, coplanarFront, coplanarBack, front, back) => {
  splitCount += 1;
  if (splitCount > splitLimit) {
    throw new Error('Boolean Union is too complex for these solids '
      + '(near-coplanar faces) — scene untouched');
  }
  const types = polygon.vertices.map((v) => {
    const t = dot(plane.normal, v) - plane.w;
    if (t < -EPSILON) return BACK;
    if (t > EPSILON) return FRONT;
    return COPLANAR;
  });
  const polygonType = types.reduce((acc, t) => acc | t, COPLANAR);
  if (polygonType === COPLANAR) {
    const sameWay = polygon.plane && dot(plane.normal, polygon.plane.normal) > 0;
    (sameWay ? coplanarFront : coplanarBack).push(polygon);
    return;
  }
  if (polygonType === FRONT) { front.push(polygon); return; }
  if (polygonType === BACK) { back.push(polygon); return; }
  const frontVerts = [];
  const backVerts = [];
  polygon.vertices.forEach((vi, i) => {
    const j = (i + 1) % polygon.vertices.length;
    const vj = polygon.vertices[j];
    if (types[i] !== BACK) frontVerts.push(vi);
    if (types[i] !== FRONT) backVerts.push(clonePoint(vi));
    if ((types[i] | types[j]) === SPANNING) {
      const t = (plane.w - dot(plane.normal, vi)) / dot(plane.normal, sub(vj, vi));
      const v = lerp(vi, vj, t);
      frontVerts.push(v);
      backVerts.push(clonePoint(v));
    }
  });
  // Zero-area slivers (plane null after ring cleaning) carry no
  // surface; dropping them here keeps every later stage — BSP
  // seeding, clipping, triangulation — free of degenerate pieces.
  const frontPiece = new Polygon(
    frontVerts, polygon.faceIndex, polygon.materialId, polygon.faceTexture,
  );
  if (frontPiece.plane) front.push(frontPiece);
  const backPiece = new Polygon(
    backVerts, polygon.faceIndex, polygon.materialId, polygon.faceTexture,
  );
  if (backPiece.plane) back.push(backPiece);
};

// BSP recursion cap. Near-coplanar/degenerate split pieces can
// otherwise re-split almost-identically forever (a cleave plane
// through an existing vertex did exactly that: clip rejected,
// CSG fallback recursed to a stack overflow). Past the cap the
// remaining polygons are stored at the node un-split — an
// approximate result instead of a crash. Legit trees for scene
// meshes stay well under this (a sphere mask tree is ~285 deep).
const MAX_BSP_DEPTH = 1024;

class Node {
  constructor(polygons = []) {
    this.plane = null;
    this.front = null;
    this.back = null;
    this.polygons = [];
    this.depth = 0;
    if (polygons.length) this.build(polygons);
  }

  build(polygons) {
    if (!polygons.length) return;
    if (this.depth > MAX_BSP_DEPTH) {
      this.polygons.push(...polygons);
      return;
    }
    if (!this.plane) {
      const seed = polygons.find((p) => p.plane);
      if (!seed) return;
      this.plane = { normal: [...seed.plane.normal], w: seed.plane.w };
    }
    const front = [];
    const back = [];
    for (const polygon of polygons) {
      splitPolygon(polygon, this.plane, this.polygons, this.polygons, front, back);
    }
    if (front.length) {
      if (!this.front) {
        this.front = new Node();
        this.front.depth = this.depth + 1;
      }
      this.front.build(front);
    }
    if (back.length) {
      if (!this.back) {
        this.back = new Node();
        this.back.depth = this.depth + 1;
      }
      this.back.build(back);
    }
  }

  // Polygons with the parts inside this solid removed.
  clipPolygons(polygons) {
    if (!this.plane || this.depth > MAX_BSP_DEPTH) return polygons.slice();
    let front = [];
    let back = [];
    for (const polygon of polygons) {
      splitPolygon(polygon, this.plane, front, back, front, back);
    }
    front = this.front ? this.front.clipPolygons(front) : front;
    back = this.back ? this.back.clipPolygons(back) : [];
    return front.concat(back);
  }

  clipTo(bsp) {
    this.polygons = bsp.clipPolygons(this.polygons);
    this.front?.clipTo(bsp);
    this.back?.clipTo(bsp);
  }

  invert() {
    for (const polygon of this.polygons) polygon.flip();
    if (this.plane) this.plane = flipPlane(this.plane);
    this.front?.invert();
    this.back?.invert();
    [this.front, this.back] = [this.back, this.front];
  }

  allPolygons() {
    let polygons = this.polygons.slice();
    if (this.front) polygons = polygons.concat(this.front.allPolygons());
    if (this.back) polygons = polygons.concat(this.back.allPolygons());
    return polygons;
  }
}

// a MINUS b, as polygon lists. Inputs are consumed (flipped/clipped).
// Both soups are orientation-normalized first: BSP inside/outside is
// defined by winding, so an inward-wound solid (e.g. an imported or
// hand-edited mesh with negative signed volume) would otherwise turn
// the difference into an intersection.
// Also returns b's BSP (restored to its original orientation) so the
// caller can clip edge segments against the same solid.
const subtractPolygons = (aPolygons, bPolygons) => {
  const a = new Node(orientPolygonsOutward(aPolygons));
  const b = new Node(orientPolygonsOutward(bPolygons));
  a.invert();
  a.clipTo(b);
  b.clipTo(a);
  b.invert();
  b.clipTo(a);
  b.invert();
  a.build(b.allPolygons());
  a.invert();
  return { polygons: a.allPolygons(), maskBsp: b };
};

// a INTERSECT b, as polygon lists: only the part of a inside b
// (plus b's surface inside a, which caps the result). Inputs are
// consumed. Orientation-normalized first, like subtraction, so an
// inward-wound volume intersects instead of differencing. Also
// returns b's BSP (original orientation) for edge clipping.
const intersectPolygons = (aPolygons, bPolygons) => {
  const a = new Node(orientPolygonsOutward(aPolygons));
  const b = new Node(orientPolygonsOutward(bPolygons));
  a.invert();
  b.clipTo(a);
  b.invert();
  a.clipTo(b);
  b.clipTo(a);
  a.build(b.allPolygons());
  a.invert();
  return { polygons: a.allPolygons() };
};

// a UNION b, as a polygon list. Inputs are consumed
// (flipped/clipped). Both soups are orientation-normalized first,
// for the same reason as subtraction: BSP inside/outside is
// defined by winding. Each side keeps the parts of its surface
// outside the other solid, so internal faces where the solids
// overlap (or one contains the other) drop out and the surviving
// pieces meet along the intersection curves. Polygon faceIndex /
// materialId ride through every split, so source materials
// survive onto the union surface.
const unionPolygons = (aPolygons, bPolygons) => {
  splitCount = 0;
  splitLimit = 1_000_000;
  try {
    const a = new Node(orientPolygonsOutward(aPolygons));
    const b = new Node(orientPolygonsOutward(bPolygons));
    a.clipTo(b);
    b.clipTo(a);
    b.invert();
    b.clipTo(a);
    b.invert();
    a.build(b.allPolygons());
    return a.allPolygons();
  } finally {
    splitLimit = Infinity;
  }
};

// Mesh faces become CSG polygons as-is (quads stay quads — far fewer
// splits than triangulating; sphere quads are near-planar and the BSP
// epsilon absorbs the rest, as the volume tests confirm).
const meshToPolygons = (mesh, faceIndexOf = (i) => i, materialIdOf = null) => {
  const polygons = [];
  mesh.faces.forEach((face, faceIndex) => {
    const points = face.map((vi) => clonePoint(mesh.vertices[vi]));
    const polygon = new Polygon(
      points,
      faceIndexOf(faceIndex),
      materialIdOf ? materialIdOf(faceIndex)
        : (mesh.faceMaterials?.[faceIndex] ?? null),
      mesh.faceTextures?.[faceIndex] ?? null,
    );
    if (polygon.plane) polygons.push(polygon);
  });
  return polygons;
};

const triangleVolume = ([a, b, c]) => dot(a, cross(b, c)) / 6;

// Signed volume of a polygon soup (ear-clipped triangulation, so
// concave polygons contribute their real surface). Positive when
// faces wind outward, negative when the solid is inside-out.
export const polygonsSignedVolume = (polygons) => polygons.reduce((total, polygon) => {
  let sum = total;
  for (const triangle of triangulatePolygon(polygon.vertices)) {
    sum += triangleVolume(triangle.map((i) => polygon.vertices[i]));
  }
  return sum;
}, 0);

// Flip every polygon if the soup's signed volume is clearly negative,
// so CSG always sees outward winding. Mutates and returns the list;
// near-zero volume (open/degenerate soup) is left alone.
export const orientPolygonsOutward = (polygons) => {
  if (polygonsSignedVolume(polygons) < -1e-9) {
    for (const polygon of polygons) polygon.flip();
  }
  return polygons;
};

const bboxOfPoints = (points) => points.reduce((box, p) => ({
  min: box.min.map((c, axis) => Math.min(c, p[axis])),
  max: box.max.map((c, axis) => Math.max(c, p[axis])),
}), { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });

const bboxesOverlap = (a, b) => [0, 1, 2].every(
  (axis) => a.min[axis] <= b.max[axis] && b.min[axis] <= a.max[axis],
);

// The parts of segment [a,b] outside the BSP solid (front of every
// plane). Used to clip the target's original edges against each mask,
// so a cut object keeps its real edges — minus the cut-away parts —
// without drawing BSP split/T-junction artefacts.
const clipSegmentOutside = ([a, b], node) => {
  if (!node?.plane) return [[a, b]];
  const da = dot(node.plane.normal, a) - node.plane.w;
  const db = dot(node.plane.normal, b) - node.plane.w;
  const front = [];
  const back = [];
  if (da >= -EPSILON && db >= -EPSILON) front.push([a, b]);
  else if (da <= EPSILON && db <= EPSILON) back.push([a, b]);
  else {
    const mid = lerp(a, b, da / (da - db));
    if (da > 0) { front.push([a, mid]); back.push([mid, b]); }
    else { back.push([a, mid]); front.push([mid, b]); }
  }
  return [
    ...front.flatMap((seg) => (node.front ? clipSegmentOutside(seg, node.front) : [seg])),
    ...back.flatMap((seg) => (node.back ? clipSegmentOutside(seg, node.back) : [])),
  ].filter(([p, q]) => Math.hypot(...sub(q, p)) > EPSILON);
};

// Unique undirected edges of a mesh as point segments.
const meshEdgeSegments = (mesh) => {
  const seen = new Set();
  const segments = [];
  for (const face of mesh.faces) {
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!seen.has(key)) {
        seen.add(key);
        segments.push([clonePoint(mesh.vertices[a]), clonePoint(mesh.vertices[b])]);
      }
    });
  }
  return segments;
};


// BSP plane clipping fragments a straight edge into many collinear
// pieces; merge contiguous pieces on the same line back into one.
const mergeCollinearSegments = (segments) => {
  const lines = new Map();
  for (const [a, b] of segments) {
    const dir = sub(b, a);
    const length = Math.hypot(...dir);
    if (length < EPSILON) continue;
    let unit = scale(dir, 1 / length);
    const lead = unit.find((c) => Math.abs(c) > 1e-9) ?? 1;
    if (lead < 0) unit = scale(unit, -1);
    const offset = cross(a, unit);
    const key = [...unit, ...offset].map((c) => Math.round(c / 1e-4)).join(',');
    const line = lines.get(key) ?? { unit, intervals: [] };
    const ta = dot(a, unit);
    const tb = dot(b, unit);
    line.intervals.push([Math.min(ta, tb), Math.max(ta, tb), a]);
    lines.set(key, line);
  }
  const merged = [];
  for (const { unit, intervals } of lines.values()) {
    intervals.sort((x, y) => x[0] - y[0]);
    let [start, end, anchor] = intervals[0];
    const pointAt = (t) => add(anchor, scale(unit, t - dot(anchor, unit)));
    for (const [lo, hi] of intervals.slice(1)) {
      if (lo <= end + 1e-4) end = Math.max(end, hi);
      else {
        merged.push([pointAt(start), pointAt(end)]);
        [start, end] = [lo, hi];
      }
    }
    merged.push([pointAt(start), pointAt(end)]);
  }
  return merged;
};

// Convert a triangle soup (subtractMeshes output, or plain
// [a,b,c] point triples) back into an editable shared-vertex mesh:
// coincident points within `epsilon` weld to one vertex, degenerate
// and exact-duplicate triangles drop out. This is what makes a
// baked mask editable again instead of a pile of loose triangles.
// Winding is preserved as given. Pure; unit-tested.
export const meshFromTriangles = (triangles, epsilon = 1e-5) => {
  const vertices = [];
  const faces = [];
  const faceMaterials = [];
  const faceTextures = [];
  const seenFaces = new Set();
  // Spatial hash on epsilon-sized cells; a weld candidate can sit in
  // any of the 27 neighbouring cells, so check them all (rounding
  // points to a grid instead would split pairs across a boundary).
  const cells = new Map();
  const cellKey = (cx, cy, cz) => `${cx},${cy},${cz}`;
  const weld = (point) => {
    const cell = point.map((c) => Math.floor(c / epsilon));
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = cells.get(cellKey(cell[0] + dx, cell[1] + dy, cell[2] + dz));
          if (!bucket) continue;
          for (const index of bucket) {
            if (Math.hypot(...sub(vertices[index], point)) <= epsilon) return index;
          }
        }
      }
    }
    const index = vertices.length;
    vertices.push(clonePoint(point));
    const key = cellKey(...cell);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(index);
    return index;
  };
  for (const triangle of triangles ?? []) {
    const points = triangle?.points ?? triangle;
    if (!Array.isArray(points) || points.length !== 3) continue;
    if (points.some((p) => !Array.isArray(p) || p.length !== 3
      || p.some((c) => !Number.isFinite(c)))) continue;
    // Degenerate (zero-area) triangles carry no surface.
    if (Math.hypot(...cross(sub(points[1], points[0]), sub(points[2], points[0])))
      <= 1e-12) continue;
    const face = points.map(weld);
    if (new Set(face).size !== 3) continue;
    const key = face.join(',');
    if (seenFaces.has(key)) continue;
    seenFaces.add(key);
    faces.push(face);
    faceMaterials.push(triangle?.materialId ?? null);
    faceTextures.push(cloneFaceTexture(triangle?.faceTexture));
  }
  const stitched = stitchTJunctions(
    vertices, faces, faceMaterials, faceTextures,
  );
  return {
    vertices,
    faces: stitched.faces,
    faceMaterials: stitched.faceMaterials,
    faceTextures: stitched.faceTextures,
  };
};

// BSP splitting leaves T-junctions: a vertex of one triangle lying
// in the middle of a neighbour's edge, so directed edges don't pair
// up and the mesh isn't watertight. Split any triangle whose edge
// passes through an existing vertex into two, repeating until no
// T-junctions remain (splits can expose new ones). Vertices are
// bucketed in a uniform grid so each edge only tests nearby points.
const stitchTJunctions = (
  vertices, faces, faceMaterials = [], faceTextures = [],
) => {
  if (!vertices.length || !faces.length) {
    return {
      faces,
      faceMaterials,
      faceTextures: faces.map((_, i) => cloneFaceTexture(faceTextures[i])),
    };
  }
  const bounds = bboxOfPoints(vertices);
  const extent = Math.max(...bounds.max.map((c, axis) => c - bounds.min[axis]));
  const cellSize = Math.max(extent / 32, 1e-9);
  const grid = new Map();
  const gridKey = (cx, cy, cz) => `${cx},${cy},${cz}`;
  vertices.forEach((point, index) => {
    const key = gridKey(...point.map((c) => Math.floor(c / cellSize)));
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(index);
  });
  const candidatesNear = (a, b) => {
    const lo = a.map((c, axis) => Math.floor(Math.min(c, b[axis]) / cellSize));
    const hi = a.map((c, axis) => Math.floor(Math.max(c, b[axis]) / cellSize));
    const found = new Set();
    for (let cx = lo[0]; cx <= hi[0]; cx += 1) {
      for (let cy = lo[1]; cy <= hi[1]; cy += 1) {
        for (let cz = lo[2]; cz <= hi[2]; cz += 1) {
          for (const index of grid.get(gridKey(cx, cy, cz)) ?? []) {
            found.add(index);
          }
        }
      }
    }
    return found;
  };
  let current = faces;
  let currentMaterials = faces.map((_, i) => faceMaterials[i] ?? null);
  let currentTextures = faces.map(
    (_, i) => cloneFaceTexture(faceTextures[i]),
  );
  for (let pass = 0; pass < 32; pass += 1) {
    let splits = 0;
    const next = [];
    const nextMaterials = [];
    const nextTextures = [];
    current.forEach((face, faceIndex) => {
      let split = null;
      for (let edge = 0; edge < 3 && !split; edge += 1) {
        const a = face[edge];
        const b = face[(edge + 1) % 3];
        const c = face[(edge + 2) % 3];
        const ab = sub(vertices[b], vertices[a]);
        const lengthSq = dot(ab, ab);
        if (lengthSq <= 0) continue;
        for (const v of candidatesNear(vertices[a], vertices[b])) {
          if (face.includes(v)) continue;
          const t = dot(sub(vertices[v], vertices[a]), ab) / lengthSq;
          const along = t * Math.sqrt(lengthSq);
          if (along <= 1e-7 || along >= Math.sqrt(lengthSq) - 1e-7) continue;
          const projected = add(vertices[a], scale(ab, t));
          if (Math.hypot(...sub(vertices[v], projected)) <= 1e-7) {
            split = { a, b, c, v };
            break;
          }
        }
      }
      if (split) {
        next.push([split.a, split.v, split.c], [split.v, split.b, split.c]);
        nextMaterials.push(currentMaterials[faceIndex], currentMaterials[faceIndex]);
        nextTextures.push(
          cloneFaceTexture(currentTextures[faceIndex]),
          cloneFaceTexture(currentTextures[faceIndex]),
        );
        splits += 1;
      } else {
        next.push(face);
        nextMaterials.push(currentMaterials[faceIndex]);
        nextTextures.push(cloneFaceTexture(currentTextures[faceIndex]));
      }
    });
    current = next;
    currentMaterials = nextMaterials;
    currentTextures = nextTextures;
    if (!splits) break;
  }
  // Splitting can duplicate a neighbour; drop exact duplicates.
  const seen = new Set();
  const keptFaces = [];
  const keptMaterials = [];
  const keptTextures = [];
  current.forEach((face, index) => {
    const key = face.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    keptFaces.push(face);
    keptMaterials.push(currentMaterials[index]);
    keptTextures.push(cloneFaceTexture(currentTextures[index]));
  });
  return {
    faces: keptFaces,
    faceMaterials: keptMaterials,
    faceTextures: keptTextures,
  };
};

const polygonsToTriangles = (polygons) => {
  const triangles = [];
  for (const polygon of polygons) {
    // Ear-clipped: a concave CSG result polygon (or a concave
    // input face passing through) must not fan across its notch
    // into the rendered/baked surface.
    for (const triangle of triangulatePolygon(polygon.vertices)) {
      const points = triangle.map((i) => clonePoint(polygon.vertices[i]));
      // Never trust plane blindly: a degenerate ring that slipped
      // through gets its normal from the triangle itself, and a
      // zero-area triangle is skipped instead of crashing.
      let normal = polygon.plane?.normal;
      if (!normal) {
        const raw = cross(sub(points[1], points[0]), sub(points[2], points[0]));
        const length = Math.hypot(...raw);
        if (length < 1e-12) continue;
        normal = scale(raw, 1 / length);
      }
      triangles.push({
        points,
        normal: [...normal],
        faceIndex: polygon.faceIndex,
        materialId: polygon.materialId ?? null,
        faceTexture: cloneFaceTexture(polygon.faceTexture),
      });
    }
  }
  return triangles;
};

// Unique edges of a polygon soup (rounded key dedupes split
// copies). Intersection results draw these: target edges inside
// the volume plus the cap outline where the volume surface cuts
// the target — boundary edges included, unlike segment clipping
// against the volume BSP, which misclassifies flush edges.
const polygonEdgeSegments = (polygons) => {
  const seen = new Set();
  const segments = [];
  for (const polygon of polygons) {
    polygon.vertices.forEach((a, i) => {
      const b = polygon.vertices[(i + 1) % polygon.vertices.length];
      const keyOf = (p) => p.map((c) => Math.round(c / 1e-6)).join(',');
      const key = [keyOf(a), keyOf(b)].sort().join('|');
      if (seen.has(key)) return;
      seen.add(key);
      segments.push([clonePoint(a), clonePoint(b)]);
    });
  }
  return segments;
};

// Boolean result for one target mesh in a common space: keep only
// the part inside every Intersection entry, then subtract every
// mask volume — ((target ∩ I…) − M…). Either list may be empty.
// An Intersection entry is one volume mesh, or an ARRAY of volume
// meshes meaning their union (a group Intersection volume: keep
// the part inside ANY of them); separate entries narrow.
export const booleanMeshes = (target, { intersections = [], masks = [] } = {}) => {
  let polygons = meshToPolygons(target);
  let edges = meshEdgeSegments(target);
  for (const entry of intersections) {
    if (!polygons.length) break;
    const volumes = (Array.isArray(entry) ? entry : [entry])
      .filter((volume) => volume?.vertices?.length && volume?.faces?.length);
    if (!volumes.length) {
      polygons = [];
      edges = [];
      break;
    }
    if (volumes.length === 1) {
      const [volume] = volumes;
      // Bounds that miss entirely: the intersection is empty.
      const resultBox = bboxOfPoints(polygons.flatMap((p) => p.vertices));
      if (!bboxesOverlap(resultBox, bboxOfPoints(volume.vertices))) {
        polygons = [];
        edges = [];
        break;
      }
      polygons = intersectPolygons(
        polygons, meshToPolygons(volume, () => -1, () => null),
      ).polygons;
    } else {
      // Union set: intersect a fresh clone of the current result
      // with each volume, then union the pieces (disjoint pieces
      // just concatenate; overlapping pieces resolve through the
      // union so no surface doubles).
      let kept = [];
      for (const volume of volumes) {
        const resultBox = bboxOfPoints(polygons.flatMap((p) => p.vertices));
        if (!bboxesOverlap(resultBox, bboxOfPoints(volume.vertices))) continue;
        const piece = intersectPolygons(
          polygons.map((polygon) => polygon.clone()),
          meshToPolygons(volume, () => -1, () => null),
        ).polygons;
        if (!piece.length) continue;
        if (!kept.length) {
          kept = piece;
          continue;
        }
        const keptBox = bboxOfPoints(kept.flatMap((p) => p.vertices));
        const pieceBox = bboxOfPoints(piece.flatMap((p) => p.vertices));
        const disjoint = [0, 1, 2].some(
          (axis) => keptBox.max[axis] < pieceBox.min[axis]
            || pieceBox.max[axis] < keptBox.min[axis],
        );
        kept = disjoint ? kept.concat(piece) : unionPolygons(kept, piece);
      }
      polygons = kept;
    }
    edges = polygonEdgeSegments(polygons);
  }
  for (const mask of masks) {
    if (!polygons.length) break;
    // A mask whose bounds miss the current result entirely cuts
    // nothing — skip the BSP work (and its polygon splitting).
    const resultBox = bboxOfPoints(polygons.flatMap((p) => p.vertices));
    if (!bboxesOverlap(resultBox, bboxOfPoints(mask.vertices))) continue;
    const result = subtractPolygons(
      polygons, meshToPolygons(mask, () => -1, () => null),
    );
    polygons = result.polygons;
    edges = edges.flatMap((seg) => clipSegmentOutside(seg, result.maskBsp));
  }
  const triangles = polygonsToTriangles(polygons);
  return {
    triangles,
    edges: polygons.length ? mergeCollinearSegments(edges) : [],
    volume: triangles.reduce((sum, t) => sum + triangleVolume(t.points), 0),
  };
};

// target mesh minus every mask mesh, all in a common space.
export const subtractMeshes = (target, masks) => (
  booleanMeshes(target, { masks })
);

// target mesh kept only inside every Intersection entry (a mesh,
// or an array of meshes meaning their union).
export const intersectMeshes = (target, volumes) => (
  booleanMeshes(target, { intersections: volumes })
);

// Every mesh unioned into one solid, sequentially, all in a
// common space. Each input is one closed solid (the caller splits
// multi-shell objects into their shells first); faceMaterials on
// the inputs carry onto the result surface. Disjoint solids stay
// as separate shells in the one result — their polygons pass
// through unsplit when the bounds miss entirely. Returns
// { triangles, volume } like subtractMeshes (no edge list: the
// editable mesh welded from the triangles carries its own edges,
// intersection curves included).
// Solids modelled to sit flush against each other rarely share
// exact coordinates: cleave/rounding dust leaves their touching
// faces a fraction of a millimetre apart or overlapping, and
// BSP union of near-coplanar faces explodes into sliver pieces
// (Group 3 of Sampson's scene: five flush boxes, faces ~0.8mm
// off coplanar — union crashed on a degenerate split piece, and
// with that fixed, hung). Snap coordinate values that nearly
// coincide across different input meshes to their cluster mean,
// so intended-coincident planes become exactly coincident,
// which the BSP handles cleanly. Only cross-mesh clusters snap
// (a mesh's own thin features keep their coordinates), cluster
// diameter is capped so dense coordinate sets can't chain, and
// the move is at most ~1mm. Returns new meshes; inputs untouched.
const SNAP_TOLERANCE = 2e-3;
const snapNearCoincidentCoordinates = (meshes) => {
  if (meshes.length < 2) return meshes;
  const maps = [0, 1, 2].map((axis) => {
    const owners = new Map();
    meshes.forEach((mesh, meshIndex) => {
      for (const vertex of mesh.vertices) {
        const value = vertex[axis];
        if (!Number.isFinite(value)) continue;
        if (!owners.has(value)) owners.set(value, new Set());
        owners.get(value).add(meshIndex);
      }
    });
    const values = [...owners.keys()].sort((a, b) => a - b);
    const clusters = [];
    for (const value of values) {
      const cluster = clusters[clusters.length - 1];
      if (cluster && value - cluster[0] <= SNAP_TOLERANCE) {
        cluster.push(value);
      } else {
        clusters.push([value]);
      }
    }
    const map = new Map();
    for (const cluster of clusters) {
      const meshCount = new Set(
        cluster.flatMap((value) => [...owners.get(value)]),
      ).size;
      if (cluster.length < 2 || meshCount < 2) continue;
      const mean = cluster.reduce((sum, v) => sum + v, 0) / cluster.length;
      for (const value of cluster) map.set(value, mean);
    }
    return map;
  });
  if (maps.every((map) => !map.size)) return meshes;
  return meshes.map((mesh) => ({
    ...mesh,
    vertices: mesh.vertices.map((vertex) => vertex.map(
      (value, axis) => maps[axis].get(value) ?? value,
    )),
  }));
};

export const unionMeshes = (meshes) => {
  const solids = snapNearCoincidentCoordinates(
    (meshes ?? []).filter((mesh) => mesh?.faces?.length),
  );
  if (!solids.length) return { triangles: [], volume: 0 };
  let polygons = orientPolygonsOutward(meshToPolygons(solids[0]));
  for (const mesh of solids.slice(1)) {
    const next = orientPolygonsOutward(meshToPolygons(mesh));
    if (!next.length) continue;
    if (!polygons.length) {
      polygons = next;
      continue;
    }
    // Bounds that miss entirely: nothing to resolve, keep both
    // shells exactly as they are (no BSP plane splitting).
    const resultBox = bboxOfPoints(polygons.flatMap((p) => p.vertices));
    const nextBox = bboxOfPoints(next.flatMap((p) => p.vertices));
    const disjoint = [0, 1, 2].some(
      (axis) => resultBox.max[axis] < nextBox.min[axis]
        || nextBox.max[axis] < resultBox.min[axis],
    );
    polygons = disjoint
      ? polygons.concat(next)
      : unionPolygons(polygons, next);
  }
  const triangles = polygonsToTriangles(polygons);
  return {
    triangles,
    volume: triangles.reduce((sum, t) => sum + triangleVolume(t.points), 0),
  };
};
