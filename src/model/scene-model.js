// Scene graph as plain serializable data:
//   scene = { nodes: { [id]: node }, roots: [id, ...], nextId: number }
//   object node = { id, kind:'object', name, color, mesh, position,
//                   rotationDeg, maskFor }
// maskFor is null, or the id of the object/group this object masks:
// in Rendered panes the target renders as target-minus-this-volume
// and the mask itself is not drawn (see src/model/csg.js).
//   group  node = { id, kind:'group',  name, children:[id,...], position, rotationDeg }
//   reference node = { id, kind:'reference', name, position, rotationDeg,
//                      width, aspect, image (data URL), opacity, depth,
//                      side, showInPerspective, locked, visible,
//                      flipH, flipV } — a flat image plane in the scene
// (see src/model/reference.js); height is width / aspect, derived.
// A node's position/rotationDeg are local to its parent group (or world at
// the root). All functions are pure-ish: they mutate the scene passed in
// (the app snapshots via serialize() for undo) and return useful values.

import { compose, multiply, invert, decompose, identity } from './mat4.js';
import { createBoxMesh, createSphereMesh, createCylinderMesh, cloneMesh } from './mesh-data.js';
import {
  REFERENCE_DEFAULTS, REFERENCE_VIEWS, aspectFromDataUrl,
  normalizeReference, referenceRotationForView,
} from './reference.js';

const PALETTE = ['#4f8ff7', '#f78c4f', '#57c785', '#c757a8', '#f7d154', '#54c8d8', '#9a7ff2', '#f26464'];

export const createScene = () => ({ nodes: {}, roots: [], nextId: 1 });

const allocId = (scene) => `n${scene.nextId++}`; // eslint-disable-line no-plusplus

const addPrimitive = (scene, { name, mesh, position = [0, 1, 0] }) => {
  const id = allocId(scene);
  const count = Object.values(scene.nodes).filter((n) => n.kind === 'object').length;
  scene.nodes[id] = {
    id,
    kind: 'object',
    name,
    color: PALETTE[count % PALETTE.length],
    mesh,
    position: [...position],
    rotationDeg: [0, 0, 0],
    maskFor: null,
  };
  scene.roots.push(id);
  return id;
};

const primitiveCount = (scene, prefix) => Object.values(scene.nodes)
  .filter((n) => n.kind === 'object' && n.name.startsWith(prefix)).length;

export const addBox = (scene, { name, position = [0, 1, 0], size = [2, 2, 2] } = {}) => (
  addPrimitive(scene, {
    name: name ?? `Box ${primitiveCount(scene, 'Box') + 1}`,
    mesh: createBoxMesh(...size),
    position,
  })
);

export const addSphere = (scene, { name, position = [0, 1, 0], radius = 1 } = {}) => (
  addPrimitive(scene, {
    name: name ?? `Sphere ${primitiveCount(scene, 'Sphere') + 1}`,
    mesh: createSphereMesh(radius),
    position,
  })
);

export const addCylinder = (scene, { name, position = [0, 1, 0], radius = 1, height = 2 } = {}) => (
  addPrimitive(scene, {
    name: name ?? `Cylinder ${primitiveCount(scene, 'Cylinder') + 1}`,
    mesh: createCylinderMesh(radius, height),
    position,
  })
);

// Add a reference image plane. `view` orients it facing that view
// (front/right/rear/left/top; anything else faces front); an explicit
// rotationDeg wins. Centered at the origin unless position is given.
export const addReference = (scene, {
  name, image = '', aspect, width, view = 'front',
  position = [0, 0, 0], rotationDeg, ...settings
} = {}) => {
  const id = allocId(scene);
  const count = Object.values(scene.nodes).filter((n) => n.kind === 'reference').length;
  scene.nodes[id] = normalizeReference({
    ...REFERENCE_DEFAULTS,
    ...settings,
    id,
    kind: 'reference',
    name: name ?? `Reference ${count + 1}`,
    image,
    aspect: aspect ?? aspectFromDataUrl(image),
    width: width ?? REFERENCE_DEFAULTS.width,
    position: [...position],
    rotationDeg: rotationDeg ? [...rotationDeg] : referenceRotationForView(view),
  });
  scene.roots.push(id);
  return id;
};

export const parentOf = (scene, id) => Object.values(scene.nodes)
  .find((node) => node.kind === 'group' && node.children.includes(id))?.id ?? null;

// All descendant ids of a node (not including itself).
export const descendantsOf = (scene, id) => {
  const node = scene.nodes[id];
  if (!node || node.kind !== 'group') return [];
  return node.children.flatMap((child) => [child, ...descendantsOf(scene, child)]);
};

// Object ids whose vertices are editable in Vertex mode: the
// object-kind nodes in the selection, with selected groups expanded
// to their descendant objects. Reference planes contribute nothing,
// and stale/deleted ids are ignored. Restricting vertex dots and
// picking to these "active" objects stops a click grabbing a
// neighbouring object's coincident corner. Order follows the
// selection (group children in tree order), duplicates removed.
export const activeVertexObjectIds = (scene, selection) => {
  const selected = Array.isArray(selection) ? selection : selection?.nodes ?? [];
  const ids = [];
  const visit = (id) => {
    const node = scene.nodes[id];
    if (!node) return;
    if (node.kind === 'object') {
      if (!ids.includes(id)) ids.push(id);
    } else if (node.kind === 'group') {
      node.children.forEach(visit);
    }
  };
  selected.forEach(visit);
  return ids;
};


// --- Masks --------------------------------------------------------------------
// An object with maskFor set is a mask: Rendered panes draw its target
// minus the mask's volume and don't draw the mask itself. A mask
// targets one object or group (group = every object inside it);
// several masks may target the same node.

export const ancestorsOf = (scene, id) => {
  const ancestors = [];
  let parent = parentOf(scene, id);
  while (parent) {
    ancestors.push(parent);
    parent = parentOf(scene, parent);
  }
  return ancestors;
};

// Mask object ids whose cut applies to object `id` (targeted directly
// or via an ancestor group; an object never masks itself, e.g. when
// the mask sits inside the group it targets).
export const masksApplyingTo = (scene, id) => Object.values(scene.nodes)
  .filter((node) => node.kind === 'object' && node.maskFor && node.id !== id
    && (node.maskFor === id || ancestorsOf(scene, id).includes(node.maskFor)))
  .map((node) => node.id);

export const isMask = (scene, id) => {
  const node = scene.nodes[id];
  return node?.kind === 'object' && Boolean(node.maskFor)
    && Boolean(scene.nodes[node.maskFor]);
};

// Clear mask assignments pointing at any of `ids` (target deleted or
// group dissolved): those masks become ordinary objects again.
export const clearMasksPointingAt = (scene, ids) => {
  const gone = new Set(ids);
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'object' && node.maskFor && gone.has(node.maskFor)) {
      node.maskFor = null;
    }
  }
};

// Local matrix of a node; world matrix walks up through parent groups.
export const localMatrix = (node) => compose(node.position, node.rotationDeg);

export const worldMatrix = (scene, id) => {
  const chain = [];
  let current = id;
  while (current) {
    chain.unshift(scene.nodes[current]);
    current = parentOf(scene, current);
  }
  return chain.reduce((acc, node) => multiply(acc, localMatrix(node)), identity());
};

export const worldPosition = (scene, id) => {
  const m = worldMatrix(scene, id);
  return [m[12], m[13], m[14]];
};

// Set a node's local transform from a desired world matrix.
const setFromWorldMatrix = (scene, id, matrix) => {
  const parentId = parentOf(scene, id);
  const local = parentId ? multiply(invert(worldMatrix(scene, parentId)), matrix) : matrix;
  const { position, rotationDeg } = decompose(local);
  scene.nodes[id].position = position;
  scene.nodes[id].rotationDeg = rotationDeg;
};

// Move a node by a world-space delta, whatever its parentage/rotation.
export const translateNodeWorld = (scene, id, delta) => {
  const m = worldMatrix(scene, id);
  m[12] += delta[0];
  m[13] += delta[1];
  m[14] += delta[2];
  setFromWorldMatrix(scene, id, m);
};

// Group two or more root-level nodes under a new group placed at their
// centroid. Children keep their exact world transforms. Returns group id.
export const groupNodes = (scene, ids) => {
  const unique = [...new Set(ids)].filter((id) => scene.roots.includes(id));
  if (unique.length < 2) throw new Error('Select at least two top-level items to group');
  const worldMatrices = new Map(unique.map((id) => [id, worldMatrix(scene, id)]));
  const centroid = unique
    .map((id) => worldPosition(scene, id))
    .reduce((acc, p) => acc.map((c, axis) => c + p[axis] / unique.length), [0, 0, 0]);
  const groupId = allocId(scene);
  const groupCount = Object.values(scene.nodes).filter((n) => n.kind === 'group').length;
  scene.nodes[groupId] = {
    id: groupId,
    kind: 'group',
    name: `Group ${groupCount + 1}`,
    children: [...unique],
    position: centroid,
    rotationDeg: [0, 0, 0],
  };
  scene.roots = scene.roots.filter((id) => !unique.includes(id));
  scene.roots.push(groupId);
  for (const id of unique) setFromWorldMatrix(scene, id, worldMatrices.get(id));
  return groupId;
};

// Dissolve a group; children return to the root with world transforms kept.
export const ungroupNode = (scene, groupId) => {
  const group = scene.nodes[groupId];
  if (!group || group.kind !== 'group') throw new Error('Select a group to ungroup');
  const worldMatrices = new Map(group.children.map((id) => [id, worldMatrix(scene, id)]));
  clearMasksPointingAt(scene, [groupId]);
  const rootIndex = scene.roots.indexOf(groupId);
  scene.roots.splice(rootIndex, 1, ...group.children);
  delete scene.nodes[groupId];
  for (const [id, matrix] of worldMatrices) setFromWorldMatrix(scene, id, matrix);
  return [...worldMatrices.keys()];
};

// Deep-copy a node (and descendants for groups) offset in world space.
export const duplicateNode = (scene, id, offset = [1, 0, 1]) => {
  const copiedIds = new Map(); // source id -> copy id
  const copySubtree = (sourceId) => {
    const source = scene.nodes[sourceId];
    const copyId = allocId(scene);
    copiedIds.set(sourceId, copyId);
    if (source.kind === 'group') {
      scene.nodes[copyId] = { ...source, id: copyId, name: `${source.name} copy`, children: [] };
      scene.nodes[copyId].children = source.children.map(copySubtree);
    } else if (source.kind === 'reference') {
      // Plain data only (image data URL shared by reference — strings
      // are immutable, so the copy can diverge safely).
      scene.nodes[copyId] = {
        ...source,
        id: copyId,
        name: `${source.name} copy`,
        position: [...source.position],
        rotationDeg: [...source.rotationDeg],
      };
    } else {
      scene.nodes[copyId] = {
        ...source,
        id: copyId,
        name: `${source.name} copy`,
        mesh: cloneMesh(source.mesh),
        position: [...source.position],
        rotationDeg: [...source.rotationDeg],
      };
    }
    return copyId;
  };
  const parentId = parentOf(scene, id);
  const copyId = copySubtree(id);
  // A copied mask keeps masking its target; if the target was copied
  // too, it masks the copy instead of the original.
  for (const newId of copiedIds.values()) {
    const copy = scene.nodes[newId];
    if (copy.kind === 'object' && copy.maskFor && copiedIds.has(copy.maskFor)) {
      copy.maskFor = copiedIds.get(copy.maskFor);
    }
  }
  if (parentId) scene.nodes[parentId].children.push(copyId);
  else scene.roots.push(copyId);
  translateNodeWorld(scene, copyId, offset);
  return copyId;
};

export const deleteNode = (scene, id) => {
  const parentId = parentOf(scene, id);
  if (parentId) {
    const siblings = scene.nodes[parentId].children;
    siblings.splice(siblings.indexOf(id), 1);
  } else {
    scene.roots = scene.roots.filter((root) => root !== id);
  }
  const gone = [id, ...descendantsOf(scene, id)];
  for (const descendant of gone) delete scene.nodes[descendant];
  clearMasksPointingAt(scene, gone);
};

// --- Serialization ------------------------------------------------------------

export const serializeScene = (scene) => JSON.stringify({ version: 1, ...scene });

export const deserializeScene = (json) => {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  if (data.version !== 1 || typeof data.nodes !== 'object' || !Array.isArray(data.roots)) {
    throw new Error('Not a SED scene (version 1 expected)');
  }
  const scene = { nodes: data.nodes, roots: data.roots, nextId: data.nextId ?? 1 };
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'reference') normalizeReference(node);
    if (node.kind !== 'object') continue;
    // Masks target objects/groups only — never reference planes.
    if (!node.maskFor || node.maskFor === node.id || !scene.nodes[node.maskFor]
      || scene.nodes[node.maskFor].kind === 'reference') {
      node.maskFor = null;
    }
  }
  // Legacy scenes (pre-1.1) stored screen-space reference images per
  // view type at top level: { references: { front: {dataUrl, opacity,
  // scale, offsetX, offsetY}, ... } }. Convert each to a reference
  // plane facing that view at the origin; width approximates the old
  // screen scale (4m at scale 1), opacity carries over, pixel offsets
  // have no world meaning and are dropped. The key is not re-exported.
  if (data.references && typeof data.references === 'object') {
    // A legacy Perspective-view image has no plane orientation; it
    // migrates as a front-facing plane rather than being lost.
    for (const view of [...REFERENCE_VIEWS, 'perspective']) {
      const legacy = data.references[view];
      if (!legacy?.dataUrl) continue;
      addReference(scene, {
        image: legacy.dataUrl,
        view: view === 'perspective' ? 'front' : view,
        width: 4 * (Number.isFinite(legacy.scale) && legacy.scale > 0 ? legacy.scale : 1),
        opacity: legacy.opacity,
      });
    }
  }
  return scene;
};

// The starter scene: two boxes, so grouping/moving is demonstrable at once.
export const createStarterScene = () => {
  const scene = createScene();
  addBox(scene, { name: 'Box A', position: [-1.75, 1, 0] });
  addBox(scene, { name: 'Box B', position: [1.75, 1, 0] });
  return scene;
};
