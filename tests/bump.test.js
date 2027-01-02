// Procedural bump / relief presets (v1.77.0): material carries
// { preset, strength, scale }, heightfields are tileable and
// deterministic, Rendered panes shade them, GLB converts to a
// normal map.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createScene, addBox, serializeScene, deserializeScene,
} from '../src/model/scene-model.js';
import {
  createMaterial, duplicateMaterial, updateMaterial,
  captureTextureClipboard, pasteTextureClipboard,
} from '../src/model/materials.js';
import {
  BUMP_PRESETS, bumpHeightAt, bumpNormalPngBytes, bumpPreset,
  defaultMaterialBump, generateBumpHeightfield, normalizeMaterialBump,
} from '../src/model/bump.js';
import { buildGlbExport } from '../src/model/gltf-export.js';
import {
  createLibraryItem, parseLibraryFile, placeLibraryItem,
} from '../src/model/library-item.js';

const parseGlb = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const jsonLength = view.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(
    bytes.subarray(20, 20 + jsonLength),
  ));
};

test('presets: orange peel + defaults, custom reserved', () => {
  const ids = BUMP_PRESETS.map((preset) => preset.id);
  assert.ok(ids.includes('orange-peel'));
  for (const id of [
    'fine-grain', 'coarse-grain', 'brushed', 'canvas',
    'leather', 'concrete', 'diamond-plate',
  ]) {
    assert.ok(ids.includes(id), id);
  }
  for (const preset of BUMP_PRESETS) {
    assert.ok(preset.label && preset.description);
    assert.ok(preset.defaultStrength > 0 && preset.defaultStrength <= 1);
    assert.ok(preset.defaultScale > 0);
    assert.deepEqual(defaultMaterialBump(preset.id), {
      preset: preset.id,
      strength: preset.defaultStrength,
      scale: preset.defaultScale,
    });
  }
  assert.equal(bumpPreset('custom'), null);
  assert.equal(defaultMaterialBump('custom'), null);
});

test('normalize: unknown/custom drop, strength/scale clamp', () => {
  assert.equal(normalizeMaterialBump(null), null);
  assert.equal(normalizeMaterialBump({ preset: 'custom' }), null);
  assert.equal(normalizeMaterialBump({ preset: 'nope' }), null);
  assert.deepEqual(
    normalizeMaterialBump({ preset: 'orange-peel' }),
    defaultMaterialBump('orange-peel'),
  );
  assert.deepEqual(
    normalizeMaterialBump({
      preset: 'canvas', strength: 5, scale: 0,
    }),
    { preset: 'canvas', strength: 1, scale: 0.1 },
  );
  assert.deepEqual(
    normalizeMaterialBump({
      preset: 'canvas', strength: -1, scale: 999,
    }),
    { preset: 'canvas', strength: 0, scale: 24 },
  );
});

test('heightfields: tileable, deterministic, full contrast', () => {
  for (const preset of BUMP_PRESETS) {
    // Periodic in both axes: opposite edges meet seamlessly.
    for (const t of [0, 0.13, 0.5, 0.87]) {
      assert.ok(
        Math.abs(bumpHeightAt(preset.id, 0, t)
          - bumpHeightAt(preset.id, 1, t)) < 1e-9,
        `${preset.id} u seam at ${t}`,
      );
      assert.ok(
        Math.abs(bumpHeightAt(preset.id, t, 0)
          - bumpHeightAt(preset.id, t, 1)) < 1e-9,
        `${preset.id} v seam at ${t}`,
      );
    }
    const field = generateBumpHeightfield(preset.id, 64);
    assert.equal(field.length, 64 * 64);
    assert.equal(Math.min(...field), 0, preset.id);
    assert.equal(Math.max(...field), 255, preset.id);
    // Not flat: real relief variation.
    const mean = field.reduce((sum, v) => sum + v, 0) / field.length;
    const variance = field.reduce(
      (sum, v) => sum + (v - mean) ** 2, 0,
    ) / field.length;
    assert.ok(variance > 100, `${preset.id} variance ${variance}`);
    assert.deepEqual(
      generateBumpHeightfield(preset.id, 64), field,
    );
  }
});

test('normal PNG: signature, IHDR, strength changes bytes', () => {
  const png = bumpNormalPngBytes('orange-peel', 0.35, 64);
  assert.deepEqual(
    [...png.subarray(0, 8)],
    [137, 80, 78, 71, 13, 10, 26, 10],
  );
  const view = new DataView(png.buffer, png.byteOffset);
  assert.equal(view.getUint32(8), 13); // IHDR length
  assert.equal(
    new TextDecoder().decode(png.subarray(12, 16)), 'IHDR',
  );
  assert.equal(view.getUint32(16), 64); // width
  assert.equal(view.getUint32(20), 64); // height
  assert.equal(png[24], 8); // bit depth
  assert.equal(png[25], 2); // RGB
  const flat = bumpNormalPngBytes('orange-peel', 0, 64);
  assert.notDeepEqual(flat, png);
  // Flat normal map is uniformly (128, 128, 255) in the IDAT
  // stored blocks: the raw scanlines appear verbatim.
  assert.ok(flat.includes(255));
});

test('persist: bump round-trips scene JSON; junk preset drops', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Wall', position: [0, 1, 0] });
  const materialId = createMaterial(scene, {
    name: 'Paint',
    bump: { preset: 'orange-peel', strength: 0.4, scale: 5 },
  });
  scene.nodes[box].materialId = materialId;
  const restored = deserializeScene(serializeScene(scene));
  const material = Object.values(restored.materials)
    .find((entry) => entry.name === 'Paint');
  assert.deepEqual(material.bump, {
    preset: 'orange-peel', strength: 0.4, scale: 5,
  });
  const crafted = JSON.parse(serializeScene(scene));
  for (const entry of Object.values(crafted.materials)) {
    if (entry.bump) entry.bump.preset = 'custom';
  }
  const cleaned = deserializeScene(JSON.stringify(crafted));
  for (const entry of Object.values(cleaned.materials)) {
    assert.equal(entry.bump, null);
  }
});

test('update/duplicate/copy-paste carry bump', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A', position: [0, 1, 0] });
  const b = addBox(scene, { name: 'B', position: [2, 1, 0] });
  const materialId = createMaterial(scene, { name: 'Metal' });
  updateMaterial(scene, materialId, {
    bump: { preset: 'brushed', strength: 0.3, scale: 3 },
  });
  assert.equal(scene.materials[materialId].bump.preset, 'brushed');
  const copyId = duplicateMaterial(scene, materialId);
  assert.deepEqual(
    scene.materials[copyId].bump, scene.materials[materialId].bump,
  );
  scene.nodes[a].materialId = materialId;
  const clipboard = captureTextureClipboard(
    scene, { nodes: [a], elements: [] }, 'object',
  );
  pasteTextureClipboard(scene, { nodes: [b], elements: [] }, 'object', clipboard);
  assert.equal(scene.nodes[b].materialId, materialId);
  updateMaterial(scene, materialId, { bump: null });
  assert.equal(scene.materials[materialId].bump, null);
});

test('library items carry bump; merge distinguishes it', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Pad', position: [0, 1, 0] });
  const materialId = createMaterial(scene, {
    name: 'Vinyl',
    bump: { preset: 'leather', strength: 0.5, scale: 4 },
  });
  scene.nodes[box].materialId = materialId;
  const item = createLibraryItem(scene, box, { name: 'Wall Pad' });
  const [parsed] = parseLibraryFile(JSON.stringify(item));
  assert.deepEqual(parsed.materials[0].bump, {
    preset: 'leather', strength: 0.5, scale: 4,
  });
  const target = createScene();
  // A same-name material without bump must not swallow the item's.
  createMaterial(target, { name: 'Vinyl' });
  const instanceId = placeLibraryItem(target, parsed, {});
  const child = target.nodes[target.nodes[instanceId].children[0]];
  assert.equal(target.materials[child.materialId].bump.preset, 'leather');
});

test('GLB: bump converts to normalTexture + transform extension', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Wall', position: [0, 1, 0] });
  const materialId = createMaterial(scene, {
    name: 'Paint',
    bump: { preset: 'orange-peel', strength: 0.4, scale: 6 },
  });
  scene.nodes[box].materialId = materialId;
  const { bytes, summary } = buildGlbExport(scene);
  assert.equal(summary.bumpTextures, 1);
  assert.equal(summary.textures, 1);
  const gltf = parseGlb(bytes);
  assert.deepEqual(gltf.extensionsUsed, ['KHR_texture_transform']);
  assert.equal(gltf.images.length, 1);
  assert.equal(gltf.images[0].mimeType, 'image/png');
  const material = gltf.materials.find((entry) => entry.normalTexture);
  assert.ok(material);
  assert.equal(material.normalTexture.index, 0);
  assert.deepEqual(
    material.normalTexture.extensions.KHR_texture_transform.scale,
    [6, 6],
  );
  // UVs exist for the normal map to sample (untextured material).
  assert.ok(
    gltf.meshes[0].primitives[0].attributes.TEXCOORD_0 !== undefined,
  );
});

test('GLB: scale 1 needs no extension; flat bump exports none', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Wall', position: [0, 1, 0] });
  const materialId = createMaterial(scene, {
    name: 'Paint',
    bump: { preset: 'concrete', strength: 0.6, scale: 1 },
  });
  scene.nodes[box].materialId = materialId;
  let gltf = parseGlb(buildGlbExport(scene).bytes);
  assert.equal(gltf.extensionsUsed, undefined);
  assert.ok(gltf.materials.some((entry) => entry.normalTexture));
  updateMaterial(scene, materialId, {
    bump: { preset: 'concrete', strength: 0, scale: 1 },
  });
  const flat = buildGlbExport(scene);
  gltf = parseGlb(flat.bytes);
  assert.equal(flat.summary.bumpTextures, 0);
  assert.ok(!gltf.materials.some((entry) => entry.normalTexture));
});

test('wiring: panel preset dropdown, custom disabled, renderer', () => {
  const read = (path) => readFileSync(
    new URL(`../${path}`, import.meta.url), 'utf8',
  );
  const panel = read('src/components/tool-panel.js');
  assert.match(panel, /data-material-bump-preset/);
  assert.match(panel, /value="custom" disabled/);
  assert.match(panel, /data-material-bump-strength/);
  assert.match(panel, /data-material-bump-scale/);
  const view = read('src/view/three-view.js');
  assert.match(view, /bumpMap:/);
  assert.match(view, /bumpScale:/);
  assert.match(view, /generateBumpHeightfield/);
});
