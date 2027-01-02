// Binary glTF 2.0 (.glb) export — pure model logic, no DOM and
// no Three.js, so the bytes are unit-testable in Node.
//
// Export rules (also documented in README/TO-DO):
//   * Only effectively-visible ('on') objects are exported.
//     Ghost/Off objects — including descendants of Ghost/Off
//     groups — are excluded, and groups left empty by that
//     pruning are dropped.
//   * Reference image planes are editor aids, not model
//     geometry, and are always excluded.
//   * Masks and Intersection volumes export raw: modifier and
//     target both export as ordinary unmodified objects (the
//     boolean is a Rendered-pane display effect; Bake first for
//     the boolean result). A modifier whose own visibility is
//     Ghost/Off is excluded like any other hidden object.
//   * Hierarchy, names and local transforms are preserved.
//     Instances (shared meshId) share one glTF mesh; each
//     instance node keeps its own transform.
//   * Polygon faces triangulate with the same ear-clipping
//     triangulator as rendering (concave faces fill only their
//     own surface), grouped into one primitive per effective
//     material (face override, else object default, else the
//     legacy flat colour). Vertices are de-indexed per triangle
//     with computed flat normals, matching Rendered panes.
//   * Coordinates need no conversion: SED is already Y-up,
//     right-handed, in metres — glTF's convention. Material
//     colours convert sRGB hex -> linear factors, as glTF
//     requires; opacity < 1 becomes alphaMode BLEND.
//   * Textured materials embed their image (data:image only,
//     textures.js) as a GLB image + repeat sampler, with
//     TEXCOORD_0 from the same world-space planar UVs the
//     editor renders — so a baked/exported surface keeps its
//     texture alignment. Textured instances do not share a
//     glTF mesh: world-space UVs differ per placement.
//   * Procedural bump presets (bump.js) have no glTF bump map,
//     so they convert to a tangent-space normal map PNG and
//     export as normalTexture; a non-1 bump scale rides
//     KHR_texture_transform (declared in extensionsUsed).

import { triangulateFace } from './mesh-data.js';
import {
  MATERIAL_DEFAULTS, faceMaterial, normalizeColor, normalizeMaterial,
} from './materials.js';
import { effectiveVisibility } from './visibility.js';
import {
  faceTextureUV, isTextureImageDataUrl, normalizeFaceTextures,
} from './textures.js';
import { faceNormal } from './mesh-data.js';
import {
  bumpNormalPngBytes, bumpPreset, normalizeMaterialBump,
} from './bump.js';
import { transformDirection, transformPoint } from './mat4.js';
// worldMatrix lives in scene-model, which does not import this
// module, so there is no cycle.
import { worldMatrix } from './scene-model.js';

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'
const COMPONENT_FLOAT = 5126;
const COMPONENT_UINT = 5125;
const TARGET_ARRAY_BUFFER = 34962;
const TARGET_ELEMENT_ARRAY_BUFFER = 34963;
const DEG = Math.PI / 180;

const finite3 = (value, fallback = [0, 0, 0]) => (
  Array.isArray(value) && value.length === 3
  && value.every((component) => Number.isFinite(component))
    ? [...value]
    : [...fallback]
);

const nodeName = (node) => (
  typeof node?.name === 'string' && node.name.trim()
    ? node.name
    : (node?.kind === 'group' ? 'Group' : 'Object')
);

// sRGB hex -> linear RGB factors (glTF baseColorFactor /
// emissiveFactor are linear; SED stores display hex).
const linearColor = (hex) => {
  const normalized = normalizeColor(hex) ?? MATERIAL_DEFAULTS.color;
  return [1, 3, 5].map((offset) => {
    const srgb = Number.parseInt(normalized.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.04045
      ? srgb / 12.92
      : ((srgb + 0.055) / 1.055) ** 2.4;
  });
};

// Embedded texture image bytes from a data:image URL (the only
// form normalizeMaterialTexture lets through). Manual base64 so
// the exporter stays environment-free and unit-testable.
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export const decodeDataImage = (image) => {
  if (!isTextureImageDataUrl(image)) return null;
  const [header, payload] = image.trim().split(',');
  const mimeType = header.slice(5, header.indexOf(';'));
  const clean = payload.replace(/=+$/, '');
  const bytes = new Uint8Array(Math.floor(clean.length * 3 / 4));
  let buffer = 0;
  let bits = 0;
  let at = 0;
  for (const char of clean) {
    const value = BASE64.indexOf(char);
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[at] = (buffer >> bits) & 0xff;
      at += 1;
    }
  }
  return { mimeType, bytes: bytes.subarray(0, at) };
};

// XYZ Euler degrees (R = Rx * Ry * Rz, matching mat4.compose)
// -> glTF quaternion [x, y, z, w]: q = qx * qy * qz.
const quaternionFromEulerDeg = (rotationDeg) => {
  const [x, y, z] = finite3(rotationDeg).map((degrees) => degrees * DEG / 2);
  const qx = [Math.sin(x), 0, 0, Math.cos(x)];
  const qy = [0, Math.sin(y), 0, Math.cos(y)];
  const qz = [0, 0, Math.sin(z), Math.cos(z)];
  const multiply = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
  const quaternion = multiply(multiply(qx, qy), qz);
  const length = Math.hypot(...quaternion) || 1;
  // Clean -0 so identity rotations serialize tidily.
  return quaternion.map((component) => {
    const value = component / length;
    return Object.is(value, -0) ? 0 : value;
  });
};

const triangleNormal = (a, b, c) => {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cross = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ];
  const length = Math.hypot(...cross);
  return length > 1e-15 ? cross.map((component) => component / length) : null;
};

// One mesh's primitives: faces grouped by effective material in
// first-appearance order, each primitive de-indexed triangles
// with flat normals. Returns null when nothing drawable remains
// (empty mesh, or every face degenerate/invalid).
const buildPrimitives = (scene, node, materialIndexFor) => {
  const mesh = node.mesh;
  if (!mesh || !Array.isArray(mesh.vertices) || !Array.isArray(mesh.faces)) {
    return null;
  }
  const byMaterial = new Map(); // material key -> { material, faces }
  mesh.faces.forEach((face, faceIndex) => {
    if (!Array.isArray(face) || face.length < 3) return;
    const usable = face.every((vi) => Number.isInteger(vi)
      && vi >= 0 && vi < mesh.vertices.length
      && finite3(mesh.vertices[vi], [Number.NaN]).every(Number.isFinite));
    if (!usable) return;
    const material = faceMaterial(scene, node, faceIndex);
    const key = material ? `material:${material.id}` : 'legacy';
    if (!byMaterial.has(key)) byMaterial.set(key, { material, faces: [] });
    byMaterial.get(key).faces.push({ face, faceIndex });
  });
  const matrix = worldMatrix(scene, node.id);
  const faceTextures = normalizeFaceTextures(mesh);

  const primitives = [];
  let triangles = 0;
  for (const { material, faces } of byMaterial.values()) {
    const positions = [];
    const normals = [];
    const uvs = [];
    for (const { face, faceIndex } of faces) {
      const worldNormal = transformDirection(
        matrix, faceNormal(mesh, faceIndex),
      );
      const normalLength = Math.hypot(...worldNormal) || 1;
      const unitNormal = worldNormal.map((c) => c / normalLength);
      for (const triangle of triangulateFace(mesh, face)) {
        const corners = triangle.map((vi) => mesh.vertices[vi]);
        const normal = triangleNormal(...corners);
        if (!normal) continue; // degenerate triangle: no surface
        for (const corner of corners) {
          positions.push(...corner);
          normals.push(...normal);
          uvs.push(...faceTextureUV(
            transformPoint(matrix, corner), unitNormal,
            material?.texture ?? null, faceTextures[faceIndex],
          ));
        }
        triangles += 1;
      }
    }
    if (!positions.length) continue;
    primitives.push({
      positions,
      normals,
      uvs,
      // De-indexed, so indices are sequential; they are still
      // written so every primitive is indexed like a typical
      // glTF export.
      indices: Array.from({ length: positions.length / 3 }, (_, i) => i),
      material: materialIndexFor(material, node),
    });
  }
  return primitives.length ? { primitives, triangles } : null;
};

const gltfMaterial = (material, node, textureIndex = null, normal = null) => {
  // A null material is the legacy flat-colour fallback: object
  // colour with the library defaults, opaque.
  const source = material
    ? normalizeMaterial(material, material.id)
    : normalizeMaterial({ color: node?.color }, 'legacy');
  const [r, g, b] = linearColor(source.color);
  return {
    name: material ? source.name : `Material ${source.color}`,
    pbrMetallicRoughness: {
      // Textured: white factor so the image shows untinted
      // (opacity still rides the alpha), like the editor.
      baseColorFactor: textureIndex === null
        ? [r, g, b, source.opacity] : [1, 1, 1, source.opacity],
      ...(textureIndex === null
        ? {} : { baseColorTexture: { index: textureIndex } }),
      metallicFactor: source.metalness,
      roughnessFactor: source.roughness,
    },
    ...(normal === null ? {} : {
      normalTexture: {
        index: normal.index,
        scale: 1,
        ...(normal.scale === 1 ? {} : {
          extensions: {
            KHR_texture_transform: { scale: [normal.scale, normal.scale] },
          },
        }),
      },
    }),
    emissiveFactor: linearColor(source.emissive),
    ...(source.opacity < 1 ? { alphaMode: 'BLEND' } : {}),
  };
};

// Build the GLB plus a summary of what went in / was excluded.
// exportSceneToGlb below is the plain Uint8Array route; the UI
// uses the summary for its status/diagnostic line.
export const buildGlbExport = (scene) => {
  const nodes = scene?.nodes ?? {};
  const materials = [];
  const materialIndices = new Map(); // source key -> glTF index
  const images = []; // { name, mimeType, bytes } packed later
  const imageIndices = new Map(); // data URL -> glTF image index
  const textures = []; // { sampler, source }
  const textureIndexFor = (material) => {
    const image = material?.texture?.image;
    if (!image || !isTextureImageDataUrl(image)) return null;
    if (!imageIndices.has(image)) {
      const decoded = decodeDataImage(image);
      if (!decoded) return null;
      imageIndices.set(image, images.length);
      images.push({
        name: material.texture.name || material.name,
        mimeType: decoded.mimeType,
        bytes: decoded.bytes,
      });
      textures.push({ sampler: 0, source: images.length - 1 });
    }
    return imageIndices.get(image);
  };
  // Bump preset -> normal map image/texture, deduped per
  // preset+strength (scale rides KHR_texture_transform, so it
  // does not fork the image). Null when no bump / flat.
  const normalIndices = new Map(); // 'preset|strength' -> texture index
  let bumpTextureCount = 0;
  let usesTextureTransform = false;
  const normalFor = (material) => {
    const bump = normalizeMaterialBump(material?.bump);
    if (!bump || bump.strength <= 0) return null;
    const key = `${bump.preset}|${bump.strength}`;
    if (!normalIndices.has(key)) {
      normalIndices.set(key, textures.length);
      images.push({
        name: `${bumpPreset(bump.preset)?.label ?? bump.preset} normal`,
        mimeType: 'image/png',
        bytes: bumpNormalPngBytes(bump.preset, bump.strength),
      });
      textures.push({ sampler: 0, source: images.length - 1 });
      bumpTextureCount += 1;
    }
    if (bump.scale !== 1) usesTextureTransform = true;
    return { index: normalIndices.get(key), scale: bump.scale };
  };
  const materialIndexFor = (material, node) => {
    const key = material
      ? `material:${material.id}`
      : `legacy:${normalizeColor(node?.color) ?? MATERIAL_DEFAULTS.color}`;
    if (!materialIndices.has(key)) {
      materialIndices.set(key, materials.length);
      materials.push(gltfMaterial(
        material, node, textureIndexFor(material), normalFor(material),
      ));
    }
    return materialIndices.get(key);
  };

  const meshes = []; // { name, primitives } (binary packed later)
  const meshIndices = new Map(); // instance key -> glTF mesh index
  let triangleCount = 0;
  const meshIndexFor = (node) => {
    // World-space texture UVs are baked per placement, so a
    // textured instance gets its own glTF mesh.
    const textured = (node.mesh?.faces ?? []).some((_, faceIndex) => {
      const material = faceMaterial(scene, node, faceIndex);
      return material?.texture?.image
        || normalizeMaterialBump(material?.bump);
    });
    const key = !textured && typeof node.meshId === 'string' && node.meshId
      ? `mesh:${node.meshId}`
      : `node:${node.id}`;
    if (meshIndices.has(key)) return meshIndices.get(key);
    const built = buildPrimitives(scene, node, materialIndexFor);
    // Cache misses too: an empty shared mesh stays empty for
    // every instance instead of rebuilding per node.
    meshIndices.set(key, built ? meshes.length : null);
    if (built) {
      meshes.push({ name: nodeName(node), primitives: built.primitives });
      triangleCount += built.triangles;
    }
    return meshIndices.get(key);
  };

  const gltfNodes = [];
  const summary = {
    nodes: 0,
    objects: 0,
    groups: 0,
    meshes: 0,
    materials: 0,
    triangles: 0,
    excludedHidden: 0,
    excludedReferences: 0,
    excludedFigures: 0,
    textures: 0,
    bumpTextures: 0,
  };
  for (const node of Object.values(nodes)) {
    if (node?.kind === 'reference') summary.excludedReferences += 1;
    else if (node?.kind === 'figure') summary.excludedFigures += 1;
    else if (node?.kind === 'object'
      && effectiveVisibility(scene, node.id) !== 'on') {
      summary.excludedHidden += 1;
    }
  }

  // Recursive hierarchy walk. A group survives only with at
  // least one exported descendant; an object survives when
  // effectively On (meshless when its geometry is empty).
  // `visited` makes corrupt hierarchies (duplicate claims,
  // cycles) export each node at most once instead of looping.
  const visited = new Set();
  const visit = (id) => {
    const node = nodes[id];
    if (!node || visited.has(id)) return null;
    visited.add(id);
    if (node.kind === 'reference' || node.kind === 'figure') return null;
    if (node.kind === 'group') {
      const children = (Array.isArray(node.children) ? node.children : [])
        .map(visit)
        .filter((child) => child !== null);
      if (!children.length) return null;
      summary.groups += 1;
      gltfNodes.push({
        name: nodeName(node),
        translation: finite3(node.position),
        rotation: quaternionFromEulerDeg(node.rotationDeg),
        // Library instance groups carry scale.
        ...(node.scale ? { scale: finite3(node.scale) } : {}),
        children,
      });
      return gltfNodes.length - 1;
    }
    if (node.kind !== 'object'
      || effectiveVisibility(scene, id) !== 'on') {
      return null;
    }
    summary.objects += 1;
    const mesh = meshIndexFor(node);
    gltfNodes.push({
      name: nodeName(node),
      translation: finite3(node.position),
      rotation: quaternionFromEulerDeg(node.rotationDeg),
      ...(mesh === null ? {} : { mesh }),
    });
    return gltfNodes.length - 1;
  };

  const roots = [];
  const visitRoot = (id) => {
    const index = visit(id);
    if (index !== null) roots.push(index);
  };
  for (const id of Array.isArray(scene?.roots) ? scene.roots : []) {
    visitRoot(id);
  }
  // Orphans (no parent claim, missing from roots) and cycle
  // members still export as roots rather than vanishing; the
  // visited set keeps each node single-exported.
  const claimed = new Set();
  for (const node of Object.values(nodes)) {
    if (node?.kind !== 'group' || !Array.isArray(node.children)) continue;
    for (const child of node.children) claimed.add(child);
  }
  for (const id of Object.keys(nodes)) {
    if (!visited.has(id) && !claimed.has(id)) visitRoot(id);
  }
  for (const id of Object.keys(nodes)) {
    if (!visited.has(id)) visitRoot(id);
  }

  // Pack primitive attribute/index data into one binary buffer,
  // each bufferView 4-byte aligned.
  const bufferViews = [];
  const accessors = [];
  const chunks = [];
  let byteOffset = 0;
  const pushView = (typedArray, target) => {
    const padding = (4 - (byteOffset % 4)) % 4;
    if (padding) {
      chunks.push(new Uint8Array(padding));
      byteOffset += padding;
    }
    const bytes = new Uint8Array(
      typedArray.buffer, typedArray.byteOffset, typedArray.byteLength,
    );
    chunks.push(bytes);
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: bytes.byteLength,
      ...(target ? { target } : {}),
    });
    byteOffset += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const pushAccessor = (typedArray, type, target, withBounds = false) => {
    const accessor = {
      bufferView: pushView(typedArray, target),
      componentType: typedArray instanceof Uint32Array
        ? COMPONENT_UINT
        : COMPONENT_FLOAT,
      count: typedArray.length
        / (type === 'VEC3' ? 3 : type === 'VEC2' ? 2 : 1),
      type,
    };
    if (withBounds) {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < typedArray.length; i += 3) {
        for (let axis = 0; axis < 3; axis += 1) {
          min[axis] = Math.min(min[axis], typedArray[i + axis]);
          max[axis] = Math.max(max[axis], typedArray[i + axis]);
        }
      }
      accessor.min = min;
      accessor.max = max;
    }
    accessors.push(accessor);
    return accessors.length - 1;
  };

  const gltfMeshes = meshes.map((mesh) => ({
    name: mesh.name,
    primitives: mesh.primitives.map((primitive) => ({
      attributes: {
        POSITION: pushAccessor(
          new Float32Array(primitive.positions),
          'VEC3', TARGET_ARRAY_BUFFER, true,
        ),
        NORMAL: pushAccessor(
          new Float32Array(primitive.normals),
          'VEC3', TARGET_ARRAY_BUFFER,
        ),
        TEXCOORD_0: pushAccessor(
          new Float32Array(primitive.uvs),
          'VEC2', TARGET_ARRAY_BUFFER,
        ),
      },
      indices: pushAccessor(
        new Uint32Array(primitive.indices),
        'SCALAR', TARGET_ELEMENT_ARRAY_BUFFER,
      ),
      material: primitive.material,
    })),
  }));

  const gltfImages = images.map((image) => ({
    name: image.name,
    mimeType: image.mimeType,
    bufferView: pushView(image.bytes, null),
  }));
  summary.nodes = gltfNodes.length;
  summary.meshes = gltfMeshes.length;
  summary.materials = materials.length;
  summary.triangles = triangleCount;
  summary.textures = textures.length;
  summary.bumpTextures = bumpTextureCount;

  const gltf = {
    asset: { version: '2.0', generator: 'SED' },
    ...(usesTextureTransform
      ? { extensionsUsed: ['KHR_texture_transform'] } : {}),
    scene: 0,
    scenes: [{ name: 'Scene', nodes: roots }],
    ...(gltfNodes.length ? { nodes: gltfNodes } : {}),
    ...(gltfMeshes.length ? { meshes: gltfMeshes } : {}),
    ...(materials.length ? { materials } : {}),
    ...(textures.length ? {
      textures,
      images: gltfImages,
      // Repeat wrapping both axes: world-space UVs tile.
      samplers: [{ wrapS: 10497, wrapT: 10497 }],
    } : {}),
    ...(accessors.length ? { accessors, bufferViews } : {}),
    ...(byteOffset ? { buffers: [{ byteLength: byteOffset }] } : {}),
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPadding = (4 - (jsonBytes.length % 4)) % 4;
  const binPadding = (4 - (byteOffset % 4)) % 4;
  const totalLength = 12
    + 8 + jsonBytes.length + jsonPadding
    + (byteOffset ? 8 + byteOffset + binPadding : 0);
  const bytes = new Uint8Array(totalLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonBytes.length + jsonPadding, true);
  view.setUint32(16, CHUNK_JSON, true);
  bytes.set(jsonBytes, 20);
  bytes.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPadding);
  if (byteOffset) {
    const binStart = 20 + jsonBytes.length + jsonPadding;
    view.setUint32(binStart, byteOffset + binPadding, true);
    view.setUint32(binStart + 4, CHUNK_BIN, true);
    let offset = binStart + 8;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    // Trailing BIN padding stays zero, per spec.
  }
  return { bytes, summary };
};

// The plain route: scene -> GLB bytes.
export const exportSceneToGlb = (scene) => buildGlbExport(scene).bytes;
