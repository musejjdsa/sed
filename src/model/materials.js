// Scene material library + assignment rules.
//
// A scene carries `materials: { [id]: material }` and
// `nextMaterialId`. A material is plain JSON:
//   { id, name, color, roughness, metalness, opacity, emissive,
//     texture, bump }  (texture: { image, name, size, aspect } |
//     null — image + default tile size only; the offset/scale/
//     rotation transform is per face, see textures.js. bump:
//     { preset, strength, scale } | null — procedural relief,
//     see bump.js)
// Object nodes carry `materialId` (their default material, or null
// for the legacy flat `color` fallback) and each mesh carries a
// parallel `faceMaterials` array: a material id per face, or null
// to inherit the object default. Keeping overrides parallel to
// `faces` (rather than wrapping faces in objects) leaves every
// topology operation's index math untouched; operations splice the
// two arrays together.
//
// Deleting a material clears assignments to it: face overrides fall
// back to the object default, and an object whose default is
// deleted falls back to its stored flat `color` (kept in sync with
// the default material while one is assigned, so the look survives
// deletion and old readers still see a sensible colour).

import { nextDuplicateName } from './naming.js';
import {
  cloneFaceTexture, normalizeFaceTextures, normalizeMaterialTexture,
} from './textures.js';
import { normalizeMaterialBump } from './bump.js';

export const MATERIAL_DEFAULTS = {
  color: '#b8c4d8',
  roughness: 0.65,
  metalness: 0.05,
  opacity: 1,
  emissive: '#000000',
  texture: null,
  bump: null,
};

const clamp01 = (value, fallback) => (Number.isFinite(value)
  ? Math.min(1, Math.max(0, value))
  : fallback);

// '#rgb' / '#rrggbb' (any case) -> lowercase '#rrggbb', else null.
export const normalizeColor = (value) => {
  if (typeof value !== 'string') return null;
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const hex = match[1].toLowerCase();
  return hex.length === 3
    ? `#${[...hex].map((c) => c + c).join('')}`
    : `#${hex}`;
};

export const normalizeMaterial = (raw, id) => ({
  id,
  name: typeof raw?.name === 'string' && raw.name.trim()
    ? raw.name : 'Material',
  color: normalizeColor(raw?.color) ?? MATERIAL_DEFAULTS.color,
  roughness: clamp01(raw?.roughness, MATERIAL_DEFAULTS.roughness),
  metalness: clamp01(raw?.metalness, MATERIAL_DEFAULTS.metalness),
  opacity: clamp01(raw?.opacity, MATERIAL_DEFAULTS.opacity),
  emissive: normalizeColor(raw?.emissive) ?? MATERIAL_DEFAULTS.emissive,
  // Only embedded data:image URLs survive (textures.js) — an
  // imported scene can never point the renderer at a remote URL.
  texture: normalizeMaterialTexture(raw?.texture),
  // Procedural relief preset; unknown presets drop (bump.js).
  bump: normalizeMaterialBump(raw?.bump),
});

// Parallel face-material array for a mesh: same length as faces,
// entries a material id string or null (inherit object default).
export const normalizeFaceMaterials = (mesh) => {
  const faces = Array.isArray(mesh?.faces) ? mesh.faces : [];
  const raw = Array.isArray(mesh?.faceMaterials) ? mesh.faceMaterials : [];
  return faces.map((_, index) => (
    typeof raw[index] === 'string' && raw[index] ? raw[index] : null
  ));
};

const allocMaterialId = (scene) => {
  let id = `m${scene.nextMaterialId}`;
  while (scene.materials[id]) {
    scene.nextMaterialId += 1;
    id = `m${scene.nextMaterialId}`;
  }
  scene.nextMaterialId += 1;
  return id;
};

// Find-or-create the library material for a legacy flat colour, so
// migrating old scenes dedupes objects that shared a colour into
// one shared material (editing it then recolours them together,
// which is the point of a library).
export const ensureMaterialForColor = (scene, color) => {
  const normalized = normalizeColor(color) ?? MATERIAL_DEFAULTS.color;
  const existing = Object.values(scene.materials).find((material) => (
    material.color === normalized
    && material.roughness === MATERIAL_DEFAULTS.roughness
    && material.metalness === MATERIAL_DEFAULTS.metalness
    && material.opacity === 1
    && material.emissive === MATERIAL_DEFAULTS.emissive
    && !material.texture
    && !material.bump
  ));
  if (existing) return existing.id;
  const id = allocMaterialId(scene);
  scene.materials[id] = normalizeMaterial({
    name: `Material ${id.slice(1)}`,
    color: normalized,
  }, id);
  return id;
};

// Material ids are interpolated into panel markup (data-material
// attributes), so an imported id must match a safe pattern.
// Anything else is rekeyed to a fresh m<number> id on load, with
// assignments remapped — a crafted scene JSON cannot smuggle
// markup through a material id.
export const SAFE_MATERIAL_ID = /^[A-Za-z0-9_-]+$/;

// Make a scene material-complete: library present and normalized
// (unsafe ids rekeyed), every object assigned a valid default
// (migrating the legacy flat `color` when missing/dangling), face
// overrides normalized and dangling ids cleared. Idempotent;
// called on create/deserialize and defensively before material
// actions. Mutates and returns the scene.
export const ensureSceneMaterials = (scene) => {
  if (!scene.materials || typeof scene.materials !== 'object'
    || Array.isArray(scene.materials)) {
    scene.materials = {};
  }
  if (!Number.isInteger(scene.nextMaterialId) || scene.nextMaterialId < 1) {
    scene.nextMaterialId = 1;
  }
  const rekeyed = new Map(); // imported id -> safe id
  const library = {};
  for (const [id, raw] of Object.entries(scene.materials)) {
    let safeId = id;
    if (!SAFE_MATERIAL_ID.test(id) || library[id]) {
      do {
        safeId = `m${scene.nextMaterialId}`;
        scene.nextMaterialId += 1;
      } while (library[safeId] || scene.materials[safeId]);
      rekeyed.set(id, safeId);
    }
    library[safeId] = normalizeMaterial(raw, safeId);
    const match = /^m(\d+)$/.exec(safeId);
    if (match) {
      scene.nextMaterialId = Math.max(scene.nextMaterialId, Number(match[1]) + 1);
    }
  }
  scene.materials = library;
  if (rekeyed.size) {
    for (const node of Object.values(scene.nodes ?? {})) {
      if (node.kind !== 'object') continue;
      if (rekeyed.has(node.materialId)) {
        node.materialId = rekeyed.get(node.materialId);
      }
      if (Array.isArray(node.mesh?.faceMaterials)) {
        node.mesh.faceMaterials = node.mesh.faceMaterials
          .map((id) => rekeyed.get(id) ?? id);
      }
    }
  }
  for (const node of Object.values(scene.nodes ?? {})) {
    if (node.kind !== 'object') continue;
    // Flat colour is interpolated into swatch styles; normalize
    // it so a crafted value can't break out of the style attribute.
    node.color = normalizeColor(node.color) ?? MATERIAL_DEFAULTS.color;
    // Missing/dangling default migrates from the legacy colour;
    // an explicit null is the delete-material fallback and stays.
    if (!('materialId' in node)
      || (node.materialId && !scene.materials[node.materialId])) {
      node.materialId = ensureMaterialForColor(scene, node.color);
    }
    if (node.materialId) {
      node.color = scene.materials[node.materialId].color;
    }
    if (node.mesh) {
      node.mesh.faceMaterials = normalizeFaceMaterials(node.mesh)
        .map((id) => (id && scene.materials[id] ? id : null));
      node.mesh.faceTextures = normalizeFaceTextures(node.mesh);
    }
  }
  return scene;
};

export const createMaterial = (scene, patch = {}) => {
  ensureSceneMaterials(scene);
  const id = allocMaterialId(scene);
  scene.materials[id] = normalizeMaterial({
    name: `Material ${id.slice(1)}`,
    ...patch,
  }, id);
  return id;
};

export const duplicateMaterial = (scene, materialId) => {
  ensureSceneMaterials(scene);
  const source = scene.materials[materialId];
  if (!source) return null;
  const id = allocMaterialId(scene);
  scene.materials[id] = normalizeMaterial({
    ...source,
    name: nextDuplicateName(
      source.name,
      Object.values(scene.materials).map((material) => material.name),
    ),
  }, id);
  return id;
};

// Edit a material in place; every assigned face/object follows.
// Object flat colours stay in sync with their default material.
export const updateMaterial = (scene, materialId, patch) => {
  ensureSceneMaterials(scene);
  const current = scene.materials[materialId];
  if (!current) return null;
  const next = normalizeMaterial({ ...current, ...patch }, materialId);
  // A name patch that is blank keeps the old name rather than
  // snapping to the generic default mid-typing.
  if (typeof patch?.name === 'string' && !patch.name.trim()) {
    next.name = current.name;
  }
  scene.materials[materialId] = next;
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'object' && node.materialId === materialId) {
      node.color = next.color;
    }
  }
  return next;
};

// Delete a material; assignments fall back (face overrides to the
// object default, object defaults to the stored flat colour).
// Returns how many assignments were cleared, or null.
export const deleteMaterial = (scene, materialId) => {
  ensureSceneMaterials(scene);
  if (!scene.materials[materialId]) return null;
  delete scene.materials[materialId];
  let cleared = 0;
  for (const node of Object.values(scene.nodes)) {
    if (node.kind !== 'object') continue;
    if (node.materialId === materialId) {
      node.materialId = null;
      cleared += 1;
    }
    if (node.mesh?.faceMaterials) {
      node.mesh.faceMaterials = node.mesh.faceMaterials.map((id) => {
        if (id !== materialId) return id;
        cleared += 1;
        return null;
      });
    }
  }
  return cleared;
};

// The material a face renders with: its override, else the object
// default, else null (legacy flat colour fallback).
export const faceMaterial = (scene, node, faceIndex) => {
  const override = node?.mesh?.faceMaterials?.[faceIndex];
  if (override && scene.materials?.[override]) return scene.materials[override];
  if (node?.materialId && scene.materials?.[node.materialId]) {
    return scene.materials[node.materialId];
  }
  return null;
};

export const faceMaterialId = (scene, node, faceIndex) => (
  faceMaterial(scene, node, faceIndex)?.id ?? null
);

// Faces adjacent to an element: the face itself, every face using
// an edge, or every face using a vertex.
export const adjacentFaceIndices = (mesh, element) => {
  if (!mesh || !element) return [];
  if (element.kind === 'face') {
    return mesh.faces[element.index] ? [element.index] : [];
  }
  const indices = [];
  mesh.faces.forEach((face, index) => {
    const adjacent = element.kind === 'vertex'
      ? face.includes(element.index)
      : face.some((a, i) => {
        const b = face[(i + 1) % face.length];
        return (a === element.a && b === element.b)
          || (a === element.b && b === element.a);
      });
    if (adjacent) indices.push(index);
  });
  return indices;
};

const descendantObjectIds = (scene, id) => {
  const node = scene.nodes[id];
  if (!node) return [];
  if (node.kind === 'object') return [id];
  if (node.kind !== 'group') return [];
  return node.children.flatMap((child) => descendantObjectIds(scene, child));
};

// Apply a material to the current selection. Element selections
// (any mode) assign face overrides — faces directly, edges and
// vertices via their adjacent faces. Node selections set each
// object's default (groups expand to descendant objects) and
// clear face overrides, so the whole object shows the material.
// A null materialId clears back to the default colour (face
// overrides removed; object default removed, flat colour kept).
// Returns { faces, objects } counts; both zero = nothing applied.
export const applyMaterialToSelection = (scene, selection, materialId) => {
  ensureSceneMaterials(scene);
  if (materialId !== null && !scene.materials[materialId]) {
    return { faces: 0, objects: 0 };
  }
  const elements = selection?.elements ?? [];
  if (elements.length) {
    let faces = 0;
    const seen = new Set();
    for (const element of elements) {
      const node = scene.nodes[element.nodeId];
      if (node?.kind !== 'object') continue;
      for (const faceIndex of adjacentFaceIndices(node.mesh, element)) {
        const key = `${element.nodeId}:${faceIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        node.mesh.faceMaterials[faceIndex] = materialId;
        faces += 1;
      }
    }
    return { faces, objects: 0 };
  }
  let objects = 0;
  const objectIds = new Set((selection?.nodes ?? [])
    .flatMap((id) => descendantObjectIds(scene, id)));
  for (const id of objectIds) {
    const node = scene.nodes[id];
    node.materialId = materialId;
    if (materialId) node.color = scene.materials[materialId].color;
    node.mesh.faceMaterials = node.mesh.faces.map(() => null);
    objects += 1;
  }
  return { faces: 0, objects };
};

// Effective material ids across a selection (for the inspector's
// Material readout): element selections look at their faces, node
// selections at every face of every descendant object. Null entry
// = legacy flat-colour fallback.
export const selectionMaterialIds = (scene, selection) => {
  ensureSceneMaterials(scene);
  const ids = new Set();
  const elements = selection?.elements ?? [];
  if (elements.length) {
    for (const element of elements) {
      const node = scene.nodes[element.nodeId];
      if (node?.kind !== 'object') continue;
      for (const faceIndex of adjacentFaceIndices(node.mesh, element)) {
        ids.add(faceMaterialId(scene, node, faceIndex));
      }
    }
    return [...ids];
  }
  const objectIds = new Set((selection?.nodes ?? [])
    .flatMap((id) => descendantObjectIds(scene, id)));
  for (const id of objectIds) {
    const node = scene.nodes[id];
    node.mesh.faces.forEach((_, faceIndex) => {
      ids.add(faceMaterialId(scene, node, faceIndex));
    });
    if (!node.mesh.faces.length) ids.add(node.materialId ?? null);
  }
  return [...ids];
};

// --- Texture copy/paste + per-face transform editing ---------------------------
//
// Mode-aware (settled design): Object mode copies whole objects
// (default material + every face override + every per-face
// texture transform); Face mode copies the selected faces;
// Edge/Vertex mode copies their adjacent faces. Paste mirrors
// the clipboard kind onto the current selection the same way,
// so a face texture can land on a face of a different object —
// world-space planar UVs (textures.js) make the neighbour line
// up. The clipboard carries material snapshots, so pasting after
// the source material was deleted (or into another scene) still
// works: a missing material is recreated, an identical one
// reused, a same-id-but-different one duplicated under a new id.

const selectionFaceRefs = (scene, selection) => {
  const refs = [];
  const seen = new Set();
  for (const element of selection?.elements ?? []) {
    const node = scene.nodes[element.nodeId];
    if (node?.kind !== 'object') continue;
    for (const faceIndex of adjacentFaceIndices(node.mesh, element)) {
      const key = `${element.nodeId}:${faceIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({ nodeId: element.nodeId, faceIndex });
    }
  }
  return refs;
};

const selectionObjectIds = (scene, selection) => [...new Set(
  (selection?.nodes ?? []).flatMap((id) => descendantObjectIds(scene, id)),
)];

const materialSnapshots = (scene, materialIds) => Object.fromEntries(
  [...new Set(materialIds.filter(Boolean))]
    .filter((id) => scene.materials[id])
    .map((id) => [id, normalizeMaterial(scene.materials[id], id)]),
);

export const captureTextureClipboard = (scene, selection, mode) => {
  ensureSceneMaterials(scene);
  if (mode !== 'object' && (selection?.elements ?? []).length) {
    const faces = selectionFaceRefs(scene, selection).map(
      ({ nodeId, faceIndex }) => {
        const node = scene.nodes[nodeId];
        return {
          materialId: faceMaterialId(scene, node, faceIndex),
          transform: cloneFaceTexture(node.mesh.faceTextures?.[faceIndex]),
        };
      },
    );
    if (!faces.length) return null;
    return {
      kind: 'faces',
      faces,
      materials: materialSnapshots(
        scene, faces.map((face) => face.materialId),
      ),
    };
  }
  const objects = selectionObjectIds(scene, selection).map((id) => {
    const node = scene.nodes[id];
    return {
      materialId: node.materialId ?? null,
      faceMaterials: normalizeFaceMaterials(node.mesh),
      faceTextures: normalizeFaceTextures(node.mesh),
    };
  });
  if (!objects.length) return null;
  return {
    kind: 'objects',
    objects,
    materials: materialSnapshots(scene, objects.flatMap((object) => [
      object.materialId, ...object.faceMaterials,
    ])),
  };
};

const sameMaterialSnapshot = (a, b) => a.name === b.name
  && a.color === b.color && a.roughness === b.roughness
  && a.metalness === b.metalness && a.opacity === b.opacity
  && a.emissive === b.emissive
  && JSON.stringify(a.texture ?? null) === JSON.stringify(b.texture ?? null)
  && JSON.stringify(a.bump ?? null) === JSON.stringify(b.bump ?? null);

// Clipboard material id -> scene material id, recreating any
// material the scene no longer has (snapshot in the clipboard).
const clipboardMaterialMap = (scene, clipboard) => {
  const map = new Map();
  for (const [id, snapshot] of Object.entries(clipboard?.materials ?? {})) {
    const wanted = normalizeMaterial(snapshot, id);
    const existing = scene.materials[id];
    if (existing && sameMaterialSnapshot(existing, wanted)) {
      map.set(id, id);
      continue;
    }
    const identical = Object.values(scene.materials)
      .find((material) => sameMaterialSnapshot(material, wanted));
    if (identical) {
      map.set(id, identical.id);
      continue;
    }
    const created = createMaterial(scene, wanted);
    map.set(id, created);
  }
  return map;
};

// Paste a texture clipboard onto the selection. One copied
// face/object pastes onto every target; several zip in order
// (extra targets keep their texture). Returns { faces, objects }
// counts; both zero = nothing pasted.
export const pasteTextureClipboard = (scene, selection, mode, clipboard) => {
  ensureSceneMaterials(scene);
  if (!clipboard) return { faces: 0, objects: 0 };
  const materialMap = clipboardMaterialMap(scene, clipboard);
  const remap = (id) => (id ? materialMap.get(id) ?? null : null);
  if (clipboard.kind === 'faces') {
    const targets = selectionFaceRefs(scene, selection);
    let faces = 0;
    targets.forEach(({ nodeId, faceIndex }, index) => {
      const source = clipboard.faces.length === 1
        ? clipboard.faces[0] : clipboard.faces[index];
      if (!source) return;
      const node = scene.nodes[nodeId];
      node.mesh.faceTextures = normalizeFaceTextures(node.mesh);
      node.mesh.faceMaterials[faceIndex] = remap(source.materialId);
      node.mesh.faceTextures[faceIndex] = cloneFaceTexture(source.transform);
      faces += 1;
    });
    return { faces, objects: 0 };
  }
  const targets = selectionObjectIds(scene, selection);
  let objects = 0;
  targets.forEach((id, index) => {
    const source = clipboard.objects.length === 1
      ? clipboard.objects[0] : clipboard.objects[index];
    if (!source) return;
    const node = scene.nodes[id];
    node.materialId = remap(source.materialId);
    if (node.materialId) node.color = scene.materials[node.materialId].color;
    node.mesh.faceMaterials = node.mesh.faces.map(
      (_, faceIndex) => remap(source.faceMaterials[faceIndex] ?? null),
    );
    node.mesh.faceTextures = node.mesh.faces.map(
      (_, faceIndex) => cloneFaceTexture(source.faceTextures[faceIndex]),
    );
    objects += 1;
  });
  return { faces: 0, objects };
};

// Distinct per-face texture transforms across the element
// selection (inspector readout): entries are transforms or null
// (identity). Empty when no faces are selected.
export const selectionFaceTextures = (scene, selection) => {
  ensureSceneMaterials(scene);
  const seen = new Map();
  for (const { nodeId, faceIndex } of selectionFaceRefs(scene, selection)) {
    const transform = cloneFaceTexture(
      scene.nodes[nodeId].mesh.faceTextures?.[faceIndex],
    );
    seen.set(JSON.stringify(transform), transform);
  }
  return [...seen.values()];
};

// Set the texture transform on every selected face (edge/vertex
// via adjacent faces). Returns how many faces were set.
export const setSelectionFaceTexture = (scene, selection, transform) => {
  ensureSceneMaterials(scene);
  let faces = 0;
  for (const { nodeId, faceIndex } of selectionFaceRefs(scene, selection)) {
    const node = scene.nodes[nodeId];
    node.mesh.faceTextures = normalizeFaceTextures(node.mesh);
    node.mesh.faceTextures[faceIndex] = cloneFaceTexture(transform);
    faces += 1;
  }
  return faces;
};
