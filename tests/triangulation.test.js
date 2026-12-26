// Concave-face triangulation (v1.40.1): Cleanup merging coplanar
// faces can produce a concave n-gon (Box 5's top/bottom become
// 10-gons). A fan from vertex 0 fills the notch — faces the user
// never made. triangulatePolygon ear-clips instead; rendering,
// CSG output, picking geometry and volume all route through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createMesh, isWatertight, signedVolume, triangulateFace,
  triangulatePolygon,
} from '../src/model/mesh-data.js';
import { cleanupMesh } from '../src/model/operations.js';
import { subtractMeshes } from '../src/model/csg.js';
import { deserializeScene } from '../src/model/scene-model.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

const polygonArea = (points) => {
  const normal = [0, 0, 0];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    normal[0] += (p[1] - q[1]) * (p[2] + q[2]);
    normal[1] += (p[2] - q[2]) * (p[0] + q[0]);
    normal[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  return Math.hypot(...normal) / 2;
};

const triangleArea = ([a, b, c]) => {
  const u = b.map((v, axis) => v - a[axis]);
  const v = c.map((w, axis) => w - a[axis]);
  return Math.hypot(
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ) / 2;
};

// Point-in-polygon in the dominant-axis projection (boundary
// counts as inside).
const centroidInside = (points, triangle) => {
  const normal = [0, 0, 0];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    normal[0] += (p[1] - q[1]) * (p[2] + q[2]);
    normal[1] += (p[2] - q[2]) * (p[0] + q[0]);
    normal[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  const drop = normal.indexOf(normal.reduce(
    (best, c) => (Math.abs(c) > Math.abs(best) ? c : best), 0,
  ));
  const flat = (p) => p.filter((_, axis) => axis !== drop);
  const ring = points.map(flat);
  const centroid = flat(triangle[0].map(
    (_, axis) => (triangle[0][axis] + triangle[1][axis]
      + triangle[2][axis]) / 3,
  ));
  let inside = false;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    // On an edge counts as inside.
    const cross = (centroid[0] - a[0]) * (b[1] - a[1])
      - (centroid[1] - a[1]) * (b[0] - a[0]);
    const dot = (centroid[0] - a[0]) * (centroid[0] - b[0])
      + (centroid[1] - a[1]) * (centroid[1] - b[1]);
    if (Math.abs(cross) < 1e-12 && dot <= 1e-12) inside = true;
    if ((a[1] > centroid[1]) !== (b[1] > centroid[1])) {
      const x = a[0] + ((centroid[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
      if (centroid[0] < x) inside = !inside;
    }
  });
  return inside;
};

const assertTriangulationExact = (points) => {
  const triangles = triangulatePolygon(points)
    .map((triangle) => triangle.map((i) => points[i]));
  const area = triangles.reduce((sum, tri) => sum + triangleArea(tri), 0);
  assert.ok(
    close(area, polygonArea(points), 1e-7 * Math.max(1, polygonArea(points))),
    `triangulated area ${area} != polygon area ${polygonArea(points)}`,
  );
  for (const tri of triangles) {
    assert.ok(centroidInside(points, tri), 'triangle centroid outside polygon');
  }
  return triangles;
};

test('concave L polygon ear-clips: area exact, no centroid in the notch', () => {
  // L shape, area 3 (2x2 minus 1x1 notch). A fan from vertex 0
  // would cover the notch and measure 4.
  const points = [
    [0, 0, 0], [2, 0, 0], [2, 1, 0],
    [1, 1, 0], [1, 2, 0], [0, 2, 0],
  ];
  const triangles = assertTriangulationExact(points);
  assert.equal(triangles.length, 4);
  // Reversed winding triangulates the same surface.
  assertTriangulationExact([...points].reverse());
});

test('convex and non-planar quad keep the fan diagonal', () => {
  assert.deepEqual(
    triangulatePolygon([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]),
    [[0, 1, 2], [0, 2, 3]],
  );
  assert.deepEqual(
    triangulatePolygon([[0, 0, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0]]),
    [[0, 1, 2], [0, 2, 3]],
  );
});

test('cleaned Box 5: every face triangulates to its own area', () => {
  const scene = deserializeScene(JSON.parse(readFileSync(
    new URL('./fixtures/cleanup-box5.json', import.meta.url), 'utf8',
  )));
  const node = scene.nodes.n54;
  const result = cleanupMesh(node.mesh, {
    defaultMaterialId: node.materialId,
  });
  assert.equal(result.mesh.vertices.length, 20);
  assert.equal(result.mesh.faces.length, 12);
  assert.ok(isWatertight(result.mesh));
  assert.ok(close(signedVolume(result.mesh), signedVolume(node.mesh), 1e-6));
  // The merged top/bottom are concave 10-gons — the exact faces
  // that rendered with a filled notch before the fix.
  assert.ok(result.mesh.faces.some((face) => face.length === 10));
  for (const face of result.mesh.faces) {
    const points = face.map((vi) => result.mesh.vertices[vi]);
    assertTriangulationExact(points);
    // triangulateFace agrees, in vertex indices.
    const viaFace = triangulateFace(result.mesh, face);
    assert.equal(viaFace.length, triangulatePolygon(points).length);
  }
});

test('CSG output ear-clips: concave prism subtracts cleanly', () => {
  // L-cross-section prism (concave caps), volume = area 3 * height 2.
  const ring = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
  const vertices = [
    ...ring.map(([x, z]) => [x, 0, z]),
    ...ring.map(([x, z]) => [x, 2, z]),
  ];
  const faces = [
    [0, 1, 2, 3, 4, 5], // bottom (-y)
    [11, 10, 9, 8, 7, 6], // top (+y)
    ...ring.map((_, i) => {
      const next = (i + 1) % ring.length;
      return [i, i + 6, next + 6, next];
    }),
  ];
  const prism = createMesh(vertices, faces);
  assert.ok(isWatertight(prism));
  assert.ok(close(signedVolume(prism), 6));
  // Subtracting a far-away mask passes the prism through CSG
  // polygon -> triangle conversion; volume must stay 6, not the
  // fan-filled 8.
  const far = createMesh(
    [[10, 0, 10], [11, 0, 10], [11, 1, 10], [10, 1, 10],
      [10, 0, 11], [11, 0, 11], [11, 1, 11], [10, 1, 11]],
    [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6],
      [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]],
  );
  const result = subtractMeshes(prism, [far]);
  assert.ok(close(result.volume, 6, 1e-6), `volume ${result.volume}`);
});

test('rendering routes through ear clipping, no fan remains', () => {
  const view = readFileSync(
    new URL('../src/view/three-view.js', import.meta.url), 'utf8',
  );
  assert.match(view, /triangulateFace\(mesh, face\)/);
  assert.match(view, /triangulateFace\(node\.mesh, ring\)/);
  assert.doesNotMatch(view, /\[face\[0\], face\[i\]/);
  assert.doesNotMatch(view, /\[ring\[0\], ring\[i\]/);
});

test('cleanup Box 5 cleave x4 (n69): counts, volume, watertight, centroids', () => {
  const scene = deserializeScene(JSON.parse(readFileSync(
    new URL('./fixtures/cleanup-box5-cleave.json', import.meta.url), 'utf8',
  )));
  const node = scene.nodes.n69;
  assert.equal(node.mesh.vertices.length, 12);
  assert.equal(node.mesh.faces.length, 9);
  const beforeVolume = signedVolume(node.mesh);
  const result = cleanupMesh(node.mesh, {
    defaultMaterialId: node.materialId,
  });
  assert.equal(result.changed, true);
  assert.equal(result.mesh.vertices.length, 10);
  assert.equal(result.mesh.faces.length, 7);
  assert.equal(result.removedVertices, 2);
  assert.equal(result.dissolvedSeams, 2);
  assert.ok(isWatertight(result.mesh));
  assert.ok(close(signedVolume(result.mesh), beforeVolume, 1e-6),
    `volume ${signedVolume(result.mesh)} != ${beforeVolume}`);
  // Top/bottom merge into reflex pentagons; every face (pentagons
  // included) triangulates to its own area with centroids inside.
  const pentagons = result.mesh.faces.filter((face) => face.length === 5);
  assert.equal(pentagons.length, 2);
  for (const face of result.mesh.faces) {
    assertTriangulationExact(face.map((vi) => result.mesh.vertices[vi]));
  }
});

test('reflex pentagon triangulates exact: both windings, all dominant axes', () => {
  // The cleaned n69 top face [6,2,1,5,9], reflex at vertex 5.
  const scene = deserializeScene(JSON.parse(readFileSync(
    new URL('./fixtures/cleanup-box5-cleave.json', import.meta.url), 'utf8',
  )));
  const node = scene.nodes.n69;
  const { mesh } = cleanupMesh(node.mesh, {
    defaultMaterialId: node.materialId,
  });
  const pentagon = mesh.faces.find((face) => face.length === 5);
  const points = pentagon.map((vi) => mesh.vertices[vi]);
  // Cyclic axis permutations put the dominant normal on Y, Z, X;
  // reversal flips winding. Every combination must stay exact.
  const permutations = [
    ([x, y, z]) => [x, y, z],
    ([x, y, z]) => [y, z, x],
    ([x, y, z]) => [z, x, y],
  ];
  for (const permute of permutations) {
    const moved = points.map(permute);
    assertTriangulationExact(moved);
    assertTriangulationExact([...moved].reverse());
    // Every ring rotation (fan/ear start point) too.
    for (let start = 1; start < moved.length; start += 1) {
      assertTriangulationExact(
        [...moved.slice(start), ...moved.slice(0, start)],
      );
    }
  }
});
