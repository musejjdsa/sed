// Cleave: Face mode is two-point (v1.9.0) — ghost vertex on the
// nearest visible edge, click, dotted line, click a second edge,
// face splits between the points. Object mode keeps JED's sector
// cleave (v1.6.0): drag a line in an ortho pane, release cuts the
// selected object(s) into two objects each along its plane.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import {
  cleavePlaneFromLine, planeDistance, halfSpaceBoxMesh, nearestPointOnSegment2D,
  nearestEdgePoint2D, snapEdgeParameter, alignmentSnapEdgeParameter,
  midpointSnapEdgeParameter, resolveFaceCleaveSnap,
  resolveObjectCleaveEndpoint, objectCleaveSnapStatus,
  segmentIntersection2D, nearestEdgeIntersection2D,
  clipMeshByPlane,
} from '../src/model/cleave.js';
import { cleaveFace, cleaveFaceBetween } from '../src/model/operations.js';
import {
  createBoxMesh, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import {
  createScene, addBox, addReference, groupNodes, cleaveObjects,
  cleaveFaceElement, cleaveFaceBetweenPoints, masksApplyingTo, parentOf,
} from '../src/model/scene-model.js';

const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
// Front view: out of screen is +Z. A left-to-right drag along +X
// at height y has its positive (left-of-drag) side up (+Y).
const frontPlane = (a, b) => cleavePlaneFromLine(a, b, [0, 0, 1]);

test('cleave plane: normal points left of the drag direction', () => {
  const plane = frontPlane([-2, 0.5, 0], [2, 0.5, 0]);
  assert.deepEqual(plane.normal, [0, 1, 0]);
  assert.ok(close(planeDistance(plane, [0, 1, 0]), 0.5));
  assert.ok(close(planeDistance(plane, [0, 0, 0]), -0.5));
  // Dragging right-to-left flips the positive side.
  const flipped = frontPlane([2, 0.5, 0], [-2, 0.5, 0]);
  assert.deepEqual(flipped.normal, [0, -1, 0]);
  // Degenerate line: no plane.
  assert.equal(frontPlane([0, 0, 0], [0, 0, 0]), null);
});

test('half-space box winds outward and covers one side', () => {
  const plane = frontPlane([-2, 0, 0], [2, 0, 0]); // y = 0, +Y positive
  const box = halfSpaceBoxMesh(plane, 1, 10);
  assert.ok(signedVolume(box) > 0, 'outward winding');
  assert.ok(box.vertices.every((v) => v[1] >= -1e-9),
    'positive box stays on the positive side');
});

test('face cleave: off-center line splits quad, watertight', () => {
  const mesh = createBoxMesh(2, 2, 2);
  // Front face (index 0, z=1) cut by plane x = 0.5 (dragged
  // bottom-to-top in Front view, positive side = -X... normal
  // from cleavePlaneFromLine([0.5,-2,0],[0.5,2,0]) is [-1,0,0]).
  const plane = frontPlane([0.5, -2, 0], [0.5, 2, 0]);
  const result = cleaveFace(mesh, 0, plane);
  assert.ok(result);
  assert.equal(result.mesh.faces.length, 7, 'one face became two');
  assert.ok(isWatertight(result.mesh),
    'crossed-edge vertices propagated to neighbours');
  assert.ok(close(signedVolume(result.mesh), 8), 'volume unchanged');
  const halves = result.newFaceIndices.map((i) => result.mesh.faces[i]);
  assert.ok(halves.every((half) => half.length === 4), 'two quads');
  // Positive half is the wide part (x from -1 to 0.5).
  const positive = result.mesh.faces[result.positiveFaceIndex];
  const xs = positive.map((vi) => result.mesh.vertices[vi][0]);
  assert.ok(close(Math.min(...xs), -1) && close(Math.max(...xs), 0.5));
  // Original mesh untouched (clone semantics).
  assert.equal(mesh.faces.length, 6);
});

test('face cleave: diagonal vertex-to-vertex and angled lines', () => {
  const mesh = createBoxMesh(2, 2, 2);
  // Plane x + y = 0 through front-face corners (-1,1) and (1,-1).
  const diagonal = cleaveFace(mesh, 0, frontPlane([-1, 1, 0], [1, -1, 0]));
  assert.ok(diagonal, 'corner-to-corner cleave works');
  assert.equal(diagonal.mesh.vertices.length, 8, 'no new vertices needed');
  assert.ok(diagonal.newFaceIndices.every(
    (i) => diagonal.mesh.faces[i].length === 3,
  ), 'two triangles');
  assert.ok(isWatertight(diagonal.mesh));

  // Angled line across a corner: triangle + pentagon.
  const corner = cleaveFace(mesh, 0, frontPlane([-0.5, 1.5, 0], [1.5, -0.5, 0])); // plane x + y = 1
  assert.ok(corner);
  const sizes = corner.newFaceIndices
    .map((i) => corner.mesh.faces[i].length).sort();
  assert.deepEqual(sizes, [3, 5]);
  assert.ok(isWatertight(corner.mesh));
});

test('face cleave: miss, touch, and coplanar are no-ops', () => {
  const mesh = createBoxMesh(2, 2, 2);
  // Plane x = 5 misses the front face entirely.
  assert.equal(cleaveFace(mesh, 0, frontPlane([5, -2, 0], [5, 2, 0])), null);
  // Plane x = 1 coincides with the right edge: touch only.
  assert.equal(cleaveFace(mesh, 0, frontPlane([1, -2, 0], [1, 2, 0])), null);
  // Plane through one corner only (x + y = 2 touches (1,1)).
  assert.equal(cleaveFace(mesh, 0, {
    normal: [Math.SQRT1_2, Math.SQRT1_2, 0], w: Math.SQRT2,
  }), null);
  // Plane in the face itself (z = 1).
  assert.equal(cleaveFace(mesh, 0, { normal: [0, 0, 1], w: 1 }), null);
  // Edge-on face parallel to the plane but offset: top face (y=1)
  // vs plane y = 0.5 — plane never crosses the polygon ring
  // usefully (all ring vertices on one side).
  assert.equal(cleaveFace(mesh, 4, frontPlane([-2, 0.5, 0], [2, 0.5, 0])), null);
});

test('face cleave through scene element honours node transform', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [2, 1, 0] });
  scene.nodes[cube].rotationDeg = [0, 90, 0];
  // World plane x = 2.5 cuts the rotated cube; face 0 (local +Z,
  // now facing +X) is perpendicular... use local top face instead:
  // world plane y = 1.5 (horizontal) across the top face ring is
  // coplanar-offset, so cleave the local front face with a world
  // plane z = 0.5: in local space that is x = -0.5-ish chord.
  const result = cleaveFaceElement(
    scene,
    { kind: 'face', nodeId: cube, index: 0 },
    { normal: [0, 0, 1], w: 0.5 },
  );
  assert.ok(result, 'rotated node face cleaved');
  assert.equal(scene.nodes[cube].mesh.faces.length, 7);
  assert.ok(isWatertight(scene.nodes[cube].mesh));
  assert.ok(close(signedVolume(scene.nodes[cube].mesh), 8));
});

test('two-point cleave through scene element honours node transform', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [2, 1, 0] });
  scene.nodes[cube].rotationDeg = [0, 90, 0];
  // Edge descriptors are mesh-local, so rotation/position of the
  // node don't enter into the split.
  const result = cleaveFaceBetweenPoints(scene,
    { kind: 'face', nodeId: cube, index: 0 },
    { a: 4, b: 5, t: 0.5 }, { a: 6, b: 7, t: 0.5 });
  assert.ok(result);
  assert.equal(scene.nodes[cube].mesh.faces.length, 7);
  assert.ok(isWatertight(scene.nodes[cube].mesh));
  assert.ok(close(signedVolume(scene.nodes[cube].mesh), 8));
});

test('object cleave: corner cut, volumes sum, both halves kept', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const color = scene.nodes[cube].color;
  // Diagonal plane x + y = 2 in world (dragged in Front view from
  // top edge to right edge, positive side = top-right corner).
  const plane = frontPlane([0, 2, 0], [2, 0, 0]);
  const result = cleaveObjects(scene, [cube], plane);
  assert.ok(result);
  assert.equal(result.cleaved.length, 1);
  const [entry] = result.cleaved;
  assert.equal(entry.id, cube, 'original keeps its id');
  const original = scene.nodes[cube];
  const piece = scene.nodes[entry.newId];
  assert.ok(piece, 'second half exists');
  assert.equal(original.name, 'Cube');
  assert.equal(piece.name, 'Cube cleave');
  assert.equal(piece.color, color);
  assert.deepEqual(piece.position, [0, 1, 0], 'transform preserved');
  assert.equal(parentOf(scene, entry.newId), null);
  assert.deepEqual(scene.roots, [cube, entry.newId], 'sibling beside original');
  const vOriginal = signedVolume(original.mesh);
  const vPiece = signedVolume(piece.mesh);
  assert.ok(close(vOriginal + vPiece, 8, 1e-6),
    `volumes sum to original: ${vOriginal} + ${vPiece}`);
  assert.ok(vPiece < vOriginal, 'positive half is the corner piece');
  assert.ok(close(vPiece, 1, 1e-6), `corner tetra-ish prism volume ${vPiece}`);
  assert.ok(isWatertight(original.mesh) && isWatertight(piece.mesh));
  // Polygon clipping, not CSG triangulation: the corner piece is
  // a prism (2 triangles + 3 quads incl. cap), the remainder has
  // pentagon front/back and quad sides incl. cap.
  assert.deepEqual(piece.mesh.faces.map((f) => f.length).sort(),
    [3, 3, 4, 4, 4]);
  assert.deepEqual(original.mesh.faces.map((f) => f.length).sort(),
    [4, 4, 4, 4, 4, 5, 5]);
  assert.deepEqual(result.resultIds, [entry.newId]);
});


// Extruded polygon prism (front ring CCW at z=depth/2) for
// non-convex cleave tests.
const prismMesh = (polygon, depth = 2) => {
  const n = polygon.length;
  const vertices = [
    ...polygon.map(([x, y]) => [x, y, -depth / 2]),
    ...polygon.map(([x, y]) => [x, y, depth / 2]),
  ];
  const faces = [
    polygon.map((_, i) => n + i), // front
    polygon.map((_, i) => n - 1 - i), // back
  ];
  polygon.forEach((_, i) => {
    const next = (i + 1) % n;
    faces.push([i, next, n + next, n + i]);
  });
  return { vertices, faces };
};

const eulerCharacteristic = (mesh) => {
  const edges = new Set();
  for (const face of mesh.faces) {
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      edges.add(a < b ? `${a}:${b}` : `${b}:${a}`);
    });
  }
  return mesh.vertices.length - edges.size + mesh.faces.length;
};

const assertClosedSolid = (mesh, components = 1) => {
  assert.ok(isWatertight(mesh), 'watertight, consistently wound');
  assert.equal(eulerCharacteristic(mesh), 2 * components, 'Euler characteristic');
  const used = new Set(mesh.faces.flat());
  assert.equal(used.size, mesh.vertices.length, 'no orphan vertices');
};

test('object cleave: horizontal cut keeps every face a quad', () => {
  // Sampson's case: a straight horizontal cleave through a box
  // used to triangulate all surfaces via CSG. Polygon clipping
  // leaves two plain boxes.
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [-1, 1, 0] });
  const result = cleaveObjects(scene, [cube], frontPlane([-3, 0.75, 0], [1, 0.75, 0]));
  assert.ok(result);
  const original = scene.nodes[cube];
  const piece = scene.nodes[result.cleaved[0].newId];
  for (const half of [original, piece]) {
    assert.equal(half.mesh.vertices.length, 8);
    assert.deepEqual(half.mesh.faces.map((f) => f.length), [4, 4, 4, 4, 4, 4],
      'all quads, cap included');
    assertClosedSolid(half.mesh);
  }
  assert.ok(close(signedVolume(original.mesh), 3), 'bottom slice 2*2*0.75');
  assert.ok(close(signedVolume(piece.mesh), 5), 'top slice 2*2*1.25');
});

test('clip: untouched faces preserved, vertices only at crossings', () => {
  const mesh = createBoxMesh(2, 2, 2);
  const clipped = clipMeshByPlane(mesh, { normal: [0, 1, 0], w: -0.25 });
  assert.ok(clipped);
  assert.deepEqual(clipped.capLoops, { negative: 1, positive: 1 });
  // Bottom face of the negative half is the original bottom ring
  // (indices remapped only because pruned top vertices preceded
  // some retained ones); geometry and ring order are verbatim.
  const bottom = clipped.negative.faces.find((face) => face.every(
    (vi) => clipped.negative.vertices[vi][1] === -1,
  ));
  assert.deepEqual(bottom.map((vi) => clipped.negative.vertices[vi]),
    [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]);
  // New vertices lie exactly in the plane; retained originals are
  // exact copies (no CSG float dust).
  for (const half of [clipped.negative, clipped.positive]) {
    for (const v of half.vertices) {
      assert.ok(mesh.vertices.some((o) => o.every((c, axis) => c === v[axis]))
        || v[1] === -0.25, `vertex ${v} original or on plane`);
    }
  }
  assert.equal(mesh.faces.length, 6, 'input untouched');
});

test('clip: non-convex L prism, watertight halves', () => {
  const mesh = prismMesh([[-1, -1], [1, -1], [1, 0], [0, 0], [0, 1], [-1, 1]]);
  assert.ok(close(signedVolume(mesh), 6));
  const clipped = clipMeshByPlane(mesh, { normal: [1, 0, 0], w: 0.5 });
  assert.ok(clipped);
  assertClosedSolid(clipped.negative);
  assertClosedSolid(clipped.positive);
  assert.ok(close(signedVolume(clipped.positive), 1), 'bottom-arm slice');
  assert.ok(close(signedVolume(clipped.negative), 5));
  assert.deepEqual(clipped.capLoops, { negative: 1, positive: 1 });
});

test('clip: U prism cut through both arms gives two cap loops', () => {
  const mesh = prismMesh([
    [-2, -1], [2, -1], [2, 2], [1, 2], [1, 0], [-1, 0], [-1, 2], [-2, 2],
  ]);
  assert.ok(close(signedVolume(mesh), 16));
  const clipped = clipMeshByPlane(mesh, { normal: [0, 1, 0], w: 1 });
  assert.ok(clipped);
  assert.deepEqual(clipped.capLoops, { negative: 2, positive: 2 },
    'one cap per arm');
  assertClosedSolid(clipped.negative, 1);
  assertClosedSolid(clipped.positive, 2); // two disjoint arm tops
  assert.ok(close(signedVolume(clipped.positive), 4));
  assert.ok(close(signedVolume(clipped.negative), 12));
});

test('clip: non-convex cap loop triangulates the cap only', () => {
  // Cutting an L prism across its extrusion axis makes the cap
  // the L cross-section itself: non-convex, so the cap (only)
  // triangulates; side faces stay quads.
  const mesh = prismMesh([[-1, -1], [1, -1], [1, 0], [0, 0], [0, 1], [-1, 1]]);
  const clipped = clipMeshByPlane(mesh, { normal: [0, 0, 1], w: 0 });
  assert.ok(clipped);
  for (const half of [clipped.negative, clipped.positive]) {
    assertClosedSolid(half);
    assert.ok(close(Math.abs(signedVolume(half)), 3));
    const sizes = half.faces.map((f) => f.length).sort();
    // 6 side quads + one original L cap (6-gon) + triangulated
    // cut cap (4 triangles for a hexagon).
    assert.deepEqual(sizes, [3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 6]);
  }
});

test('clip: coplanar/tangent/miss planes do not cut', () => {
  const mesh = createBoxMesh(2, 2, 2);
  assert.equal(clipMeshByPlane(mesh, { normal: [0, 1, 0], w: 1 }), null,
    'plane coincident with the top face');
  assert.equal(clipMeshByPlane(mesh, { normal: [0, 1, 0], w: 5 }), null,
    'miss');
  // Plane through opposite top/bottom edges (x = y): coplanar
  // edges form two sides of the cap; halves are triangular prisms.
  const diagonal = clipMeshByPlane(mesh, {
    normal: [Math.SQRT1_2, -Math.SQRT1_2, 0], w: 0,
  });
  assert.ok(diagonal);
  for (const half of [diagonal.negative, diagonal.positive]) {
    assertClosedSolid(half);
    assert.ok(close(signedVolume(half), 4));
    assert.deepEqual(half.faces.map((f) => f.length).sort(), [3, 3, 4, 4, 4]);
  }
});

test('object cleave: plane miss is a no-op, scene untouched', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const before = JSON.stringify(scene);
  // Plane x = 5, and plane x = 1 (tangent to the right face).
  assert.equal(cleaveObjects(scene, [cube], frontPlane([5, -2, 0], [5, 2, 0])), null);
  assert.equal(cleaveObjects(scene, [cube], frontPlane([1, 3, 0], [1, -1, 0])), null);
  assert.equal(JSON.stringify(scene), before, 'nothing mutated');
  // Reference planes are not cleavable.
  const ref = addReference(scene, { image: '', aspect: 1, width: 2 });
  assert.equal(cleaveObjects(scene, [ref], frontPlane([-2, 1, 0], [2, 1, 0])), null);
});

test('object cleave: group expands, halves stay in group', () => {
  const scene = createScene();
  const left = addBox(scene, { name: 'Left', position: [-2, 1, 0] });
  const right = addBox(scene, { name: 'Right', position: [2, 1, 0] });
  const group = groupNodes(scene, [left, right]);
  // Horizontal plane y = 1.5 cuts both cubes.
  const result = cleaveObjects(scene, [group], frontPlane([-5, 1.5, 0], [5, 1.5, 0]));
  assert.ok(result);
  assert.equal(result.cleaved.length, 2);
  assert.equal(scene.nodes[group].children.length, 4, 'halves join the group');
  for (const entry of result.cleaved) {
    assert.equal(parentOf(scene, entry.newId), group);
    const total = signedVolume(scene.nodes[entry.id].mesh)
      + signedVolume(scene.nodes[entry.newId].mesh);
    assert.ok(close(total, 8, 1e-6), `${entry.name} volumes sum`);
    // Positive (top) half is the smaller slice: 2*2*0.5 = 2.
    assert.ok(close(signedVolume(scene.nodes[entry.newId].mesh), 2, 1e-6));
  }
});

test('object cleave: mask halves keep masking; masks on cleaved clear', () => {
  const scene = createScene();
  const target = addBox(scene, { name: 'Target', position: [0, 1, 0] });
  const mask = addBox(scene, { name: 'Mask', position: [0, 1, 0], size: [1, 3, 3] });
  scene.nodes[mask].maskFor = target;
  // Cleave the mask in half (plane x = 0): both halves keep
  // masking the target, so the combined cut is unchanged.
  const cutMask = cleaveObjects(scene, [mask], frontPlane([0, 3, 0], [0, -1, 0]));
  assert.ok(cutMask);
  assert.deepEqual(new Set(masksApplyingTo(scene, target)),
    new Set([mask, cutMask.cleaved[0].newId]));
  assert.deepEqual(cutMask.clearedMaskIds, []);

  // Now cleave the target: masks pointing at it are cleared.
  const cutTarget = cleaveObjects(scene, [target], frontPlane([-3, 1, 0], [3, 1, 0]));
  assert.ok(cutTarget);
  assert.equal(cutTarget.clearedMaskIds.length, 2);
  assert.deepEqual(masksApplyingTo(scene, target), []);
  assert.deepEqual(masksApplyingTo(scene, cutTarget.cleaved[0].newId), []);
});

test('ghost vertex: nearest point on segment / nearest visible edge', () => {
  const hit = nearestPointOnSegment2D(30, 40, 0, 0, 100, 0);
  assert.ok(close(hit.t, 0.3) && close(hit.x, 30) && close(hit.dist, 40));
  // Clamps to the endpoint past the segment end, however far.
  const clamped = nearestPointOnSegment2D(500, -300, 0, 0, 100, 0);
  assert.equal(clamped.t, 1);
  assert.equal(clamped.x, 100);
  // Occluded edges never win, even when nearer.
  const edges = [
    { a: 0, b: 1, ax: 0, ay: 0, bx: 100, by: 0, visible: false },
    { a: 2, b: 3, ax: 0, ay: 50, bx: 100, by: 50, visible: true },
  ];
  const ghost = nearestEdgePoint2D(40, 5, edges);
  assert.equal(ghost.a, 2, 'ghost rides the nearest VISIBLE edge');
  assert.ok(close(ghost.t, 0.4));
  assert.equal(nearestEdgePoint2D(0, 0, edges.map(
    (e) => ({ ...e, visible: false }),
  )), null, 'no visible edge: no ghost');
});

test('ghost snap: grid along edge, Shift to corner, arc-length in perspective', () => {
  const base = {
    a: [-1, -1, 1], b: [1, -1, 1], // front-bottom edge of a 2m cube
    px: 0, py: 0, ax: 0, ay: 0, bx: 100, by: 0, cell: 1,
  };
  // Ortho grid snap: x = -0.4 (t 0.3) snaps to x = 0 (t 0.5).
  assert.ok(close(snapEdgeParameter({ ...base, t: 0.3, axes: [0, 1] }), 0.5));
  // Snap toggle off: free.
  assert.equal(snapEdgeParameter({
    ...base, t: 0.3, axes: [0, 1], gridSnap: false,
  }), 0.3);
  // Shift near an endpoint on screen: exact corner.
  assert.equal(snapEdgeParameter({
    ...base, t: 0.08, px: 6, py: 3, shiftKey: true,
  }), 0);
  assert.equal(snapEdgeParameter({
    ...base, t: 0.9, px: 95, py: 0, shiftKey: true,
  }), 1);
  // Shift far from corners: unchanged.
  assert.equal(snapEdgeParameter({
    ...base, t: 0.5, px: 50, py: 0, shiftKey: true,
  }), 0.5);
  // No axes (Perspective): distance along edge snaps to cells —
  // 0.3 * 2m = 0.6m snaps to 1m, t = 0.5.
  assert.ok(close(snapEdgeParameter({ ...base, t: 0.3 }), 0.5));
});

test('two-point face cleave: off-midpoint split, watertight, left half selected', () => {
  const mesh = createBoxMesh(2, 2, 2);
  // Front face ring [4,5,6,7]: bottom edge 4->5 at t 0.25
  // (x=-0.5), top edge 6->7 at t 0.75 (x=-0.5): vertical chord.
  const result = cleaveFaceBetween(mesh, 0,
    { a: 4, b: 5, t: 0.25 }, { a: 6, b: 7, t: 0.75 });
  assert.ok(result);
  assert.equal(result.mesh.faces.length, 7);
  assert.equal(result.insertedVertexIndices.length, 2, 'both vertices created');
  assert.ok(isWatertight(result.mesh), 'inserted vertices propagated');
  assert.ok(close(signedVolume(result.mesh), 8));
  assert.ok(result.newFaceIndices.every(
    (i) => result.mesh.faces[i].length === 4,
  ), 'two quads');
  // Directed bottom->top, left is -X: the narrow half (x -1..-0.5).
  const selected = result.mesh.faces[result.selectedFaceIndex];
  const xs = selected.map((vi) => result.mesh.vertices[vi][0]);
  assert.ok(close(Math.min(...xs), -1) && close(Math.max(...xs), -0.5));
  assert.equal(mesh.faces.length, 6, 'original untouched');
});

test('two-point face cleave: corner endpoints reuse vertices', () => {
  const mesh = createBoxMesh(2, 2, 2);
  // Diagonal corner 4 to corner 6 via endpoint parameters.
  const result = cleaveFaceBetween(mesh, 0,
    { a: 4, b: 5, t: 0 }, { a: 6, b: 7, t: 0 });
  assert.ok(result);
  assert.equal(result.mesh.vertices.length, 8, 'no vertices inserted');
  assert.deepEqual(result.insertedVertexIndices, []);
  assert.ok(result.newFaceIndices.every(
    (i) => result.mesh.faces[i].length === 3,
  ), 'two triangles');
  assert.ok(isWatertight(result.mesh));
});

test('two-point face cleave: same edge and degenerate chords refuse', () => {
  const mesh = createBoxMesh(2, 2, 2);
  assert.equal(cleaveFaceBetween(mesh, 0,
    { a: 4, b: 5, t: 0.25 }, { a: 5, b: 4, t: 0.5 }), null,
  'both points on the same edge');
  assert.equal(cleaveFaceBetween(mesh, 0,
    { a: 4, b: 5, t: 0 }, { a: 7, b: 4, t: 1 }), null,
  'both points resolve to corner 4');
  assert.equal(cleaveFaceBetween(mesh, 0,
    { a: 4, b: 5, t: 0.5 }, { a: 7, b: 4, t: 1 }), null,
  'chord along the bottom edge segment');
  assert.equal(cleaveFaceBetween(mesh, 0,
    { a: 0, b: 1, t: 0.5 }, { a: 6, b: 7, t: 0.5 }), null,
  'edge not on the face');
});

test('two-point face cleave: chord leaving a non-convex face refuses', () => {
  // L-shaped flat face; chord from the bottom-right arm to the
  // top arm crosses the notch.
  const mesh = {
    vertices: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [1, 2, 0], [0, 2, 0]],
    faces: [[0, 1, 2, 3, 4, 5]],
  };
  assert.equal(cleaveFaceBetween(mesh, 0,
    { a: 0, b: 1, t: 0.75 }, { a: 4, b: 5, t: 0.25 }), null);
  // A chord inside one arm works: bottom edge to the notch edge.
  const ok = cleaveFaceBetween(mesh, 0,
    { a: 0, b: 1, t: 0.75 }, { a: 2, b: 3, t: 0.5 });
  assert.ok(ok);
  assert.equal(ok.mesh.faces.length, 2);
});

test('store cleave: arm rules, two clicks split, undo restores exact mesh', () => {
  const store = new Store();
  const cube = addBox(store.scene, { name: 'Cube', position: [0, 1, 0] });
  // Vertex mode refuses.
  store.setMode('vertex');
  assert.equal(store.armCleave(), false);
  assert.match(store.status, /Face or Object mode/);
  // Face mode without a face refuses.
  store.setMode('face');
  assert.equal(store.armCleave(), false);
  assert.match(store.status, /Select a face first/);
  // Select front face and arm.
  store.selectElement('face', { nodeId: cube, index: 0 });
  assert.equal(store.armCleave(), true);
  assert.match(store.status, /click a point on a face edge/);
  const sceneBefore = JSON.stringify(store.scene);
  const undoDepth = store.undoStack.length;
  // First click places the marker; no scene change, no history.
  assert.deepEqual(store.placeFaceCleavePoint({ a: 4, b: 5, t: 0.25 }),
    { placed: true });
  assert.match(store.status, /another edge/);
  assert.equal(JSON.stringify(store.scene), sceneBefore);
  assert.equal(store.undoStack.length, undoDepth);
  // Same-edge second click refuses and keeps the first point.
  assert.equal(store.placeFaceCleavePoint({ a: 5, b: 4, t: 0.5 }), null);
  assert.match(store.status, /different edges/);
  assert.deepEqual(store.cleavePoint,
    { a: 4, b: 5, t: 0.25, midpoint: false, intersection: false });
  assert.equal(store.cleaveArmed, true);
  // Second click on the top edge splits, one undo step.
  const result = store.placeFaceCleavePoint({ a: 6, b: 7, t: 0.75 });
  assert.ok(result);
  assert.equal(store.cleaveArmed, false, 'disarms after the split');
  assert.equal(store.cleavePoint, null);
  assert.equal(store.undoStack.length, undoDepth + 1, 'one undo step');
  assert.equal(store.scene.nodes[cube].mesh.faces.length, 7);
  assert.equal(store.scene.nodes[cube].mesh.vertices.length, 10);
  assert.equal(store.selection.elements.length, 1, 'one resulting face selected');
  assert.equal(store.selection.face.index, result.selectedFaceIndex);
  assert.match(store.status, /Cleaved a face of Cube/);
  // Undo removes the edge AND both inserted vertices entirely.
  store.undo();
  assert.deepEqual(JSON.parse(JSON.stringify(store.scene)),
    JSON.parse(sceneBefore), 'exact pre-cleave scene restored');
  store.redo();
  assert.equal(store.scene.nodes[cube].mesh.faces.length, 7, 'redo re-cleaves');
});

test('store cleave: scene/selection change cancels an armed face cleave', () => {
  const store = new Store();
  const cube = addBox(store.scene, { name: 'Cube', position: [0, 1, 0] });
  store.setMode('face');
  store.selectElement('face', { nodeId: cube, index: 0 });
  store.armCleave();
  store.placeFaceCleavePoint({ a: 4, b: 5, t: 0.5 });
  store.selectNodes([cube]); // outliner-style reselection
  assert.equal(store.cleaveArmed, false);
  assert.equal(store.cleavePoint, null);
});

test('store cleave: object cut selects cleaved-off half; miss keeps history', () => {
  const store = new Store();
  const cube = addBox(store.scene, { name: 'Cube', position: [0, 1, 0] });
  store.selectNodes([cube]);
  assert.equal(store.armCleave(), true);
  const undoDepth = store.undoStack.length;
  // Miss first: no history entry, status explains.
  assert.equal(store.cleaveWithPlane(frontPlane([5, -2, 0], [5, 2, 0])), null);
  assert.equal(store.undoStack.length, undoDepth, 'miss adds no undo step');
  assert.match(store.status, /missed the selection/);
  // Corner cleave.
  store.armCleave();
  const result = store.cleaveWithPlane(frontPlane([0, 2, 0], [2, 0, 0]));
  assert.ok(result);
  assert.equal(store.undoStack.length, undoDepth + 1);
  assert.deepEqual(store.selection.nodes, result.resultIds,
    'cleaved-off piece selected (delete-ready, JED workflow)');
  assert.match(store.status, /Cleaved Cube in two/);
  store.undo();
  assert.equal(store.scene.nodes[result.resultIds[0]], undefined,
    'undo removes the piece');
  assert.ok(close(signedVolume(store.scene.nodes[cube].mesh), 8));
});


test('alignment snap: match X/Y of a vertex on another edge', () => {
  // Ghost rides the top edge of a front face, a=[-1,1,1] ->
  // b=[1,1,1] (screen 0..200 px). A vertex on another edge at
  // x=0.25: matching X solves t=(0.25+1)/2=0.625. Y is constant
  // along this edge, so Y candidates never apply.
  const base = {
    a: [-1, 1, 1], b: [1, 1, 1], ax: 0, ay: 0, bx: 200, by: 0,
    axes: [0, 1], edgeIndices: [6, 7],
  };
  const vertices = [
    { index: 6, world: [-1, 1, 1], x: 0, y: 0, face: true },
    { index: 7, world: [1, 1, 1], x: 200, y: 0, face: true },
    { index: 9, world: [0.25, -1, 1], x: 125, y: 200, face: true },
  ];
  const snap = alignmentSnapEdgeParameter({ ...base, t: 0.6, vertices });
  assert.ok(snap);
  assert.ok(close(snap.t, 0.625));
  assert.equal(snap.axis, 0);
  assert.equal(snap.value, 0.25);
  assert.equal(snap.vertexIndex, 9);
  // Outside the screen threshold: no snap (ghost at t=0.2 is
  // 85px from the alignment point).
  assert.equal(alignmentSnapEdgeParameter({ ...base, t: 0.2, vertices }), null);
  // Same-edge vertices never source a snap: endpoints excluded,
  // and a split vertex lying ON the segment is excluded too,
  // even though its X would match nearby.
  const onEdge = [
    ...vertices.slice(0, 2),
    { index: 12, world: [0.2, 1, 1], x: 120, y: 0, face: true },
  ];
  assert.equal(alignmentSnapEdgeParameter({ ...base, t: 0.6, vertices: onEdge }), null);
});

test('alignment snap: vertical edge matches Y; face vertices win ties', () => {
  // Right edge a=[1,-1,1] -> b=[1,1,1], screen vertical.
  // Matching Y=0.5 of another-edge vertex solves t=0.75.
  const snap = alignmentSnapEdgeParameter({
    a: [1, -1, 1], b: [1, 1, 1], t: 0.72,
    ax: 200, ay: 200, bx: 200, by: 0,
    axes: [0, 1], edgeIndices: [5, 6],
    vertices: [
      { index: 4, world: [-1, 0.5, 1], x: 0, y: 50, face: true },
      { index: 20, world: [1, 0.5, -1], x: 200, y: 50, face: false },
    ],
  });
  assert.ok(snap);
  assert.ok(close(snap.t, 0.75));
  assert.equal(snap.axis, 1);
  assert.equal(snap.vertexIndex, 4, 'face vertex preferred over object vertex');
});

test('midpoint snap: within 12px of edge midpoint snaps to t=0.5', () => {
  // Edge spans 200px on screen; midpoint at x=100.
  const base = { ax: 0, ay: 0, bx: 200, by: 0 };
  const near = midpointSnapEdgeParameter({ ...base, t: 0.55 }); // ghost x=110
  assert.ok(near);
  assert.equal(near.kind, 'midpoint');
  assert.equal(near.t, 0.5);
  assert.ok(close(near.dist, 10));
  // Exactly at the threshold still snaps; beyond it does not.
  assert.ok(midpointSnapEdgeParameter({ ...base, t: 0.56 })); // 12px
  assert.equal(midpointSnapEdgeParameter({ ...base, t: 0.565 }), null); // 13px
  assert.equal(midpointSnapEdgeParameter({ ...base, t: 0.3 }), null);
  // Diagonal edge: distance is Euclidean in screen space.
  assert.ok(midpointSnapEdgeParameter({
    t: 0.54, ax: 0, ay: 0, bx: 100, by: 100,
  }));
  // Edge-on edge (projects to a point): never midpoint-snaps.
  assert.equal(midpointSnapEdgeParameter({
    t: 0.5, ax: 50, ay: 50, bx: 50, by: 50,
  }), null);
});

test('cleave snap priority: midpoint over grid, Shift corner/alignment over midpoint', () => {
  // 2m edge, cell 0.3: grid snap alone would pull t=0.55
  // (x=0.2) to x=0.3 (t=0.65); midpoint wins instead.
  const base = {
    a: [-1, -1, 1], b: [1, -1, 1],
    px: 110, py: 0, ax: 0, ay: 0, bx: 200, by: 0,
    axes: [0, 1], cell: 0.3, gridSnap: true,
  };
  const mid = resolveFaceCleaveSnap({ ...base, t: 0.55 });
  assert.equal(mid.t, 0.5);
  assert.equal(mid.snap.kind, 'midpoint');
  // Outside midpoint threshold: grid snap applies as before.
  const grid = resolveFaceCleaveSnap({ ...base, t: 0.3, px: 60 });
  assert.ok(close(grid.t, 0.35), 'x=-0.4 snaps to grid x=-0.3');
  assert.equal(grid.snap, null);
  // Midpoint applies even with grid snap off.
  assert.equal(resolveFaceCleaveSnap({
    ...base, t: 0.55, gridSnap: false,
  }).t, 0.5);
  // Shift alignment candidate beats the midpoint.
  const aligned = resolveFaceCleaveSnap({
    ...base,
    t: 0.55,
    shiftKey: true,
    alignmentSnap: {
      t: 0.625, axis: 0, value: 0.25, vertexIndex: 9, dist: 15,
    },
  });
  assert.equal(aligned.t, 0.625);
  assert.equal(aligned.snap.kind, 'alignment');
  assert.equal(aligned.snap.vertexIndex, 9);
  // Shift near a corner beats the midpoint (short edge: ghost
  // within 12px of midpoint AND cursor within 24px of corner).
  const corner = resolveFaceCleaveSnap({
    ...base, t: 0.4, px: 8, bx: 40, shiftKey: true,
  });
  assert.equal(corner.t, 0);
  assert.equal(corner.snap.kind, 'corner');
  // Shift with no corner/alignment candidate: midpoint fallback.
  const shiftMid = resolveFaceCleaveSnap({ ...base, t: 0.55, shiftKey: true });
  assert.equal(shiftMid.t, 0.5);
  assert.equal(shiftMid.snap.kind, 'midpoint');
  // Shift far from everything: free, no grid pull.
  const free = resolveFaceCleaveSnap({
    ...base, t: 0.3, px: 60, shiftKey: true,
  });
  assert.equal(free.t, 0.3);
  assert.equal(free.snap, null);
});

test('store cleave ghost: shared for all panes, cleared on disarm', () => {
  const store = new Store();
  const cube = addBox(store.scene, { name: 'Cube', position: [0, 1, 0] });
  store.setMode('face');
  store.selectElement('face', { nodeId: cube, index: 0 });
  store.armCleave();
  let events = 0;
  store.addEventListener('change', ({ detail }) => {
    if (detail.kind === 'cleave-ghost') events += 1;
  });
  store.setCleaveGhost({ a: 4, b: 5, t: 0.5, snap: null });
  store.setCleaveGhost({ a: 4, b: 5, t: 0.5, snap: null }); // identical
  assert.equal(events, 1, 'identical republish does not re-emit');
  assert.deepEqual(store.cleaveGhost, { a: 4, b: 5, t: 0.5, snap: null });
  // Same t but a midpoint snap is a change (distinct marker).
  store.setCleaveGhost({
    a: 4, b: 5, t: 0.5, snap: { kind: 'midpoint', t: 0.5, dist: 3 },
  });
  assert.equal(events, 2, 'snap-kind change re-emits');
  // Placing a midpoint-snapped point flags the placed marker.
  store.placeFaceCleavePoint({
    a: 4, b: 5, t: 0.5, snap: { kind: 'midpoint', t: 0.5, dist: 3 },
  });
  assert.equal(store.cleavePoint.midpoint, true);
  store.disarmCleave();
  assert.equal(store.cleaveGhost, null);
});

test('object cleave endpoint: vertex > midpoint > grid, no Shift needed', () => {
  const candidates = [
    {
      kind: 'vertex', x: 100, y: 100, world: [1, 2, 1],
      nodeId: 'n1', index: 6, label: 'vertex 6 of Box A',
    },
    {
      kind: 'midpoint', x: 108, y: 100, world: [0, 2, 1],
      nodeId: 'n1', edge: [6, 7], label: 'midpoint of edge 6–7 of Box A',
    },
  ];
  const base = {
    candidates, axes: [0, 1], cell: 1, gridSnap: true,
  };
  // Both within threshold: the vertex wins even though the
  // midpoint is nearer the cursor.
  const vertex = resolveObjectCleaveEndpoint([0.4, 1.6, 0], {
    ...base, px: 107, py: 100,
  });
  assert.equal(vertex.snap.kind, 'vertex');
  assert.deepEqual(vertex.world, [1, 2, 1], 'vertex world point verbatim');
  assert.equal(objectCleaveSnapStatus(vertex), 'Snap vertex 6 of Box A');
  // Vertex out of its 14px threshold, midpoint within 12px.
  const midpoint = resolveObjectCleaveEndpoint([0.4, 1.6, 0], {
    ...base, px: 119, py: 100,
  });
  assert.equal(midpoint.snap.kind, 'midpoint');
  assert.deepEqual(midpoint.world, [0, 2, 1], 'exact 50% point verbatim');
  assert.equal(objectCleaveSnapStatus(midpoint),
    'Snap midpoint of edge 6–7 of Box A');
  // Neither object snap: grid fallback in the view plane.
  const grid = resolveObjectCleaveEndpoint([0.4, 1.6, 5], {
    ...base, px: 200, py: 200,
  });
  assert.equal(grid.snap.kind, 'grid');
  assert.deepEqual(grid.world, [0, 2, 5]);
  assert.equal(objectCleaveSnapStatus(grid), 'Snap grid');
  // Grid snap off: free endpoint, object snaps still apply.
  const free = resolveObjectCleaveEndpoint([0.4, 1.6, 5], {
    ...base, px: 200, py: 200, gridSnap: false,
  });
  assert.equal(free.snap.kind, 'free');
  assert.deepEqual(free.world, [0.4, 1.6, 5]);
  assert.equal(resolveObjectCleaveEndpoint([0.4, 1.6, 5], {
    ...base, px: 108, py: 100, gridSnap: false,
  }).snap.kind, 'vertex');
});

test('object cleave endpoint: Shift alignment below vertex/midpoint', () => {
  const candidates = [
    {
      kind: 'vertex', x: 100, y: 100, world: [1, 2, 1],
      nodeId: 'n1', index: 6, label: 'vertex 6 of Box A',
    },
    {
      kind: 'midpoint', x: 160, y: 100, world: [0, 2, 1],
      nodeId: 'n1', edge: [6, 7], label: 'midpoint of edge 6–7 of Box A',
    },
  ];
  const base = {
    candidates, axes: [0, 1], cell: 1, gridSnap: true, shiftKey: true,
  };
  // Cursor in the vertex's screen column (x within 12px) but far
  // below it: X aligns to the vertex, Y stays free (Shift rule).
  const aligned = resolveObjectCleaveEndpoint([0.4, -0.37, 0], {
    ...base, px: 108, py: 220,
  });
  assert.equal(aligned.snap.kind, 'alignment');
  assert.equal(aligned.snap.axis, 0);
  assert.deepEqual(aligned.world, [1, -0.37, 0]);
  assert.equal(objectCleaveSnapStatus(aligned),
    'Snap X = 1 (vertex 6 of Box A)');
  // Midpoint still beats alignment.
  assert.equal(resolveObjectCleaveEndpoint([0, 2, 0], {
    ...base, px: 108, py: 104,
  }).snap.kind, 'vertex');
  assert.equal(resolveObjectCleaveEndpoint([0, 2, 0], {
    ...base, px: 160, py: 108,
  }).snap.kind, 'midpoint');
  // Shift with no candidate at all: free, no grid pull.
  const free = resolveObjectCleaveEndpoint([0.4, 1.6, 0], {
    ...base, px: 300, py: 300,
  });
  assert.equal(free.snap.kind, 'free');
  assert.deepEqual(free.world, [0.4, 1.6, 0]);
});

test('store object cleave: shared drag/preview endpoints, cleared on disarm', () => {
  const store = new Store();
  const cube = addBox(store.scene, { name: 'Cube', position: [0, 1, 0] });
  store.selectNodes([cube]);
  assert.equal(store.armCleave(), true);
  let events = 0;
  store.addEventListener('change', ({ detail }) => {
    if (detail.kind === 'cleave-object') events += 1;
  });
  const start = {
    world: [-1, 2, 1],
    snap: { kind: 'vertex', label: 'vertex 7 of Cube', nodeId: cube, index: 7 },
  };
  const end = {
    world: [0, 0, 1],
    snap: {
      kind: 'midpoint', label: 'midpoint of edge 4–5 of Cube',
      nodeId: cube, edge: [4, 5],
    },
  };
  store.setCleaveObjectPreview(start);
  store.setCleaveObjectPreview(start); // identical: no re-emit
  assert.equal(events, 1);
  store.setCleaveObjectDrag({ start, end });
  assert.equal(events, 2);
  assert.deepEqual(store.cleaveObjectDrag, { start, end });
  store.disarmCleave();
  assert.equal(store.cleaveObjectDrag, null);
  assert.equal(store.cleaveObjectPreview, null);
});


// --- Alt edge-intersection snap (v1.38.0) -----------------------------------
// Screen-space edges: { nodeId, a, b, ax, ay, bx, by } in pane px.
const screenEdge = (nodeId, a, b, ax, ay, bx, by, extra = {}) => ({
  nodeId, a, b, ax, ay, bx, by, ...extra,
});

test('segment intersection: crossing, parallel, collinear, extension', () => {
  const horiz = screenEdge('n1', 0, 1, 0, 50, 100, 50);
  const vert = screenEdge('n2', 0, 1, 30, 0, 30, 100);
  const hit = segmentIntersection2D(horiz, vert);
  assert.deepEqual([hit.x, hit.y, hit.t, hit.u], [30, 50, 0.3, 0.5]);
  // Parallel distinct lines never cross.
  assert.equal(segmentIntersection2D(
    horiz, screenEdge('n2', 0, 1, 0, 60, 100, 60),
  ), null);
  // Collinear overlap has no unique crossing point.
  assert.equal(segmentIntersection2D(
    horiz, screenEdge('n2', 0, 1, 20, 50, 80, 50),
  ), null);
  // Lines cross only beyond a segment end: no snap.
  assert.equal(segmentIntersection2D(
    horiz, screenEdge('n2', 0, 1, 130, 0, 130, 100),
  ), null);
  // Degenerate (edge-on) segment: no crossing.
  assert.equal(segmentIntersection2D(
    screenEdge('n1', 0, 1, 50, 50, 50, 50), vert,
  ), null);
});

test('nearest edge intersection: threshold, shared endpoints, T-junction', () => {
  const horiz = screenEdge('n1', 0, 1, 0, 50, 100, 50);
  const vert = screenEdge('n2', 0, 1, 30, 0, 30, 100);
  const hit = nearestEdgeIntersection2D(34, 54, [horiz, vert]);
  assert.equal(hit.kind, 'intersection');
  assert.deepEqual([hit.x, hit.y], [30, 50]);
  assert.ok(close(hit.dist, Math.hypot(4, 4)));
  // Exactly at the 16px threshold counts; beyond it does not.
  assert.ok(nearestEdgeIntersection2D(46, 50, [horiz, vert]));
  assert.equal(nearestEdgeIntersection2D(47, 50, [horiz, vert]), null);
  // Custom threshold.
  assert.equal(nearestEdgeIntersection2D(40, 50, [horiz, vert], {
    thresholdPx: 8,
  }), null);
  // Edges sharing a vertex meet at that vertex only: excluded
  // (vertex snap territory), even with the cursor right on it.
  const legA = screenEdge('n1', 0, 1, 0, 0, 50, 50);
  const legB = screenEdge('n1', 1, 2, 50, 50, 100, 0);
  assert.equal(nearestEdgeIntersection2D(50, 50, [legA, legB]), null);
  // Coincident corners of different objects: endpoint-on-endpoint
  // is excluded too.
  const cornerA = screenEdge('n1', 0, 1, 0, 0, 50, 50);
  const cornerB = screenEdge('n2', 3, 4, 50, 50, 100, 50);
  assert.equal(nearestEdgeIntersection2D(50, 50, [cornerA, cornerB]), null);
  // T-junction: one endpoint on another edge's interior counts.
  const tee = screenEdge('n2', 0, 1, 50, 50, 50, 100);
  const teeHit = nearestEdgeIntersection2D(50, 52, [horiz, tee]);
  assert.deepEqual([teeHit.x, teeHit.y, teeHit.t, teeHit.u], [50, 50, 0.5, 0]);
  // Occluded edges never take part; accept() can veto a crossing
  // (occlusion at the point) and the next-nearest wins instead.
  assert.equal(nearestEdgeIntersection2D(30, 50, [
    horiz, { ...vert, visible: false },
  ]), null);
  const vert2 = screenEdge('n3', 0, 1, 40, 0, 40, 100);
  const vetoed = nearestEdgeIntersection2D(32, 50, [horiz, vert, vert2], {
    accept: (candidate) => candidate.otherEdge.nodeId !== 'n2'
      && candidate.edge.nodeId !== 'n2',
  });
  assert.deepEqual([vetoed.x, vetoed.y], [40, 50]);
});

test('nearest edge intersection: primary edges orient and restrict', () => {
  // Face mode: crossings must involve a primary (face) edge, and
  // t runs along it.
  const faceEdge = screenEdge('n1', 4, 5, 0, 50, 100, 50, { primary: true });
  const crosser = screenEdge('n2', 0, 1, 30, 0, 30, 100);
  const bystanderA = screenEdge('n3', 0, 1, 60, 0, 60, 100);
  const bystanderB = screenEdge('n4', 0, 1, 20, 60, 100, 60);
  const hit = nearestEdgeIntersection2D(31, 51, [
    crosser, faceEdge, bystanderA, bystanderB,
  ]);
  assert.equal(hit.edge, faceEdge);
  assert.equal(hit.t, 0.3);
  // A nearer crossing between two non-primary edges is ignored:
  // cursor on the bystander crossing (60,60), the primary
  // crossing at (60,50) 10px away still wins.
  const only = nearestEdgeIntersection2D(60, 60, [
    faceEdge, bystanderA, bystanderB,
  ]);
  assert.deepEqual([only.x, only.y], [60, 50]);
  assert.equal(only.edge, faceEdge);
});

test('Alt intersection wins over vertex/midpoint/grid and Shift snaps', () => {
  const candidates = [
    {
      kind: 'vertex', x: 100, y: 100, world: [1, 2, 1],
      nodeId: 'n1', index: 6, label: 'vertex 6 of Box A',
    },
    {
      kind: 'midpoint', x: 104, y: 100, world: [0, 2, 1],
      nodeId: 'n1', edge: [6, 7], label: 'midpoint of edge 6–7 of Box A',
    },
  ];
  const intersection = {
    x: 108, y: 96, dist: 5, world: [0.25, 2.25, 0],
    edges: [{ nodeId: 'n1', a: 0, b: 1 }, { nodeId: 'n2', a: 2, b: 3 }],
  };
  const base = {
    px: 105, py: 99, candidates, axes: [0, 1], cell: 1, gridSnap: true,
  };
  // Alt held: intersection beats the nearer vertex/midpoint.
  const snapped = resolveObjectCleaveEndpoint([0.4, 1.6, 0], {
    ...base, altKey: true, intersection,
  });
  assert.equal(snapped.snap.kind, 'intersection');
  assert.deepEqual(snapped.world, [0.25, 2.25, 0]);
  assert.equal(objectCleaveSnapStatus(snapped), 'Snap edge intersection');
  // Alt + Shift: intersection still wins over alignment.
  assert.equal(resolveObjectCleaveEndpoint([0.4, 1.6, 0], {
    ...base, altKey: true, shiftKey: true, intersection,
  }).snap.kind, 'intersection');
  // No Alt: the candidate is ignored, vertex wins as before.
  assert.equal(resolveObjectCleaveEndpoint([0.4, 1.6, 0], {
    ...base, intersection,
  }).snap.kind, 'vertex');
  // Alt but no crossing in range: normal priority resumes.
  assert.equal(resolveObjectCleaveEndpoint([0.4, 1.6, 0], {
    ...base, altKey: true, intersection: null,
  }).snap.kind, 'vertex');
  // Face ghost: Alt intersection beats Shift corner/alignment
  // and midpoint.
  const faceBase = {
    a: [0, 0, 0], b: [2, 0, 0], t: 0.5,
    px: 100, py: 0, ax: 0, ay: 0, bx: 200, by: 0,
    axes: [0, 1], cell: 1, gridSnap: true,
  };
  const face = resolveFaceCleaveSnap({
    ...faceBase,
    altKey: true,
    shiftKey: true,
    intersectionSnap: { t: 0.3, dist: 4 },
    alignmentSnap: { t: 0.8, axis: 0, value: 1.6, vertexIndex: 2 },
  });
  assert.equal(face.t, 0.3);
  assert.equal(face.snap.kind, 'intersection');
  // Without Alt the intersection candidate is ignored (midpoint).
  assert.equal(resolveFaceCleaveSnap({
    ...faceBase, intersectionSnap: { t: 0.3, dist: 4 },
  }).snap.kind, 'midpoint');
});

test('store cleave ghost: intersection snap flags the placed marker', () => {
  const store = new Store();
  const cube = addBox(store.scene, { name: 'Cube', position: [0, 1, 0] });
  store.setMode('face');
  store.selectElement('face', { nodeId: cube, index: 0 });
  store.armCleave();
  store.setCleaveGhost({
    a: 4, b: 5, t: 0.3, snap: { kind: 'intersection', t: 0.3, dist: 2 },
  });
  assert.equal(store.cleaveGhost.snap.kind, 'intersection');
  store.placeFaceCleavePoint({
    a: 4, b: 5, t: 0.3, snap: { kind: 'intersection', t: 0.3, dist: 2 },
  });
  assert.equal(store.cleavePoint.intersection, true);
  assert.equal(store.cleavePoint.midpoint, false);
});
