// Imported-scene XSS hardening: crafted material ids are rekeyed
// on load, crafted colours normalized, and every imported string
// interpolated into panel markup is HTML-escaped.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createStarterScene, serializeScene, deserializeScene,
} from '../src/model/scene-model.js';
import { SAFE_MATERIAL_ID } from '../src/model/materials.js';
import { escapeHtml } from '../src/components/escape-html.js';

test('escapeHtml neutralizes markup and attribute breakouts', () => {
  assert.equal(
    escapeHtml('"><script>alert(1)</script>'),
    '&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;',
  );
  assert.equal(escapeHtml("a'b & c"), 'a&#39;b &amp; c');
  assert.equal(escapeHtml(null), '');
});

test('crafted material id is rekeyed, assignments remapped', () => {
  const scene = createStarterScene();
  const data = JSON.parse(serializeScene(scene));
  const evilId = 'x"><img src=x onerror=alert(1)>';
  const [firstId] = Object.keys(data.materials);
  data.materials[evilId] = { ...data.materials[firstId], id: evilId };
  delete data.materials[firstId];
  for (const node of Object.values(data.nodes)) {
    if (node.materialId === firstId) node.materialId = evilId;
  }
  for (const entry of Object.values(data.meshes ?? {})) {
    entry.mesh.faceMaterials = entry.mesh.faces
      .map((_, i) => (i === 0 ? evilId : null));
  }
  const loaded = deserializeScene(JSON.stringify(data));
  for (const id of Object.keys(loaded.materials)) {
    assert.match(id, SAFE_MATERIAL_ID);
  }
  assert.equal(loaded.materials[evilId], undefined);
  // Assignments followed the rekey instead of dangling/clearing.
  const assigned = Object.values(loaded.nodes)
    .filter((node) => node.kind === 'object' && node.materialId);
  assert.ok(assigned.length > 0);
  for (const node of assigned) assert.ok(loaded.materials[node.materialId]);
  const faceIds = Object.values(loaded.nodes)
    .flatMap((node) => node.mesh?.faceMaterials ?? [])
    .filter(Boolean);
  assert.ok(faceIds.length > 0);
  for (const id of faceIds) assert.ok(loaded.materials[id]);
  // Re-export carries no trace of the crafted id.
  assert.ok(!serializeScene(loaded).includes('onerror'));
});

test('safe custom material ids are preserved', () => {
  const scene = createStarterScene();
  const data = JSON.parse(serializeScene(scene));
  const [firstId] = Object.keys(data.materials);
  data.materials['my-material_1'] = {
    ...data.materials[firstId], id: 'my-material_1',
  };
  delete data.materials[firstId];
  for (const node of Object.values(data.nodes)) {
    if (node.materialId === firstId) node.materialId = 'my-material_1';
  }
  const loaded = deserializeScene(JSON.stringify(data));
  assert.ok(loaded.materials['my-material_1']);
});

test('crafted material/node colours and names are normalized or inert', () => {
  const scene = createStarterScene();
  const data = JSON.parse(serializeScene(scene));
  const [material] = Object.values(data.materials);
  material.color = 'red;}</style><script>alert(1)</script>';
  material.emissive = '"><svg onload=alert(1)>';
  material.name = '<img src=x onerror=alert(1)>';
  const [node] = Object.values(data.nodes);
  node.color = 'x" style="background:url(javascript:alert(1))';
  node.materialId = null; // flat-colour fallback path
  const loaded = deserializeScene(JSON.stringify(data));
  const [loadedMaterial] = Object.values(loaded.materials);
  assert.match(loadedMaterial.color, /^#[0-9a-f]{6}$/);
  assert.match(loadedMaterial.emissive, /^#[0-9a-f]{6}$/);
  const loadedNode = Object.values(loaded.nodes)
    .find((n) => n.id === node.id);
  assert.match(loadedNode.color, /^#[0-9a-f]{6}$/);
  // The name survives as data; panels escape it on interpolation.
  assert.equal(loadedMaterial.name, '<img src=x onerror=alert(1)>');
  assert.ok(!escapeHtml(loadedMaterial.name).includes('<img'));
});
