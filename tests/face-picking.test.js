// Edge-on face picking (v1.3.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isEdgeOn, polygonScreenDistance, pickEdgeOnFace,
} from '../src/view/face-picking.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('edge-on detection: normal perpendicular to view direction', () => {
  assert.ok(isEdgeOn([0, 1, 0], [0, 0, 1])); // top face, front view
  assert.ok(!isEdgeOn([0, 0, 1], [0, 0, 1])); // front face, front view
  assert.ok(!isEdgeOn([0, 0, -1], [0, 0, 1])); // back face
});

test('polygon screen distance: inside 0, sliver measures to its line', () => {
  const square = [[0, 0], [100, 0], [100, 100], [0, 100]];
  assert.equal(polygonScreenDistance(50, 50, square), 0);
  assert.ok(close(polygonScreenDistance(50, -4, square), 4));
  // Edge-on top face projects to a horizontal segment at y=0.
  const sliver = [[0, 0], [100, 0], [100, 0], [0, 0]];
  assert.ok(close(polygonScreenDistance(50, 2, sliver), 2));
  assert.ok(close(polygonScreenDistance(50, -2.5, sliver), 2.5));
});

test('pickEdgeOnFace: within tolerance wins, face-on never competes', () => {
  const top = {
    nodeId: 'a', index: 4, edgeOn: true, camDist: 10,
    polygon: [[0, 0], [100, 0], [100, 0], [0, 0]],
  };
  const front = {
    nodeId: 'a', index: 0, edgeOn: false, camDist: 9,
    polygon: [[0, 0], [100, 0], [100, 100], [0, 100]],
  };
  // 2px below the top edge, inside the front face: top face wins.
  assert.equal(pickEdgeOnFace([front, top], 50, 2)?.index, 4);
  // 2px above the silhouette: still the top face.
  assert.equal(pickEdgeOnFace([front, top], 50, -2)?.index, 4);
  // Mid-face: no edge-on candidate in range, raycast keeps it.
  assert.equal(pickEdgeOnFace([front, top], 50, 50), null);
  // Near-tie between two edge-on faces: nearer camera wins.
  const nearer = { ...top, nodeId: 'b', camDist: 5 };
  assert.equal(pickEdgeOnFace([top, nearer], 50, 1)?.nodeId, 'b');
});
