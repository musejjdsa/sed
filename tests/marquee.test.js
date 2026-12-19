// Marquee multi-select + element-set manipulation (v1.4.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import {
  createScene, addBox, dedupeTargets, elementTargets,
  elementsCentroidWorld, moveElementsWorld, rotateElementsWorld,
  scaleTargetsWorld, elementCentroidWorld,
} from '../src/model/scene-model.js';
import {
  normalizeRect, isMarqueeDrag, pointInRect, candidatesInRect,
} from '../src/view/marquee.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => close(c, b[i], eps));

const allVertices = (nodeId) => Array.from(
  { length: 8 },
  (_, index) => ({ kind: 'vertex', nodeId, index }),
);

test('marquee rect: normalization, threshold, inclusive inclusion', () => {
  const rect = normalizeRect(100, 80, 20, 10); // dragged up-left
  assert.deepEqual(rect, { x0: 20, y0: 10, x1: 100, y1: 80 });
  assert.ok(isMarqueeDrag(rect));
  assert.ok(!isMarqueeDrag(normalizeRect(10, 10, 12, 11))); // a click
  assert.ok(isMarqueeDrag(normalizeRect(10, 10, 10, 20))); // thin sweep
  assert.ok(pointInRect(20, 10, rect)); // corner counts
  assert.ok(pointInRect(100, 80, rect));
  assert.ok(!pointInRect(101, 80, rect));
  const inside = candidatesInRect([
    { id: 'a', x: 50, y: 50 },
    { id: 'b', x: 500, y: 50 },
    { id: 'c', x: 50, y: 50, behind: true },
  ], rect);
  assert.deepEqual(inside.map((c) => c.id), ['a']);
});

test('dedupe: shared vertices across faces counted/moved once', () => {
  const scene = createScene();
  const id = addBox(scene, { position: [0, 1, 0] });
  // All 6 faces cover the same 8 vertices.
  const faces = Array.from(
    { length: 6 },
    (_, index) => ({ kind: 'face', nodeId: id, index }),
  );
  const targets = elementTargets(scene, faces);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].indices.length, 8);
  assert.deepEqual(
    dedupeTargets([
      { nodeId: id, indices: [3, 1, 3] },
      { nodeId: id, indices: [1, 2] },
    ]),
    [{ nodeId: id, indices: [1, 2, 3] }],
  );
  // Centroid of the full set is the box center, not face-weighted.
  assert.ok(closeVec(elementsCentroidWorld(scene, faces), [0, 1, 0]));
  // Moving via overlapping faces moves each vertex once (+1, not +3).
  moveElementsWorld(scene, faces, [1, 0, 0]);
  assert.ok(closeVec(elementsCentroidWorld(scene, faces), [1, 1, 0]));
});

test('set centroid: 8 vertices of a box average to its center', () => {
  const scene = createScene();
  const id = addBox(scene, { position: [2, 1, -1] });
  assert.ok(closeVec(
    elementsCentroidWorld(scene, allVertices(id)),
    [2, 1, -1],
  ));
  // Top 4 vertices (indices 2,3,6,7 in the box factory) -> y=2.
  const top = [2, 3, 6, 7].map((index) => ({ kind: 'vertex', nodeId: id, index }));
  assert.ok(closeVec(elementsCentroidWorld(scene, top), [2, 2, -1]));
});

test('rotate set about centroid: 90 degrees swaps axes, distances kept', () => {
  const scene = createScene();
  const id = addBox(scene, { position: [0, 1, 0] });
  const top = [2, 3, 6, 7].map((index) => ({ kind: 'vertex', nodeId: id, index }));
  const centroid = elementsCentroidWorld(scene, top); // [0,2,0]
  const before = top.map((el) => elementCentroidWorld(scene, el));
  const distBefore = before.map((p) => Math.hypot(
    p[0] - centroid[0], p[1] - centroid[1], p[2] - centroid[2],
  ));
  assert.ok(rotateElementsWorld(scene, top, 2, 90)); // about world Z
  const after = top.map((el) => elementCentroidWorld(scene, el));
  // Centroid unmoved; x/y offsets swapped (x,y) -> (-y,x) rel. centroid.
  assert.ok(closeVec(elementsCentroidWorld(scene, top), centroid));
  after.forEach((p, i) => {
    assert.ok(close(p[0] - centroid[0], -(before[i][1] - centroid[1])));
    assert.ok(close(p[1] - centroid[1], before[i][0] - centroid[0]));
    assert.ok(close(p[2], before[i][2]));
    assert.ok(close(Math.hypot(
      p[0] - centroid[0], p[1] - centroid[1], p[2] - centroid[2],
    ), distBefore[i]));
  });
  // Bad angles rejected, scene untouched.
  const snapshot = JSON.stringify(scene.nodes[id].mesh);
  assert.equal(rotateElementsWorld(scene, top, 2, 0), false);
  assert.equal(rotateElementsWorld(scene, top, 2, NaN), false);
  assert.equal(JSON.stringify(scene.nodes[id].mesh), snapshot);
});

test('scale set about combined centroid across two objects', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-2, 1, 0] });
  const b = addBox(scene, { position: [2, 1, 0] });
  const elements = [...allVertices(a), ...allVertices(b)];
  const centroid = elementsCentroidWorld(scene, elements);
  assert.ok(closeVec(centroid, [0, 1, 0]));
  assert.ok(scaleTargetsWorld(
    scene, elementTargets(scene, elements), centroid, 0, 0.5,
  ));
  assert.ok(closeVec(
    elementsCentroidWorld(scene, allVertices(a)), [-1, 1, 0],
  ));
  assert.ok(closeVec(
    elementsCentroidWorld(scene, allVertices(b)), [1, 1, 0],
  ));
});

test('store: marquee select, shift-add, toggle, singleton derivation', () => {
  const store = new Store();
  const [boxA, boxB] = store.scene.roots;
  const count = store.applyMarquee({ elements: allVertices(boxA) });
  assert.equal(count, 8);
  assert.equal(store.selection.elements.length, 8);
  assert.deepEqual(store.selection.nodes, [boxA]); // owner synced
  assert.equal(store.selectedElement(), null); // not a singleton
  assert.equal(store.selection.face, null);
  // Shift-marquee adds the other box's vertices.
  store.applyMarquee({ elements: allVertices(boxB) }, { additive: true });
  assert.equal(store.selection.elements.length, 16);
  assert.deepEqual(store.selection.nodes, [boxA, boxB]);
  // Shift-click toggles one vertex back out.
  store.toggleElement({ kind: 'vertex', nodeId: boxA, index: 0 });
  assert.equal(store.selection.elements.length, 15);
  assert.ok(!store.isElementSelected({ kind: 'vertex', nodeId: boxA, index: 0 }));
  // Single face: derived singleton feeds split/extrude.
  store.selectElements([{ kind: 'face', nodeId: boxA, index: 4 }]);
  assert.deepEqual(store.selection.face, { nodeId: boxA, index: 4 });
  assert.deepEqual(
    store.selectedElement(),
    { kind: 'face', nodeId: boxA, index: 4 },
  );
  // Two faces: no singleton, split refuses with a status.
  store.selectElements([
    { kind: 'face', nodeId: boxA, index: 4 },
    { kind: 'face', nodeId: boxA, index: 0 },
  ]);
  assert.equal(store.selection.face, null);
  store.splitSelectedFace();
  assert.match(store.status, /single face/);
});

test('store: marquee set move/rotate/scale are single undo steps', () => {
  const store = new Store();
  const [boxA] = store.scene.roots;
  store.applyMarquee({ elements: allVertices(boxA) });
  const centroid = () => elementsCentroidWorld(
    store.scene, store.selection.elements,
  );
  assert.ok(closeVec(centroid(), [-1.75, 1, 0]));
  // Inspector position: set centroid x to 0.
  assert.ok(store.setSelectionPositionAxis(0, 0));
  assert.ok(closeVec(centroid(), [0, 1, 0]));
  // Rotate the 8 vertices 90° about Y: box footprint swaps, still 2x2.
  assert.ok(store.rotateSelectedAxis(1, 90));
  assert.ok(closeVec(centroid(), [0, 1, 0]));
  // Scale x by 0.5 about the centroid.
  assert.ok(store.scaleSelectedAxis(0, 0.5));
  const xs = store.scene.nodes[boxA].mesh.vertices.map((v) => v[0]);
  assert.ok(close(Math.max(...xs) - Math.min(...xs), 1));
  // Move Up moves the set, not the node origin.
  store.moveSelectedWorld([0, 1, 0]);
  assert.ok(closeVec(centroid(), [0, 2, 0]));
  assert.ok(closeVec(store.scene.nodes[boxA].position, [-1.75, 1, 0]));
  // Four undos restore the original centroid and selection survives.
  store.undo();
  store.undo();
  store.undo();
  store.undo();
  assert.ok(closeVec(centroid(), [-1.75, 1, 0]));
  assert.equal(store.selection.elements.length, 8);
});

test('store: object marquee + additive, prune after delete', () => {
  const store = new Store();
  const [boxA, boxB] = store.scene.roots;
  store.applyMarquee({ nodeIds: [boxA] });
  assert.deepEqual(store.selection.nodes, [boxA]);
  store.applyMarquee({ nodeIds: [boxB] }, { additive: true });
  assert.deepEqual(store.selection.nodes, [boxA, boxB]);
  // Element set prunes when its object is deleted via undo history.
  store.applyMarquee({ elements: allVertices(boxA) });
  store.deleteSelected(); // deletes owner boxA
  assert.equal(store.selection.elements.length, 0);
  assert.equal(store.selection.nodes.length, 0);
  store.undo(); // box back; selection stays empty (pruned, not revived)
  assert.ok(store.scene.nodes[boxA]);
  assert.equal(store.selection.elements.length, 0);
});
