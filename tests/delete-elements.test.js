// Element Delete semantics: Edge mode dissolves edges (adjacent
// faces merge, shared vertices retained), Face mode deletes faces
// leaving a hole, Vertex mode dissolves safe vertices and refuses
// real corners — Delete must never fall through to deleting the
// whole object outside Object mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createBoxMesh, createMesh, isWatertight } from '../src/model/mesh-data.js';
import {
  dissolveEdge, dissolveEdges, deleteFaces, pruneOrphanVertices,
} from '../src/model/operations.js';
import { Store } from '../src/app/store.js';

test('dissolve triangulation diagonal: two triangles become one quad', () => {
  // A square split along diagonal 0-2, as bake triangulation leaves it.
  const mesh = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
    [[0, 1, 2], [0, 2, 3]],
  );
  const result = dissolveEdge(mesh, 0, 2);
  assert.equal(result.mesh.faces.length, 1);
  assert.deepEqual(result.mesh.faces[0], [0, 1, 2, 3]);
  // Both diagonal endpoints are relied on by the quad's edges.
  assert.equal(result.mesh.vertices.length, 4);
  assert.equal(result.removedVertices, 0);
  // Input mesh untouched (pure operation).
  assert.equal(mesh.faces.length, 2);
});

test('dissolve cube edge: 6 faces -> 5, merged ring is a hexagon', () => {
  const box = createBoxMesh(2, 2, 2);
  const result = dissolveEdge(box, 6, 7); // front/top shared edge
  assert.equal(result.mesh.faces.length, 5);
  const merged = result.mesh.faces[result.mergedFaceIndex];
  assert.equal(merged.length, 6);
  assert.deepEqual([...merged].sort((x, y) => x - y), [2, 3, 4, 5, 6, 7]);
  // Every vertex is still used by other faces; none pruned.
  assert.equal(result.mesh.vertices.length, 8);
  assert.equal(result.removedVertices, 0);
  // Non-planar merged face is allowed; the solid stays closed.
  assert.ok(isWatertight(result.mesh));
});

test('dissolve refuses boundary and non-manifold edges', () => {
  const quad = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
    [[0, 1, 2, 3]],
  );
  assert.equal(dissolveEdge(quad, 0, 1), null); // boundary: one face
  assert.equal(dissolveEdge(quad, 0, 2), null); // not an edge at all

  const threeFaces = createMesh(
    [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]],
    [[0, 1, 2], [1, 0, 3], [0, 1, 4]],
  );
  assert.equal(dissolveEdge(threeFaces, 0, 1), null); // non-manifold
});

test('dissolveEdges: marquee set dissolves sequentially, counts refusals', () => {
  // 2x2 grid of quads; dissolve the two internal vertical edges.
  const vertices = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) vertices.push([col, row, 0]);
  }
  const mesh = createMesh(vertices, [
    [0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7],
  ]);
  const result = dissolveEdges(mesh, [[1, 4], [4, 7], [0, 1]]);
  assert.equal(result.dissolved, 2);
  assert.equal(result.refused, 1); // 0-1 is a boundary edge
  assert.equal(result.mesh.faces.length, 2);
  // Center vertex 4 and edge vertices 1/7 remain in the merged
  // rings (collinear consecutive vertices are kept).
  assert.equal(result.mesh.vertices.length, 9);
  assert.equal(result.removedVertices, 0);
});

test('deleteFaces leaves a hole and prunes only orphaned vertices', () => {
  const box = createBoxMesh(2, 2, 2);
  const holed = deleteFaces(box, [0]); // front face
  assert.equal(holed.deleted, 1);
  assert.equal(holed.mesh.faces.length, 5);
  assert.equal(holed.mesh.vertices.length, 8); // all still shared
  assert.equal(isWatertight(holed.mesh), false);

  const twoPieces = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
      [2, 0, 0], [3, 0, 0], [3, 1, 0]],
    [[0, 1, 2, 3], [4, 5, 6]],
  );
  const pruned = deleteFaces(twoPieces, [1, 99]);
  assert.equal(pruned.deleted, 1);
  assert.equal(pruned.refused, 1);
  assert.equal(pruned.removedVertices, 3);
  assert.equal(pruned.mesh.vertices.length, 4);
  assert.deepEqual(pruned.mesh.faces, [[0, 1, 2, 3]]);
});

test('pruneOrphanVertices retains every referenced vertex', () => {
  const mesh = createMesh(
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [9, 9, 9]],
    [[0, 1, 2]],
  );
  const result = pruneOrphanVertices(mesh);
  assert.equal(result.removedVertices, 1);
  assert.deepEqual(result.mesh.faces, [[0, 1, 2]]);
});

const starterBox = (store) => {
  const [boxA] = store.scene.roots;
  return [boxA, store.scene.nodes[boxA]];
};

test('store: Edge mode Delete dissolves, object survives, undo restores', () => {
  const store = new Store();
  const [boxA, node] = starterBox(store);
  store.setMode('edge');
  store.selectElements([{ kind: 'edge', nodeId: boxA, a: 6, b: 7 }]);
  const result = store.deleteSelected();
  assert.deepEqual(result, { done: 1, refused: 0 });
  assert.ok(store.scene.nodes[boxA]); // NOT deleted
  assert.equal(node.mesh.faces.length, 5);
  assert.equal(store.selection.elements.length, 0);
  assert.deepEqual(store.selection.nodes, [boxA]); // owner stays selected
  assert.match(store.status, /Dissolved 1 edge/);
  store.undo();
  assert.equal(store.scene.nodes[boxA].mesh.faces.length, 6);
  store.redo();
  assert.equal(store.scene.nodes[boxA].mesh.faces.length, 5);
});

test('store: Vertex mode Delete refuses a corner, never deletes object', () => {
  const store = new Store();
  const [boxA, node] = starterBox(store);
  store.setMode('vertex');
  store.selectElements([{ kind: 'vertex', nodeId: boxA, index: 0 }]);
  // A cube corner is a real corner: dissolving it would change
  // the shape, so it refuses (safe vertices dissolve — see
  // cleanup.test.js).
  assert.deepEqual(store.deleteSelected(), { done: 0, refused: 1 });
  assert.ok(store.scene.nodes[boxA]);
  assert.equal(node.mesh.faces.length, 6);
  assert.equal(node.mesh.vertices.length, 8);
  assert.equal(store.undoStack.length, 0); // no history entry
  assert.equal(store.selection.elements.length, 1); // kept
  assert.match(store.status, /Could not dissolve 1 vertex/);
});

test('store: Face mode Delete removes face(s), hole left, undo restores', () => {
  const store = new Store();
  const [boxA, node] = starterBox(store);
  store.setMode('face');
  store.selectElements([
    { kind: 'face', nodeId: boxA, index: 0 },
    { kind: 'face', nodeId: boxA, index: 4 },
  ]);
  const result = store.deleteSelected();
  assert.deepEqual(result, { done: 2, refused: 0 });
  assert.ok(store.scene.nodes[boxA]);
  assert.equal(node.mesh.faces.length, 4);
  assert.equal(node.mesh.vertices.length, 8);
  store.undo();
  assert.equal(store.scene.nodes[boxA].mesh.faces.length, 6);
});

test('store: refused edge dissolve leaves scene, history, selection intact', () => {
  const store = new Store();
  const [boxA, node] = starterBox(store);
  store.setMode('face');
  store.selectElements([{ kind: 'face', nodeId: boxA, index: 0 }]);
  store.deleteSelected(); // front gone; edge 4-5 is now boundary
  const historyDepth = store.undoStack.length;
  store.setMode('edge');
  store.selectElements([{ kind: 'edge', nodeId: boxA, a: 4, b: 5 }]);
  const result = store.deleteSelected();
  assert.deepEqual(result, { done: 0, refused: 1 });
  assert.equal(node.mesh.faces.length, 5);
  assert.equal(store.undoStack.length, historyDepth);
  assert.equal(store.selection.elements.length, 1); // kept
  assert.match(store.status, /Could not dissolve 1 edge/);
});

test('store: edge set spanning two objects dissolves in one undo step', () => {
  const store = new Store();
  const [boxA, boxB] = store.scene.roots;
  store.setMode('edge');
  store.selectElements([
    { kind: 'edge', nodeId: boxA, a: 6, b: 7 },
    { kind: 'edge', nodeId: boxB, a: 6, b: 7 },
  ]);
  const result = store.deleteSelected();
  assert.deepEqual(result, { done: 2, refused: 0 });
  assert.equal(store.scene.nodes[boxA].mesh.faces.length, 5);
  assert.equal(store.scene.nodes[boxB].mesh.faces.length, 5);
  assert.equal(store.undoStack.length, 1);
  store.undo();
  assert.equal(store.scene.nodes[boxA].mesh.faces.length, 6);
  assert.equal(store.scene.nodes[boxB].mesh.faces.length, 6);
});

test('store: Object mode Delete still deletes the node', () => {
  const store = new Store();
  const [boxA] = starterBox(store);
  store.selectNodes([boxA]);
  store.deleteSelected();
  assert.equal(store.scene.nodes[boxA], undefined);
  store.undo();
  assert.ok(store.scene.nodes[boxA]);
});

test('store: Edge/Face mode Delete with no element selected is a hint', () => {
  const store = new Store();
  const [boxA] = starterBox(store);
  store.setMode('edge');
  store.selectNodes([boxA]);
  assert.equal(store.deleteSelected(), null);
  assert.ok(store.scene.nodes[boxA]); // object NOT deleted
  assert.match(store.status, /Select an edge first/);
});
