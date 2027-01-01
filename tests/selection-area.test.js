// Selection area (v1.72.0): coverage footprint union + surface
// area, raw vs Mask/Intersection-applied, inspector wiring.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

import {
  projectedUnionArea, selectionArea,
} from '../src/model/selection-area.js';
import {
  addBox, createScene, groupNodes,
} from '../src/model/scene-model.js';
import { faceNormal } from '../src/model/mesh-data.js';

const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const source = (rel) => readFileSync(
  fileURLToPath(new URL(rel, import.meta.url)), 'utf8',
);
const square = (x, z, size = 2) => [
  [x, z], [x + size, z], [x + size, z + size], [x, z + size],
];

test('projected union: overlap, nesting, disjoint, crossing', () => {
  assert.ok(close(projectedUnionArea([square(0, 0)]), 4));
  // Half-overlapping squares: 4 + 4 - 2 shared.
  assert.ok(close(projectedUnionArea([square(0, 0), square(1, 0)]), 6));
  // Nested square adds nothing.
  assert.ok(close(projectedUnionArea([square(0, 0), square(0.5, 0.5, 1)]), 4));
  // Disjoint squares sum.
  assert.ok(close(projectedUnionArea([square(0, 0), square(5, 5)]), 8));
  // Identical stacked projections count once.
  assert.ok(close(projectedUnionArea([square(0, 0), square(0, 0)]), 4));
  // Crossing triangles (an X bowtie pair): each area 2, the union
  // is the 2x2 square minus two corner triangles of area 0.5.
  const up = [[0, 0], [2, 0], [1, 2]];
  const down = [[0, 2], [2, 2], [1, 0]];
  assert.ok(close(projectedUnionArea([up, down]), 3), 'crossing triangles');
  assert.equal(projectedUnionArea([]), 0);
});

test('box: coverage is the top footprint, surface sums all faces', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Box', position: [0, 0.5, 0], size: [2, 1, 3] });
  const area = selectionArea(scene, { nodes: [box], elements: [] });
  assert.equal(area.objectCount, 1);
  assert.equal(area.faceCount, null);
  assert.equal(area.hasModifiers, false);
  assert.ok(close(area.applied.coverage, 6), `coverage ${area.applied.coverage}`);
  assert.ok(close(area.applied.surface, 22), `surface ${area.applied.surface}`);
  assert.deepEqual(area.raw, area.applied);
});

test('overlapping selection: coverage unions, surface sums', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A', position: [0, 0.5, 0], size: [2, 1, 2] });
  const b = addBox(scene, { name: 'B', position: [1, 0.5, 0], size: [2, 1, 2] });
  const area = selectionArea(scene, { nodes: [a, b], elements: [] });
  // Footprints x[-1,1] and x[0,2], both z[-1,1]: union 3x2.
  assert.ok(close(area.applied.coverage, 6), `coverage ${area.applied.coverage}`);
  assert.ok(close(area.applied.coverageSum, 8));
  // Each box surface 16, both shells count.
  assert.ok(close(area.applied.surface, 32));
});

test('group clipped by Intersection: raw vs clipped coverage', () => {
  const scene = createScene();
  const matA = addBox(scene, { name: 'Mat A', position: [-1, 0.05, 0], size: [2, 0.1, 2] });
  const matB = addBox(scene, { name: 'Mat B', position: [1, 0.05, 0], size: [2, 0.1, 2] });
  const mats = groupNodes(scene, [matA, matB]);
  // Room Space keeps x >= 0 only: Mat A vanishes, Mat B stays whole.
  const room = addBox(scene, { name: 'Room Space', position: [1, 1, 0], size: [2, 2, 4] });
  scene.nodes[room].intersectFor = mats;

  const area = selectionArea(scene, { nodes: [mats], elements: [] });
  assert.equal(area.objectCount, 2);
  assert.equal(area.hasModifiers, true);
  assert.deepEqual(area.modifierNames, ['Room Space']);
  assert.ok(close(area.raw.coverage, 8), `raw ${area.raw.coverage}`);
  assert.ok(close(area.applied.coverage, 4), `clipped ${area.applied.coverage}`);
  assert.ok(area.applied.surface < area.raw.surface);

  // Selecting one mat alone reports its own raw vs clipped.
  const one = selectionArea(scene, { nodes: [matA], elements: [] });
  assert.ok(close(one.raw.coverage, 4));
  assert.ok(close(one.applied.coverage, 0), `mat A clipped ${one.applied.coverage}`);

  // Group + child together does not double-count the child.
  const both = selectionArea(scene, { nodes: [mats, matB], elements: [] });
  assert.ok(close(both.raw.coverage, 8));
  assert.ok(close(both.applied.coverage, 4));
});

test('mask cut: applied coverage loses the masked half', () => {
  const scene = createScene();
  const slab = addBox(scene, { name: 'Slab', position: [0, 0.5, 0], size: [4, 1, 2] });
  const mask = addBox(scene, { name: 'Mask', position: [1, 0.5, 0], size: [2, 2, 4] });
  scene.nodes[mask].maskFor = slab;
  const area = selectionArea(scene, { nodes: [slab], elements: [] });
  assert.equal(area.hasModifiers, true);
  assert.deepEqual(area.modifierNames, ['Mask']);
  assert.ok(close(area.raw.coverage, 8));
  assert.ok(close(area.applied.coverage, 4), `cut ${area.applied.coverage}`);
});

test('modifier volume: excluded from a mix, measured alone', () => {
  const scene = createScene();
  const mat = addBox(scene, { name: 'Mat', position: [0, 0.05, 0], size: [2, 0.1, 2] });
  const room = addBox(scene, { name: 'Room Space', position: [0, 1, 0], size: [4, 2, 4] });
  scene.nodes[room].intersectFor = mat;
  const mixed = selectionArea(scene, { nodes: [mat, room], elements: [] });
  assert.equal(mixed.objectCount, 1);
  assert.equal(mixed.excludedModifierCount, 1);
  assert.ok(close(mixed.applied.coverage, 4));
  const alone = selectionArea(scene, { nodes: [room], elements: [] });
  assert.equal(alone.objectCount, 1);
  assert.equal(alone.excludedModifierCount, 0);
  assert.ok(close(alone.applied.coverage, 16));
});

test('face selection: face area + footprint, clipped by Intersection', () => {
  const scene = createScene();
  const mat = addBox(scene, { name: 'Mat', position: [0, 0.05, 0], size: [2, 0.1, 2] });
  const mesh = scene.nodes[mat].mesh;
  const top = mesh.faces.findIndex(
    (_, index) => faceNormal(mesh, index)[1] > 0.99,
  );
  assert.ok(top >= 0);
  const plain = selectionArea(scene, {
    nodes: [], elements: [{ kind: 'face', nodeId: mat, index: top }],
  });
  assert.equal(plain.faceCount, 1);
  assert.ok(close(plain.applied.surface, 4));
  assert.ok(close(plain.applied.coverage, 4));

  const room = addBox(scene, { name: 'Room Space', position: [0.5, 1, 0], size: [1, 2, 4] });
  scene.nodes[room].intersectFor = mat; // keeps x in [0, 1]
  const clipped = selectionArea(scene, {
    nodes: [], elements: [{ kind: 'face', nodeId: mat, index: top }],
  });
  assert.ok(close(clipped.raw.surface, 4));
  assert.ok(close(clipped.applied.surface, 2), `face clipped ${clipped.applied.surface}`);
  assert.ok(close(clipped.applied.coverage, 2));
});

test('nothing measurable returns null', () => {
  const scene = createScene();
  assert.equal(selectionArea(scene, { nodes: [], elements: [] }), null);
  assert.equal(selectionArea(scene, null), null);
  const box = addBox(scene, { name: 'Box' });
  assert.equal(selectionArea(scene, {
    nodes: [], elements: [{ kind: 'vertex', nodeId: box, index: 0 }],
  }), null);
});

test('inspector shows the Area section with clipped headline', () => {
  const inspector = source('../src/components/inspector-panel.js');
  assert.match(inspector, /selection-area\.js/);
  assert.match(inspector, /section\('area', 'Area'/);
  assert.match(inspector, /Coverage \(clipped\)/);
  assert.match(inspector, /formatArea/);
  const sections = source('../src/components/inspector-sections-model.js');
  assert.match(sections, /id: 'area', label: 'Area'/);
});
