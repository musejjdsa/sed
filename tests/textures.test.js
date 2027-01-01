// Image textures (v1.76.0, JED/JKEdit style): material carries
// image + default tile size, transform is per face, UVs are
// world-space planar projections, copy/paste is mode-aware.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createScene, addBox, serializeScene, deserializeScene,
  duplicateLinkedNode,
} from '../src/model/scene-model.js';
import {
  createMaterial, deleteMaterial, updateMaterial,
  captureTextureClipboard, pasteTextureClipboard,
} from '../src/model/materials.js';
import {
  faceTextureUV, isTextureImageDataUrl, normalizeFaceTexture,
  normalizeMaterialTexture, planarTextureAxes,
} from '../src/model/textures.js';
import { buildGlbExport, decodeDataImage } from '../src/model/gltf-export.js';
import {
  createLibraryItem, parseLibraryFile, placeLibraryItem,
} from '../src/model/library-item.js';
import { Store } from '../src/app/store.js';

// 1x1 transparent PNG.
const PNG = 'data:image/png;base64,'
  + 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const TEXTURE = { image: PNG, name: 'brick.png', size: 2, aspect: 2 };

const texturedScene = () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A', position: [0, 1, 0] });
  const b = addBox(scene, { name: 'B', position: [2, 1, 0] });
  const materialId = createMaterial(scene, {
    name: 'Brick', texture: TEXTURE,
  });
  return { scene, a, b, materialId };
};

test('normalize: only embedded data:image survives', () => {
  assert.ok(isTextureImageDataUrl(PNG));
  for (const bad of [
    'https://example.com/brick.png',
    'http://example.com/brick.png',
    'javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'data:image/png,not-base64',
    '', null, 42,
  ]) {
    assert.equal(isTextureImageDataUrl(bad), false, String(bad));
    assert.equal(normalizeMaterialTexture({ image: bad }), null);
  }
  const normalized = normalizeMaterialTexture({
    image: PNG, name: ' brick.png ', size: 0, aspect: 999,
  });
  assert.equal(normalized.name, 'brick.png');
  assert.equal(normalized.size, 0.01); // clamped, not defaulted
  assert.equal(normalized.aspect, 100);
  assert.equal(normalizeMaterialTexture({ image: PNG }).size, 2);
});

test('face transform normalize: identity is null, rotation wraps', () => {
  assert.equal(normalizeFaceTexture(null), null);
  assert.equal(normalizeFaceTexture({
    offset: [0, 0], scale: [1, 1], rotation: 360,
  }), null);
  assert.deepEqual(normalizeFaceTexture({
    offset: [0.5, -1], scale: [2, 0], rotation: 270,
  }), { offset: [0.5, -1], scale: [2, 0.001], rotation: -90 });
});

test('UV: world planar projection per dominant axis', () => {
  // Front face (+Z): u = x / size, v = y / (size / aspect).
  assert.deepEqual(
    faceTextureUV([1, 2, 5], [0, 0, 1], TEXTURE, null),
    [0.5, 2],
  );
  // Back face (-Z) viewed from behind: u = -x.
  assert.deepEqual(
    faceTextureUV([1, 2, -5], [0, 0, -1], TEXTURE, null),
    [-0.5, 2],
  );
  // Right face (+X): u = -z, v = y.
  assert.deepEqual(
    faceTextureUV([5, 2, 1], [1, 0, 0], TEXTURE, null),
    [-0.5, 2],
  );
  // Top face (+Y): u = x, v = -z (north up).
  assert.deepEqual(
    faceTextureUV([1, 5, -2], [0, 1, 0], TEXTURE, null),
    [0.5, 2],
  );
  assert.deepEqual(planarTextureAxes([0, -1, 0]).v, [0, 0, 1]);
});

test('UV: coplanar neighbours share one continuous texture space', () => {
  // Two boxes side by side; the seam point x=1 on both front
  // faces gets the identical UV, and a point 2m further along
  // is exactly one tile further — lines continue across.
  const seam = faceTextureUV([1, 1, 1], [0, 0, 1], TEXTURE, null);
  const further = faceTextureUV([3, 1, 1], [0, 0, 1], TEXTURE, null);
  assert.equal(further[0] - seam[0], 1);
  assert.equal(further[1], seam[1]);
});

test('UV: per-face offset/scale/rotation apply after projection', () => {
  const transform = { offset: [0.25, -0.5], scale: [2, 1], rotation: 0 };
  assert.deepEqual(
    faceTextureUV([1, 1, 0], [0, 0, 1], TEXTURE, transform),
    [1.25, 0.5],
  );
  const rotated = faceTextureUV(
    [2, 0, 0], [0, 0, 1], TEXTURE,
    { offset: [0, 0], scale: [1, 1], rotation: 90 },
  );
  assert.ok(Math.abs(rotated[0]) < 1e-12);
  assert.equal(rotated[1], 1);
});

test('copy/paste face mode: material + transform to another object', () => {
  const { scene, a, b, materialId } = texturedScene();
  scene.nodes[a].mesh.faceMaterials[0] = materialId;
  scene.nodes[a].mesh.faceTextures[0] = {
    offset: [0.5, 0], scale: [2, 2], rotation: 30,
  };
  const clipboard = captureTextureClipboard(scene, {
    nodes: [], elements: [{ kind: 'face', nodeId: a, index: 0 }],
  }, 'face');
  const result = pasteTextureClipboard(scene, {
    nodes: [], elements: [{ kind: 'face', nodeId: b, index: 2 }],
  }, 'face', clipboard);
  assert.deepEqual(result, { faces: 1, objects: 0 });
  assert.equal(scene.nodes[b].mesh.faceMaterials[2], materialId);
  assert.deepEqual(scene.nodes[b].mesh.faceTextures[2], {
    offset: [0.5, 0], scale: [2, 2], rotation: 30,
  });
});

test('copy/paste edge mode: adjacent faces; object mode: whole object', () => {
  const { scene, a, b, materialId } = texturedScene();
  scene.nodes[a].materialId = materialId;
  scene.nodes[a].mesh.faceTextures[0] = {
    offset: [1, 0], scale: [1, 1], rotation: 0,
  };
  // Edge 4-5 is shared by front (0) and bottom (5) faces.
  const edgeClipboard = captureTextureClipboard(scene, {
    nodes: [], elements: [{ kind: 'edge', nodeId: a, a: 4, b: 5 }],
  }, 'edge');
  assert.equal(edgeClipboard.faces.length, 2);
  const objectClipboard = captureTextureClipboard(
    scene, { nodes: [a], elements: [] }, 'object',
  );
  const result = pasteTextureClipboard(
    scene, { nodes: [b], elements: [] }, 'object', objectClipboard,
  );
  assert.deepEqual(result, { faces: 0, objects: 1 });
  assert.equal(scene.nodes[b].materialId, materialId);
  assert.deepEqual(scene.nodes[b].mesh.faceTextures[0], {
    offset: [1, 0], scale: [1, 1], rotation: 0,
  });
});

test('paste recreates a deleted material from the clipboard snapshot', () => {
  const { scene, a, b, materialId } = texturedScene();
  scene.nodes[a].mesh.faceMaterials[0] = materialId;
  const clipboard = captureTextureClipboard(scene, {
    nodes: [], elements: [{ kind: 'face', nodeId: a, index: 0 }],
  }, 'face');
  deleteMaterial(scene, materialId);
  assert.equal(scene.materials[materialId], undefined);
  pasteTextureClipboard(scene, {
    nodes: [], elements: [{ kind: 'face', nodeId: b, index: 0 }],
  }, 'face', clipboard);
  const pastedId = scene.nodes[b].mesh.faceMaterials[0];
  assert.ok(pastedId);
  assert.equal(scene.materials[pastedId].texture.image, PNG);
});

test('persist: texture + transform round-trip; remote image stripped', () => {
  const { scene, a, materialId } = texturedScene();
  scene.nodes[a].materialId = materialId;
  scene.nodes[a].mesh.faceTextures[0] = {
    offset: [0.5, 0.25], scale: [2, 1], rotation: 45,
  };
  const restored = deserializeScene(serializeScene(scene));
  const restoredMaterial = Object.values(restored.materials)
    .find((material) => material.name === 'Brick');
  assert.equal(restoredMaterial.texture.image, PNG);
  assert.equal(restoredMaterial.texture.size, 2);
  assert.deepEqual(restored.nodes[a].mesh.faceTextures[0], {
    offset: [0.5, 0.25], scale: [2, 1], rotation: 45,
  });
  // Crafted scene pointing at a remote image: stripped on import.
  const crafted = JSON.parse(serializeScene(scene));
  for (const material of Object.values(crafted.materials)) {
    if (material.texture) {
      material.texture.image = 'https://example.com/tracker.png';
    }
  }
  const cleaned = deserializeScene(JSON.stringify(crafted));
  for (const material of Object.values(cleaned.materials)) {
    assert.equal(material.texture, null);
  }
});

test('instances: transform edit on one propagates to siblings', () => {
  const { scene, a } = texturedScene();
  const copyId = duplicateLinkedNode(scene, a);
  scene.nodes[a].mesh.faceTextures[0] = {
    offset: [1, 1], scale: [1, 1], rotation: 0,
  };
  assert.deepEqual(scene.nodes[copyId].mesh.faceTextures[0], {
    offset: [1, 1], scale: [1, 1], rotation: 0,
  });
});

test('library items carry textures and per-face transforms', () => {
  const { scene, a, materialId } = texturedScene();
  scene.nodes[a].materialId = materialId;
  scene.nodes[a].mesh.faceTextures[0] = {
    offset: [0.5, 0], scale: [1, 1], rotation: 0,
  };
  const item = createLibraryItem(scene, a, { name: 'Brick Box' });
  const [parsed] = parseLibraryFile(JSON.stringify(item));
  assert.equal(parsed.materials[0].texture.image, PNG);
  const target = createScene();
  const instanceId = placeLibraryItem(target, parsed, {});
  const childId = target.nodes[instanceId].children[0];
  const child = target.nodes[childId];
  assert.deepEqual(child.mesh.faceTextures[0], {
    offset: [0.5, 0], scale: [1, 1], rotation: 0,
  });
  assert.equal(
    target.materials[child.materialId].texture.image, PNG,
  );
});

test('GLB: image embedded, repeat sampler, TEXCOORD_0 world UVs', () => {
  const { scene, a, materialId } = texturedScene();
  scene.nodes[a].materialId = materialId;
  const { bytes, summary } = buildGlbExport(scene);
  assert.equal(summary.textures, 1);
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(
    bytes.subarray(20, 20 + jsonLength),
  ));
  assert.equal(gltf.images.length, 1);
  assert.equal(gltf.images[0].mimeType, 'image/png');
  assert.deepEqual(gltf.samplers, [{ wrapS: 10497, wrapT: 10497 }]);
  const material = gltf.materials.find(
    (entry) => entry.pbrMetallicRoughness.baseColorTexture,
  );
  assert.ok(material);
  assert.deepEqual(
    material.pbrMetallicRoughness.baseColorFactor, [1, 1, 1, 1],
  );
  const primitive = gltf.meshes[0].primitives[0];
  assert.ok(primitive.attributes.TEXCOORD_0 !== undefined);
  const uvAccessor = gltf.accessors[primitive.attributes.TEXCOORD_0];
  assert.equal(uvAccessor.type, 'VEC2');
  assert.equal(uvAccessor.count, 36);
  // Embedded bytes are the PNG itself.
  const binStart = 20 + jsonLength + 8;
  const imageView = gltf.bufferViews[gltf.images[0].bufferView];
  const embedded = bytes.subarray(
    binStart + imageView.byteOffset,
    binStart + imageView.byteOffset + imageView.byteLength,
  );
  assert.deepEqual([...embedded], [...decodeDataImage(PNG).bytes]);
});

test('store: copy/paste + face transform are one undo step each', () => {
  const store = new Store();
  const [boxA, boxB] = Object.values(store.scene.nodes);
  const materialId = createMaterial(store.scene, {
    name: 'Brick', texture: TEXTURE,
  });
  store.scene.nodes[boxA.id].mesh.faceMaterials[0] = materialId;
  store.setMode('face');
  store.selectElements([{ kind: 'face', nodeId: boxA.id, index: 0 }]);
  store.setFaceTexture({
    offset: [0.5, 0], scale: [2, 2], rotation: 0,
  });
  assert.deepEqual(
    store.scene.nodes[boxA.id].mesh.faceTextures[0],
    { offset: [0.5, 0], scale: [2, 2], rotation: 0 },
  );
  store.copyTexture();
  store.selectElements([{ kind: 'face', nodeId: boxB.id, index: 0 }]);
  store.pasteTexture();
  assert.equal(store.scene.nodes[boxB.id].mesh.faceMaterials[0], materialId);
  assert.deepEqual(
    store.scene.nodes[boxB.id].mesh.faceTextures[0],
    { offset: [0.5, 0], scale: [2, 2], rotation: 0 },
  );
  store.undo();
  assert.notEqual(
    store.scene.nodes[boxB.id].mesh.faceMaterials[0], materialId,
  );
});

test('wiring: menu, shortcut, panel upload, inspector section', () => {
  const read = (path) => readFileSync(
    new URL(`../${path}`, import.meta.url), 'utf8',
  );
  assert.match(read('src/components/menu-model.js'), /copy-texture/);
  assert.match(read('src/components/menu-model.js'), /Ctrl\+Shift\+V/);
  assert.match(read('src/app/controller.js'), /store\.copyTexture\(\)/);
  assert.match(read('src/app/controller.js'), /store\.pasteTexture\(\)/);
  assert.match(
    read('src/components/tool-panel.js'), /data-material-texture-file/,
  );
  assert.match(
    read('src/components/tool-panel.js'), /loadReferenceImageFile/,
  );
  assert.match(
    read('src/components/inspector-panel.js'), /data-texture-\$\{attr\}/,
  );
  assert.match(read('src/components/inspector-panel.js'), /'offset-u'/);
  assert.match(read('src/view/three-view.js'), /RepeatWrapping/);
  assert.match(read('src/view/three-view.js'), /faceTextureUV/);
});

test('updateMaterial: texture patch normalizes, null clears', () => {
  const { scene, materialId } = texturedScene();
  updateMaterial(scene, materialId, {
    texture: { image: 'https://example.com/x.png', size: 4 },
  });
  assert.equal(scene.materials[materialId].texture, null);
  updateMaterial(scene, materialId, { texture: TEXTURE });
  assert.equal(scene.materials[materialId].texture.size, 2);
  updateMaterial(scene, materialId, { texture: null });
  assert.equal(scene.materials[materialId].texture, null);
});
