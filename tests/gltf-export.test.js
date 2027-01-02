// GLB (binary glTF 2.0) export (v1.47.0): container/chunk
// structure, accessor bounds, hierarchy, shared instance
// meshes, per-face material primitives, PBR values, triangle
// counts/volume, and the visible-raw-objects-only rules
// (Ghost/Off + reference planes excluded, masks uncut).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, addReference, duplicateLinkedNode, groupNodes,
} from '../src/model/scene-model.js';
import { createMaterial } from '../src/model/materials.js';
import {
  buildGlbExport, exportSceneToGlb,
} from '../src/model/gltf-export.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { Store } from '../src/app/store.js';

// Minimal GLB reader: validates the container while parsing.
const parseGlb = (bytes) => {
  assert.ok(bytes instanceof Uint8Array);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67, 'magic glTF');
  assert.equal(view.getUint32(4, true), 2, 'GLB version');
  assert.equal(view.getUint32(8, true), bytes.length, 'total length');
  const chunks = [];
  let offset = 12;
  while (offset < bytes.length) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    assert.equal(length % 4, 0, 'chunk length 4-aligned');
    assert.ok(offset + 8 + length <= bytes.length, 'chunk inside file');
    chunks.push({
      type,
      data: bytes.subarray(offset + 8, offset + 8 + length),
    });
    offset += 8 + length;
  }
  assert.equal(offset, bytes.length, 'chunks fill the file exactly');
  assert.equal(chunks[0].type, 0x4e4f534a, 'first chunk JSON');
  const gltf = JSON.parse(new TextDecoder().decode(chunks[0].data));
  const bin = chunks.find((chunk) => chunk.type === 0x004e4942)?.data
    ?? new Uint8Array(0);
  return { gltf, bin, chunks };
};

const accessorData = ({ gltf, bin }, accessorIndex) => {
  const accessor = gltf.accessors[accessorIndex];
  const bufferView = gltf.bufferViews[accessor.bufferView];
  const components = accessor.type === 'VEC3' ? 3
    : accessor.type === 'VEC2' ? 2 : 1; // TEXCOORD_0
  const ArrayType = accessor.componentType === 5126
    ? Float32Array
    : Uint32Array;
  assert.equal(bufferView.buffer, 0);
  assert.equal(bufferView.byteOffset % 4, 0, 'bufferView aligned');
  assert.equal(
    bufferView.byteLength,
    accessor.count * components * ArrayType.BYTES_PER_ELEMENT,
  );
  assert.ok(
    bufferView.byteOffset + bufferView.byteLength <= bin.length,
    'bufferView inside BIN chunk',
  );
  return new ArrayType(
    bin.buffer,
    bin.byteOffset + bufferView.byteOffset,
    accessor.count * components,
  );
};

const primitiveTriangles = (parsed, primitive) => {
  const positions = accessorData(parsed, primitive.attributes.POSITION);
  const indices = accessorData(parsed, primitive.indices);
  const triangles = [];
  for (let i = 0; i < indices.length; i += 3) {
    triangles.push([indices[i], indices[i + 1], indices[i + 2]].map((vi) => [
      positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2],
    ]));
  }
  return triangles;
};

const trianglesVolume = (triangles) => triangles.reduce((total, [a, b, c]) => (
  total + (
    a[0] * (b[1] * c[2] - b[2] * c[1])
    - a[1] * (b[0] * c[2] - b[2] * c[0])
    + a[2] * (b[0] * c[1] - b[1] * c[0])
  ) / 6
), 0);

const approx = (actual, expected, epsilon = 1e-6) => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${actual} ≈ ${expected}`,
  );
};
const approx3 = (actual, expected, epsilon = 1e-6) => {
  assert.equal(actual.length, 3);
  actual.forEach((component, axis) => approx(component, expected[axis], epsilon));
};

const boxScene = () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Box', position: [1, 2, 3] });
  return { scene, box };
};

test('GLB container: header, JSON + BIN chunks, asset, scene roots', () => {
  const { scene } = boxScene();
  const parsed = parseGlb(exportSceneToGlb(scene));
  assert.equal(parsed.chunks.length, 2);
  assert.equal(parsed.gltf.asset.version, '2.0');
  assert.equal(parsed.gltf.asset.generator, 'SED');
  assert.equal(parsed.gltf.scene, 0);
  assert.deepEqual(parsed.gltf.scenes[0].nodes, [0]);
  assert.equal(parsed.gltf.buffers.length, 1);
  assert.ok(parsed.gltf.buffers[0].byteLength <= parsed.bin.length);
  assert.ok(parsed.bin.length - parsed.gltf.buffers[0].byteLength < 4);
});

test('box: node transform, 12 triangles, bounds, flat normals, volume', () => {
  const { scene } = boxScene();
  const parsed = parseGlb(exportSceneToGlb(scene));
  const [node] = parsed.gltf.nodes;
  assert.equal(node.name, 'Box');
  assert.deepEqual(node.translation, [1, 2, 3]);
  assert.deepEqual(node.rotation, [0, 0, 0, 1]);
  assert.equal(node.mesh, 0);

  const [mesh] = parsed.gltf.meshes;
  assert.equal(mesh.primitives.length, 1);
  const [primitive] = mesh.primitives;
  const positionAccessor = parsed.gltf.accessors[primitive.attributes.POSITION];
  assert.equal(positionAccessor.componentType, 5126);
  assert.equal(positionAccessor.type, 'VEC3');
  assert.equal(positionAccessor.count, 36); // de-indexed corners
  assert.deepEqual(positionAccessor.min, [-1, -1, -1]);
  assert.deepEqual(positionAccessor.max, [1, 1, 1]);

  const normals = accessorData(parsed, primitive.attributes.NORMAL);
  assert.equal(normals.length, 36 * 3);
  for (let i = 0; i < normals.length; i += 3) {
    const normal = [normals[i], normals[i + 1], normals[i + 2]];
    approx(Math.hypot(...normal), 1);
    // Flat shading on a box: every normal is axis-aligned.
    assert.equal(normal.filter((c) => Math.abs(c) > 0.999).length, 1);
  }

  const indices = accessorData(parsed, primitive.indices);
  assert.equal(indices.length, 36);
  assert.ok(Math.max(...indices) < positionAccessor.count);
  const triangles = primitiveTriangles(parsed, primitive);
  assert.equal(triangles.length, 12);
  approx(trianglesVolume(triangles), 8); // 2m cube, outward winding
});

test('accessors: every bufferView lies inside the BIN chunk', () => {
  const { scene, box } = boxScene();
  duplicateLinkedNode(scene, box);
  const parsed = parseGlb(exportSceneToGlb(scene));
  parsed.gltf.accessors.forEach((_, index) => accessorData(parsed, index));
  for (const bufferView of parsed.gltf.bufferViews) {
    assert.ok([34962, 34963].includes(bufferView.target));
  }
});

test('hierarchy: nested groups keep names, transforms, children', () => {
  const scene = createScene();
  const a = addBox(scene, { name: 'A', position: [0, 1, 0] });
  const b = addBox(scene, { name: 'B', position: [4, 1, 0] });
  const c = addBox(scene, { name: 'C', position: [8, 1, 0] });
  const inner = groupNodes(scene, [a, b]);
  scene.nodes[inner].name = 'Inner';
  const outer = groupNodes(scene, [inner, c]);
  scene.nodes[outer].name = 'Outer';
  // Local transform inside Outer, set after grouping so the
  // grouping world-preservation math does not rewrite it.
  scene.nodes[inner].position = [1, 0, 0];
  scene.nodes[inner].rotationDeg = [0, 90, 0];

  const { gltf } = parseGlb(exportSceneToGlb(scene));
  assert.equal(gltf.nodes.length, 5); // Outer, Inner, A, B, C
  const byName = new Map(gltf.nodes.map((node, i) => [node.name, i]));
  assert.deepEqual(gltf.scenes[0].nodes, [byName.get('Outer')]);
  assert.deepEqual(
    gltf.nodes[byName.get('Outer')].children,
    [byName.get('Inner'), byName.get('C')],
  );
  assert.deepEqual(
    gltf.nodes[byName.get('Inner')].children,
    [byName.get('A'), byName.get('B')],
  );
  assert.deepEqual(gltf.nodes[byName.get('Inner')].translation, [1, 0, 0]);
  // 90° about Y as a quaternion.
  const [qx, qy, qz, qw] = gltf.nodes[byName.get('Inner')].rotation;
  approx(qx, 0); approx(qy, Math.SQRT1_2); approx(qz, 0);
  approx(qw, Math.SQRT1_2);
  assert.equal(gltf.nodes[byName.get('Outer')].mesh, undefined);
});

test('instances share one glTF mesh, keep own transforms', () => {
  const { scene, box } = boxScene();
  const copy = duplicateLinkedNode(scene, box, [5, 0, 0]);
  const { bytes, summary } = buildGlbExport(scene);
  const { gltf } = parseGlb(bytes);
  assert.equal(gltf.meshes.length, 1);
  assert.equal(gltf.nodes.length, 2);
  assert.equal(gltf.nodes[0].mesh, 0);
  assert.equal(gltf.nodes[1].mesh, 0);
  assert.notDeepEqual(gltf.nodes[0].translation, gltf.nodes[1].translation);
  assert.equal(scene.nodes[copy].name, gltf.nodes[1].name);
  assert.equal(summary.objects, 2);
  assert.equal(summary.meshes, 1);
  assert.equal(summary.triangles, 12); // shared geometry counted once
});

test('per-face materials become primitives with PBR values', () => {
  const { scene, box } = boxScene();
  const accent = createMaterial(scene, {
    name: 'Accent',
    color: '#ff8000',
    roughness: 0.25,
    metalness: 0.75,
    opacity: 0.5,
    emissive: '#00ff00',
  });
  scene.nodes[box].mesh.faceMaterials[0] = accent; // front face
  const parsed = parseGlb(exportSceneToGlb(scene));
  const [mesh] = parsed.gltf.meshes;
  assert.equal(mesh.primitives.length, 2);
  assert.equal(parsed.gltf.materials.length, 2);

  // First-appearance order: accent (face 0), then the default.
  const [accentPrimitive, defaultPrimitive] = mesh.primitives;
  assert.equal(primitiveTriangles(parsed, accentPrimitive).length, 2);
  assert.equal(primitiveTriangles(parsed, defaultPrimitive).length, 10);

  const material = parsed.gltf.materials[accentPrimitive.material];
  assert.equal(material.name, 'Accent');
  const pbr = material.pbrMetallicRoughness;
  // #ff8000 in linear: 1, (0.502 sRGB -> ~0.2158 linear), 0; alpha = opacity.
  approx(pbr.baseColorFactor[0], 1);
  approx(pbr.baseColorFactor[1], 0.2158605, 1e-6);
  approx(pbr.baseColorFactor[2], 0);
  approx(pbr.baseColorFactor[3], 0.5);
  assert.equal(pbr.roughnessFactor, 0.25);
  assert.equal(pbr.metallicFactor, 0.75);
  assert.equal(material.alphaMode, 'BLEND');
  approx3(material.emissiveFactor, [0, 1, 0]);

  const fallback = parsed.gltf.materials[defaultPrimitive.material];
  assert.equal(fallback.alphaMode, undefined); // opaque default
  approx(fallback.pbrMetallicRoughness.baseColorFactor[3], 1);
});

test('legacy flat colour (no default material) exports as a material', () => {
  const { scene, box } = boxScene();
  scene.nodes[box].materialId = null;
  scene.nodes[box].color = '#0000ff';
  const { gltf } = parseGlb(exportSceneToGlb(scene));
  assert.equal(gltf.materials.length, 1);
  const [material] = gltf.materials;
  approx3(material.pbrMetallicRoughness.baseColorFactor.slice(0, 3), [0, 0, 1]);
  assert.equal(material.pbrMetallicRoughness.roughnessFactor, 0.65);
  assert.equal(material.pbrMetallicRoughness.metallicFactor, 0.05);
});

test('concave face ear-clips: L prism volume, no notch fill', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'L' });
  // L footprint (area 3) extruded 1m in Y: volume exactly 3.
  const ring = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
  const vertices = [
    ...ring.map(([x, z]) => [x, 0, z]),
    ...ring.map(([x, z]) => [x, 1, z]),
  ];
  const faces = [
    [0, 1, 2, 3, 4, 5], // bottom (-Y)
    [11, 10, 9, 8, 7, 6], // top (+Y), concave hexagon
    ...ring.map((_, i) => {
      const next = (i + 1) % ring.length;
      return [i, i + 6, next + 6, next];
    }),
  ];
  scene.nodes[box].mesh = {
    vertices, faces, faceMaterials: faces.map(() => null),
  };
  const parsed = parseGlb(exportSceneToGlb(scene));
  const [primitive] = parsed.gltf.meshes[0].primitives;
  const triangles = primitiveTriangles(parsed, primitive);
  // 2 caps x 4 triangles + 6 sides x 2 = 20.
  assert.equal(triangles.length, 20);
  approx(trianglesVolume(triangles), 3);
});

test('visible only: Ghost/Off, ghost group, references excluded', () => {
  const scene = createScene();
  const visible = addBox(scene, { name: 'Visible' });
  const ghost = addBox(scene, { name: 'Ghost' });
  scene.nodes[ghost].visibility = 'ghost';
  const off = addBox(scene, { name: 'Off' });
  scene.nodes[off].visibility = 'off';
  scene.nodes[off].visible = false; // synced boolean mirror
  const grouped = addBox(scene, { name: 'Grouped' });
  const other = addBox(scene, { name: 'Other' });
  const group = groupNodes(scene, [grouped, other]);
  scene.nodes[group].visibility = 'ghost'; // descendants ghost too
  addReference(scene, { name: 'Ref', image: 'data:image/png;base64,AAAA' });
  assert.ok(scene.nodes[visible]);

  const { bytes, summary } = buildGlbExport(scene);
  const { gltf } = parseGlb(bytes);
  assert.deepEqual(gltf.nodes.map((node) => node.name), ['Visible']);
  assert.equal(summary.objects, 1);
  assert.equal(summary.groups, 0); // emptied group pruned
  assert.equal(summary.excludedHidden, 4); // ghost, off, grouped, other
  assert.equal(summary.excludedReferences, 1);
});

test('masks export raw: mask and target both uncut', () => {
  const scene = createScene();
  const target = addBox(scene, { name: 'Target', position: [0, 1, 0] });
  const mask = addBox(scene, { name: 'Mask', position: [0, 1, 0] });
  scene.nodes[mask].maskFor = target;
  const parsed = parseGlb(exportSceneToGlb(scene));
  assert.deepEqual(
    parsed.gltf.nodes.map((node) => node.name),
    ['Target', 'Mask'],
  );
  for (const mesh of parsed.gltf.meshes) {
    const triangles = mesh.primitives.flatMap(
      (primitive) => primitiveTriangles(parsed, primitive),
    );
    approx(trianglesVolume(triangles), 8); // full cube, no cut
  }
});

test('empty scene and empty object still produce valid GLB', () => {
  const empty = parseGlb(exportSceneToGlb(createScene()));
  assert.equal(empty.chunks.length, 1); // JSON only, no BIN
  assert.deepEqual(empty.gltf.scenes[0].nodes, []);
  assert.equal(empty.gltf.buffers, undefined);
  assert.equal(empty.gltf.meshes, undefined);

  const { scene, box } = boxScene();
  scene.nodes[box].mesh = { vertices: [], faces: [], faceMaterials: [] };
  const parsed = parseGlb(exportSceneToGlb(scene));
  assert.equal(parsed.gltf.nodes.length, 1);
  assert.equal(parsed.gltf.nodes[0].mesh, undefined);
  assert.equal(parsed.gltf.meshes, undefined);
});

test('export does not mutate the scene', () => {
  const { scene, box } = boxScene();
  duplicateLinkedNode(scene, box);
  const before = JSON.stringify(scene);
  exportSceneToGlb(scene);
  assert.equal(JSON.stringify(scene), before);
});

test('File menu offers Export GLB; app downloads sed-scene.glb', () => {
  const menus = buildMenus(menuStateFromStore(new Store()));
  const file = menus.find((menu) => menu.id === 'file');
  assert.deepEqual(
    file.items.filter((item) => item.id).map((item) => item.id),
    ['scenes', 'new-scene', 'import-scene', 'export-scene', 'export-glb',
      'export-library-item', 'add-library-variant',
      'import-library-items', 'insert-from-library'],
  );
  assert.equal(
    file.items.find((item) => item.id === 'export-glb').label,
    'Export GLB…',
  );
  const app = readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url), 'utf8',
  );
  assert.match(app, /'export-glb': \(\) => this\.exportGlb\(\)/);
  assert.match(app, /link\.download = 'sed-scene\.glb'/);
  assert.match(app, /model\/gltf-binary/);
});
