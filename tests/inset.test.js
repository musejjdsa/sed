// Inset Faces: coplanar frame ring + inner face, no extrusion —
// the window workflow (inset a rectangle into a frame, extrude
// the inner face for the glass recess).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createBoxMesh, createMesh, edgesOf, isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import {
  insetFace, insetFaces, maxInsetAmount, extrudeFace,
} from '../src/model/operations.js';
import { Store } from '../src/app/store.js';
import {
  faceArrowSnapIncrement, snapFaceArrowDistance,
} from '../src/view/gizmo.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const faceArea = (mesh, faceIndex) => {
  const pts = mesh.faces[faceIndex].map((vi) => mesh.vertices[vi]);
  const n = [0, 0, 0];
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    n[0] += (p[1] - q[1]) * (p[2] + q[2]);
    n[1] += (p[2] - q[2]) * (p[0] + q[0]);
    n[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  return Math.hypot(...n) / 2;
};

test('inset square face: frame areas, inner dimensions, watertight', () => {
  const box = createBoxMesh(2, 2, 2);
  const result = insetFace(box, 0, 0.25); // front 2x2 face
  assert.ok(result);
  const { mesh, innerFaceIndex, frameFaceIndices } = result;
  assert.equal(mesh.vertices.length, 12); // 4 new inner vertices
  assert.equal(mesh.faces.length, 10); // 6 - 1 + inner + 4 frame
  assert.equal(frameFaceIndices.length, 4);
  // Inner face is 1.5 x 1.5 in the original plane (z = 1).
  assert.ok(close(faceArea(mesh, innerFaceIndex), 2.25));
  for (const vi of mesh.faces[innerFaceIndex]) {
    assert.ok(close(Math.abs(mesh.vertices[vi][0]), 0.75));
    assert.ok(close(Math.abs(mesh.vertices[vi][1]), 0.75));
    assert.ok(close(mesh.vertices[vi][2], 1));
  }
  // Frame quads tile the border: 4 - 2.25 = 1.75 total.
  const frameArea = frameFaceIndices.reduce(
    (sum, index) => sum + faceArea(mesh, index), 0,
  );
  assert.ok(close(frameArea, 1.75));
  // Nothing extruded: volume and watertightness unchanged, Euler 2.
  assert.ok(isWatertight(mesh));
  assert.ok(close(signedVolume(mesh), 8));
  assert.equal(
    mesh.vertices.length - edgesOf(mesh).length + mesh.faces.length, 2,
  );
  // Outer ring untouched (shared with neighbours).
  assert.deepEqual(box.faces[0], [4, 5, 6, 7]);
});

test('inset max amount is the inradius; collapse refused', () => {
  const box = createBoxMesh(2, 2, 2);
  assert.ok(close(maxInsetAmount(box, 0), 1, 1e-6));
  assert.equal(insetFace(box, 0, 1), null);
  assert.equal(insetFace(box, 0, 1.5), null);
  assert.equal(insetFace(box, 0, 0), null);
  assert.equal(insetFace(box, 0, -0.1), null);
  assert.ok(insetFace(box, 0, 0.999));
});

test('inset preserves material on inner + frame faces', () => {
  const box = createBoxMesh(2, 2, 2);
  box.faceMaterials[0] = 'm-accent';
  const { mesh, innerFaceIndex, frameFaceIndices } = insetFace(box, 0, 0.2);
  assert.equal(mesh.faceMaterials[innerFaceIndex], 'm-accent');
  for (const index of frameFaceIndices) {
    assert.equal(mesh.faceMaterials[index], 'm-accent');
  }
  assert.equal(mesh.faceMaterials.length, mesh.faces.length);
});

test('inset then extrude inner face inward: window recess volume', () => {
  const box = createBoxMesh(2, 2, 2);
  const inset = insetFace(box, 0, 0.25);
  const extruded = extrudeFace(inset.mesh, inset.innerFaceIndex, -0.5);
  assert.ok(isWatertight(extruded.mesh));
  // Recess removes inner area 2.25 * depth 0.5 from the cube.
  assert.ok(close(signedVolume(extruded.mesh), 8 - 2.25 * 0.5));
});

test('inset non-convex L face and non-planar refusal', () => {
  // L-shaped prism front face (reflex corner), extruded in z.
  const ring = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
  const vertices = [
    ...ring.map(([x, y]) => [x, y, 1]),
    ...ring.map(([x, y]) => [x, y, 0]),
  ];
  const faces = [
    [0, 1, 2, 3, 4, 5],
    [11, 10, 9, 8, 7, 6],
    ...ring.map((_, i) => {
      const j = (i + 1) % ring.length;
      return [i, 6 + i, 6 + j, j];
    }),
  ];
  const mesh = createMesh(vertices, faces);
  assert.ok(isWatertight(mesh));
  const result = insetFace(mesh, 0, 0.2);
  assert.ok(result);
  assert.ok(isWatertight(result.mesh));
  assert.ok(close(signedVolume(result.mesh), signedVolume(mesh)));
  // Past the 1m-wide arms' inradius the offset pinches: refused.
  assert.equal(insetFace(mesh, 0, 0.6), null);

  const warped = createBoxMesh(2, 2, 2);
  warped.vertices[6] = [1, 1, 1.5]; // front face no longer planar
  assert.equal(insetFace(warped, 0, 0.2), null);
  assert.equal(maxInsetAmount(warped, 0), 0);
});

test('insetFaces: multi-face all-or-nothing, inner indices in order', () => {
  const box = createBoxMesh(2, 2, 2);
  const result = insetFaces(box, [0, 4], 0.25); // front + top
  assert.ok(result);
  assert.equal(result.mesh.faces.length, 6 + 2 * 4);
  assert.ok(isWatertight(result.mesh));
  assert.equal(result.innerFaceIndices.length, 2);
  for (const index of result.innerFaceIndices) {
    assert.ok(close(faceArea(result.mesh, index), 2.25));
  }
  assert.equal(insetFaces(box, [0, 4], 2), null);
  assert.equal(box.faces.length, 6); // untouched on refusal
});

const faceStore = () => {
  const store = new Store();
  const [box] = Object.values(store.scene.nodes);
  store.setMode('face');
  store.selectElements([{ kind: 'face', nodeId: box.id, index: 0 }]);
  return { store, box };
};

test('store: arm/preview/commit is one undo step, inner selected', () => {
  const { store, box } = faceStore();
  const before = JSON.stringify(store.scene.nodes[box.id].mesh);
  assert.ok(store.armInset());
  assert.ok(store.insetArmed);
  // Preview already shows the frame; dragging adjusts amount.
  assert.equal(store.scene.nodes[box.id].mesh.faces.length, 10);
  store.setInsetAmount(0.4);
  const result = store.commitInset();
  assert.ok(result);
  assert.equal(store.insetArmed, null);
  assert.equal(store.selection.elements.length, 1);
  assert.equal(store.selection.elements[0].kind, 'face');
  assert.equal(store.undoStack.length, 1);
  store.undo();
  assert.equal(JSON.stringify(store.scene.nodes[box.id].mesh), before);
  store.redo();
  assert.equal(store.scene.nodes[box.id].mesh.faces.length, 10);
});

test('store: cancel restores exact scene and selection', () => {
  const { store, box } = faceStore();
  const before = JSON.stringify(store.scene);
  assert.ok(store.armInset());
  store.setInsetAmount(0.5);
  store.cancelInset();
  assert.equal(JSON.stringify(store.scene), before);
  assert.deepEqual(store.selection.elements, [
    { kind: 'face', nodeId: box.id, index: 0 },
  ]);
  assert.equal(store.undoStack.length, 0);
});

test('store: exact amount clamps below collapse with status', () => {
  const { store } = faceStore();
  const result = store.insetSelectedFaces(5);
  assert.ok(result);
  assert.ok(result.amount < 1);
  assert.match(store.status, /clamped/);
});

test('store: multi-face inset selects all inner faces', () => {
  const store = new Store();
  const [box] = Object.values(store.scene.nodes);
  store.setMode('face');
  store.selectElements([
    { kind: 'face', nodeId: box.id, index: 0 },
    { kind: 'face', nodeId: box.id, index: 4 },
  ]);
  const result = store.insetSelectedFaces(0.25);
  assert.equal(result.faces, 2);
  assert.equal(store.selection.elements.length, 2);
  assert.equal(store.scene.nodes[box.id].mesh.faces.length, 14);
  assert.ok(isWatertight(store.scene.nodes[box.id].mesh));
});

test('store: inset refuses without a face selection', () => {
  const store = new Store();
  assert.equal(store.armInset(), false); // object mode, nothing selected
  store.setMode('face');
  assert.equal(store.armInset(), false);
  assert.match(store.status, /Select a face/);
});

test('face arrow: translates face along normal, no new topology', async () => {
  const { store, box } = faceStore();
  const info = store.faceArrowInfo();
  assert.ok(info);
  // Starter Box A front face: centroid z=1, normal +z, plain array
  // (a Vector3 here once NaN'd the drag math — see gizmo tests).
  assert.ok(Array.isArray(info.normal));
  assert.ok(close(info.normal[2], 1));
  assert.ok(close(info.centroid[2], 1));
  const before = JSON.stringify(store.scene.nodes[box.id].mesh);
  const extrudeDistanceBefore = store.extrudeDistance;
  assert.equal(store.beginFaceArrowDrag().mode, 'translate-face');
  store.setFaceArrowDragDistance(0.5);
  const mesh = store.scene.nodes[box.id].mesh;
  // Same 8 vertices / 6 faces: the front ring moved, adjacent
  // side faces stretched. Volume 4 (area) x 2.5 (depth) = 10.
  assert.equal(mesh.vertices.length, 8);
  assert.equal(mesh.faces.length, 6);
  for (const vi of mesh.faces[0]) assert.ok(close(mesh.vertices[vi][2], 1.5));
  for (const vi of mesh.faces[1]) assert.ok(close(mesh.vertices[vi][2], -1));
  assert.ok(close(signedVolume(mesh), 10));
  assert.ok(isWatertight(mesh));
  // Arrow rides the moving face during the drag.
  assert.ok(close(store.faceArrowInfo().centroid[2], 1.5));
  const result = store.commitFaceArrowDrag();
  assert.equal(result.distance, 0.5);
  assert.equal(result.mode, 'translate-face');
  // Arrow drags don't touch the Extrude (X) distance setting.
  assert.equal(store.extrudeDistance, extrudeDistanceBefore);
  assert.equal(store.undoStack.length, 1);
  assert.equal(store.selection.elements.length, 1);
  assert.match(store.diagnosticsText(),
    /Face arrow: success — translated 1 face\(s\) by 0\.500m/);
  store.undo();
  assert.equal(JSON.stringify(store.scene.nodes[box.id].mesh), before);
});

test('face arrow: negative drag moves inward, Escape-cancel restores', () => {
  const { store, box } = faceStore();
  const before = JSON.stringify(store.scene);
  assert.ok(store.beginFaceArrowDrag());
  store.setFaceArrowDragDistance(-0.5);
  assert.equal(store.scene.nodes[box.id].mesh.faces.length, 6);
  assert.ok(close(signedVolume(store.scene.nodes[box.id].mesh), 6));
  store.cancelFaceArrowDrag();
  assert.equal(JSON.stringify(store.scene), before);
  assert.equal(store.undoStack.length, 0);
});

test('face arrow: multi-face shared vertices move once on the bisector', () => {
  const store = new Store();
  const [box] = Object.values(store.scene.nodes);
  store.setMode('face');
  store.selectElements([
    { kind: 'face', nodeId: box.id, index: 0 }, // front +z, ring 4,5,6,7
    { kind: 'face', nodeId: box.id, index: 4 }, // top +y, ring 7,6,2,3
  ]);
  const info = store.faceArrowInfo();
  assert.ok(close(info.normal[1], Math.SQRT1_2, 1e-9));
  assert.ok(close(info.normal[2], Math.SQRT1_2, 1e-9));
  assert.ok(store.beginFaceArrowDrag());
  store.setFaceArrowDragDistance(0.5);
  const { vertices, faces } = store.scene.nodes[box.id].mesh;
  assert.equal(faces.length, 6); // translation, not extrusion
  // Front-only vertices move +z; top-only move +y.
  assert.ok(close(vertices[4][2], 1.5) && close(vertices[4][1], -1));
  assert.ok(close(vertices[2][1], 1.5) && close(vertices[2][2], -1));
  // Shared edge vertices 6,7 move once along the normalized
  // bisector: 0.5 * (0, 1/sqrt2, 1/sqrt2), not twice.
  for (const vi of [6, 7]) {
    assert.ok(close(vertices[vi][1], 1 + 0.5 * Math.SQRT1_2));
    assert.ok(close(vertices[vi][2], 1 + 0.5 * Math.SQRT1_2));
  }
  // Untouched back-bottom vertices stay put.
  assert.deepEqual(vertices[0], [-1, -1, -1]);
  assert.deepEqual(vertices[1], [1, -1, -1]);
  assert.ok(isWatertight(store.scene.nodes[box.id].mesh));
  store.commitFaceArrowDrag();
  assert.equal(store.undoStack.length, 1);
  // X still extrudes every selected face (topology-creating path).
  store.setExtrudeDistance(0.5);
  store.extrudeSelectedFace();
  assert.equal(store.selection.elements.length, 2);
  assert.ok(isWatertight(store.scene.nodes[box.id].mesh));
});

test('inset then face arrow translates inner face (window recess)', () => {
  const { store, box } = faceStore();
  store.insetSelectedFaces(0.25);
  const info = store.faceArrowInfo();
  assert.ok(info);
  assert.ok(close(info.normal[2], 1));
  assert.ok(store.beginFaceArrowDrag());
  store.setFaceArrowDragDistance(-0.5);
  store.commitFaceArrowDrag();
  const mesh = store.scene.nodes[box.id].mesh;
  assert.equal(mesh.faces.length, 10); // inset topology only
  // Recess is a frustum (inner 1.5x1.5 -> outer 2x2 over 0.5m):
  // removed volume 0.5/3 * (2.25 + 4 + 3) = 1.541667.
  assert.ok(close(signedVolume(mesh), 8 - 0.5 / 3 * 9.25, 1e-9));
  assert.ok(isWatertight(mesh));
});

test('face arrow after X moves cap repeatedly without new layers', () => {
  const { store, box } = faceStore();
  store.setExtrudeDistance(1);
  store.extrudeSelectedFace();
  const mesh = () => store.scene.nodes[box.id].mesh;
  assert.equal(mesh().faces.length, 10);
  assert.ok(close(store.faceArrowInfo().centroid[2], 2));

  // Cap face translates like any other face; topology unchanged.
  assert.equal(store.beginFaceArrowDrag().mode, 'translate-face');
  store.setFaceArrowDragDistance(0.5);
  assert.equal(mesh().faces.length, 10);
  assert.ok(close(store.faceArrowInfo().centroid[2], 2.5));
  assert.equal(store.commitFaceArrowDrag().mode, 'translate-face');
  assert.equal(mesh().faces.length, 10);
  assert.ok(close(signedVolume(mesh()), 8 + 4 * 1.5));
  assert.match(store.diagnosticsText(),
    /translated 1 face\(s\) by 0\.500m/);

  assert.equal(store.beginFaceArrowDrag().mode, 'translate-face');
  store.setFaceArrowDragDistance(-0.25);
  store.commitFaceArrowDrag();
  assert.equal(mesh().faces.length, 10);
  assert.ok(close(store.faceArrowInfo().centroid[2], 2.25));
  assert.ok(close(signedVolume(mesh()), 8 + 4 * 1.25));
  assert.ok(isWatertight(mesh()));
});

test('face arrow snap is tenth-cell, not whole-cell dead zone', () => {
  assert.ok(close(faceArrowSnapIncrement(1), 0.1));
  assert.ok(close(snapFaceArrowDistance(0.2, 1, true), 0.2));
  assert.ok(close(snapFaceArrowDistance(0.24, 1, true), 0.2));
  assert.ok(close(snapFaceArrowDistance(-0.26, 1, true), -0.3));
  assert.ok(close(snapFaceArrowDistance(0.24, 1, false), 0.24));
});
