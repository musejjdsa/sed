// Materials: library, assignment to selections, delete fallback,
// legacy migration, serialization, and preservation through
// split/extrude/cleave/dissolve/bake.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createScene, createStarterScene, addBox, addSphere, groupNodes,
  serializeScene, deserializeScene, cleaveObjects, bakeMask,
} from '../src/model/scene-model.js';
import {
  applyMaterialToSelection, createMaterial, deleteMaterial,
  duplicateMaterial, ensureSceneMaterials, faceMaterialId,
  selectionMaterialIds, updateMaterial,
} from '../src/model/materials.js';
import {
  splitFace, extrudeFace, dissolveEdge, cleaveFaceBetween,
} from '../src/model/operations.js';
import { clipMeshByPlane } from '../src/model/cleave.js';
import { Store } from '../src/app/store.js';

test('starter scene: palette colours become shared library materials', () => {
  const scene = createStarterScene();
  const objects = Object.values(scene.nodes);
  assert.equal(Object.keys(scene.materials).length, 2);
  for (const node of objects) {
    assert.ok(scene.materials[node.materialId]);
    assert.equal(scene.materials[node.materialId].color, node.color);
    assert.deepEqual(node.mesh.faceMaterials,
      node.mesh.faces.map(() => null));
  }
});

test('create/update/duplicate: edits follow assignments, colour syncs', () => {
  const scene = createStarterScene();
  const [box] = Object.values(scene.nodes);
  const id = createMaterial(scene, { name: 'Red', color: '#FF0000' });
  assert.equal(scene.materials[id].color, '#ff0000');
  applyMaterialToSelection(scene, { nodes: [box.id], elements: [] }, id);
  updateMaterial(scene, id, { color: '#00ff00', roughness: 2, opacity: -1 });
  assert.equal(box.color, '#00ff00');
  assert.equal(scene.materials[id].roughness, 1); // clamped
  assert.equal(scene.materials[id].opacity, 0);
  const copy = duplicateMaterial(scene, id);
  assert.equal(scene.materials[copy].name, 'Red (1)');
  assert.equal(scene.materials[copy].color, '#00ff00');
});

test('apply to faces, edges (adjacent), vertices (adjacent)', () => {
  const scene = createStarterScene();
  const [box] = Object.values(scene.nodes);
  const id = createMaterial(scene, { name: 'Accent' });
  let result = applyMaterialToSelection(scene, {
    nodes: [box.id],
    elements: [{ kind: 'face', nodeId: box.id, index: 0 }],
  }, id);
  assert.deepEqual(result, { faces: 1, objects: 0 });
  assert.equal(box.mesh.faceMaterials[0], id);
  assert.equal(box.mesh.faceMaterials[1], null);

  // Edge 4-5 is shared by front (0) and bottom (5).
  result = applyMaterialToSelection(scene, {
    nodes: [box.id],
    elements: [{ kind: 'edge', nodeId: box.id, a: 4, b: 5 }],
  }, id);
  assert.equal(result.faces, 2);
  assert.equal(box.mesh.faceMaterials[5], id);

  // Vertex 1 touches back/right/bottom faces.
  const other = createMaterial(scene, { name: 'Other' });
  result = applyMaterialToSelection(scene, {
    nodes: [box.id],
    elements: [{ kind: 'vertex', nodeId: box.id, index: 1 }],
  }, other);
  assert.equal(result.faces, 3);
  assert.equal(faceMaterialId(scene, box, 1), other);
});

test('apply to object/group sets default and clears overrides', () => {
  const scene = createStarterScene();
  const [a, b] = Object.values(scene.nodes);
  const accent = createMaterial(scene, { name: 'Accent' });
  applyMaterialToSelection(scene, {
    nodes: [a.id],
    elements: [{ kind: 'face', nodeId: a.id, index: 0 }],
  }, accent);
  const groupId = groupNodes(scene, [a.id, b.id]);
  const main = createMaterial(scene, { name: 'Main' });
  const result = applyMaterialToSelection(
    scene, { nodes: [groupId], elements: [] }, main,
  );
  assert.deepEqual(result, { faces: 0, objects: 2 });
  for (const node of [a, b]) {
    assert.equal(node.materialId, main);
    assert.ok(node.mesh.faceMaterials.every((m) => m === null));
  }
  assert.deepEqual(
    selectionMaterialIds(scene, { nodes: [groupId], elements: [] }),
    [main],
  );
});

test('delete material: overrides fall back, default falls back to colour', () => {
  const scene = createStarterScene();
  const [box] = Object.values(scene.nodes);
  const accent = createMaterial(scene, { name: 'Accent', color: '#123456' });
  applyMaterialToSelection(scene, {
    nodes: [box.id],
    elements: [{ kind: 'face', nodeId: box.id, index: 0 }],
  }, accent);
  deleteMaterial(scene, accent);
  assert.equal(box.mesh.faceMaterials[0], null);
  assert.equal(faceMaterialId(scene, box, 0), box.materialId);

  const defaultId = box.materialId;
  const color = box.color;
  deleteMaterial(scene, defaultId);
  assert.equal(box.materialId, null);
  assert.equal(box.color, color); // flat-colour fallback keeps look
  assert.equal(faceMaterialId(scene, box, 0), null);
  // Explicit null survives ensure/serialize (no resurrection).
  ensureSceneMaterials(scene);
  assert.equal(box.materialId, null);
  assert.equal(deserializeScene(serializeScene(scene)).nodes[box.id].materialId,
    null);
});

test('legacy scene migration: shared colour dedupes to one material', () => {
  const legacy = JSON.stringify({
    version: 1,
    roots: ['n1', 'n2'],
    nextId: 3,
    nodes: {
      n1: {
        id: 'n1', kind: 'object', name: 'A', color: '#ff0000',
        mesh: { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] },
        position: [0, 0, 0], rotationDeg: [0, 0, 0], maskFor: null,
      },
      n2: {
        id: 'n2', kind: 'object', name: 'B', color: '#FF0000',
        mesh: { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] },
        position: [2, 0, 0], rotationDeg: [0, 0, 0], maskFor: null,
      },
    },
  });
  const scene = deserializeScene(legacy);
  assert.equal(Object.keys(scene.materials).length, 1);
  assert.equal(scene.nodes.n1.materialId, scene.nodes.n2.materialId);
  assert.deepEqual(scene.nodes.n1.mesh.faceMaterials, [null]);
});

test('serialization round-trip: library + assignments + rounding', () => {
  const scene = createStarterScene();
  const [box] = Object.values(scene.nodes);
  const id = createMaterial(scene, {
    name: 'Glass', color: '#88ccff', opacity: 0.123456789,
    roughness: 0.111111111, emissive: '#010203',
  });
  applyMaterialToSelection(scene, {
    nodes: [box.id],
    elements: [{ kind: 'face', nodeId: box.id, index: 2 }],
  }, id);
  const json = serializeScene(scene);
  const data = JSON.parse(json);
  assert.equal(data.materials[id].opacity, 0.123457);
  assert.equal(data.materials[id].roughness, 0.111111);
  const restored = deserializeScene(json);
  assert.equal(restored.nodes[box.id].mesh.faceMaterials[2], id);
  assert.equal(restored.materials[id].name, 'Glass');
  assert.equal(serializeScene(restored), json);
});

test('split/extrude/cleave-face/dissolve preserve face materials', () => {
  const scene = createStarterScene();
  const [box] = Object.values(scene.nodes);
  const accent = createMaterial(scene, { name: 'Accent' });
  box.mesh.faceMaterials[0] = accent;

  const split = splitFace(box.mesh, 0).mesh;
  assert.equal(split.faceMaterials[0], accent);
  assert.equal(split.faceMaterials[1], accent);
  assert.equal(split.faceMaterials.length, split.faces.length);

  const extruded = extrudeFace(box.mesh, 0, 1).mesh;
  // Cap + 4 side walls inherit; remaining faces keep theirs.
  assert.ok(extruded.faceMaterials.slice(0, 5).every((m) => m === accent));
  assert.equal(extruded.faceMaterials.length, extruded.faces.length);

  const cleaved = cleaveFaceBetween(box.mesh, 0,
    { a: 4, b: 5, t: 0.5 }, { a: 6, b: 7, t: 0.5 }).mesh;
  assert.equal(cleaved.faceMaterials[0], accent);
  assert.equal(cleaved.faceMaterials[1], accent);

  // Dissolve seam between accent face and default face -> default.
  const dissolved = dissolveEdge(box.mesh, 4, 5).mesh;
  assert.equal(dissolved.faceMaterials[0], null);
  assert.equal(dissolved.faceMaterials.length, dissolved.faces.length);
});

test('object cleave clip: pieces inherit, cap is object default', () => {
  const scene = createStarterScene();
  const [box] = Object.values(scene.nodes);
  const accent = createMaterial(scene, { name: 'Accent' });
  box.mesh.faceMaterials[0] = accent; // front
  const clipped = clipMeshByPlane(box.mesh, { normal: [0, 1, 0], w: 0 });
  assert.ok(clipped);
  for (const half of [clipped.negative, clipped.positive]) {
    assert.equal(half.faceMaterials.length, half.faces.length);
    // Front-face pieces keep the accent; exactly one cap is null
    // among faces lying in the cut plane (checked loosely: some
    // accent and some null present).
    assert.ok(half.faceMaterials.includes(accent));
    assert.ok(half.faceMaterials.includes(null));
  }
  const result = cleaveObjects(scene, [box.id], { normal: [0, 1, 0], w: 1 });
  assert.ok(result);
  for (const id of [box.id, ...result.resultIds]) {
    const node = scene.nodes[id];
    assert.equal(node.mesh.faceMaterials.length, node.mesh.faces.length);
    assert.ok(node.mesh.faceMaterials.includes(accent));
  }
});

test('bake: target face materials survive, cavity is default', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube', position: [0, 1, 0] });
  const sphere = addSphere(scene, { name: 'Ball', position: [0.8, 1, 0] });
  const accent = createMaterial(scene, { name: 'Accent' });
  scene.nodes[cube].mesh.faceMaterials[2] = accent; // right face
  scene.nodes[sphere].maskFor = cube;
  const result = bakeMask(scene, sphere);
  assert.equal(result.outcome, 'baked');
  const baked = scene.nodes[cube];
  assert.equal(baked.mesh.faceMaterials.length, baked.mesh.faces.length);
  assert.ok(baked.mesh.faceMaterials.includes(accent));
  assert.ok(baked.mesh.faceMaterials.includes(null)); // cavity/default
  assert.ok(baked.mesh.faceMaterials.every(
    (m) => m === null || scene.materials[m],
  ));
});

test('store: create/apply/edit/delete are undoable steps', () => {
  const store = new Store();
  const [box] = Object.values(store.scene.nodes);
  const id = store.createMaterial();
  store.selectElements([{ kind: 'face', nodeId: box.id, index: 0 }]);
  store.applyMaterial(id);
  assert.equal(store.scene.nodes[box.id].mesh.faceMaterials[0], id);
  store.undo();
  assert.equal(store.scene.nodes[box.id].mesh.faceMaterials[0], null);
  store.redo();
  assert.equal(store.scene.nodes[box.id].mesh.faceMaterials[0], id);

  // Slider-style transient edit with one history entry.
  store.beginHistory();
  store.updateMaterial(id, { roughness: 0.2 }, { transient: true });
  store.updateMaterial(id, { roughness: 0.3 }, { transient: true });
  assert.equal(store.scene.materials[id].roughness, 0.3);
  store.undo();
  assert.notEqual(store.scene.materials[id].roughness, 0.3);

  store.deleteMaterial(id);
  assert.equal(store.scene.materials[id], undefined);
  store.undo();
  assert.ok(store.scene.materials[id]);
});

test('ensureSceneMaterials repairs dangling assignments', () => {
  const scene = createStarterScene();
  const [box] = Object.values(scene.nodes);
  box.materialId = 'm999';
  box.mesh.faceMaterials[0] = 'm888';
  ensureSceneMaterials(scene);
  assert.ok(scene.materials[box.materialId]);
  assert.equal(box.mesh.faceMaterials[0], null);
});

test('inspector dropdown: apply immediately, clear, no-op, wiring', async () => {
  const store = new Store();
  const [box, other] = Object.values(store.scene.nodes);
  const id = store.createMaterial();
  store.selectNodes([box.id]);
  const undoDepth = store.undoStack.length;
  store.applyMaterial(id);
  assert.equal(store.scene.nodes[box.id].materialId, id);
  assert.equal(store.selectedMaterialId, id);
  assert.equal(store.undoStack.length, undoDepth + 1);
  // Choosing the already-effective material adds no history.
  store.applyMaterial(id);
  assert.equal(store.undoStack.length, undoDepth + 1);
  // Group selection expands to descendants.
  store.selectNodes([box.id, other.id]);
  store.groupSelected();
  const groupId = store.selection.nodes[0];
  assert.equal(store.scene.nodes[groupId].kind, 'group');
  const second = store.createMaterial();
  store.applyMaterial(second);
  for (const node of Object.values(store.scene.nodes)) {
    if (node.kind === 'object') assert.equal(node.materialId, second);
  }
  // Default color clears default + overrides, keeps flat colour.
  store.selectNodes([box.id]);
  const color = store.scene.nodes[box.id].color;
  store.applyMaterial(null);
  assert.equal(store.scene.nodes[box.id].materialId, null);
  assert.equal(store.scene.nodes[box.id].color, color);
  assert.ok(store.scene.nodes[box.id].mesh.faceMaterials
    .every((m) => m === null));
  // Face selection assigns only that face; clearing removes it.
  store.selectElements([{ kind: 'face', nodeId: box.id, index: 0 }]);
  store.applyMaterial(id);
  assert.equal(store.scene.nodes[box.id].mesh.faceMaterials[0], id);
  store.applyMaterial(null);
  assert.equal(store.scene.nodes[box.id].mesh.faceMaterials[0], null);
  // Wiring: inspector dropdown applies; bottom panel has no Apply.
  const fs = await import('node:fs');
  const inspector = fs.readFileSync(
    new URL('../src/components/inspector-panel.js', import.meta.url), 'utf8');
  assert.match(inspector, /data-material-select/);
  assert.match(inspector, /store\.applyMaterial\(event\.target\.value \|\| null\)/);
  assert.match(inspector, /__mixed/);
  assert.match(inspector, /selectionLibraryInstanceIds/);
  const panel = fs.readFileSync(
    new URL('../src/components/tool-panel.js', import.meta.url), 'utf8');
  assert.doesNotMatch(panel, /Apply to Selection/);
  assert.doesNotMatch(panel, /data-material-action="apply"/);
});
