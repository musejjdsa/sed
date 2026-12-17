// Unit tests for face-normal arrows (src/view/normals.js): the
// toolbar "Normals" checkbox overlay. Normals follow face winding,
// so an inside-out mesh must point inward — that is the feature.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBoxMesh, createMesh } from '../src/model/mesh-data.js';
import { compose } from '../src/model/mat4.js';
import { addBox, createScene, groupNodes } from '../src/model/scene-model.js';
import { faceNormalArrows, normalLinePositions } from '../src/view/normals.js';
import { normalizeLayout } from '../src/view/layout.js';

const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => Math.abs(c - b[i]) < eps);
const dot = (a, b) => a.reduce((sum, c, i) => sum + c * b[i], 0);

test('box normals point outward along +-axes from face centroids', () => {
  const arrows = faceNormalArrows(createBoxMesh(2, 2, 2));
  assert.equal(arrows.length, 6);
  const expected = [
    [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0],
  ];
  arrows.forEach((arrow, i) => {
    assert.ok(closeVec(arrow.normal, expected[i]), `face ${i} normal`);
    // Centroid sits on the face plane, arrow starts there and ends
    // one length further out. 2x2 face: clamp(0.5*sqrt(4)) = 1.
    assert.ok(closeVec(arrow.start, expected[i]), `face ${i} centroid`);
    assert.equal(arrow.length, 1);
    assert.ok(closeVec(arrow.end, expected[i].map((c) => c * 2)), `face ${i} tip`);
  });
});

test('inverted-winding box normals point inward', () => {
  const box = createBoxMesh(2, 2, 2);
  const inverted = createMesh(box.vertices, box.faces.map((f) => [...f].reverse()));
  for (const arrow of faceNormalArrows(inverted)) {
    // Centroid is on the surface; the normal aims back at the centre.
    assert.ok(dot(arrow.normal, arrow.start) < 0, `face ${arrow.faceIndex} inward`);
  }
});

test('rotated/translated node normals follow the world transform', () => {
  // Rotate +90 deg about Y: local +z (front) becomes world +x,
  // local +x (right) becomes world -z. Then translate.
  const matrix = compose([5, 1, -2], [0, 90, 0]);
  const arrows = faceNormalArrows(createBoxMesh(2, 2, 2), matrix);
  assert.ok(closeVec(arrows[0].normal, [1, 0, 0], 1e-9), 'front -> +x');
  assert.ok(closeVec(arrows[0].start, [6, 1, -2], 1e-9), 'front centroid moved');
  assert.ok(closeVec(arrows[2].normal, [0, 0, -1], 1e-9), 'right -> -z');
  assert.ok(closeVec(arrows[4].normal, [0, 1, 0], 1e-9), 'top stays +y');
});

test('arrow length scales with face area and clamps', () => {
  // 0.1m cube: face area 0.01, 0.5*sqrt = 0.05 -> clamped to 0.1.
  assert.ok(faceNormalArrows(createBoxMesh(0.1, 0.1, 0.1))
    .every((a) => a.length === 0.1));
  // 1m cube: 0.5*sqrt(1) = 0.5, inside the clamp range.
  assert.ok(faceNormalArrows(createBoxMesh(1, 1, 1))
    .every((a) => a.length === 0.5));
  // Degenerate faces produce no arrow.
  const degenerate = createMesh([[0, 0, 0], [1, 0, 0], [2, 0, 0]], [[0, 1, 2]]);
  assert.equal(faceNormalArrows(degenerate).length, 0);
});

test('scene positions: shaft + barbs per face, groups and kinds handled', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [0, 1, 0] });
  const b = addBox(scene, { position: [4, 1, 0] });
  const group = groupNodes(scene, [a, b]);
  scene.nodes[group].rotationDeg = [0, 90, 0];

  // 6 faces x 3 segments x 2 points x 3 coords, per box.
  const positions = normalLinePositions(scene, [a, b]);
  assert.equal(positions.length, 2 * 6 * 3 * 2 * 3);
  assert.ok(positions.every(Number.isFinite));
  // Non-object / unknown ids are skipped, not fatal.
  assert.equal(normalLinePositions(scene, [group, 'nope']).length, 0);
});

test('showNormals persists through layout normalization', () => {
  const views = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
  assert.equal(normalizeLayout(null, views).showNormals, false);
  assert.equal(normalizeLayout({ showNormals: true }, views).showNormals, true);
  // Old saved layouts (no field) and junk values default to off.
  assert.equal(normalizeLayout({}, views).showNormals, false);
  assert.equal(normalizeLayout({ showNormals: 'yes' }, views).showNormals, false);
});
