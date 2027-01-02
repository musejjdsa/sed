// Library items: reusable objects/groups saved as JSON, with
// metadata, embedded materials and named variants (a door closed /
// open inward / open outward). File shapes (schemaVersion 1):
//
//   item: { schema:'sed-library-item', schemaVersion:1,
//           metadata:{ id, name, category, tags, description,
//                      createdAt, updatedAt },
//           materials:[ material, ... ], defaultVariant,
//           variants:[ { id, name, nodes:[ node, ... ] } ] }
//   pack: { schema:'sed-library-pack', schemaVersion:1,
//           items:[ item, ... ] }
//
// A variant's nodes are a scene subtree in the ordinary node
// shape (scene-model.js): the first node is the subtree root,
// group children / mask targets reference the other nodes by
// their file-local ids, and the root's transform is zeroed — the
// placed instance group carries position/rotation/scale, so a
// variant switch is a clean subtree swap under the same
// transform. Placed instances embed the whole item on the group
// node (`node.library`) so variant switching works offline and
// survives scene export/autosave; descendants of an instance are
// library-internal (locking.js) — transform-only, never edited
// in place. Editing an item means opening its JSON directly,
// which loads a variant as an editable scene carrying
// `scene.librarySource` so re-export preserves id/createdAt and
// the other variants.

import {
  createScene, descendantsOf, syncSharedMeshes,
} from './scene-model.js';
import {
  ensureSceneMaterials, normalizeMaterial,
} from './materials.js';
import { nextDuplicateName } from './naming.js';
import { normalizeFaceTextures } from './textures.js';

export const LIBRARY_ITEM_SCHEMA = 'sed-library-item';
export const LIBRARY_PACK_SCHEMA = 'sed-library-pack';
export const LIBRARY_SCHEMA_VERSION = 1;

const clone = (value) => JSON.parse(JSON.stringify(value ?? null));

export const slugifyLibraryId = (name, fallback = 'item') => {
  const slug = String(name ?? '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || fallback;
};

export const parseLibraryTags = (tags) => {
  const list = Array.isArray(tags)
    ? tags : String(tags ?? '').split(',');
  return [...new Set(list
    .map((tag) => String(tag).trim()).filter(Boolean))];
};

const isoOrNull = (value) => (
  typeof value === 'string' && value && !Number.isNaN(Date.parse(value))
    ? value : null
);

export const normalizeLibraryMetadata = (raw, now = null) => {
  const name = typeof raw?.name === 'string' && raw.name.trim()
    ? raw.name.trim() : 'Library Item';
  const stamp = now ?? new Date().toISOString();
  return {
    id: typeof raw?.id === 'string' && raw.id.trim()
      ? raw.id.trim() : slugifyLibraryId(name),
    name,
    category: typeof raw?.category === 'string'
      ? raw.category.trim() : '',
    tags: parseLibraryTags(raw?.tags),
    description: typeof raw?.description === 'string'
      ? raw.description.trim() : '',
    createdAt: isoOrNull(raw?.createdAt) ?? stamp,
    updatedAt: isoOrNull(raw?.updatedAt) ?? stamp,
  };
};

const normalizeVariant = (raw, index) => {
  const name = typeof raw?.name === 'string' && raw.name.trim()
    ? raw.name.trim() : `Variant ${index + 1}`;
  return {
    id: typeof raw?.id === 'string' && raw.id.trim()
      ? raw.id.trim() : slugifyLibraryId(name, `variant-${index + 1}`),
    name,
    nodes: Array.isArray(raw?.nodes)
      ? raw.nodes.filter((node) => node && typeof node === 'object'
        && typeof node.id === 'string'
        && ['object', 'group', 'reference', 'figure'].includes(node.kind))
        .map((node) => {
          const copy = clone(node);
          // Per-face texture transforms normalize like a scene
          // import; material textures normalize (data:image only)
          // with the embedded materials below.
          if (copy.kind === 'object' && copy.mesh) {
            copy.mesh.faceTextures = normalizeFaceTextures(copy.mesh);
          }
          return copy;
        })
      : [],
  };
};

// Validate + normalize one item. Throws with a clear message on a
// wrong schema or a schemaVersion newer than this build knows.
export const normalizeLibraryItem = (raw) => {
  if (!raw || typeof raw !== 'object'
    || raw.schema !== LIBRARY_ITEM_SCHEMA) {
    throw new Error('Not a SED library item (schema '
      + `"${LIBRARY_ITEM_SCHEMA}" expected)`);
  }
  if (!Number.isInteger(raw.schemaVersion)
    || raw.schemaVersion < 1) {
    throw new Error('Library item has no valid schemaVersion');
  }
  if (raw.schemaVersion > LIBRARY_SCHEMA_VERSION) {
    throw new Error(`Library item schema version ${raw.schemaVersion} `
      + 'is newer than this SED supports '
      + `(${LIBRARY_SCHEMA_VERSION}) — update SED to import it`);
  }
  const variants = (Array.isArray(raw.variants) ? raw.variants : [])
    .map(normalizeVariant)
    .filter((variant) => variant.nodes.length);
  if (!variants.length) {
    throw new Error('Library item has no variants with nodes');
  }
  // Variant ids unique: later duplicates get numbered.
  const seen = new Set();
  for (const variant of variants) {
    let id = variant.id;
    let n = 2;
    while (seen.has(id)) { id = `${variant.id}-${n}`; n += 1; }
    variant.id = id;
    seen.add(id);
  }
  const materials = (Array.isArray(raw.materials) ? raw.materials : [])
    .filter((material) => material && typeof material === 'object'
      && typeof material.id === 'string' && material.id)
    .map((material) => normalizeMaterial(material, material.id));
  return {
    schema: LIBRARY_ITEM_SCHEMA,
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    metadata: normalizeLibraryMetadata(raw.metadata),
    materials,
    defaultVariant: variants.some((v) => v.id === raw.defaultVariant)
      ? raw.defaultVariant : variants[0].id,
    variants,
  };
};

export const isLibraryFileData = (data) => Boolean(data
  && typeof data === 'object'
  && [LIBRARY_ITEM_SCHEMA, LIBRARY_PACK_SCHEMA].includes(data.schema));

// Parse an item or pack file (text or object) into normalized
// items. A pack imports en masse; a bare item imports alone.
export const parseLibraryFile = (input) => {
  const data = typeof input === 'string' ? JSON.parse(input) : input;
  if (data?.schema === LIBRARY_PACK_SCHEMA) {
    if (!Number.isInteger(data.schemaVersion) || data.schemaVersion < 1) {
      throw new Error('Library pack has no valid schemaVersion');
    }
    if (data.schemaVersion > LIBRARY_SCHEMA_VERSION) {
      throw new Error(`Library pack schema version ${data.schemaVersion} `
        + 'is newer than this SED supports '
        + `(${LIBRARY_SCHEMA_VERSION}) — update SED to import it`);
    }
    if (!Array.isArray(data.items) || !data.items.length) {
      throw new Error('Library pack contains no items');
    }
    return data.items.map(normalizeLibraryItem);
  }
  return [normalizeLibraryItem(data)];
};

export const libraryPackFile = (items) => ({
  schema: LIBRARY_PACK_SCHEMA,
  schemaVersion: LIBRARY_SCHEMA_VERSION,
  items: items.map(normalizeLibraryItem),
});

// Capture one subtree as a variant: nodes deep-cloned, root
// transform zeroed and unlocked, modifier assignments pointing
// outside the subtree dropped (they cannot travel), materials
// used by the subtree collected.
export const captureLibraryVariant = (scene, rootId, variantName) => {
  const root = scene.nodes[rootId];
  if (!root) throw new Error('Select an object or group to capture');
  const ids = [rootId, ...descendantsOf(scene, rootId)];
  const inside = new Set(ids);
  const nodes = ids.map((id) => {
    const node = clone(scene.nodes[id]);
    if (node.kind !== 'reference' && node.kind !== 'figure') {
      if (!inside.has(node.maskFor)) node.maskFor = null;
      if (!inside.has(node.intersectFor)) node.intersectFor = null;
    }
    return node;
  });
  nodes[0].position = [0, 0, 0];
  nodes[0].rotationDeg = [0, 0, 0];
  delete nodes[0].scale;
  nodes[0].locked = false;
  const materialIds = new Set();
  for (const node of nodes) {
    if (node.kind !== 'object') continue;
    if (node.materialId) materialIds.add(node.materialId);
    for (const id of node.mesh?.faceMaterials ?? []) {
      if (id) materialIds.add(id);
    }
  }
  const materials = [...materialIds]
    .filter((id) => scene.materials?.[id])
    .map((id) => normalizeMaterial(scene.materials[id], id));
  const name = typeof variantName === 'string' && variantName.trim()
    ? variantName.trim() : 'Default';
  return {
    variant: {
      id: slugifyLibraryId(name, 'default'), name, nodes,
    },
    materials,
  };
};

// Build a fresh item from a selection. `existing` (the item being
// re-exported from its editing scene) preserves id/createdAt and
// the other variants; the captured variant replaces the one with
// the same id, or is appended. Dates are editor-stamped.
export const createLibraryItem = (scene, rootId, metadataInput = {}, {
  variantName = 'Default', existing = null, now = null,
} = {}) => {
  const stamp = now ?? new Date().toISOString();
  const { variant, materials } = captureLibraryVariant(
    scene, rootId, variantName,
  );
  const prior = existing ? normalizeLibraryItem(existing) : null;
  const metadata = normalizeLibraryMetadata({
    ...(prior?.metadata ?? {}),
    ...metadataInput,
    id: prior?.metadata.id ?? metadataInput.id,
    createdAt: prior?.metadata.createdAt,
    updatedAt: stamp,
  }, stamp);
  const variants = prior ? [...prior.variants] : [];
  const at = variants.findIndex((entry) => entry.id === variant.id);
  if (at >= 0) variants[at] = variant;
  else variants.push(variant);
  // Materials: captured ones win; prior materials still used by
  // other variants stay.
  const byId = new Map(
    (prior?.materials ?? []).map((m) => [m.id, m]),
  );
  for (const material of materials) byId.set(material.id, material);
  const used = new Set();
  for (const entry of variants) {
    for (const node of entry.nodes) {
      if (node.kind !== 'object') continue;
      if (node.materialId) used.add(node.materialId);
      for (const id of node.mesh?.faceMaterials ?? []) {
        if (id) used.add(id);
      }
    }
  }
  return normalizeLibraryItem({
    schema: LIBRARY_ITEM_SCHEMA,
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    metadata,
    materials: [...byId.values()].filter((m) => used.has(m.id)),
    defaultVariant: prior?.defaultVariant ?? variant.id,
    variants,
  });
};

// Add/replace a variant on an existing item from a selection.
export const addVariantToLibraryItem = (
  item, scene, rootId, variantName, { now = null } = {},
) => createLibraryItem(scene, rootId, {}, {
  variantName, existing: item, now,
});

// Merge embedded materials into a scene library. An exact match
// (name + properties) reuses the scene material; a name collision
// with different properties imports numbered ("Tatame Blue (1)")
// rather than overwriting. Returns file-id -> scene-id map.
export const mergeLibraryMaterials = (scene, materials) => {
  ensureSceneMaterials(scene);
  const map = new Map();
  // Name may already carry a collision number from an earlier
  // import of this same item — that still counts as exact.
  const baseName = (name) => name.replace(/ \(\d+\)$/, '');
  const sameProps = (a, b) => baseName(a.name) === baseName(b.name)
    && a.color === b.color && a.roughness === b.roughness
    && a.metalness === b.metalness && a.opacity === b.opacity
    && a.emissive === b.emissive
    && JSON.stringify(a.texture ?? null)
      === JSON.stringify(b.texture ?? null)
    && JSON.stringify(a.bump ?? null)
      === JSON.stringify(b.bump ?? null);
  for (const raw of materials ?? []) {
    const material = normalizeMaterial(raw, raw.id);
    const exact = Object.values(scene.materials)
      .find((entry) => sameProps(entry, material));
    if (exact) {
      map.set(material.id, exact.id);
      continue;
    }
    let id = `m${scene.nextMaterialId}`;
    while (scene.materials[id]) {
      scene.nextMaterialId += 1;
      id = `m${scene.nextMaterialId}`;
    }
    scene.nextMaterialId += 1;
    const name = nextDuplicateName(
      material.name,
      Object.values(scene.materials).map((entry) => entry.name),
    );
    scene.materials[id] = { ...material, id, name };
    map.set(material.id, id);
  }
  return map;
};

const allocNodeId = (scene) => {
  let id = `n${scene.nextId}`;
  while (scene.nodes[id]) {
    scene.nextId += 1;
    id = `n${scene.nextId}`;
  }
  scene.nextId += 1;
  return id;
};

// Clone a variant's nodes into the scene with fresh ids (children,
// modifier targets and materials remapped; meshIds fresh per
// distinct file meshId so in-variant instances stay instances but
// separate placements never share geometry). Nodes are added
// unparented except group children; returns the root clone id.
const cloneVariantNodes = (scene, item, variant) => {
  const materialMap = mergeLibraryMaterials(scene, item.materials);
  const idMap = new Map();
  for (const node of variant.nodes) idMap.set(node.id, allocNodeId(scene));
  const meshIdMap = new Map();
  let meshCounter = 0;
  for (const raw of variant.nodes) {
    const node = clone(raw);
    node.id = idMap.get(raw.id);
    if (node.kind === 'group') {
      node.children = (node.children ?? [])
        .map((child) => idMap.get(child)).filter(Boolean);
    }
    if (node.kind !== 'reference' && node.kind !== 'figure') {
      node.maskFor = idMap.get(node.maskFor) ?? null;
      node.intersectFor = idMap.get(node.intersectFor) ?? null;
      if (node.maskFor && node.intersectFor) node.intersectFor = null;
    }
    if (node.kind === 'object') {
      if (node.materialId) {
        node.materialId = materialMap.get(node.materialId) ?? null;
      }
      if (node.mesh?.faceMaterials) {
        node.mesh.faceMaterials = node.mesh.faceMaterials
          .map((id) => (id ? materialMap.get(id) ?? null : null));
      }
      const key = node.meshId ?? `solo:${raw.id}`;
      if (!meshIdMap.has(key)) {
        meshCounter += 1;
        meshIdMap.set(key, `mesh-lib-${scene.nextMeshId ?? 1}-${meshCounter}`);
      }
      node.meshId = meshIdMap.get(key);
    }
    scene.nodes[node.id] = node;
  }
  scene.nextMeshId = (scene.nextMeshId ?? 1) + meshCounter;
  syncSharedMeshes(scene);
  ensureSceneMaterials(scene);
  return idMap.get(variant.nodes[0].id);
};

export const libraryVariantOf = (item, variantId) => (
  item.variants.find((variant) => variant.id === variantId)
  ?? item.variants.find((variant) => variant.id === item.defaultVariant)
  ?? item.variants[0]
);

// The stamp embedded on a placed instance group: everything
// variant switching needs, offline, inside the scene file.
export const libraryInstanceStamp = (item, variantId) => ({
  itemId: item.metadata.id,
  variantId,
  metadata: clone(item.metadata),
  materials: clone(item.materials),
  defaultVariant: item.defaultVariant,
  variants: clone(item.variants),
});

export const itemFromInstanceStamp = (stamp) => normalizeLibraryItem({
  schema: LIBRARY_ITEM_SCHEMA,
  schemaVersion: LIBRARY_SCHEMA_VERSION,
  metadata: stamp.metadata,
  materials: stamp.materials,
  defaultVariant: stamp.defaultVariant,
  variants: stamp.variants,
});

export const isLibraryInstance = (scene, id) => Boolean(
  scene?.nodes?.[id]?.library?.variants?.length,
);

// Place an item as a transform-only instance group. The group
// carries the transform (position/rotation/scale) and the
// embedded item; the variant subtree hangs under it.
export const placeLibraryItem = (scene, rawItem, {
  position = [0, 0, 0], rotationDeg = [0, 0, 0], scale = null,
  variantId = null, name = null,
} = {}) => {
  const item = normalizeLibraryItem(rawItem);
  const variant = libraryVariantOf(item, variantId);
  const rootId = cloneVariantNodes(scene, item, variant);
  const groupId = allocNodeId(scene);
  scene.nodes[groupId] = {
    id: groupId,
    kind: 'group',
    name: name ?? item.metadata.name,
    children: [rootId],
    position: [...position],
    rotationDeg: [...rotationDeg],
    ...(scale ? { scale: [...scale] } : {}),
    maskFor: null,
    intersectFor: null,
    locked: false,
    visibility: 'on',
    visible: true,
    library: libraryInstanceStamp(item, variant.id),
  };
  scene.roots.push(groupId);
  return groupId;
};

// Switch a placed instance to another variant: subtree swapped
// in place, group transform/name/visibility/lock untouched.
export const switchLibraryVariant = (scene, instanceId, variantId) => {
  const instance = scene.nodes[instanceId];
  if (!instance?.library) return false;
  const item = itemFromInstanceStamp(instance.library);
  const variant = item.variants.find((entry) => entry.id === variantId);
  if (!variant || variant.id === instance.library.variantId) return false;
  for (const childId of [...(instance.children ?? [])]) {
    for (const id of [childId, ...descendantsOf(scene, childId)]) {
      delete scene.nodes[id];
    }
  }
  const rootId = cloneVariantNodes(scene, item, variant);
  instance.children = [rootId];
  instance.library = libraryInstanceStamp(item, variant.id);
  syncSharedMeshes(scene);
  return true;
};

// Open an item for editing: a plain editable scene holding the
// variant subtree at the origin, stamped with librarySource so
// re-export preserves id/createdAt/other variants.
export const sceneFromLibraryItem = (rawItem, variantId = null) => {
  const item = normalizeLibraryItem(rawItem);
  const variant = libraryVariantOf(item, variantId);
  const scene = createScene();
  const rootId = cloneVariantNodes(scene, item, variant);
  scene.roots.push(rootId);
  scene.librarySource = {
    item: clone(item),
    editingVariantId: variant.id,
  };
  return scene;
};
