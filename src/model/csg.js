// Boolean difference (target MINUS mask volumes, for mask
// rendering) and boolean union (several solids as one, for the
// Union command), via a classic BSP-tree CSG (the algorithm from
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
// cavity surface that came from a mask (picking treats it as object).
// materialId is the source face's material override (null for cavity
// surface, which renders/bakes as the target's default material).
// Rendering recomputes this from the live transforms on every
// rebuild and never modifies the model meshes; meshFromTriangles
// below converts a result back into an editable mesh for Bake Mask
// and Union (src/model/scene-model.js), the places a boolean
// becomes permanent.

import { triangulatePolygon } from './mesh-data.js';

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

// Plane: normal · p = w, normal unit length.
const planeFromPoints = (a, b, c) => {
  const normal = cross(sub(b, a), sub(c, a));
  const length = Math.hypot(...normal);
  if (length < 1e-12) return null;
  const unit = scale(normal, 1 / length);
  return { normal: unit, w: dot(unit, a) };
};
const flipPlane = (plane) => ({ normal: scale(plane.normal, -1), w: -plane.w });

class Polygon {
  constructor(vertices, faceIndex = -1, materialId = null) {
    this.vertices = vertices;
    this.faceIndex = faceIndex;
    this.materialId = materialId;
    this.plane = planeFromPoints(vertices[0], vertices[1], vertices[2]);
  }

  clone() {
    const copy = new Polygon(this.vertices.map(clonePoint), this.faceIndex, this.materialId);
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

// Split `polygon` by `plane`, distributing the pieces into the four
// lists. Coplanar polygons go by whether they face the same way.
const splitPolygon = (polygon, plane, coplanarFront, coplanarBack, front, back) => {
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
  if (frontVerts.length >= 3) front.push(new Polygon(frontVerts, polygon.faceIndex, polygon.materialId));
  if (backVerts.length >= 3) back.push(new Polygon(backVerts, polygon.faceIndex, polygon.materialId));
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
  const a = new Node(orientPolygonsOutward(aPolygons));
  const b = new Node(orientPolygonsOutward(bPolygons));
  a.clipTo(b);
  b.clipTo(a);
  b.invert();
  b.clipTo(a);
  b.invert();
  a.build(b.allPolygons());
  return a.allPolygons();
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
  }
  const stitched = stitchTJunctions(vertices, faces, faceMaterials);
  return { vertices, faces: stitched.faces, faceMaterials: stitched.faceMaterials };
};

// BSP splitting leaves T-junctions: a vertex of one triangle lying
// in the middle of a neighbour's edge, so directed edges don't pair
// up and the mesh isn't watertight. Split any triangle whose edge
// passes through an existing vertex into two, repeating until no
// T-junctions remain (splits can expose new ones). Vertices are
// bucketed in a uniform grid so each edge only tests nearby points.
const stitchTJunctions = (vertices, faces, faceMaterials = []) => {
  if (!vertices.length || !faces.length) return { faces, faceMaterials };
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
  for (let pass = 0; pass < 32; pass += 1) {
    let splits = 0;
    const next = [];
    const nextMaterials = [];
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
        splits += 1;
      } else {
        next.push(face);
        nextMaterials.push(currentMaterials[faceIndex]);
      }
    });
    current = next;
    currentMaterials = nextMaterials;
    if (!splits) break;
  }
  // Splitting can duplicate a neighbour; drop exact duplicates.
  const seen = new Set();
  const keptFaces = [];
  const keptMaterials = [];
  current.forEach((face, index) => {
    const key = face.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    keptFaces.push(face);
    keptMaterials.push(currentMaterials[index]);
  });
  return { faces: keptFaces, faceMaterials: keptMaterials };
};

const polygonsToTriangles = (polygons) => {
  const triangles = [];
  for (const polygon of polygons) {
    // Ear-clipped: a concave CSG result polygon (or a concave
    // input face passing through) must not fan across its notch
    // into the rendered/baked surface.
    for (const triangle of triangulatePolygon(polygon.vertices)) {
      triangles.push({
        points: triangle.map((i) => clonePoint(polygon.vertices[i])),
        normal: [...polygon.plane.normal],
        faceIndex: polygon.faceIndex,
        materialId: polygon.materialId ?? null,
      });
    }
  }
  return triangles;
};

// target mesh minus every mask mesh, all in a common space.
export const subtractMeshes = (target, masks) => {
  let polygons = meshToPolygons(target);
  let edges = meshEdgeSegments(target);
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

// Every mesh unioned into one solid, sequentially, all in a
// common space. Each input is one closed solid (the caller splits
// multi-shell objects into their shells first); faceMaterials on
// the inputs carry onto the result surface. Disjoint solids stay
// as separate shells in the one result — their polygons pass
// through unsplit when the bounds miss entirely. Returns
// { triangles, volume } like subtractMeshes (no edge list: the
// editable mesh welded from the triangles carries its own edges,
// intersection curves included).
export const unionMeshes = (meshes) => {
  const solids = (meshes ?? []).filter((mesh) => mesh?.faces?.length);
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
