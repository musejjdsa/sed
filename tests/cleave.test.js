// Cleave (v1.6.0), JED-style: press C, drag a straight line in an
// ortho pane, release cuts along the line's plane. Face mode =
// surface cleave (chord split), Object mode = sector cleave (two
// objects, both halves kept).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import {
  cleavePlaneFromLine, planeDistance, nearestVertexSnap,
  snapCleaveEndpoint, halfSpaceBoxMesh,
} from '../src/model/cleave.js';
import { cleaveFace } from '../src/model/operations.js';
import {
  createBoxMesh, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import {
  createScene, addBox, addReference, groupNodes, cleaveObjects,
  cleaveFaceElement, masksApplyingTo, parentOf,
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

test('endpoint snap: grid by default, vertex with Shift', () => {
  const candidates = [
    { x: 100, y: 100, world: [1, 2, 0] },
    { x: 200, y: 100, world: [3, 2, 0] },
  ];
  assert.equal(nearestVertexSnap(108, 96, candidates).world[0], 1);
  assert.equal(nearestVertexSnap(150, 100, candidates), null,
    'outside threshold: no vertex snap');
  const opts = { axes: [0, 1], cell: 1, gridSnap: true };
  assert.deepEqual(
    snapCleaveEndpoint([0.4, 1.6, 5], opts), [0, 2, 5],
    'grid snap in plane, depth untouched',
  );
  assert.deepEqual(
    snapCleaveEndpoint([0.4, 1.6, 5], {
      ...opts, shiftKey: true, candidate: candidates[0],
    }),
    [1, 2, 0],
    'Shift uses the vertex world point verbatim',
  );
  assert.deepEqual(
    snapCleaveEndpoint([0.4, 1.6, 5], { ...opts, gridSnap: false }),
    [0.4, 1.6, 5],
    'snap toggle off: free endpoint',
  );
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
  assert.ok(original.mesh.faces.every((f) => f.length === 3),
    'halves are triangulated (CSG)');
  assert.deepEqual(result.resultIds, [entry.newId]);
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

test('store cleave: arm rules, face cut, selection, one undo', () => {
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
  // Select front face, arm, cut with plane x = 0.5 (world).
  store.selectElement('face', { nodeId: cube, index: 0 });
  assert.equal(store.armCleave(), true);
  assert.equal(store.cleaveArmed, true);
  const undoDepth = store.undoStack.length;
  const result = store.cleaveWithPlane(frontPlane([0.5, -2, 0], [0.5, 2, 0]));
  assert.ok(result);
  assert.equal(store.cleaveArmed, false, 'disarms after the drag');
  assert.equal(store.undoStack.length, undoDepth + 1, 'one undo step');
  assert.equal(store.scene.nodes[cube].mesh.faces.length, 7);
  assert.equal(store.selection.elements.length, 1, 'one resulting face selected');
  assert.match(store.status, /Cleaved a face of Cube/);
  store.undo();
  assert.equal(store.scene.nodes[cube].mesh.faces.length, 6, 'undo restores');
  store.redo();
  assert.equal(store.scene.nodes[cube].mesh.faces.length, 7, 'redo re-cleaves');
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
